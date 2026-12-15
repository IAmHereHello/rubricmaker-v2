"""Delen met collega's: rubrics as files, rubric updates, results files and comparing.

Every colleague runs their own copy of the app, so data moves between apps as files:

- A rubric file (.rubric) holds one toets or Grote opdracht. A test gets a "family id"
  (Test.share_id) the first time it is exported, and each vraag a stable key
  (Question.share_key). Copies imported elsewhere keep both, so the apps know which
  tests and vragen belong together, even after edits.
- Importing a rubric whose family is already present is an update: the teacher sees
  per vraag (or onderdeel) what is new, changed or not in the file, ticks what to accept,
  and sees which students' results change before anything is saved.
- A results file (.resultaten) holds the rubric plus anonymous results (klas, route,
  scores; no names) of fully graded students. The Vergelijken page imports these and
  compares them with the teacher's own results.
"""
import copy
import json
import math
import random
import uuid
from datetime import datetime, timezone

from sqlalchemy.orm import Session as DBSession

from . import opdracht_logic
from .class_levels import clean_labels
from .models import (
    AppSetting, ComparisonImport, OpdrachtGroup, OpdrachtGroupScore, OpdrachtScore,
    Question, Score, Session as SessionModel, Student, StudentGrade, Test,
)
from .route_history import effective_routes
from . import versions as V
from . import criteria as C

RUBRIC_FORMAT = "rubricmaker-rubric"
RESULTS_FORMAT = "rubricmaker-resultaten"
FILE_VERSION = 1
# A rubric file of a toets with versies (every versie has vragen of its own). Older apps
# refuse it with the "nieuwere versie" message; files without versies stay version 1.
RUBRIC_VERSIONS_FILE_VERSION = 2
# A results file with several toetsen ("tests" list). Older apps refuse it with the
# "nieuwere versie" message instead of misreading it; single-toets files stay version 1.
RESULTS_BUNDLE_VERSION = 2

ROUTES = ["oranje", "geel", "blauw"]
PYRAMID = ["reproductie", "verbinding", "reflectie"]
QUESTION_FIELDS = [
    "description", "answer", "max_score", "routes", "domain",
    "pyramid_level", "learning_goal", "learning_goal_threshold", "title",
    "criteria", "criteria_thresholds",
]
FIELD_LABELS = {
    "description": "omschrijving",
    "answer": "antwoord",
    "max_score": "maximumscore",
    "routes": "routes",
    "domain": "domein",
    "pyramid_level": "pyramidelaag",
    "learning_goal": "leerdoel",
    "learning_goal_threshold": "drempel leerdoel",
    "title": "vraagtitel",
    "criteria": "voorwaarden",
    "criteria_thresholds": "aantal voorwaarden per route",
}
# Fields that must be equal for a vraag to be compared between colleagues
COMPARE_FIELDS = ["max_score", "pyramid_level", "domain", "learning_goal"]


class SharingError(ValueError):
    """Message is shown to the teacher as is (Dutch)."""


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_id():
    return uuid.uuid4().hex


# ── Settings ───────────────────────────────────────────────────────────────────

def get_setting(db: DBSession, key, default=None):
    row = db.query(AppSetting).filter(AppSetting.key == key).first()
    return row.value if row and row.value is not None else default


def set_setting(db: DBSession, key, value):
    row = db.query(AppSetting).filter(AppSetting.key == key).first()
    if row:
        row.value = value
    else:
        db.add(AppSetting(key=key, value=value))
    db.commit()


def installation_id(db: DBSession):
    value = get_setting(db, "installation_id")
    if not value:
        value = new_id()
        set_setting(db, "installation_id", value)
    return value


def teacher_name(db: DBSession):
    return get_setting(db, "teacher_name", "") or ""


# ── Rubric files ───────────────────────────────────────────────────────────────

def is_opdracht(method):
    return method == "opdracht"


def ensure_share_ids(db: DBSession, test: Test):
    changed = False
    if not test.share_id:
        test.share_id = new_id()
        changed = True
    for q in test.questions:
        if not q.share_key:
            q.share_key = new_id()
            changed = True
    if changed:
        db.commit()
        db.refresh(test)


def _question_dict(q):
    return {
        "share_key": q.share_key,
        "description": q.description or "",
        "answer": q.answer or "",
        "max_score": q.max_score,
        "routes": list(q.routes or []),
        "domain": q.domain or "",
        "pyramid_level": q.pyramid_level,
        "learning_goal": q.learning_goal or None,
        "learning_goal_threshold": q.learning_goal_threshold,
        "version": V.qversion(q),
        "title": q.title or None,
        **C.fields(q),
    }


def _ordered_questions(test: Test):
    """Vragen of all versies: versie A first, then B ..., each in its own order."""
    return [q for v in V.test_versions(test) for q in V.questions_of(test, v)]


def question_label(q, number, versioned):
    return f"Vraag {number} (versie {V.qversion(q)})" if versioned else f"Vraag {number}"


def _numbered(questions):
    """[(question, number within its versie)]"""
    seen = {}
    out = []
    for q in questions:
        v = V.qversion(q)
        seen[v] = seen.get(v, 0) + 1
        out.append((q, seen[v]))
    return out


def rubric_dict(test: Test):
    return {
        "share_id": test.share_id,
        "name": test.name,
        "grading_method": test.grading_method,
        "grade_config": copy.deepcopy(test.grade_config),
        "levels": clean_labels(test.levels),
        "versions": V.test_versions(test),
        "version_grading": copy.deepcopy(test.version_grading) or {},
        "questions": [_question_dict(q) for q in _ordered_questions(test)],
    }


def rubric_file(db: DBSession, test: Test):
    ensure_share_ids(db, test)
    return {
        "format": RUBRIC_FORMAT,
        "version": RUBRIC_VERSIONS_FILE_VERSION if V.has_versions(test) else FILE_VERSION,
        "exported_at": _now(),
        "rubric": rubric_dict(test),
    }


def _check_format(data, expected, max_version=FILE_VERSION):
    if not isinstance(data, dict):
        raise SharingError("Dit bestand kan niet gelezen worden.")
    fmt = data.get("format")
    if fmt != expected:
        if fmt == RUBRIC_FORMAT:
            raise SharingError("Dit is een rubricbestand. Importeer het bij Toetsen.")
        if fmt == RESULTS_FORMAT:
            raise SharingError("Dit is een resultatenbestand. Importeer het bij Vergelijken.")
        raise SharingError("Dit is geen bestand van Rubricmaker.")
    try:
        version = int(data.get("version") or 0)
    except (TypeError, ValueError):
        version = 0
    if version > max_version:
        raise SharingError(
            "Dit bestand is gemaakt met een nieuwere versie van Rubricmaker. "
            "Start de app opnieuw om bij te werken en probeer het dan nog eens."
        )


