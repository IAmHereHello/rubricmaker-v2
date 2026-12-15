"""Recalculate stored toets results after the normering changed.

The teacher saves a new normering on a toets; the app first asks which stored results
would change (preview) and, after "Ja, omzetten", stores the new ones (apply).
Grote opdrachten are not handled here: they recalculate on every rubric save."""
from sqlalchemy.orm import Session as DBSession

from .models import Score, Session as SessionModel, Student, StudentGrade, Test
from .route_history import effective_routes
from .sharing import _local_questions, compute_grade
from .versions import BASE, grading_of, session_versions


def grade_changes(db: DBSession, test: Test, method, grade_config, version=None):
    """Stored results of students on `version` (None = A) of `test` whose grade differs
    under (method, grade_config). Every versie has a normering of its own.

    Returns (changes, unchanged): changes is a list of dicts sorted by klas, date and
    name; unchanged counts results that stay the same or can't be calculated."""
    if not method or not grade_config or method == "opdracht":
        return [], 0
    version = version or BASE
    questions = _local_questions(db, test.id)
    changes, unchanged = [], 0
    sessions = db.query(SessionModel).filter(SessionModel.test_id == test.id).all()
    for session in sessions:
        grades = db.query(StudentGrade).filter(StudentGrade.session_id == session.id).all()
        if not grades:
            continue
        students = {s.id: s for s in db.query(Student).filter(Student.id.in_([g.student_id for g in grades])).all()}
        routes = effective_routes(db, session.id, students.values())
        versions = session_versions(db, session.id)
        scores = {}
        for sc in db.query(Score).filter(Score.session_id == session.id).all():
            scores.setdefault(sc.student_id, {})[sc.question_id] = {"points": sc.points, "excluded": sc.excluded, "checks": sc.checks}
        for g in grades:
            if versions.get(g.student_id, BASE) != version:
                continue
            student = students.get(g.student_id)
            route = routes.get(g.student_id)
            new = compute_grade(route, questions, scores.get(g.student_id, {}), method, grade_config, g.stars or 0,
                                version) \
                if student and route else None
            if new is None or new == g.grade:
                unchanged += 1
                continue
            changes.append({
                "session_id": session.id, "student_id": g.student_id, "name": student.name,
                "class_name": session.class_name,
                "date": session.created_at.isoformat() if session.created_at else None,
                "old": g.grade, "new": new, "manual": bool(g.is_manual),
                "_grade": g,
            })
    changes.sort(key=lambda c: (c["class_name"] or "", c["date"] or "", c["name"].lower()))
    return changes, unchanged


def public(changes):
    return [{k: v for k, v in c.items() if not k.startswith("_")} for c in changes]


def apply_changes(db: DBSession, test: Test, include_manual: bool, version=None):
    """Store the grades of students on `version` under that versie's current normering.
    Returns the number changed. Hand-set grades only change with include_manual; they then
    count as automatic again."""
    method, config = grading_of(test, version or BASE)
    changes, _ = grade_changes(db, test, method, config, version)
    n = 0
    for c in changes:
        if c["manual"] and not include_manual:
            continue
        g = c["_grade"]
        g.grade = c["new"]
        g.is_manual = False
        n += 1
    db.commit()
    return n
