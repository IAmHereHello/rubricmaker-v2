"""Toetsafnames of a class that no longer exists.

Deleting a class removes its students and, with them, every result. The class's toetsafnames
(sessions) stayed behind as empty rows, so Rapporten and Nakijken still listed the class.
`remove_empty_orphans` deletes those rows, but only when nothing is left in them: a session
that still holds results (for example of a leerling who moved to another class) is kept.
"""
from sqlalchemy.orm import Session as DBSession

from .models import (
    ClassLevel, OpdrachtEntry, OpdrachtScore, Score, Session as SessionModel,
    SessionStudentComment, StudentGrade, Student,
)

# Tables whose rows count as results of a leerling in a session.
_RESULT_TABLES = (Score, StudentGrade, OpdrachtEntry, OpdrachtScore, SessionStudentComment)


def _existing_classes(db: DBSession):
    names = {c for (c,) in db.query(Student.class_name).distinct()}
    names |= {c for (c,) in db.query(ClassLevel.class_name).distinct()}
    return names


def _has_results(db: DBSession, session_id):
    return any(
        db.query(t.id).filter(t.session_id == session_id).first() is not None
        for t in _RESULT_TABLES
    )


def remove_empty_orphans(db: DBSession, class_name=None):
    """Delete empty sessions whose class no longer exists. Commits; returns how many."""
    existing = _existing_classes(db)
    q = db.query(SessionModel)
    if class_name is not None:
        q = q.filter(SessionModel.class_name == class_name)
    removed = 0
    for se in q.all():
        if se.class_name in existing or _has_results(db, se.id):
            continue
        db.delete(se)  # cascades to routes, versions, opdracht state and groups
        removed += 1
    if removed:
        db.commit()
    return removed