def validate_rubric(rubric):
    if not isinstance(rubric, dict) or not rubric.get("share_id") or not isinstance(rubric.get("name"), str):
        raise SharingError("Het rubricbestand is onvolledig.")
    questions = rubric.get("questions")
    if not isinstance(questions, list):
        raise SharingError("Het rubricbestand is onvolledig.")
    keys = set()
    for q in questions:
        if not isinstance(q, dict) or not q.get("share_key"):
            raise SharingError("Het rubricbestand is onvolledig.")
        if q["share_key"] in keys:
            raise SharingError("Het rubricbestand bevat dubbele vragen.")
        keys.add(q["share_key"])
        try:
            q["max_score"] = int(q.get("max_score"))
        except (TypeError, ValueError):
            raise SharingError("Het rubricbestand bevat een vraag zonder geldige maximumscore.")
        if q.get("pyramid_level") not in PYRAMID:
            q["pyramid_level"] = q.get("pyramid_level") or "reproductie"
        q["routes"] = [r for r in (q.get("routes") or []) if r in ROUTES]
        crit = C.normalize(q.get("criteria") if isinstance(q.get("criteria"), list) else None)
        q["criteria"] = crit or None
        q["criteria_thresholds"] = C.clean_thresholds(crit, q.get("criteria_thresholds")
                                                      if isinstance(q.get("criteria_thresholds"), dict) else None,
                                                      q["routes"])
        if crit:
            q["max_score"] = len(crit)
    versions = [v for v in (rubric.get("versions") or []) if v in V.LETTERS]
    rubric["versions"] = sorted(set([V.BASE] + versions), key=V.LETTERS.index)
    _expand_legacy_versions(rubric)
    for q in rubric["questions"]:
        v = q.get("version") or V.BASE
        q["version"] = v if v in rubric["versions"] else None
    rubric["questions"] = [q for q in rubric["questions"] if q["version"]]
    # Vragen in the same order as rubric_dict: versie A first, then B ...
    rubric["questions"].sort(key=lambda q: V.LETTERS.index(q["version"]))
    rubric["version_grading"] = V.clean_version_grading(rubric.get("version_grading"), rubric["versions"]) or {}
    if rubric.get("grade_config") is not None and not isinstance(rubric["grade_config"], dict):
        raise SharingError("Het rubricbestand bevat een ongeldige normering.")
    rubric["levels"] = clean_labels(rubric.get("levels"))
    return rubric


def _expand_legacy_versions(rubric):
    """A file from before versies were separate (shared vragen with per-versie overrides):
    give every versie vragen of its own, with the same keys the database conversion uses."""
    questions = rubric["questions"]
    if any(q.get("version") for q in questions):
        for q in questions:
            q.pop("versions", None)
        return
    out = list(questions)
    if len(rubric["versions"]) > 1:
        for v in rubric["versions"][1:]:
            for q in questions:
                data = (q.get("versions") or {}).get(v) or {}
                nq = {k: copy.deepcopy(val) for k, val in q.items() if k != "versions"}
                nq.update({k: val for k, val in data.items()
                           if k in ("description", "answer", "max_score", "learning_goal", "learning_goal_threshold")})
                try:
                    nq["max_score"] = int(nq.get("max_score"))
                except (TypeError, ValueError):
                    nq["max_score"] = q["max_score"]
                nq["share_key"] = f"{q['share_key']}-{v}"
                nq["version"] = v
                out.append(nq)
        if not rubric.get("version_grading"):
            rubric["version_grading"] = {v: {"grading_method": rubric.get("grading_method"),
                                             "grade_config": copy.deepcopy(rubric.get("grade_config"))}
                                         for v in rubric["versions"][1:]}
    for q in out:
        q.pop("versions", None)
    rubric["questions"] = out


def read_rubric_file(data):
    _check_format(data, RUBRIC_FORMAT, max_version=RUBRIC_VERSIONS_FILE_VERSION)
    return validate_rubric(copy.deepcopy(data.get("rubric")))


def find_family(db: DBSession, share_id):
    return db.query(Test).filter(Test.share_id == share_id).order_by(Test.id).first()


def _new_question(test_id, rq, order):
    return Question(
        test_id=test_id,
        order=order,
        share_key=rq["share_key"],
        description=rq.get("description") or "",
        answer=rq.get("answer") or "",
        max_score=rq["max_score"],
        routes=list(rq.get("routes") or []),
        domain=rq.get("domain") or "",
        pyramid_level=rq.get("pyramid_level") or "reproductie",
        learning_goal=rq.get("learning_goal") or None,
        learning_goal_threshold=rq.get("learning_goal_threshold"),
        version=None if (rq.get("version") or V.BASE) == V.BASE else rq["version"],
        title=rq.get("title") or None,
        criteria=rq.get("criteria") or None,
        criteria_thresholds=rq.get("criteria_thresholds") or None,
    )


def _versions_of(rubric):
    vs = rubric.get("versions") or [V.BASE]
    return vs if len(vs) > 1 else None


def import_new(db: DBSession, rubric):
    if find_family(db, rubric["share_id"]):
        raise SharingError("Deze rubric staat al in je Toetsen. Importeer het bestand als update.")
    test = Test(
        name=rubric["name"],
        grading_method=rubric.get("grading_method"),
        grade_config=copy.deepcopy(rubric.get("grade_config")),
        share_id=rubric["share_id"],
        levels=rubric.get("levels") or None,
        versions=_versions_of(rubric),
        version_grading=copy.deepcopy(rubric.get("version_grading")) or None,
    )
    db.add(test)
    db.flush()
    for i, rq in enumerate(rubric["questions"]):
        db.add(_new_question(test.id, rq, i))
    db.commit()
    return test


def rubric_summary(rubric):
    method = rubric.get("grading_method")
    out = {"name": rubric.get("name"), "grading_method": method, "question_count": len(rubric.get("questions") or []),
           "versions": rubric.get("versions") or [V.BASE]}
    if is_opdracht(method):
        crits = [c for s in ((rubric.get("grade_config") or {}).get("opdracht") or {}).get("sections") or []
                 for c in (s.get("criteria") or [])]
        out["criterion_count"] = len(crits)
    return out


# ── Grades for normal toetsen (mirror of computeGrade in gradingLogic.js) ──────

def _js_round1(value):
    return math.floor(value * 10 + 0.5) / 10


def calc_cijfer(scored, max_pts, grade_config, stars=0):
    if not max_pts:
        return None
    c = (grade_config or {}).get("cijfer") or {}
    try:
        multiplier = float(c["multiplier"]) if c.get("multiplier") is not None else 9.0
    except (TypeError, ValueError):
        multiplier = 9.0
    try:
        offset = float(c["offset"]) if c.get("offset") is not None else 1.0
    except (TypeError, ValueError):
        offset = 1.0
    value = max(1.0, scored / max_pts * multiplier + offset - 0.5 * (stars or 0))
    return f"{_js_round1(value):.1f}"


def compute_grade(route, questions, scores, method, grade_config, stars=0, version=None):
    """questions: dicts with id-like key 'key' (and optional 'version': the versie the vraag
    belongs to); scores: {key: {'points', 'excluded'}}; version: the student's versie (None = A).
    method/grade_config: the normering of that versie."""
    if not method or not grade_config:
        return None
    version = version or V.BASE
    applicable = [q for q in questions if route in (q["routes"] or []) and V.qversion(q) == version]

    def counted(q):
        sc = scores.get(q["key"])
        return sc is not None and not sc.get("excluded") and sc.get("points") is not None

    if method in ("cijfer", "points"):
        scored = sum(scores[q["key"]]["points"] for q in applicable if counted(q))
        max_pts = sum(q["max_score"] for q in applicable if counted(q))
        if method == "cijfer":
            return calc_cijfer(scored, max_pts, grade_config, stars)
        cfg = grade_config.get(route)
        if not cfg or not max_pts:
            return None
        pct = scored / max_pts * 100
        if pct >= cfg.get("expert", 1e9):
            return "expert"
        if pct >= cfg.get("beheerst", 1e9):
            return "beheerst"
        return "in_ontwikkeling"

    if method == "goals":
        cfg = grade_config.get(route)
        if not cfg:
            return None
        goals = {}
        for q in applicable:
            if not C.is_goal(q):
                continue
            goals.setdefault(q["learning_goal"], []).append(q)
        achieved = 0
        for qs in goals.values():
            if all(counted(q) and C.passed(q, scores[q["key"]], route) for q in qs):
                achieved += 1
        if achieved >= cfg.get("expert", 1e9):
            return "expert"
        if achieved >= cfg.get("beheerst", 1e9):
            return "beheerst"
        return "in_ontwikkeling"
    return None


