"""Versies (A, B, C ...) of one toets.

All versions of a toets have the same opgaven (same number, order, routes, domein and
niveaulaag). Per version an opgave has its own omschrijving, modelantwoord, max. punten
and leerdoel + drempel. Version A lives in the normal Question columns; other versions
live in Question.versions as {"B": {field: value}}. Test.versions lists the versions
(null or ["A"] = a toets without versions).

A student's version per nakijkronde is stored in SessionStudentVersion; no row means A.
Scores stay on the question (opgave), so switching version keeps points per opgave.
"""
from typing import Dict, Optional

from sqlalchemy.orm import Session as DBSession

from .models import Question, Score, SessionStudentVersion, StudentGrade

BASE = "A"
LETTERS = ["A", "B", "C", "D", "E", "F"]
VERSION_FIELDS = ["description", "answer", "max_score", "learning_goal", "learning_goal_threshold"]


def test_versions(test) -> list:
    vs = [v for v in (getattr(test, "versions", None) or []) if v in LETTERS]
    if BASE not in vs:
        vs = [BASE] + vs
    return sorted(set(vs), key=LETTERS.index)


def has_versions(test) -> bool:
    return len(test_versions(test)) > 1


def version_data(q, version) -> dict:
    """The per-version fields stored for `version` (empty for A or unknown)."""
    if not version or version == BASE:
        return {}
    vs = q.get("versions") if isinstance(q, dict) else getattr(q, "versions", None)
    return (vs or {}).get(version) or {}


def field(q, version, name):
    """Value of a per-version field of question `q` (ORM object or dict) for `version`."""
    data = version_data(q, version)
    if name in data:
        return data[name]
    return q.get(name) if isinstance(q, dict) else getattr(q, name)


def max_score(q, version) -> int:
    value = field(q, version, "max_score")
    try:
        return int(value)
    except (TypeError, ValueError):
        return q.get("max_score") if isinstance(q, dict) else q.max_score


def versioned_dict(q: dict, version) -> dict:
    """A question dict with the fields of `version` filled in."""
    data = version_data(q, version)
    if not data:
        return q
    out = dict(q)
    for f in VERSION_FIELDS:
        if f in data:
            out[f] = data[f]
    return out


def base_fields(q) -> dict:
    """Version A's per-version fields of an ORM question."""
    return {f: getattr(q, f) for f in VERSION_FIELDS}


def session_versions(db: DBSession, session_id: int) -> Dict[int, str]:
    """{student_id: version} for students on another version than A in this session."""
    rows = db.query(SessionStudentVersion).filter(SessionStudentVersion.session_id == session_id).all()
    return {r.student_id: r.version for r in rows if r.version and r.version != BASE}


class VersionLookup:
    """Looks up a student's version per session, cached (for reports over many sessions)."""

    def __init__(self, db: DBSession):
        self.db = db
        self.cache: Dict[int, Dict[int, str]] = {}

    def of(self, session_id, student_id) -> str:
        if session_id not in self.cache:
            self.cache[session_id] = session_versions(self.db, session_id)
        return self.cache[session_id].get(student_id, BASE)

    def max(self, score, question) -> int:
        return max_score(question, self.of(score.session_id, score.student_id))


def set_student_version(db: DBSession, session_id: int, student_id: int, version: str, questions) -> dict:
    """Put a student on `version` in this session. Points stay per opgave; points above the
    new version's max. are capped. Does not commit. Returns what was capped:
    {"capped": [{"question_id", "old", "new"}]}."""
    row = db.query(SessionStudentVersion).filter(
        SessionStudentVersion.session_id == session_id, SessionStudentVersion.student_id == student_id).first()
    if version == BASE or not version:
        if row:
            db.delete(row)
    elif row:
        row.version = version
    else:
        db.add(SessionStudentVersion(session_id=session_id, student_id=student_id, version=version))

    capped = []
    by_id = {q.id: q for q in questions}
    for sc in db.query(Score).filter(Score.session_id == session_id, Score.student_id == student_id).all():
        q = by_id.get(sc.question_id)
        if q is None or sc.points is None or sc.excluded:
            continue
        mx = max_score(q, version)
        if sc.points > mx:
            capped.append({"question_id": q.id, "old": sc.points, "new": mx})
            sc.points = mx
    return {"capped": capped}


def cap_question_scores(db: DBSession, q: Question, effects=None) -> int:
    """Cap stored points of opgave `q` at each student's version max. Returns the count.
    effects["capped"] (a set) gets (session_id, student_id) of every capped student."""
    lookup = VersionLookup(db)
    n = 0
    for sc in db.query(Score).filter(Score.question_id == q.id, Score.points.isnot(None)).all():
        mx = max_score(q, lookup.of(sc.session_id, sc.student_id))
        if sc.points > mx:
            sc.points = mx
            n += 1
            if effects is not None:
                effects["capped"].add((sc.session_id, sc.student_id))
    return n


def flag_needs_check(db: DBSession, session_id: int, student_id: int) -> None:
    g = db.query(StudentGrade).filter(StudentGrade.session_id == session_id,
                                      StudentGrade.student_id == student_id).first()
    if g:
        g.needs_check = True


def students_on_version(db: DBSession, test, version) -> list:
    """[(session_id, student_id)] of students on `version` in sessions of `test`."""
    session_ids = [s.id for s in test.sessions]
    if not session_ids:
        return []
    rows = db.query(SessionStudentVersion).filter(
        SessionStudentVersion.session_id.in_(session_ids), SessionStudentVersion.version == version).all()
    return [(r.session_id, r.student_id) for r in rows]


def clean_versions_dict(value, versions=None) -> Optional[dict]:
    """Keep only valid letters (other than A) and known fields."""
    if not isinstance(value, dict):
        return None
    out = {}
    for v, data in value.items():
        if v not in LETTERS or v == BASE or not isinstance(data, dict):
            continue
        if versions is not None and v not in versions:
            continue
        clean = {f: data[f] for f in VERSION_FIELDS if f in data}
        if "max_score" in clean:
            try:
                clean["max_score"] = int(clean["max_score"])
            except (TypeError, ValueError):
                clean.pop("max_score")
        if "learning_goal_threshold" in clean and clean["learning_goal_threshold"] is not None:
            try:
                clean["learning_goal_threshold"] = int(clean["learning_goal_threshold"])
            except (TypeError, ValueError):
                clean["learning_goal_threshold"] = None
        if clean.get("learning_goal") == "":
            clean["learning_goal"] = None
        out[v] = clean
    return out or None
