from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, joinedload
from typing import List

from ..database import get_db
from ..models import Test
from ..schemas import TestCreate, TestUpdate, TestOut
from .. import opdracht_logic
from ..class_levels import clean_labels
from .. import regrade
from .. import versions as V
from ..models import Score, StudentGrade, SessionStudentVersion, Student
from pydantic import BaseModel
from typing import Optional

router = APIRouter(prefix="/tests", tags=["tests"])


def _serialize_test(t: Test) -> dict:
    return {
        "id": t.id,
        "name": t.name,
        "created_at": t.created_at,
        "grading_method": t.grading_method,
        "grade_config": t.grade_config,
        "share_id": t.share_id,
        "levels": t.levels,
        "versions": V.test_versions(t),
        "questions": sorted(
            [
                {
                    "id": q.id,
                    "test_id": q.test_id,
                    "order": q.order,
                    "description": q.description,
                    "answer": q.answer or "",
                    "max_score": q.max_score,
                    "routes": q.routes or [],
                    "domain": q.domain or "",
                    "pyramid_level": q.pyramid_level,
                    "learning_goal": q.learning_goal,
                    "learning_goal_threshold": q.learning_goal_threshold,
                    "versions": q.versions or {},
                }
                for q in t.questions
            ],
            key=lambda x: x["order"],
        ),
    }


@router.get("", response_model=List[TestOut])
def list_tests(db: Session = Depends(get_db)):
    return db.query(Test).order_by(Test.created_at.desc()).all()


@router.post("", response_model=TestOut)
def create_test(test: TestCreate, db: Session = Depends(get_db)):
    obj = Test(**test.model_dump())
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


@router.get("/{id}")
def get_test(id: int, db: Session = Depends(get_db)):
    obj = (
        db.query(Test)
        .options(joinedload(Test.questions))
        .filter(Test.id == id)
        .first()
    )
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    return _serialize_test(obj)


@router.put("/{id}", response_model=TestOut)
def update_test(id: int, test: TestUpdate, db: Session = Depends(get_db)):
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    fields = test.model_fields_set
    if "name" in fields and test.name is not None:
        obj.name = test.name
    if "grading_method" in fields:
        obj.grading_method = test.grading_method
    if "grade_config" in fields:
        obj.grade_config = test.grade_config
    if "levels" in fields:
        obj.levels = clean_labels(test.levels)
    db.commit()
    db.refresh(obj)
    if obj.grading_method == "opdracht" and fields != {"levels"}:
        opdracht_logic.sync_test(db, obj)
        db.refresh(obj)
    return obj


class RegradePreview(BaseModel):
    grading_method: Optional[str] = None
    grade_config: Optional[dict] = None


class RegradeApply(BaseModel):
    include_manual: bool = False


@router.post("/{id}/regrade-preview")
def regrade_preview(id: int, body: RegradePreview, db: Session = Depends(get_db)):
    """Which stored results would change under a new normering (nothing is saved)."""
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    changes, unchanged = regrade.grade_changes(db, obj, body.grading_method, body.grade_config)
    return {"changes": regrade.public(changes), "unchanged": unchanged}


@router.post("/{id}/regrade")
def regrade_apply(id: int, body: RegradeApply, db: Session = Depends(get_db)):
    """Recalculate stored results with the toets's current (just saved) normering."""
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    return {"changed": regrade.apply_changes(db, obj, body.include_manual)}


class VersionAdd(BaseModel):
    copy_from: str = V.BASE


@router.post("/{id}/versions")
def add_version(id: int, body: VersionAdd, db: Session = Depends(get_db)):
    """Add the next versie (B, C ...): a copy of `copy_from`, to be adjusted."""
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    current = V.test_versions(obj)
    free = [v for v in V.LETTERS if v not in current]
    if not free:
        raise HTTPException(400, f"Een toets kan maximaal {len(V.LETTERS)} versies hebben.")
    new = free[0]
    source = body.copy_from if body.copy_from in current else current[-1]
    for q in obj.questions:
        data = V.base_fields(q)
        data.update(V.version_data(q, source))
        q.versions = {**(q.versions or {}), new: data}
    obj.versions = sorted(current + [new], key=V.LETTERS.index)
    db.commit()
    db.refresh(obj)
    return _serialize_test(obj)


@router.get("/{id}/versions/{version}/usage")
def version_usage(id: int, version: str, db: Session = Depends(get_db)):
    """Students who made this versie (asked before deleting it)."""
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    pairs = V.students_on_version(db, obj, version)
    names = {s.id: s.name for s in db.query(Student).filter(Student.id.in_([p[1] for p in pairs])).all()} if pairs else {}
    return {"count": len(pairs), "students": sorted({names.get(sid, "?") for _, sid in pairs})}


@router.delete("/{id}/versions/{version}")
def delete_version(id: int, version: str, db: Session = Depends(get_db)):
    """Remove a versie. Students who made it lose their points and result for this toets."""
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    current = V.test_versions(obj)
    if version == V.BASE:
        raise HTTPException(400, "Versie A kan niet verwijderd worden zolang er andere versies zijn.")
    if version not in current:
        raise HTTPException(404, "Versie niet gevonden")
    pairs = V.students_on_version(db, obj, version)
    for session_id, student_id in pairs:
        db.query(Score).filter(Score.session_id == session_id, Score.student_id == student_id).delete()
        db.query(StudentGrade).filter(StudentGrade.session_id == session_id, StudentGrade.student_id == student_id).delete()
        db.query(SessionStudentVersion).filter(SessionStudentVersion.session_id == session_id,
                                               SessionStudentVersion.student_id == student_id).delete()
    for q in obj.questions:
        if q.versions and version in q.versions:
            q.versions = {k: v for k, v in q.versions.items() if k != version} or None
    rest = [v for v in current if v != version]
    obj.versions = rest if len(rest) > 1 else None
    db.commit()
    db.refresh(obj)
    return {"test": _serialize_test(obj), "removed_students": len(pairs)}


@router.delete("/{id}")
def delete_test(id: int, db: Session = Depends(get_db)):
    obj = db.query(Test).filter(Test.id == id).first()
    if not obj:
        raise HTTPException(404, "Toets niet gevonden")
    db.delete(obj)
    db.commit()
    return {"ok": True}