def _session_students(db: DBSession, session):
    order = session.student_order or []
    if order:
        by_id = {s.id: s for s in db.query(Student).filter(Student.id.in_(order)).all()}
        return [by_id[sid] for sid in order if sid in by_id]
    return db.query(Student).filter(Student.class_name == session.class_name).order_by(Student.name).all()


def _local_questions(db: DBSession, test_id):
    qs = db.query(Question).filter(Question.test_id == test_id).order_by(Question.order, Question.id).all()
    return [{
        "key": q.id, "max_score": q.max_score, "routes": q.routes or [],
        "learning_goal": q.learning_goal, "learning_goal_threshold": q.learning_goal_threshold,
        "version": V.qversion(q), **C.fields(q),
    } for q in qs]


def _auto_grades(db: DBSession, test: Test):
    """{(session_id, student_id): auto grade} for every student with a stored result."""
    questions = _local_questions(db, test.id)
    out = {}
    for session in db.query(SessionModel).filter(SessionModel.test_id == test.id).all():
        grades = db.query(StudentGrade).filter(StudentGrade.session_id == session.id).all()
        if not grades:
            continue
        students = db.query(Student).filter(Student.id.in_([g.student_id for g in grades])).all()
        routes = effective_routes(db, session.id, students)
        versions = V.session_versions(db, session.id)
        scores = {}
        for sc in db.query(Score).filter(Score.session_id == session.id).all():
            scores.setdefault(sc.student_id, {})[sc.question_id] = {"points": sc.points, "excluded": sc.excluded, "checks": sc.checks}
        for g in grades:
            route = routes.get(g.student_id)
            if route is None:
                continue
            version = versions.get(g.student_id, V.BASE)
            method, config = V.grading_of(test, version)
            out[(session.id, g.student_id)] = compute_grade(
                route, questions, scores.get(g.student_id, {}), method, config, g.stars or 0, version,
            )
    return out


# ── Updates ────────────────────────────────────────────────────────────────────

def _norm(value):
    if value == "":
        return None
    if isinstance(value, list):
        if any(isinstance(x, dict) for x in value):
            return json.dumps(value, sort_keys=True)
        return sorted(value)
    if isinstance(value, dict):
        return json.dumps(value, sort_keys=True)
    return value


def _normering_of(method, config):
    """The part of a test's settings that decides results (thresholds, cijfer formula)."""
    if is_opdracht(method):
        return {"method": method, "config": {r: (config or {}).get(r) for r in ROUTES}}
    return {"method": method, "config": config or None}


def _same(a, b):
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def _criteria(sections):
    """{criterion id: (section, criterion, index)} in rubric order."""
    out = {}
    i = 0
    for s in sections or []:
        for c in s.get("criteria") or []:
            out[c.get("id")] = (s, c, i)
            i += 1
    return out


def _sections_of(config):
    return copy.deepcopy(((config or {}).get("opdracht") or {}).get("sections") or [])


def _structure_of(sections):
    return [{"id": s.get("id"), "name": s.get("name"), "group": bool(s.get("group"))} for s in sections]


def diff_rubric(db: DBSession, test: Test, rubric):
    """Everything that differs between the local test and the file, as tickable items."""
    if is_opdracht(test.grading_method) != is_opdracht(rubric.get("grading_method")):
        raise SharingError("Dit bestand is een ander soort toets dan je eigen versie en kan niet als update worden gebruikt.")
    items = []
    if (test.name or "") != (rubric.get("name") or ""):
        items.append({"id": "name", "kind": "name", "old": test.name, "new": rubric.get("name"), "default": False})
    if not _same(_normering_of(test.grading_method, test.grade_config),
                 _normering_of(rubric.get("grading_method"), rubric.get("grade_config"))):
        items.append({
            "id": "normering", "kind": "normering", "default": True,
            "label": "Versie A" if len(set(V.test_versions(test)) | set(rubric.get("versions") or [V.BASE])) > 1 else None,
            "old": _normering_of(test.grading_method, test.grade_config),
            "new": _normering_of(rubric.get("grading_method"), rubric.get("grade_config")),
        })
    if not is_opdracht(test.grading_method):
        # Normering of the other versies (each versie has its own)
        remote_vs = rubric.get("versions") or [V.BASE]
        for v in remote_vs:
            if v == V.BASE:
                continue
            lg = (test.version_grading or {}).get(v) if v in V.test_versions(test) else None
            rg = (rubric.get("version_grading") or {}).get(v) or {}
            old = _normering_of(*V.grading_of(test, v)) if lg is not None else None
            new = _normering_of(rg.get("grading_method"), rg.get("grade_config"))
            if old is None and not rg:
                continue
            if old is None or not _same(old, new):
                items.append({"id": f"normering:{v}", "kind": "normering", "version": v, "default": True,
                              "label": f"Versie {v}", "old": old, "new": new})

    if is_opdracht(test.grading_method):
        local_sections = _sections_of(test.grade_config)
        remote_sections = _sections_of(rubric.get("grade_config"))
        if _structure_of(local_sections) != _structure_of(remote_sections):
            items.append({
                "id": "structure", "kind": "structure", "default": True,
                "old": _structure_of(local_sections), "new": _structure_of(remote_sections),
            })
        local = _criteria(local_sections)
        remote = _criteria(remote_sections)
        usage = opdracht_logic.usage(db, test)
        for cid, (s, c, _) in remote.items():
            if cid not in local:
                items.append({"id": f"c:{cid}", "kind": "new", "key": cid, "label": c.get("name") or "(naamloos)",
                              "section": s.get("name"), "default": True})
            else:
                ls, lc, _ = local[cid]
                fields = []
                if not _same(lc, c):
                    fields.append("onderdeel")
                if ls.get("id") != s.get("id"):
                    fields.append("sectie")
                if fields:
                    items.append({"id": f"c:{cid}", "kind": "changed", "key": cid, "label": c.get("name") or "(naamloos)",
                                  "section": s.get("name"), "fields": fields, "old": lc, "new": c,
                                  "default": True, "score_count": usage.get(cid, 0)})
        for cid, (s, c, _) in local.items():
            if cid not in remote:
                items.append({"id": f"c:{cid}", "kind": "removed", "key": cid, "label": c.get("name") or "(naamloos)",
                              "section": s.get("name"), "default": False, "score_count": usage.get(cid, 0)})
        return items

    local_versions = V.test_versions(test)
    remote_versions = rubric.get("versions") or [V.BASE]
    if local_versions != remote_versions:
        removed_vs = [v for v in local_versions if v not in remote_versions]
        items.append({"id": "versions", "kind": "versions", "default": True,
                      "old": local_versions, "new": remote_versions,
                      "student_count": sum(len(V.students_on_version(db, test, v)) for v in removed_vs)})
    versioned = len(set(local_versions) | set(remote_versions)) > 1

    local_qs = _ordered_questions(test)
    local = {q.share_key: q for q in local_qs if q.share_key}
    remote_index = {rq["share_key"]: i for i, rq in enumerate(rubric["questions"])}
    for rq, number in _numbered(rubric["questions"]):
        label = question_label(rq, number, versioned)
        lq = local.get(rq["share_key"])
        if lq is None:
            items.append({"id": f"q:{rq['share_key']}", "kind": "new", "key": rq["share_key"],
                          "label": label, "description": rq.get("description") or "",
                          "max_score": rq["max_score"], "default": True, "version": rq.get("version") or V.BASE})
            continue
        ld = _question_dict(lq)
        changes = [
            {"field": f, "label": FIELD_LABELS[f], "old": ld.get(f), "new": rq.get(f)}
            for f in QUESTION_FIELDS if _norm(ld.get(f)) != _norm(rq.get(f))
        ]
        if changes:
            items.append({"id": f"q:{rq['share_key']}", "kind": "changed", "key": rq["share_key"],
                          "label": label, "description": rq.get("description") or "",
                          "changes": changes, "default": True,
                          "score_count": db.query(Score).filter(Score.question_id == lq.id, Score.points.isnot(None)).count()})
    for lq, number in _numbered(local_qs):
        if lq.share_key and lq.share_key not in remote_index:
            items.append({"id": f"q:{lq.share_key}", "kind": "removed", "key": lq.share_key,
                          "label": "Jouw " + question_label(lq, number, versioned).lower(),
                          "description": lq.description or "",
                          "max_score": lq.max_score, "default": False, "version": V.qversion(lq),
                          "score_count": db.query(Score).filter(Score.question_id == lq.id, Score.points.isnot(None)).count()})
    return items


