"""Run from the repo root: python -m pytest backend/tests"""
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend import models, regrade
from backend.database import Base


def make_db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def setup(db, method, cfg):
    t = models.Test(name="H1", grading_method=method, grade_config=cfg)
    db.add(t); db.flush()
    q1 = models.Question(test_id=t.id, description="a", max_score=5, routes=["oranje", "geel", "blauw"], order=0, pyramid_level="reproductie", domain="Algebra")
    q2 = models.Question(test_id=t.id, description="b", max_score=5, routes=["oranje", "geel", "blauw"], order=1, pyramid_level="reproductie", domain="Algebra")
    db.add_all([q1, q2]); db.flush()
    s = models.Session(test_id=t.id, class_name="2B")
    db.add(s); db.flush()
    studs = []
    for name, pts, grade, manual in [("Anna", (3, 3), "6.4", False), ("Bram", (5, 5), "10.0", False), ("Cas", (2, 2), "5.0", True)]:
        st = models.Student(name=name, class_name="2B", route="geel")
        db.add(st); db.flush()
        db.add_all([models.Score(session_id=s.id, student_id=st.id, question_id=q.id, points=p) for q, p in zip((q1, q2), pts)])
        db.add(models.StudentGrade(session_id=s.id, student_id=st.id, grade=grade, is_manual=manual, review_done=True, stars=0))
        studs.append(st)
    db.commit()
    return t


def test_preview_lists_only_changed_results():
    db = make_db()
    t = setup(db, "cijfer", {"cijfer": {"multiplier": 9, "offset": 1}})
    changes, unchanged = regrade.grade_changes(db, t, "cijfer", {"cijfer": {"multiplier": 10, "offset": 0}})
    by_name = {c["name"]: c for c in changes}
    assert by_name["Anna"]["old"] == "6.4" and by_name["Anna"]["new"] == "6.0"
    assert by_name["Cas"]["manual"] is True and by_name["Cas"]["new"] == "4.0"
    assert "Bram" not in by_name and unchanged == 1   # 10.0 stays 10.0


def test_apply_keeps_manual_unless_asked():
    db = make_db()
    t = setup(db, "cijfer", {"cijfer": {"multiplier": 9, "offset": 1}})
    t.grade_config = {"cijfer": {"multiplier": 10, "offset": 0}}
    db.commit()
    assert regrade.apply_changes(db, t, include_manual=False) == 1
    grades = {g.student.name: g for g in db.query(models.StudentGrade).all()}
    assert grades["Anna"].grade == "6.0" and grades["Cas"].grade == "5.0" and grades["Cas"].is_manual
    assert regrade.apply_changes(db, t, include_manual=True) == 1
    assert grades["Cas"].grade == "4.0" and not grades["Cas"].is_manual


def test_switch_to_beheerst_expert():
    db = make_db()
    t = setup(db, "cijfer", {"cijfer": {"multiplier": 9, "offset": 1}})
    cfg = {r: {"beheerst": 55, "expert": 90} for r in ("oranje", "geel", "blauw")}
    changes, _ = regrade.grade_changes(db, t, "points", cfg)
    assert {c["name"]: c["new"] for c in changes} == {"Anna": "beheerst", "Bram": "expert", "Cas": "in_ontwikkeling"}


def test_no_normering_no_changes():
    db = make_db()
    t = setup(db, "cijfer", {"cijfer": {"multiplier": 9, "offset": 1}})
    assert regrade.grade_changes(db, t, None, None) == ([], 0)
