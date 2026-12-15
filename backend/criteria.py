"""Voorwaarden per vraag ("Antwoord juist en 2 van de 3 andere voorwaarden").

A vraag graded with voorwaarden has `criteria` = [{"name": str, "required": bool}, ...]
(verplichte first) and `criteria_thresholds` = {route: number of other voorwaarden needed}.
Its max_score is the number of voorwaarden; every voorwaarde that is goed is 1 point.

A score on such a vraag keeps `points` = number of voorwaarden goed, and `checks`:
- a list of booleans, one per voorwaarde (graded with vakjes): we know which ones are goed;
- {"required_ok": False} (pasted as e.g. "2f"): only the count is known, a verplichte was fout;
- None (pasted as a plain number): only the count is known, verplichte counted as goed.

The leerdoel of the vraag is gehaald when every verplichte voorwaarde is goed and enough other
voorwaarden are goed for the student's route. Keep in sync with frontend/src/utils/criteria.js.
"""


def criteria(q):
    """The voorwaarden of a vraag (dict or model), or [] for a vraag graded with points."""
    c = q.get("criteria") if isinstance(q, dict) else getattr(q, "criteria", None)
    return c if isinstance(c, list) and c else []


def thresholds(q):
    t = q.get("criteria_thresholds") if isinstance(q, dict) else getattr(q, "criteria_thresholds", None)
    return t if isinstance(t, dict) else {}


def normalize(crit):
    """Clean list of voorwaarden, verplichte first (order kept within each group)."""
    out = []
    for c in crit or []:
        if not isinstance(c, dict):
            continue
        name = str(c.get("name") or "").strip()
        if not name:
            continue
        out.append({"name": name, "required": bool(c.get("required"))})
    return [c for c in out if c["required"]] + [c for c in out if not c["required"]]


def is_goal(q):
    """True when the vraag counts for a leerdoel (a leerdoel with a drempel or voorwaarden)."""
    goal = q.get("learning_goal") if isinstance(q, dict) else q.learning_goal
    thr = q.get("learning_goal_threshold") if isinstance(q, dict) else q.learning_goal_threshold
    return bool(goal) and (thr is not None or bool(criteria(q)))


def _score_get(sc, key):
    if sc is None:
        return None
    return sc.get(key) if isinstance(sc, dict) else getattr(sc, key, None)


def passed(q, sc, route):
    """Whether this score reaches the leerdoel drempel of the vraag for `route`."""
    if sc is None or _score_get(sc, "excluded"):
        return False
    points = _score_get(sc, "points")
    if points is None:
        return False
    crit = criteria(q)
    if not crit:
        thr = q.get("learning_goal_threshold") if isinstance(q, dict) else q.learning_goal_threshold
        return thr is not None and points >= thr
    need = thresholds(q).get(route)
    if need is None:
        need = sum(1 for c in crit if not c["required"])
    n_req = sum(1 for c in crit if c["required"])
    checks = _score_get(sc, "checks")
    if isinstance(checks, list) and len(checks) == len(crit):
        if not all(checks[i] for i, c in enumerate(crit) if c["required"]):
            return False
        return sum(1 for i, c in enumerate(crit) if not c["required"] and checks[i]) >= need
    if isinstance(checks, dict) and checks.get("required_ok") is False:
        return False
    return points - n_req >= need


def points_from_checks(checks):
    return sum(1 for x in checks if x)


def clean_checks(q, checks, points):
    """Make `checks` fit the vraag. Returns (checks, points)."""
    crit = criteria(q)
    if not crit:
        return None, points
    if isinstance(checks, list):
        vals = [bool(x) for x in checks][:len(crit)]
        vals += [False] * (len(crit) - len(vals))
        return vals, points_from_checks(vals)
    if isinstance(checks, dict):
        if checks.get("required_ok") is False:
            return {"required_ok": False}, points
        return None, points
    return None, points


def fields(q):
    """Extra keys for a serialized vraag."""
    return {"criteria": criteria(q) or None, "criteria_thresholds": thresholds(q) or None}


def clean_thresholds(crit, thr, routes=None):
    """{route: int} clamped to 0..number of other voorwaarden (missing routes = all others)."""
    if not crit:
        return None
    n_other = sum(1 for c in crit if not c["required"])
    out = {}
    for r in routes or ["oranje", "geel", "blauw"]:
        try:
            v = int((thr or {}).get(r, n_other))
        except (TypeError, ValueError):
            v = n_other
        out[r] = max(0, min(n_other, v))
    return out


def remap_scores(db, q, old_crit, new_crit):
    """The voorwaarden of vraag q changed from old_crit to new_crit: move the vakjes of every
    score along by name. A new voorwaarde is unknown (None: "nog nakijken"); a removed one drops.
    Returns {(session_id, student_id)} whose score got a new, still unknown voorwaarde."""
    from .models import Score
    old_names = [c["name"] for c in old_crit or []]
    new_names = [c["name"] for c in new_crit or []]
    if old_names == new_names:
        return set()
    affected = set()
    for sc in db.query(Score).filter(Score.question_id == q.id).all():
        if not new_crit:
            sc.checks = None
            continue
        if isinstance(sc.checks, list) and len(sc.checks) == len(old_names):
            by_name = dict(zip(old_names, sc.checks))
            vals = [by_name.get(n) for n in new_names]
            if sc.points is not None and not sc.excluded and any(v is None for v in vals):
                affected.add((sc.session_id, sc.student_id))
            sc.checks = vals
            if sc.points is not None:
                sc.points = sum(1 for v in vals if v)
        elif sc.points is not None:
            # Only a count was known: keep it, within the new maximum
            sc.points = min(sc.points, len(new_crit))
            if len(new_names) > len(old_names) and not sc.excluded:
                affected.add((sc.session_id, sc.student_id))
    return affected


def mark_needs_check(db, pairs):
    from .models import StudentGrade
    for session_id, student_id in pairs:
        g = db.query(StudentGrade).filter(StudentGrade.session_id == session_id,
                                          StudentGrade.student_id == student_id).first()
        if g is not None:
            g.needs_check = True


def missing_names(q, sc):
    """Names of the voorwaarden that were not goed (only known when graded with vakjes)."""
    crit = criteria(q)
    checks = _score_get(sc, "checks")
    if not crit or not isinstance(checks, list) or len(checks) != len(crit):
        return []
    return [c["name"] for c, v in zip(crit, checks) if v is False]
