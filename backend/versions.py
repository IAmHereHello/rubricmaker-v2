"""Versies (A, B, C ...) of one toets.

A toets with versies works like a map: every versie is a toets of its own, with its own
vragen (own number, text, routes, domein, niveaulaag, punten, leerdoel) and its own
normering. The vragen of versie A have Question.version null (or "A"); the vragen of
versie B have Question.version "B". Test.versions lists the versies (null or ["A"] = a
toets without versies). Test.grading_method/grade_config is versie A's normering; other
versies keep theirs in Test.version_grading {"B": {"grading_method", "grade_config"}}.

A nakijkronde (Session) covers the whole map. Session.versions lists the versies ticked at
the start (null = all). A student's versie per nakijkronde is stored in
SessionStudentVersion; no row means A. Scores sit on the vragen of the student's versie.

Vragen of different versies are matched by their number (position) when a student
switches versie with "punten overnemen", in per-vraag grading and in merged reports.
"""
import copy
import string
from typing import Dict, List, Optional

from sqlalchemy.orm import Session as DBSession

from .models import Question, Score, SessionStudentVersion, StudentGrade, Test

BASE = "A"
LETTERS = list(string.ascii_uppercase)
QUESTION_FIELDS = ["order", "description", "answer", "max_score", "routes", "domain", "pyramid_level",
                   "learning_goal", "learning_goal_threshold", "title", "criteria", "criteria_thresholds"]


def test_versions(test) -> list:
    vs = [v for v in (getattr(test, "versions", None) or []) if v in LETTERS]
    if BASE not in vs:
        vs = [BASE] + vs
    return sorted(set(vs), key=LETTERS.index)


def has_versions(test) -> bool:
    return len(test_versions(test)) > 1


def qversion(q) -> str:
    """The versie a vraag (ORM object or dict) belongs to."""
    v = q.get("version") if isinstance(q, dict) else getattr(q, "version", None)
    return v or BASE


def questions_of(test, version=BASE) -> List[Question]:
    """The vragen of one versie, in order."""
    version = version or BASE
    qs = [q for q in test.questions if qversion(q) == version]
    return sorted(qs, key=lambda q: (q.order or 0, q.id or 0))


def question_dicts_of(questions: list, version=BASE) -> list:
    version = version or BASE
    return [q for q in questions if qversion(q) == version]


def grading_of(test, version=BASE):
    """(grading_method, grade_config) of a versie. Versies without their own normering use A's."""
    if version and version != BASE:
        own = (getattr(test, "version_grading", None) or {}).get(version)
        if own:
            return own.get("grading_method"), own.get("grade_config")
    return test.grading_method, test.grade_config


def session_version_list(session) -> list:
    """The versies ticked for a nakijkronde (all versies of the toets when not set)."""
    all_vs = test_versions(session.test)
    chosen = [v for v in (getattr(session, "versions", None) or []) if v in all_vs]
    return sorted(set(chosen or all_vs), key=LETTERS.index)


def session_versions(db: DBSession, session_id: int) -> Dict[int, str]:
    """{student_id: version} for students on another version than A in this session."""
    rows = db.query(SessionStudentVersion).filter(SessionStudentVersion.session_id == session_id).all()
    return {r.student_id: r.version for r in rows if r.version and r.version != BASE}


def chosen_students(db: DBSession, session_id: int) -> set:
    """Students for whom a versie was chosen in this session (also A). A student with
    points counts as chosen too (results from before versions had to be chosen)."""
    rows = db.query(SessionStudentVersion).filter(SessionStudentVersion.session_id == session_id).all()
    scored = db.query(Score.student_id).filter(Score.session_id == session_id).distinct().all()
    return {r.student_id for r in rows} | {sid for (sid,) in scored}


class VersionLookup:
    """Looks up a student's version per session, cached (for reports over many sessions)."""

    def __init__(self, db: DBSession):
        self.db = db
        self.cache: Dict[int, Dict[int, str]] = {}

    def of(self, session_id, student_id) -> str:
        if session_id not in self.cache:
            self.cache[session_id] = session_versions(self.db, session_id)
        return self.cache[session_id].get(student_id, BASE)

    def questions(self, session, student_id) -> List[Question]:
        return questions_of(session.test, self.of(session.id, student_id))


def _set_row(db: DBSession, session_id: int, student_id: int, version: str):
    """Store the versie. A is stored as a row too, so 'versie gekozen' is known."""
    row = db.query(SessionStudentVersion).filter(
        SessionStudentVersion.session_id == session_id, SessionStudentVersion.student_id == student_id).first()
    if row:
        row.version = version or BASE
    else:
        db.add(SessionStudentVersion(session_id=session_id, student_id=student_id, version=version or BASE))