def default_accept(items):
    return {"items": {it["id"]: bool(it["default"]) for it in items}, "moves": {}}


def _accepted(accept, item_id, items_by_id):
    value = (accept.get("items") or {}).get(item_id)
    if value is None:
        it = items_by_id.get(item_id)
        return bool(it and it["default"])
    return bool(value)


def move_targets(test: Test, rubric, items, accept):
    """Vragen/onderdelen that exist after the update and can receive moved scores."""
    by_id = {it["id"]: it for it in items}
    if is_opdracht(test.grading_method):
        local = _criteria(_sections_of(test.grade_config))
        out = []
        for cid, (s, c, _) in _criteria(_sections_of(rubric.get("grade_config"))).items():
            if cid in local or _accepted(accept, f"c:{cid}", by_id):
                out.append({"key": cid, "label": c.get("name") or "(naamloos)"})
        return out
    local = {q.share_key for q in test.questions if q.share_key}
    versioned = len(set(V.test_versions(test)) | set(rubric.get("versions") or [V.BASE])) > 1
    out = []
    for rq, number in _numbered(rubric["questions"]):
        if rq["share_key"] in local or _accepted(accept, f"q:{rq['share_key']}", by_id):
            out.append({"key": rq["share_key"], "label": question_label(rq, number, versioned),
                        "description": rq.get("description") or "",
                        "max_score": rq["max_score"], "version": rq.get("version") or V.BASE})
    return out


def _cap_scores(db: DBSession, q, effects):
    """Scores above the vraag's maximumscore are capped; the student is marked "te controleren"."""
    for sc in db.query(Score).filter(Score.question_id == q.id, Score.points.isnot(None)).all():
        if sc.points > q.max_score:
            sc.points = q.max_score
            effects["capped"].add((sc.session_id, sc.student_id))


def _apply_questions(db: DBSession, test: Test, rubric, items, accept, effects):
    by_id = {it["id"]: it for it in items}
    _apply_versions(db, test, rubric, by_id, accept, effects)
    local_qs = _ordered_questions(test)
    local = {q.share_key: q for q in local_qs if q.share_key}
    remote = {rq["share_key"]: rq for rq in rubric["questions"]}
    versions_now = V.test_versions(test)

    # New and changed vragen
    for rq in rubric["questions"]:
        key = rq["share_key"]
        if not _accepted(accept, f"q:{key}", by_id):
            continue
        lq = local.get(key)
        if lq is None and (rq.get("version") or V.BASE) not in versions_now:
            continue  # vraag of a versie that was not taken over
        if lq is None:
            nq = _new_question(test.id, rq, 0)
            db.add(nq)
            local[key] = nq
        elif f"q:{key}" in by_id:
            lq.description = rq.get("description") or ""
            lq.answer = rq.get("answer") or ""
            lq.max_score = rq["max_score"]
            lq.routes = list(rq.get("routes") or [])
            lq.domain = rq.get("domain") or ""
            lq.pyramid_level = rq.get("pyramid_level") or "reproductie"
            lq.learning_goal = rq.get("learning_goal") or None
            lq.learning_goal_threshold = rq.get("learning_goal_threshold")
            lq.title = rq.get("title") or None
            old_crit = C.criteria(lq)
            lq.criteria = rq.get("criteria") or None
            lq.criteria_thresholds = rq.get("criteria_thresholds") or None
            effects["capped"].update(C.remap_scores(db, lq, old_crit, C.criteria(lq)))
    db.flush()
    for lq in list(local.values()):
        if lq.id is not None:
            # Lower maximumscore: scores above it are capped and the student marked "te controleren"
            _cap_scores(db, lq, effects)
    db.flush()

    # Removed vragen: move scores first if asked, then delete
    removed = [q for q in local_qs if q.share_key and q.share_key not in remote
               and _accepted(accept, f"q:{q.share_key}", by_id)]
    moves = accept.get("moves") or {}
    for q in removed:
        target_key = moves.get(f"q:{q.share_key}")
        target = local.get(target_key) if target_key else None
        if target is not None and target.share_key in remote and target is not q:
            existing = {(s.session_id, s.student_id): s for s in db.query(Score).filter(Score.question_id == target.id).all()}
            for sc in db.query(Score).filter(Score.question_id == q.id).all():
                if sc.points is None and not sc.excluded:
                    continue
                tgt = existing.get((sc.session_id, sc.student_id))
                if tgt is not None and (tgt.points is not None or tgt.excluded):
                    continue  # the target vraag already has a score for this student
                points = sc.points
                if points is not None and points > target.max_score:
                    points = target.max_score
                    effects["capped"].add((sc.session_id, sc.student_id))
                if tgt is None:
                    db.add(Score(session_id=sc.session_id, student_id=sc.student_id, question_id=target.id,
                                 points=points, excluded=sc.excluded, comment=sc.comment))
                else:
                    tgt.points, tgt.excluded, tgt.comment = points, sc.excluded, sc.comment
                effects["moved"] += 1
        effects["deleted_scores"] += db.query(Score).filter(Score.question_id == q.id, Score.points.isnot(None)).count()
        for sc in db.query(Score).filter(Score.question_id == q.id).all():
            db.delete(sc)
        db.delete(q)
        local.pop(q.share_key, None)
    db.flush()

    # Order: the file's order; vragen that stay only here keep their place after the vraag before them
    kept = [q for q in local_qs if q not in removed]
    ordered = [local[rq["share_key"]] for rq in rubric["questions"] if rq["share_key"] in local]
    in_ordered = {id(q) for q in ordered}
    for idx, q in enumerate(kept):
        if id(q) in in_ordered:
            continue
        prev = next((p for p in reversed(kept[:idx]) if id(p) in in_ordered), None)
        pos = ordered.index(prev) + 1 if prev is not None else 0
        ordered.insert(pos, q)
        in_ordered.add(id(q))
    for i, q in enumerate(ordered):
        q.order = i
    db.flush()


