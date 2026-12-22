"""Beoordelingen invoeren: saving the matrix. Run from the repo root: python -m pytest backend/tests"""
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend import models
from backend.database import Base
from backend.routers.sessions import save_matrix, set_student_comment
from backend.schemas import MatrixSave, MatrixRow, StudentCommentUpdate


def setup(versions=None):
    db = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(db.get_bind())
    t = models.Test(name="H1", grading_method="points",
                    grade_config={r: {"beheerst": 50, "expert": 80} for r in ("oranje", "geel", "blauw")},
                    versions=versions)
    db.add(t); db.flush()
    q1 = models.Question(test_id=t.id, description="1a los op", max_score=3, routes=["geel", "blauw"], order=0, pyramid_level="reproductie")
    q2 = models.Question(test_id=t.id, description="2", max_score=2, routes=["blauw"], order=1, pyramid_level="verbinding")
    db.add_all([q1, q2]); db.flush()
    qb = None
    if versions:
        qb = models.Question(test_id=t.id, description="1a B", max_score=5, routes=["geel", "blauw"], order=0,
                             pyramid_level="reproductie", version="B")
        db.add(qb); db.flush()
    a = models.Student(name="Anna", class_name="2B", route="geel")
    b = models.Student(name="Bram", class_name="2B", route="blauw")
    db.add_all([a, b]); db.flush()
    s = models.Session(test_id=t.id, class_name="2B", student_order=[], dismissed_inhalers=[], grading_mode="matrix")
    db.add(s); db.commit()
    return db, s, (q1, q2, qb), a, b


def scores_of(db, s, st):
    return {sc.question_id: (sc.points, sc.excluded) for sc in db.query(models.Score).filter_by(session_id=s.id, student_id=st.id)}


def test_saves_points_nvt_and_comment():
    db, s, (q1, q2, _), a, b = setup()
    res = save_matrix(s.id, MatrixSave(rows=[
        MatrixRow(student_id=a.id, scores={str(q1.id): 2}, comment="Goed gedaan"),
        MatrixRow(student_id=b.id, scores={str(q1.id): 3, str(q2.id): None}),
    ]), db)
    assert res["student_order"] == [a.id, b.id]
    assert res["stack_closed"] is True
    assert scores_of(db, s, a) == {q1.id: (2, False), q2.id: (None, True)}   # q2 n.v.t. for geel
    assert scores_of(db, s, b) == {q1.id: (3, False)}                         # empty = not filled in
    assert res["student_comments"] == {a.id: "Goed gedaan"}


def test_rejects_too_high_and_duplicates():
    db, s, (q1, _, _), a, _ = setup()
    with pytest.raises(HTTPException):
        save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, scores={str(q1.id): 4})]), db)
    with pytest.raises(HTTPException):
        save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id), MatrixRow(student_id=a.id)]), db)


def test_clearing_cell_and_row():
    db, s, (q1, q2, _), a, b = setup()
    save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, scores={str(q1.id): 2}),
                                       MatrixRow(student_id=b.id, scores={str(q1.id): 1, str(q2.id): 2})]), db)
    db.add(models.StudentGrade(session_id=s.id, student_id=b.id, grade="beheerst", review_done=True)); db.commit()
    res = save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=b.id, scores={str(q1.id): 1, str(q2.id): None})],
                                       remove=[a.id]), db)
    assert res["student_order"] == [b.id]
    assert scores_of(db, s, a) == {}
    assert scores_of(db, s, b) == {q1.id: (1, False)}
    g = db.query(models.StudentGrade).filter_by(session_id=s.id, student_id=b.id).one()
    assert g.grade == "in_ontwikkeling" and g.review_done is False   # 1/3 recalculated


def test_route_change_makes_question_applicable():
    db, s, (q1, q2, _), a, _ = setup()
    save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, route="blauw", scores={str(q1.id): 1, str(q2.id): 2})]), db)
    db.refresh(a)
    assert a.route == "blauw"
    assert scores_of(db, s, a) == {q1.id: (1, False), q2.id: (2, False)}


def test_version_change_keeps_given_points():
    db, s, (q1, q2, qb), a, _ = setup(versions=["A", "B"])
    s.versions = ["A"]; db.commit()
    save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, version="A", scores={str(q1.id): 3})]), db)
    res = save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, version="B", scores={str(qb.id): 5})]), db)
    assert res["student_versions"] == {a.id: "B"}
    assert res["versions"] == ["A", "B"]          # versie B added to the round
    assert scores_of(db, s, a) == {qb.id: (5, False)}


def test_comment_endpoint():
    db, s, _, a, _ = setup()
    assert set_student_comment(s.id, a.id, StudentCommentUpdate(comment=" Let op "), db) == {"student_comments": {a.id: "Let op"}}
    assert set_student_comment(s.id, a.id, StudentCommentUpdate(comment=""), db) == {"student_comments": {}}


def test_autosave_keeps_stack_open_and_red_cells():
    db, s, (q1, q2, _), a, b = setup()
    save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=b.id, scores={str(q1.id): 3, str(q2.id): 2})]), db)
    s.stack_closed = False
    db.commit()
    # Autosave: q2 has a red cell on screen, its stored 2 stays; stack not closed
    res = save_matrix(s.id, MatrixSave(close=False, rows=[
        MatrixRow(student_id=b.id, scores={str(q1.id): 1}, keep=[q2.id]),
    ]), db)
    assert res["stack_closed"] is False
    assert scores_of(db, s, b) == {q1.id: (1, False), q2.id: (2, False)}
    # Klaar closes the stack
    res = save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=b.id, scores={str(q1.id): 1, str(q2.id): 2})]), db)
    assert res["stack_closed"] is True
