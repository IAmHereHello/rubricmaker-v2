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


def qs_of(t, v):
    return [q for q in t["questions"] if q["version"] == v]


def test_add_version_is_a_separate_toets(client):
    tid = make_test(client)
    t = client.post(f"/tests/{tid}/versions", json={"copy_from": "A"}).json()
    assert t["versions"] == ["A", "B"]
    a, b = qs_of(t, "A"), qs_of(t, "B")
    assert len(a) == len(b) == 2 and a[0]["id"] != b[0]["id"]
    assert b[0]["answer"] == "antw 1" and b[0]["max_score"] == 4
    assert t["version_grading"]["B"]["grading_method"] == "cijfer"

    # Changing B (incl. niveaulaag, domein, routes) leaves A alone, and the other way round
    client.put(f"/questions/{b[0]['id']}", json={"answer": "antw B", "max_score": 3, "pyramid_level": "verbinding",
                                                 "domain": "Meetkunde", "routes": ["blauw"]})
    client.put(f"/questions/{a[1]['id']}", json={"pyramid_level": "reflectie"})
    t = client.get(f"/tests/{tid}").json()
    a, b = qs_of(t, "A"), qs_of(t, "B")
    assert a[0]["answer"] == "antw 1" and a[0]["pyramid_level"] == "reproductie" and a[0]["domain"] == "Algebra"
    assert b[0]["pyramid_level"] == "verbinding" and b[0]["routes"] == ["blauw"] and b[0]["max_score"] == 3
    assert b[1]["pyramid_level"] == "reproductie"

    # a vraag of B can't be edited as if it were A's
    assert client.put(f"/questions/{b[0]['id']}", json={"version": "A", "answer": "x"}).status_code == 400

    # a new vraag only exists in its own versie
    client.post("/questions", json={"test_id": tid, "order": 2, "description": "Opgave 3B", "max_score": 2,
                                    "pyramid_level": "reflectie", "domain": "Algebra", "version": "B"})
    t = client.get(f"/tests/{tid}").json()
    assert len(qs_of(t, "A")) == 2 and len(qs_of(t, "B")) == 3

    # own normering per versie
    client.put(f"/tests/{tid}", json={"version": "B", "grade_config": {"cijfer": {"multiplier": 9, "offset": 0}}})
    t = client.get(f"/tests/{tid}").json()
    assert t["grade_config"]["cijfer"]["offset"] == 1
    assert t["version_grading"]["B"]["grade_config"]["cijfer"]["offset"] == 0


def setup_graded(client):
    tid = make_test(client)
    t = client.post(f"/tests/{tid}/versions", json={}).json()
    a, b = qs_of(t, "A"), qs_of(t, "B")
    client.put(f"/questions/{b[0]['id']}", json={"max_score": 2})
    client.delete(f"/questions/{b[1]['id']}")
    st = client.post("/students", json={"name": "Anna", "class_name": "2B", "route": "geel"}).json()
    s = client.post("/sessions", json={"test_id": tid, "class_name": "2B", "versions": ["A", "B"]}).json()
    assert s["versions"] == ["A", "B"]
    for q, p in ((a[0], 4), (a[1], 6)):
        client.put("/scores", json={"session_id": s["id"], "student_id": st["id"], "question_id": q["id"], "points": p})
    client.put(f"/grades/session/{s['id']}/student/{st['id']}", json={"grade": "10.0", "review_done": True})
    return tid, a, b, st, s


def test_switch_version_moves_points_by_number(client):
    tid, a, b, st, s = setup_graded(client)
    res = client.put(f"/sessions/{s['id']}/student/{st['id']}/version", json={"version": "B", "points": "move"}).json()
    assert res["student_versions"] == {str(st["id"]): "B"}
    assert res["capped"] == [{"question_id": b[0]["id"], "old": 4, "new": 2}]
    assert res["dropped"] == 1 and res["moved"] == 1
    assert res["grade_change"]["new"] == "10.0"   # 2 of 2 on versie B
    db = client.db()
    assert [(sc.question_id, sc.points) for sc in db.query(models.Score).all()] == [(b[0]["id"], 2)]
    assert db.query(models.StudentGrade).first().needs_check
    assert client.get(f"/sessions/{s['id']}").json()["version_chosen"] == [st["id"]]

    # deleting versie B removes Anna's points and result
    usage = client.get(f"/tests/{tid}/versions/B/usage").json()
    assert usage["count"] == 1 and usage["students"] == ["Anna"]
    out = client.delete(f"/tests/{tid}/versions/B").json()
    assert out["removed_students"] == 1 and out["test"]["versions"] == ["A"]
    assert len(out["test"]["questions"]) == 2
    db = client.db()
    assert db.query(models.Score).count() == 0 and db.query(models.StudentGrade).count() == 0
    assert client.delete(f"/tests/{tid}/versions/A").status_code == 400


def test_switch_version_wipe(client):
    tid, a, b, st, s = setup_graded(client)
    res = client.put(f"/sessions/{s['id']}/student/{st['id']}/version", json={"version": "B", "points": "wipe"}).json()
    assert res["wiped"] == 2 and res["grade_change"]["removed"]
    db = client.db()
    assert db.query(models.Score).count() == 0 and db.query(models.StudentGrade).count() == 0


