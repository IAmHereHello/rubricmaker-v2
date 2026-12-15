"""Voorwaarden per vraag. Run from the repo root: python -m pytest backend/tests"""
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend import models
from backend import criteria as C
from backend.database import Base
from backend.routers.questions import update_question, create_question
from backend.routers.scores import upsert_score
from backend.routers.sessions import save_matrix
from backend.schemas import MatrixSave, MatrixRow, QuestionUpdate, QuestionCreate, ScoreUpsert
from backend.sharing import compute_grade, _local_questions

CRIT = [{"name": "Berekening", "required": False}, {"name": "Antwoord juist", "required": True},
        {"name": "Eenheid", "required": False}, {"name": "Tekening", "required": False}]


def setup():
    db = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(db.get_bind())
    t = models.Test(name="Meetkunde", grading_method="goals",
                    grade_config={r: {"beheerst": 1, "expert": 2} for r in ("oranje", "geel", "blauw")})
    db.add(t); db.flush()
    q = create_question(QuestionCreate(test_id=t.id, description="2", max_score=1, routes=["oranje", "geel"],
                                       pyramid_level="reproductie", learning_goal="Opp cirkel",
                                       criteria=CRIT, criteria_thresholds={"oranje": 1, "geel": 3}), db)
    p = models.Question(test_id=t.id, description="1", max_score=2, routes=["oranje", "geel"], order=1,
                        pyramid_level="reproductie", learning_goal="Symmetrie", learning_goal_threshold=2)
    db.add(p)
    a = models.Student(name="Anna", class_name="2B", route="oranje")
    b = models.Student(name="Bram", class_name="2B", route="geel")
    db.add_all([a, b]); db.flush()
    s = models.Session(test_id=t.id, class_name="2B", student_order=[], dismissed_inhalers=[], grading_mode="matrix")
    db.add(s); db.commit()
    return db, t, s, q, p, a, b


def test_create_sorts_required_first_and_sets_max():
    db, t, s, q, p, a, b = setup()
    assert [c["name"] for c in q.criteria] == ["Antwoord juist", "Berekening", "Eenheid", "Tekening"]
    assert q.max_score == 4
    assert q.criteria_thresholds == {"oranje": 1, "geel": 3}


def test_passed_rules():
    q = {"criteria": [{"name": "A", "required": True}, {"name": "B", "required": False}, {"name": "C", "required": False}],
         "criteria_thresholds": {"oranje": 1, "geel": 2}, "learning_goal": "x"}
    assert C.passed(q, {"points": 2, "checks": [True, True, False]}, "oranje")
    assert not C.passed(q, {"points": 2, "checks": [True, True, False]}, "geel")
    assert not C.passed(q, {"points": 2, "checks": [False, True, True]}, "oranje")
    assert C.passed(q, {"points": 3, "checks": None}, "geel")          # pasted count
    assert not C.passed(q, {"points": 2, "checks": {"required_ok": False}}, "oranje")  # pasted "2f"
    assert not C.passed(q, {"points": 3, "checks": [True, True, True], "excluded": True}, "geel")


def test_score_with_checks_sets_points_and_grade():
    db, t, s, q, p, a, b = setup()
    sc = upsert_score(ScoreUpsert(session_id=s.id, student_id=a.id, question_id=q.id,
                                  checks=[True, False, True, False]), db)
    assert sc.points == 2 and sc.checks == [True, False, True, False]
    scores = {q.id: {"points": 2, "excluded": False, "checks": sc.checks},
              p.id: {"points": 2, "excluded": False}}
    assert compute_grade("oranje", _local_questions(db, t.id), scores, "goals", t.grade_config) == "expert"
    assert compute_grade("geel", _local_questions(db, t.id), scores, "goals", t.grade_config) == "beheerst"


def test_points_only_save_keeps_checks_when_unchanged():
    db, t, s, q, p, a, b = setup()
    upsert_score(ScoreUpsert(session_id=s.id, student_id=a.id, question_id=q.id, checks=[True, True, True, True]), db)
    sc = upsert_score(ScoreUpsert(session_id=s.id, student_id=a.id, question_id=q.id, points=4, comment="top"), db)
    assert sc.checks == [True, True, True, True]
    sc = upsert_score(ScoreUpsert(session_id=s.id, student_id=a.id, question_id=q.id, points=3), db)
    assert sc.checks is None and sc.points == 3


def test_switch_to_criteria_blocked_with_points():
    db, t, s, q, p, a, b = setup()
    db.add(models.Score(session_id=s.id, student_id=a.id, question_id=p.id, points=1)); db.commit()
    with pytest.raises(HTTPException):
        update_question(p.id, QuestionUpdate(criteria=[{"name": "x", "required": True}]), db)


def test_new_criterion_is_unknown_and_marks_check():
    db, t, s, q, p, a, b = setup()
    upsert_score(ScoreUpsert(session_id=s.id, student_id=a.id, question_id=q.id, checks=[True, True, False, True]), db)
    db.add(models.StudentGrade(session_id=s.id, student_id=a.id, grade="beheerst")); db.commit()
    new = [c for c in q.criteria if c["name"] != "Tekening"] + [{"name": "Potlood", "required": False}]
    update_question(q.id, QuestionUpdate(criteria=new), db)
    sc = db.query(models.Score).filter_by(question_id=q.id).one()
    assert sc.checks == [True, True, False, None]
    assert sc.points == 2
    assert db.query(models.StudentGrade).one().needs_check


def test_matrix_paste_with_f():
    db, t, s, q, p, a, b = setup()
    save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, scores={str(q.id): 2, str(p.id): 2},
                                                 required_fail=[str(q.id)])]), db)
    sc = db.query(models.Score).filter_by(question_id=q.id, student_id=a.id).one()
    assert sc.points == 2 and sc.checks == {"required_ok": False}
    with pytest.raises(HTTPException):
        save_matrix(s.id, MatrixSave(rows=[MatrixRow(student_id=a.id, scores={str(q.id): 4},
                                                     required_fail=[str(q.id)])]), db)