def set_student_version(db: DBSession, session_id: int, student_id: int, version: str, test,
                        points: str = "move") -> dict:
    """Put a student on `version` in this session. Does not commit.

    points="move": points move to the vraag with the same number in the new versie, capped at
    its max.; points of vragen the new versie does not have are removed.
    points="wipe": the student's points in this session are removed.
    Returns {"capped": [...], "dropped": n, "moved": n, "wiped": n}."""
    version = version or BASE
    old = session_versions(db, session_id).get(student_id, BASE)
    _set_row(db, session_id, student_id, version)
    out = {"capped": [], "dropped": 0, "moved": 0, "wiped": 0}
    if old == version:
        return out
    new_qs = questions_of(test, version)
    new_ids = {q.id for q in new_qs}
    old_pos = {q.id: i for i, q in enumerate(questions_of(test, old))}
    scores = db.query(Score).filter(Score.session_id == session_id, Score.student_id == student_id).all()
    if points == "wipe":
        for sc in scores:
            if sc.question_id not in new_ids:
                db.delete(sc)
                out["wiped"] += 1
        return out
    taken = {sc.question_id: sc for sc in scores if sc.question_id in new_ids}
    for sc in scores:
        if sc.question_id in new_ids:
            continue
        i = old_pos.get(sc.question_id)
        if i is None or i >= len(new_qs):
            db.delete(sc)
            out["dropped"] += 1
            continue
        target = new_qs[i]
        if target.id in taken:
            db.delete(taken.pop(target.id))
        sc.question_id = target.id
        out["moved"] += 1
        tcrit = target.criteria if isinstance(target.criteria, list) else []
        if not tcrit or (isinstance(sc.checks, list) and len(sc.checks) != len(tcrit)):
            sc.checks = None
        if sc.points is not None and sc.points > target.max_score:
            out["capped"].append({"question_id": target.id, "old": sc.points, "new": target.max_score})
            sc.points = target.max_score
    return out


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


def copy_question(q, test_id: int, version: str, share_key=None) -> Question:
    data = {f: copy.deepcopy(getattr(q, f)) for f in QUESTION_FIELDS}
    return Question(test_id=test_id, version=None if version == BASE else version, share_key=share_key, **data)


def clean_version_grading(value, versions=None) -> Optional[dict]:
    if not isinstance(value, dict):
        return None
    out = {}
    for v, data in value.items():
        if v not in LETTERS or v == BASE or not isinstance(data, dict):
            continue
        if versions is not None and v not in versions:
            continue
        out[v] = {"grading_method": data.get("grading_method"), "grade_config": data.get("grade_config")}
    return out or None


# ── Conversion of toetsen made before versies were separate (PR #53 format) ─────

def convert_legacy(db: DBSession) -> int:
    """Turn per-versie overrides (Question.versions) into vragen of their own and move the
    points of students on that versie to them. Returns the number of toetsen converted."""
    converted = 0
    for test in db.query(Test).all():
        legacy = [q for q in test.questions if q.versions]
        vs = test_versions(test)
        if len(vs) > 1 and not any(q.version for q in test.questions):
            base_qs = questions_of(test, BASE)
            for v in vs[1:]:
                id_map = {}
                for q in base_qs:
                    data = (q.versions or {}).get(v) or {}
                    nq = copy_question(q, test.id, v, share_key=f"{q.share_key}-{v}" if q.share_key else None)
                    for f in ("description", "answer", "max_score", "learning_goal", "learning_goal_threshold"):
                        if f in data:
                            setattr(nq, f, data[f])
                    if nq.max_score is None:
                        nq.max_score = q.max_score
                    if nq.description is None:
                        nq.description = q.description
                    db.add(nq)
                    db.flush()
                    id_map[q.id] = nq.id
                for session_id, student_id in students_on_version(db, test, v):
                    for sc in db.query(Score).filter(Score.session_id == session_id, Score.student_id == student_id,
                                                     Score.question_id.in_(list(id_map))).all():
                        sc.question_id = id_map[sc.question_id]
                grading = dict(test.version_grading or {})
                grading.setdefault(v, {"grading_method": test.grading_method,
                                       "grade_config": copy.deepcopy(test.grade_config)})
                test.version_grading = grading
            converted += 1
        for q in legacy:
            q.versions = None
    db.commit()
    return converted