def test_regrade_per_version(client):
    tid, a, b, st, s = setup_graded(client)
    client.put(f"/sessions/{s['id']}/student/{st['id']}/version", json={"version": "B"})
    # A's normering change does not touch Anna (versie B)
    prev = client.post(f"/tests/{tid}/regrade-preview", json={"grading_method": "cijfer",
                                                              "grade_config": {"cijfer": {"multiplier": 5, "offset": 1}}}).json()
    assert prev["changes"] == []
    prev = client.post(f"/tests/{tid}/regrade-preview", json={"version": "B", "grading_method": "cijfer",
                                                              "grade_config": {"cijfer": {"multiplier": 5, "offset": 1}}}).json()
    assert [c["new"] for c in prev["changes"]] == ["6.0"]


def test_compute_grade_uses_version_questions():
    qs = [{"key": 1, "max_score": 4, "routes": ["geel"]}, {"key": 2, "max_score": 8, "routes": ["geel"], "version": "B"}]
    scores = {1: {"points": 4, "excluded": False}, 2: {"points": 4, "excluded": False}}
    cfg = {"cijfer": {"multiplier": 9, "offset": 1}}
    assert sharing.compute_grade("geel", qs, scores, "cijfer", cfg) == "10.0"
    assert sharing.compute_grade("geel", qs, scores, "cijfer", cfg, version="B") == "5.5"


def test_rubric_file_round_trip_and_update_diff(client):
    tid = make_test(client)
    client.post(f"/tests/{tid}/versions", json={})
    db = client.db()
    test = db.get(models.Test, tid)
    data = sharing.rubric_file(db, test)
    assert data["version"] == 2
    rubric = sharing.read_rubric_file(data)
    assert rubric["versions"] == ["A", "B"]
    assert [q["version"] for q in rubric["questions"]] == ["A", "A", "B", "B"]

    # change versie B's niveaulaag in the file: shows as "Vraag 1 (versie B)"
    rubric["questions"][2]["pyramid_level"] = "verbinding"
    items = sharing.diff_rubric(db, test, rubric)
    assert [it["label"] for it in items if it["kind"] == "changed"] == ["Vraag 1 (versie B)"]
    sharing.run_update(db, test, rubric, None, commit=True)
    db = client.db()
    t = db.get(models.Test, tid)
    import backend.versions as V
    assert V.questions_of(t, "B")[0].pyramid_level == "verbinding"
    assert V.questions_of(t, "A")[0].pyramid_level == "reproductie"

    # a colleague importing it gets the versies too
    other = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(other.get_bind())
    new = sharing.import_new(other, sharing.read_rubric_file(data))
    assert new.versions == ["A", "B"] and len(new.questions) == 4
    assert new.version_grading["B"]["grading_method"] == "cijfer"


LEGACY_RUBRIC = {"share_id": "x", "name": "Oud", "grading_method": "cijfer",
                 "grade_config": {"cijfer": {"multiplier": 9, "offset": 1}}, "versions": ["A", "B"],
                 "questions": [{"share_key": "k1", "max_score": 3, "routes": ["geel"], "answer": "a",
                                "pyramid_level": "reproductie", "versions": {"B": {"answer": "b", "max_score": 5}}}]}


def test_legacy_rubric_file_is_expanded():
    import copy
    rubric = sharing.validate_rubric(copy.deepcopy(LEGACY_RUBRIC))
    assert [(q["share_key"], q["version"], q["answer"], q["max_score"]) for q in rubric["questions"]] == \
        [("k1", "A", "a", 3), ("k1-B", "B", "b", 5)]
    assert rubric["version_grading"]["B"]["grading_method"] == "cijfer"


def test_legacy_database_is_converted(client):
    db = client.db()
    t = models.Test(name="Oud", grading_method="cijfer", grade_config={"cijfer": {"multiplier": 9, "offset": 1}},
                    versions=["A", "B"])
    db.add(t)
    db.flush()
    q = models.Question(test_id=t.id, order=0, description="1", answer="a", max_score=3, routes=["geel"],
                        pyramid_level="reproductie", share_key="k1", versions={"B": {"answer": "b", "max_score": 5}})
    st = models.Student(name="Bo", class_name="2B", route="geel")
    db.add_all([q, st])
    db.flush()
    s = models.Session(test_id=t.id, class_name="2B", student_order=[st.id])
    db.add(s)
    db.flush()
    db.add(models.SessionStudentVersion(session_id=s.id, student_id=st.id, version="B"))
    db.add(models.Score(session_id=s.id, student_id=st.id, question_id=q.id, points=5))
    db.commit()
    tid = t.id
    import backend.versions as V
    assert V.convert_legacy(db) == 1
    db = client.db()
    t = db.get(models.Test, tid)
    a, b = V.questions_of(t, "A"), V.questions_of(t, "B")
    assert (a[0].answer, a[0].max_score, a[0].versions) == ("a", 3, None)
    assert (b[0].answer, b[0].max_score, b[0].share_key) == ("b", 5, "k1-B")
    assert db.query(models.Score).one().question_id == b[0].id
    assert t.version_grading["B"]["grading_method"] == "cijfer"
    assert V.convert_legacy(db) == 0   # runs once


def test_old_rubric_file_without_versions_still_reads():
    rubric = sharing.validate_rubric({"share_id": "x", "name": "Oud", "questions": [
        {"share_key": "k1", "max_score": 3, "routes": ["geel"]}]})
    assert rubric["versions"] == ["A"] and rubric["questions"][0]["version"] == "A"
    # signature of a toets without versies is unchanged (no copy made of existing klas data)
    sig = klas_transfer._signature(rubric)
    assert '"versions"' not in sig