def _apply_versions(db: DBSession, test: Test, rubric, by_id, accept, effects):
    """Take the file's list of versies. A versie that disappears is removed with its vragen;
    students who made it lose their points and result for this toets (they were warned)."""
    if "versions" not in by_id or not _accepted(accept, "versions", by_id):
        return
    remote_versions = rubric.get("versions") or [V.BASE]
    from .models import SessionStudentVersion
    for v in V.test_versions(test):
        if v in remote_versions:
            continue
        for session_id, student_id in V.students_on_version(db, test, v):
            effects["deleted_scores"] += db.query(Score).filter(
                Score.session_id == session_id, Score.student_id == student_id, Score.points.isnot(None)).count()
            db.query(Score).filter(Score.session_id == session_id, Score.student_id == student_id).delete()
            db.query(SessionStudentVersion).filter(SessionStudentVersion.session_id == session_id,
                                                   SessionStudentVersion.student_id == student_id).delete()
            effects["capped"].add((session_id, student_id))
        for q in V.questions_of(test, v):
            db.query(Score).filter(Score.question_id == q.id).delete()
            db.delete(q)
        if test.version_grading and v in test.version_grading:
            test.version_grading = {k: g for k, g in test.version_grading.items() if k != v} or None
    test.versions = _versions_of(rubric)
    db.flush()
    db.expire(test, ["questions"])


def _apply_opdracht(db: DBSession, test: Test, rubric, items, accept, effects):
    by_id = {it["id"]: it for it in items}
    local_sections = _sections_of(test.grade_config)
    remote_sections = _sections_of(rubric.get("grade_config"))
    local = _criteria(local_sections)
    remote = _criteria(remote_sections)
    take_structure = _accepted(accept, "structure", by_id) if "structure" in by_id else True
    local_meta = {s.get("id"): s for s in local_sections}

    result = []
    placed = set()
    for rs in remote_sections:
        meta = rs if take_structure or rs.get("id") not in local_meta else local_meta[rs.get("id")]
        section = {k: copy.deepcopy(v) for k, v in meta.items() if k != "criteria"}
        section["criteria"] = []
        for rc in rs.get("criteria") or []:
            cid = rc.get("id")
            item_id = f"c:{cid}"
            if cid in local and (item_id not in by_id or not _accepted(accept, item_id, by_id)):
                section["criteria"].append(copy.deepcopy(local[cid][1]))
                placed.add(cid)
            elif cid in local or _accepted(accept, item_id, by_id):
                section["criteria"].append(copy.deepcopy(rc))
                placed.add(cid)
        result.append(section)

    removed = []
    for cid, (ls, lc, _) in local.items():
        if cid in remote:
            continue
        if _accepted(accept, f"c:{cid}", by_id):
            removed.append(cid)
            continue
        target = next((s for s in result if s.get("id") == ls.get("id")), None)
        if target is None:
            target = {k: copy.deepcopy(v) for k, v in ls.items() if k != "criteria"}
            target["criteria"] = []
            result.append(target)
        target["criteria"].append(copy.deepcopy(lc))

    config = copy.deepcopy(test.grade_config or {})
    config.setdefault("opdracht", {})
    config["opdracht"] = dict(config["opdracht"], sections=result)
    if _accepted(accept, "normering", by_id) and "normering" in by_id:
        remote_cfg = rubric.get("grade_config") or {}
        for r in ROUTES:
            if r in remote_cfg:
                config[r] = copy.deepcopy(remote_cfg[r])
            else:
                config.pop(r, None)
    test.grade_config = config

    # Move levels of removed onderdelen to another onderdeel where asked
    moves = accept.get("moves") or {}
    remaining = {c.get("id") for s in result for c in s.get("criteria") or []}
    session_ids = [s.id for s in db.query(SessionModel).filter(SessionModel.test_id == test.id).all()]
    group_ids = [g.id for g in db.query(OpdrachtGroup).filter(OpdrachtGroup.session_id.in_(session_ids)).all()] if session_ids else []
    for cid in removed:
        target = moves.get(f"c:{cid}")
        if target and target in remaining and target != cid and session_ids:
            have = {(s.session_id, s.student_id) for s in db.query(OpdrachtScore).filter(
                OpdrachtScore.session_id.in_(session_ids), OpdrachtScore.criterion_id == target).all()}
            for sc in db.query(OpdrachtScore).filter(OpdrachtScore.session_id.in_(session_ids), OpdrachtScore.criterion_id == cid).all():
                if (sc.session_id, sc.student_id) in have:
                    continue
                db.add(OpdrachtScore(session_id=sc.session_id, student_id=sc.student_id, criterion_id=target,
                                     level=sc.level, comment=sc.comment))
                effects["moved"] += 1
            if group_ids:
                have_g = {g.group_id for g in db.query(OpdrachtGroupScore).filter(
                    OpdrachtGroupScore.group_id.in_(group_ids), OpdrachtGroupScore.criterion_id == target).all()}
                for gs in db.query(OpdrachtGroupScore).filter(OpdrachtGroupScore.group_id.in_(group_ids), OpdrachtGroupScore.criterion_id == cid).all():
                    if gs.group_id in have_g:
                        continue
                    db.add(OpdrachtGroupScore(group_id=gs.group_id, criterion_id=target, level=gs.level, comment=gs.comment))
                    effects["moved"] += 1
        if session_ids:
            for sc in db.query(OpdrachtScore).filter(OpdrachtScore.session_id.in_(session_ids), OpdrachtScore.criterion_id == cid).all():
                if sc.level:
                    effects["deleted_scores"] += 1
                db.delete(sc)
        if group_ids:
            for gs in db.query(OpdrachtGroupScore).filter(OpdrachtGroupScore.group_id.in_(group_ids), OpdrachtGroupScore.criterion_id == cid).all():
                if gs.level:
                    effects["deleted_scores"] += 1
                db.delete(gs)
    db.flush()


def _opdracht_grades(db: DBSession, test: Test):
    out = {}
    for session in db.query(SessionModel).filter(SessionModel.test_id == test.id).all():
        ctx = opdracht_logic.Context(db, session)
        for sid, summ in opdracht_logic.summaries(ctx).items():
            out[(session.id, sid)] = summ["grade"]
    return out


