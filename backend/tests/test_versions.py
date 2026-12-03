"""Toetsversies. Run from the repo root: python -m pytest backend/tests"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend import models, sharing, klas_transfer
from backend.database import Base, get_db
from backend.main import app


@pytest.fixture
def client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Local = sessionmaker(bind=engine)

    def override():
        db = Local()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    c = TestClient(app)
    c.db = Local
    yield c
    app.dependency_overrides.clear()


def make_test(c, method="cijfer", cfg=None):
    t = c.post("/tests", json={"name": "H3"}).json()
    c.put(f"/tests/{t['id']}", json={"grading_method": method, "grade_config": cfg or {"cijfer": {"multiplier": 9, "offset": 1}}})
    for i, mx in enumerate((4, 6)):
        c.post("/questions", json={"test_id": t["id"], "order": i, "description": f"Opgave {i + 1}", "answer": f"antw {i + 1}",
                                   "max_score": mx, "pyramid_level": "reproductie", "domain": "Algebra"})
    return t["id"]


def test_add_version_copies_and_edits_stay_per_version(client):
    tid = make_test(client)
    t = client.post(f"/tests/{tid}/versions", json={"copy_from": "A"}).json()
    assert t["versions"] == ["A", "B"]
    q1 = t["questions"][0]
    assert q1["versions"]["B"]["answer"] == "antw 1" and q1["versions"]["B"]["max_score"] == 4

    client.put(f"/questions/{q1['id']}", json={"version": "B", "answer": "antw B", "max_score": 3, "domain": "Meetkunde"})
    t = client.get(f"/tests/{tid}").json()
    q1 = t["questions"][0]
    assert q1["answer"] == "antw 1" and q1["max_score"] == 4           # A unchanged
    assert q1["versions"]["B"] == {**q1["versions"]["B"], "answer": "antw B", "max_score": 3}
    assert q1["domain"] == "Meetkunde"                                   # shared field

    # a new opgave exists in every versie
    client.post("/questions", json={"test_id": tid, "order": 2, "description": "Opgave 3", "max_score": 2,
                                    "pyramid_level": "reflectie", "domain": "Algebra"})
    t = client.get(f"/tests/{tid}").json()
    assert t["questions"][2]["versions"]["B"]["max_score"] == 2


def test_switch_version_caps_points_and_regrades(client):
    tid = make_test(client)
    t = client.post(f"/tests/{tid}/versions", json={}).json()
    q1, q2 = t["questions"]
    client.put(f"/questions/{q1['id']}", json={"version": "B", "max_score": 2})
    st = client.post("/students", json={"name": "Anna", "class_name": "2B", "route": "geel"}).json()
    s = client.post("/sessions", json={"test_id": tid, "class_name": "2B"}).json()
    for q, p in ((q1, 4), (q2, 6)):
        client.put("/scores", json={"session_id": s["id"], "student_id": st["id"], "question_id": q["id"], "points": p})
    client.put(f"/grades/session/{s['id']}/student/{st['id']}", json={"grade": "10.0", "review_done": True})

    res = client.put(f"/sessions/{s['id']}/student/{st['id']}/version", json={"version": "B"}).json()
    assert res["student_versions"] == {str(st["id"]): "B"}
    assert res["capped"] == [{"question_id": q1["id"], "old": 4, "new": 2}]
    assert res["grade_change"]["new"] == "10.0"   # 8 of 8 on versie B
    db = client.db()
    g = db.query(models.StudentGrade).first()
    assert g.needs_check
    assert client.get(f"/sessions/{s['id']}").json()["student_versions"] == {str(st["id"]): "B"}

    # deleting versie B removes Anna's points and result
    usage = client.get(f"/tests/{tid}/versions/B/usage").json()
    assert usage["count"] == 1 and usage["students"] == ["Anna"]
    out = client.delete(f"/tests/{tid}/versions/B").json()
    assert out["removed_students"] == 1 and out["test"]["versions"] == ["A"]
    db = client.db()
    assert db.query(models.Score).count() == 0 and db.query(models.StudentGrade).count() == 0
    assert client.delete(f"/tests/{tid}/versions/A").status_code == 400


def test_compute_grade_uses_version():
    qs = [{"key": 1, "max_score": 4, "routes": ["geel"], "versions": {"B": {"max_score": 8}}}]
    scores = {1: {"points": 4, "excluded": False}}
    cfg = {"cijfer": {"multiplier": 9, "offset": 1}}
    assert sharing.compute_grade("geel", qs, scores, "cijfer", cfg) == "10.0"
    assert sharing.compute_grade("geel", qs, scores, "cijfer", cfg, version="B") == "5.5"


def test_rubric_file_round_trip_and_update_diff(client):
    tid = make_test(client)
    client.post(f"/tests/{tid}/versions", json={})
    db = client.db()
    test = db.get(models.Test, tid)
    data = sharing.rubric_file(db, test)
    rubric = sharing.read_rubric_file(data)
    assert rubric["versions"] == ["A", "B"]
    assert rubric["questions"][0]["versions"]["B"]["max_score"] == 4

    # change versie B's answer in the file: shows up as "versie B: antwoord"
    rubric["questions"][0]["versions"]["B"]["answer"] = "nieuw"
    items = sharing.diff_rubric(db, test, rubric)
    labels = [c["label"] for it in items for c in it.get("changes", [])]
    assert "versie B: antwoord" in labels

    # a colleague importing it gets the versies too
    other = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(other.get_bind())
    new = sharing.import_new(other, sharing.read_rubric_file(data))
    assert new.versions == ["A", "B"] and new.questions[0].versions["B"]["answer"] == "antw 1"


def test_old_rubric_file_without_versions_still_reads():
    rubric = sharing.validate_rubric({"share_id": "x", "name": "Oud", "questions": [
        {"share_key": "k1", "max_score": 3, "routes": ["geel"]}]})
    assert rubric["versions"] == ["A"] and rubric["questions"][0]["versions"] == {}
    # signature of a toets without versies is unchanged (no copy made of existing klas data)
    sig = klas_transfer._signature(rubric)
    assert '"versions"' not in sig
