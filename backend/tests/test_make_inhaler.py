"""Run from the repo root: python -m pytest backend/tests"""
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend import models
from backend.database import Base
from backend.routers.sessions import make_inhaler


def setup():
    db = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(db.get_bind())
    t = models.Test(name="H1"); db.add(t); db.flush()
    q = models.Question(test_id=t.id, description="a", max_score=5, routes=["geel"], order=0, pyramid_level="reproductie")
    db.add(q); db.flush()
    a = models.Student(name="Anna", class_name="2B", route="geel")
    b = models.Student(name="Bram", class_name="2B", route="geel")
    db.add_all([a, b]); db.flush()
    s = models.Session(test_id=t.id, class_name="2B", student_order=[a.id, b.id], dismissed_inhalers=[a.id])
    db.add(s); db.flush()
    db.add(models.Score(session_id=s.id, student_id=a.id, question_id=q.id, points=None, excluded=True))
    db.add(models.Score(session_id=s.id, student_id=b.id, question_id=q.id, points=3))
    db.commit()
    return db, s, a, b


def test_student_without_points_becomes_inhaler():
    db, s, a, b = setup()
    res = make_inhaler(s.id, a.id, db)
    assert res["student_order"] == [b.id]
    assert res["dismissed_inhalers"] == []
    assert db.query(models.Score).filter_by(session_id=s.id, student_id=a.id).count() == 0


def test_student_with_points_is_refused():
    db, s, a, b = setup()
    with pytest.raises(HTTPException) as e:
        make_inhaler(s.id, b.id, db)
    assert e.value.status_code == 409
    db.refresh(s)
    assert b.id in s.student_order