def run_update(db: DBSession, test: Test, rubric, accept, commit):
    """Apply the accepted changes. With commit=False everything is rolled back afterwards
    (preview). Returns the per-student result changes and counts."""
    items = diff_rubric(db, test, rubric)
    accept = accept or default_accept(items)
    by_id = {it["id"]: it for it in items}
    effects = {"capped": set(), "moved": 0, "deleted_scores": 0}
    opdracht = is_opdracht(test.grading_method)
    test_id = test.id

    stored = {}
    for session in db.query(SessionModel).filter(SessionModel.test_id == test_id).all():
        for g in db.query(StudentGrade).filter(StudentGrade.session_id == session.id).all():
            stored[(session.id, g.student_id)] = g
    before_auto = _opdracht_grades(db, test) if opdracht else _auto_grades(db, test)

    if "name" in by_id and _accepted(accept, "name", by_id):
        test.name = rubric.get("name") or test.name
    if opdracht:
        _apply_opdracht(db, test, rubric, items, accept, effects)
    else:
        if "normering" in by_id and _accepted(accept, "normering", by_id):
            test.grading_method = rubric.get("grading_method")
            test.grade_config = copy.deepcopy(rubric.get("grade_config"))
        _apply_questions(db, test, rubric, items, accept, effects)
        for v in V.test_versions(test):
            item_id = f"normering:{v}"
            if item_id in by_id and _accepted(accept, item_id, by_id):
                rg = (rubric.get("version_grading") or {}).get(v) or {}
                test.version_grading = {**(test.version_grading or {}),
                                        v: {"grading_method": rg.get("grading_method"),
                                            "grade_config": copy.deepcopy(rg.get("grade_config"))}}
    db.flush()
    db.expire(test, ["questions"])

    after_auto = _opdracht_grades(db, test) if opdracht else _auto_grades(db, test)

    sessions = {s.id: s for s in db.query(SessionModel).filter(SessionModel.test_id == test_id).all()}
    names = {s.id: s.name for s in db.query(Student).filter(
        Student.id.in_({sid for (_, sid) in set(stored) | set(after_auto)})).all()} if (stored or after_auto) else {}
    changes = []
    keys = set(stored) | (set(after_auto) if opdracht else set())
    for key in sorted(keys, key=lambda k: (k[0], names.get(k[1], ""))):
        g = stored.get(key)
        old = g.grade if g else None
        manual = bool(g and g.is_manual)
        capped = key in effects["capped"]
        if manual:
            changed = before_auto.get(key) != after_auto.get(key) or capped
            new = old
        else:
            new = after_auto.get(key)
            if new is None and not opdracht:
                new = old  # no grading configured anymore: keep what was stored
            changed = new != old or capped
        if not changed:
            continue
        sess = sessions.get(key[0])
        changes.append({
            "session_id": key[0],
            "student_id": key[1],
            "class_name": sess.class_name if sess else "",
            "student_name": names.get(key[1], ""),
            "old": old,
            "new": new,
            "manual": manual,
            "auto_new": after_auto.get(key),
            "capped": capped,
        })

    if not commit:
        db.rollback()
        return {"changes": changes, "moved": effects["moved"], "deleted_scores": effects["deleted_scores"]}

    db.commit()
    if opdracht:
        for session in sessions.values():
            opdracht_logic.sync_grades(opdracht_logic.Context(db, session))
    for ch in changes:
        g = db.query(StudentGrade).filter(StudentGrade.session_id == ch["session_id"],
                                          StudentGrade.student_id == ch["student_id"]).first()
        if g is None:
            continue
        if not ch["manual"] and ch["new"] is not None:
            g.grade = ch["new"]
        g.needs_check = True
    db.commit()
    return {"changes": changes, "moved": effects["moved"], "deleted_scores": effects["deleted_scores"]}


# ── Results files ──────────────────────────────────────────────────────────────

def _class_labels(sessions):
    counts = {}
    labels = {}
    for s in sessions:
        counts[s.class_name] = counts.get(s.class_name, 0) + 1
        n = counts[s.class_name]
        labels[s.id] = s.class_name if n == 1 else f"{s.class_name} ({n})"
    return labels


def results_data(db: DBSession, test: Test, shuffle=True, labels_wanted=None):
    """Anonymous results of fully graded students, per klas (session).

    labels_wanted: only these klas labels (None = all)."""
    sessions = db.query(SessionModel).filter(SessionModel.test_id == test.id).order_by(SessionModel.created_at, SessionModel.id).all()
    labels = _class_labels(sessions)
    questions = _ordered_questions(test)
    classes = []
    for session in sessions:
        if labels_wanted is not None and labels[session.id] not in labels_wanted:
            continue
        rows = []
        if is_opdracht(test.grading_method):
            ctx = opdracht_logic.Context(db, session)
            sums = opdracht_logic.summaries(ctx)
            relevant = [s for s in ctx.students
                        if any(p["status"] != "nvt" for p in sums[s.id]["parts"].values())]
            for s in relevant:
                summ = sums[s.id]
                if not summ["complete"]:
                    continue
                rows.append({
                    "route": ctx.route_of(s),
                    "levels": {cid: eff.get("level") for cid, eff in summ["effective"].items() if eff.get("level")},
                    "points": summ["points"],
                    "max": summ["max"],
                    "grade": summ["grade"],
                })
            total = len(relevant)
        else:
            students = _session_students(db, session)
            routes = effective_routes(db, session.id, students)
            versions = V.session_versions(db, session.id)
            scores = {}
            for sc in db.query(Score).filter(Score.session_id == session.id).all():
                scores.setdefault(sc.student_id, {})[sc.question_id] = sc
            grades = {g.student_id: g for g in db.query(StudentGrade).filter(StudentGrade.session_id == session.id).all()}
            qdicts = [{"key": q.id, "max_score": q.max_score, "routes": q.routes or [],
                       "learning_goal": q.learning_goal, "learning_goal_threshold": q.learning_goal_threshold,
                       "version": V.qversion(q), **C.fields(q)}
                      for q in questions]
            for s in students:
                route = routes[s.id]
                version = versions.get(s.id, V.BASE)
                applicable = [q for q in questions if route in (q.routes or []) and V.qversion(q) == version]
                own = scores.get(s.id, {})
                complete = bool(applicable) and all(
                    own.get(q.id) is not None and (own[q.id].points is not None or own[q.id].excluded)
                    for q in applicable
                ) and any(own.get(q.id) is not None and own[q.id].points is not None and not own[q.id].excluded
                          for q in applicable)
                if not complete:
                    continue
                g = grades.get(s.id)
                grade = g.grade if g else compute_grade(
                    route, qdicts,
                    {qid: {"points": sc.points, "excluded": sc.excluded, "checks": sc.checks} for qid, sc in own.items()},
                    *V.grading_of(test, version), 0, version,
                )
                rows.append({
                    "route": route,
                    "version": versions.get(s.id, V.BASE),
                    "scores": {
                        q.share_key: (None if own[q.id].excluded else own[q.id].points)
                        for q in applicable
                    },
                    "grade": grade,
                })
            total = len(students)
        if shuffle:
            random.shuffle(rows)
        classes.append({
            "label": labels[session.id],
            "class_name": session.class_name,
            "date": session.created_at.date().isoformat() if session.created_at else None,
            "total": total,
            "graded": len(rows),
            "students": rows,
        })
    return classes


def _results_header(db: DBSession):
    return {
        "format": RESULTS_FORMAT,
        "exported_at": _now(),
        "teacher": {"name": teacher_name(db), "installation_id": installation_id(db)},
    }


def results_file(db: DBSession, test: Test, labels_wanted=None):
    ensure_share_ids(db, test)
    return {
        **_results_header(db),
        "version": RESULTS_BUNDLE_VERSION if V.has_versions(test) else FILE_VERSION,
        "rubric": rubric_dict(test),
        "classes": results_data(db, test, labels_wanted=labels_wanted),
    }


def results_bundle(db: DBSession, selection):
    """selection: [(test, [klas labels])]. One toets gives the classic single-toets file."""
    if len(selection) == 1:
        test, labels_wanted = selection[0]
        return results_file(db, test, labels_wanted)
    tests = []
    for test, labels_wanted in selection:
        ensure_share_ids(db, test)
        tests.append({"rubric": rubric_dict(test),
                      "classes": results_data(db, test, labels_wanted=labels_wanted)})
    return {**_results_header(db), "version": RESULTS_BUNDLE_VERSION, "tests": tests}


