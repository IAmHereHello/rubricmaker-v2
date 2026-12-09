"""Deleted classes leave no empty toetsafnames behind. Run from the repo root: python -m pytest backend/tests"""
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend import models
from backend.database import Base
from backend.orphan_sessions import remove_empty_orphans
from backend.routers.students import delete_class, delete_student


def setup():
    db = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(db.get_bind())
    t = models.Test(name="H1", grading_method="points", grade_config={})
    db.add(t); db.flush()
    q = models.Question(test_id=t.id, description="1", max_score=3, routes=["geel"], order=0, pyramid_level="reproductie")
    db.add(q); db.flush()
    return db, t, q


def session(db, t, cls):
    s = models.Session(test_id=t.id, class_name=cls, student_order=[], dismissed_inhalers=[])
    db.add(s); db.flush()
    return s


def test_delete_class_removes_its_sessions():
    db, t, q = setup()
    a = models.Student(name="Anna", class_name="2B", route="geel")
    db.add(a); db.flush()
    s = session(db, t, "2B")
    other = session(db, t, "3C")
    db.add(models.Student(name="Cas", class_name="3C", route="geel"))
    db.add(models.Score(session_id=s.id, student_id=a.id, question_id=q.id, points=2))
    db.commit()
    delete_class("2B", db)
    ids = [x.id for x in db.query(models.Session)]
    assert ids == [other.id]
    assert db.query(models.Score).count() == 0


def test_session_with_results_of_moved_student_is_kept():
    db, t, q = setup()
    a = models.Student(name="Anna", class_name="2B", route="geel")
    b = models.Student(name="Bram", class_name="2B", route="geel")
    db.add_all([a, b]); db.flush()
    s = session(db, t, "2B")
    db.add(models.Score(session_id=s.id, student_id=b.id, question_id=q.id, points=2))
    b.class_name = "2C"  # Bram moved to another class
    db.commit()
    delete_class("2B", db)
    assert db.query(models.Session).count() == 1


def test_last_student_deleted_removes_empty_session():
    db, t, q = setup()
    a = models.Student(name="Anna", class_name="2B", route="geel")
    db.add(a); db.flush()
    session(db, t, "2B")
    db.commit()
    delete_student(a.id, db)
    assert db.query(models.Session).count() == 0


def test_existing_orphans_cleaned_but_empty_session_of_living_class_kept():
    db, t, q = setup()
    db.add(models.Student(name="Cas", class_name="3C", route="geel"))
    session(db, t, "3C")          # just started, no scores yet
    session(db, t, "1A")          # class deleted earlier
    db.add(models.ClassLevel(class_name="4D", leerjaar=4, niveaus="h"))
    session(db, t, "4D")          # class exists without students
    db.commit()
    assert remove_empty_orphans(db) == 1
    assert sorted(s.class_name for s in db.query(models.Session)) == ["3C", "4D"]