def export_options(db: DBSession):
    """Per klas the toetsen it made, with how many students are fully graded."""
    by_class = {}
    tests = db.query(Test).order_by(Test.name).all()
    for test in tests:
        for c in results_data(db, test, shuffle=False):
            entry = by_class.setdefault(c["class_name"], {"class_name": c["class_name"], "tests": []})
            entry["tests"].append({
                "test_id": test.id, "test_name": test.name, "label": c["label"],
                "grading_method": test.grading_method,
                "date": c["date"], "graded": c["graded"], "total": c["total"],
            })
    out = sorted(by_class.values(), key=lambda e: e["class_name"].lower())
    for e in out:
        e["tests"].sort(key=lambda t: (t["date"] or "", t["test_name"].lower()), reverse=True)
    return out


def _is_legacy_rubric(rubric):
    qs = (rubric or {}).get("questions") or []
    return len((rubric or {}).get("versions") or []) > 1 and not any(isinstance(q, dict) and q.get("version") for q in qs)


def _upgrade_results(rubric, classes):
    """Results from before versies had vragen of their own: scores of a student on versie B
    were stored under versie A's vraag keys; move them to the keys of B's own vragen."""
    legacy = _is_legacy_rubric(rubric)
    rubric = validate_rubric(copy.deepcopy(rubric))
    if not legacy or not isinstance(classes, list):
        return rubric, classes
    out = []
    for c in classes:
        c = copy.deepcopy(c)
        for st in c.get("students") or []:
            v = st.get("version") or V.BASE
            if v != V.BASE and isinstance(st.get("scores"), dict):
                st["scores"] = {f"{k}-{v}": val for k, val in st["scores"].items()}
        out.append(c)
    return rubric, out


def _import_one(db: DBSession, inst, teacher, exported_at, rubric, classes):
    """Store one toets of a results file. Classes replace earlier ones with the same
    klas label from this colleague; other klassen from earlier files are kept."""
    if not isinstance(classes, list):
        raise SharingError("Het resultatenbestand is onvolledig.")
    rubric, classes = _upgrade_results(rubric, classes)
    row = db.query(ComparisonImport).filter(ComparisonImport.share_id == rubric["share_id"],
                                            ComparisonImport.installation_id == inst).first()
    replaced = row is not None
    if row is None:
        row = ComparisonImport(share_id=rubric["share_id"], installation_id=inst)
        db.add(row)
        merged = list(classes)
    else:
        new_labels = {c.get("label") for c in classes}
        kept = [c for c in ((row.data or {}).get("classes") or []) if c.get("label") not in new_labels]
        merged = kept + list(classes)
    row.teacher_name = (teacher.get("name") or "").strip() or "Collega"
    row.test_name = rubric.get("name") or ""
    row.exported_at = exported_at
    # The newest file's rubric is used for the whole import
    row.data = {"rubric": rubric, "classes": merged, "teacher": teacher, "exported_at": exported_at}
    row.imported_at = datetime.now()
    return {"share_id": rubric["share_id"], "replaced": replaced, "teacher_name": row.teacher_name,
            "test_name": row.test_name, "classes": [c.get("label") for c in classes]}


def import_results(db: DBSession, data):
    _check_format(data, RESULTS_FORMAT, max_version=RESULTS_BUNDLE_VERSION)
    teacher = data.get("teacher") or {}
    inst = teacher.get("installation_id")
    if "tests" in data:
        parts = data.get("tests")
        if not isinstance(parts, list) or not parts or not all(isinstance(t, dict) for t in parts):
            raise SharingError("Het resultatenbestand is onvolledig.")
    else:
        parts = [{"rubric": data.get("rubric"), "classes": data.get("classes")}]
    if not inst:
        raise SharingError("Het resultatenbestand is onvolledig.")
    if inst == installation_id(db):
        raise SharingError("Dit is je eigen resultatenbestand. Je eigen resultaten staan al automatisch in de vergelijking.")
    out = [_import_one(db, inst, teacher, data.get("exported_at"), t.get("rubric"), t.get("classes")) for t in parts]
    db.commit()
    return {"imports": out}


# ── Comparing ──────────────────────────────────────────────────────────────────

def families(db: DBSession):
    out = {}
    for row in db.query(ComparisonImport).order_by(ComparisonImport.imported_at.desc()).all():
        fam = out.setdefault(row.share_id, {"share_id": row.share_id, "name": row.test_name, "imports": [],
                                            "own_test_id": None})
        fam["imports"].append({
            "id": row.id, "teacher_name": row.teacher_name, "test_name": row.test_name,
            "imported_at": row.imported_at.isoformat() if row.imported_at else None,
            "exported_at": row.exported_at,
            "graded": sum(c.get("graded", 0) for c in (row.data or {}).get("classes") or []),
        })
    for fam in out.values():
        own = find_family(db, fam["share_id"])
        if own:
            fam["own_test_id"] = own.id
            fam["name"] = own.name
    return list(out.values())


def _participants(db: DBSession, share_id):
    parts = []
    own = find_family(db, share_id)
    if own:
        parts.append({"id": "own", "teacher_name": teacher_name(db) or "Ik", "own": True,
                      "rubric": rubric_dict(own), "classes": results_data(db, own, shuffle=False)})
    for row in db.query(ComparisonImport).filter(ComparisonImport.share_id == share_id).order_by(ComparisonImport.id).all():
        data = row.data or {}
        rubric, classes = data.get("rubric") or {}, data.get("classes") or []
        if _is_legacy_rubric(rubric):
            try:
                rubric, classes = _upgrade_results(rubric, classes)
            except SharingError:
                pass
        parts.append({"id": row.id, "teacher_name": row.teacher_name, "own": False,
                      "rubric": rubric, "classes": classes})
    return parts


def _pct(scored, max_pts):
    return round(scored / max_pts * 100) if max_pts else None


def _distribution(grades):
    dist = {"in_ontwikkeling": 0, "beheerst": 0, "expert": 0}
    cijfers = []
    for g in grades:
        if g in dist:
            dist[g] += 1
        else:
            try:
                cijfers.append(float(g))
            except (TypeError, ValueError):
                pass
    out = {"categories": dist if any(dist.values()) else None, "cijfer": None}
    if cijfers:
        out["cijfer"] = {
            "count": len(cijfers),
            "avg": round(sum(cijfers) / len(cijfers), 1),
            "voldoende_pct": round(sum(1 for c in cijfers if c >= 5.5) / len(cijfers) * 100),
            "buckets": {
                "<5,5": sum(1 for c in cijfers if c < 5.5),
                "5,5-6,9": sum(1 for c in cijfers if 5.5 <= c < 7),
                "7,0-7,9": sum(1 for c in cijfers if 7 <= c < 8),
                "8+": sum(1 for c in cijfers if c >= 8),
            },
            # Per whole cijfer 1-10, rounded down (6,4 counts as 6)
            "hist": {str(n): sum(1 for c in cijfers if min(10, max(1, math.floor(c))) == n) for n in range(1, 11)},
        }
    return out


def compare(db: DBSession, share_id, route=None):
    parts = _participants(db, share_id)
    if not parts:
        raise SharingError("Geen resultaten gevonden voor deze toets.")
    base = parts[0]["rubric"]
    if is_opdracht(base.get("grading_method")):
        return _compare_opdracht(parts, base, route)
    return _compare_questions(parts, base, route)


def _filter_route(students, route):
    return [s for s in students if not route or s.get("route") == route]


def _row_meta(p, label, cls_list, base, is_total, route):
    total = sum(c.get("total", 0) for c in cls_list)
    graded = sum(c.get("graded", 0) for c in cls_list)
    students = [s for c in cls_list for s in _filter_route(c.get("students") or [], route)]
    return {
        "participant": p["id"],
        "teacher_name": p["teacher_name"],
        "own": p["own"],
        "label": label,
        "is_total": is_total,
        "total": total,
        "graded": graded,
        "n": len(students),
        "other_normering": not _same(_normering_of(base.get("grading_method"), base.get("grade_config")),
                                     _normering_of(p["rubric"].get("grading_method"), p["rubric"].get("grade_config"))),
        "grading_method": p["rubric"].get("grading_method"),
    }, students


def _rows(parts, base, route, fill):
    rows = []
    for p in parts:
        classes = p["classes"]
        for c in classes:
            meta, students = _row_meta(p, c.get("label") or c.get("class_name") or "", [c], base, False, route)
            rows.append(fill(meta, students, p))
        if len(classes) > 1:
            meta, students = _row_meta(p, "Alle klassen", classes, base, True, route)
            rows.append(fill(meta, students, p))
    return rows


def _compare_questions(parts, base, route):
    base_qs = base.get("questions") or []
    by_part = {p["id"]: {q["share_key"]: q for q in p["rubric"].get("questions") or []} for p in parts}
    versioned = len(base.get("versions") or [V.BASE]) > 1
    questions = []
    for bq, number in _numbered(base_qs):
        reasons = []
        for p in parts[1:]:
            pq = by_part[p["id"]].get(bq["share_key"])
            if pq is None:
                reasons.append(f"ontbreekt bij {p['teacher_name']}")
                continue
            for f in COMPARE_FIELDS:
                if _norm(pq.get(f)) != _norm(bq.get(f)):
                    reasons.append(f"{FIELD_LABELS[f]} verschilt bij {p['teacher_name']} "
                                   f"({bq.get(f) or '-'} / {pq.get(f) or '-'})")
        version = bq.get("version") or V.BASE
        questions.append({
            "key": bq["share_key"], "label": f"V{number}{version}" if versioned else f"V{number}",
            "number": number, "version": version, "description": bq.get("description") or "",
            "max_score": bq["max_score"], "pyramid_level": bq.get("pyramid_level"), "domain": bq.get("domain") or "",
            "learning_goal": bq.get("learning_goal") or None, "comparable": not reasons, "reasons": reasons,
        })
    base_keys = {q["share_key"] for q in base_qs}
    extra = []
    for p in parts[1:]:
        for q in p["rubric"].get("questions") or []:
            if q["share_key"] not in base_keys:
                extra.append({"teacher_name": p["teacher_name"], "description": q.get("description") or ""})

    comparable = [q for q in questions if q["comparable"]]
    pyramid = [lv for lv in PYRAMID if any(q["pyramid_level"] == lv for q in comparable)]
    domains = sorted({q["domain"] for q in comparable if q["domain"]})
    goals = []
    for q in comparable:
        if q["learning_goal"] and q["learning_goal"] not in goals:
            goals.append(q["learning_goal"])

    def fill(meta, students, p):
        own_qs = by_part[p["id"]]

        def qmax(q):
            # max. punten from this participant's own rubric
            pq = own_qs.get(q["key"])
            return pq["max_score"] if pq else q["max_score"]

        def sums(qs):
            scored = max_pts = 0
            for s in students:
                sc = s.get("scores") or {}
                for q in qs:
                    v = sc.get(q["key"])
                    if isinstance(v, (int, float)):
                        scored += v
                        max_pts += qmax(q)
            return scored, max_pts

        def agg(qs):
            return _pct(*sums(qs))
        meta["questions"] = {q["key"]: agg([q]) for q in comparable}
        # raw [scored, max] per vraag, so versies can be shown merged per vraagnummer
        meta["question_sums"] = {q["key"]: list(sums([q])) for q in comparable}
        meta["pyramid"] = {lv: agg([q for q in comparable if q["pyramid_level"] == lv]) for lv in pyramid}
        meta["domains"] = {d: agg([q for q in comparable if q["domain"] == d]) for d in domains}
        meta["goals"] = {g: agg([q for q in comparable if q["learning_goal"] == g]) for g in goals}
        meta["total_pct"] = agg(comparable)
        meta["distribution"] = _distribution([s.get("grade") for s in students])
        return meta

    return {
        "kind": "toets",
        "name": base.get("name"),
        "versions": base.get("versions") or [V.BASE],
        "questions": questions,
        "extra_questions": extra,
        "pyramid": pyramid,
        "domains": domains,
        "goals": goals,
        "participants": [{"id": p["id"], "teacher_name": p["teacher_name"], "own": p["own"]} for p in parts],
        "rows": _rows(parts, base, route, fill),
    }


def _crit_signature(c):
    return {"routes": sorted(c.get("routes") or []), "per_route": bool(c.get("per_route")),
            "levels": {lv: (c.get("levels") or {}).get(lv, {}).get("points") for lv in opdracht_logic.LEVELS},
            "route_levels": {r: {lv: (rl or {}).get(lv, {}).get("points") for lv in opdracht_logic.LEVELS}
                             for r, rl in (c.get("route_levels") or {}).items()} if c.get("per_route") else None}


def _compare_opdracht(parts, base, route):
    base_crits = _criteria(_sections_of(base.get("grade_config")))
    by_part = {p["id"]: _criteria(_sections_of(p["rubric"].get("grade_config"))) for p in parts}
    criteria = []
    for cid, (s, c, _) in base_crits.items():
        reasons = []
        for p in parts[1:]:
            other = by_part[p["id"]].get(cid)
            if other is None:
                reasons.append(f"ontbreekt bij {p['teacher_name']}")
            elif not _same(_crit_signature(other[1]), _crit_signature(c)):
                reasons.append(f"punten of routes verschillen bij {p['teacher_name']}")
        criteria.append({"key": cid, "label": c.get("name") or "(naamloos)", "section": s.get("name") or "",
                         "comparable": not reasons, "reasons": reasons})
    extra = []
    for p in parts[1:]:
        for cid, (s, c, _) in by_part[p["id"]].items():
            if cid not in base_crits:
                extra.append({"teacher_name": p["teacher_name"], "description": c.get("name") or ""})

    def fill(meta, students, p):
        levels = {}
        for crit in criteria:
            if not crit["comparable"]:
                continue
            counts = {lv: 0 for lv in opdracht_logic.LEVELS}
            for s in students:
                lv = (s.get("levels") or {}).get(crit["key"])
                if lv in counts:
                    counts[lv] += 1
            levels[crit["key"]] = counts
        meta["levels"] = levels
        pts = sum(s.get("points") or 0 for s in students)
        mx = sum(s.get("max") or 0 for s in students)
        meta["total_pct"] = _pct(pts, mx)
        meta["distribution"] = _distribution([s.get("grade") for s in students])
        return meta

    return {
        "kind": "opdracht",
        "name": base.get("name"),
        "criteria": criteria,
        "extra_questions": extra,
        "participants": [{"id": p["id"], "teacher_name": p["teacher_name"], "own": p["own"]} for p in parts],
        "rows": _rows(parts, base, route, fill),
    }
