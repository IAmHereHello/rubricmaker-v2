from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List

from ..database import get_db
from ..models import Question, Test
from .. import versions as V
from ..schemas import QuestionCreate, QuestionUpdate, QuestionOut, QuestionReorder

router = APIRouter(prefix="/questions", tags=["questions"])


@router.post("", response_model=QuestionOut)
def create_question(question: QuestionCreate, db: Session = Depends(get_db)):
    obj = Question(**question.model_dump())
    # A new opgave exists in every versie, starting with the same text and points
    test = db.query(Test).filter(Test.id == question.test_id).first()
    others = [v for v in V.test_versions(test) if v != V.BASE] if test else []
    if others:
        base = {f: getattr(obj, f) for f in V.VERSION_FIELDS}
        obj.versions = {v: dict(base) for v in others}
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


@router.put("/reorder")
def reorder_questions(items: List[QuestionReorder], db: Session = Depends(get_db)):
    for item in items:
        q = db.query(Question).filter(Question.id == item.question_id).first()
        if q:
            q.order = item.order
    db.commit()
    return {"ok": True}


@router.put("/{id}", response_model=QuestionOut)
def update_question(id: int, question: QuestionUpdate, db: Session = Depends(get_db)):
    obj = db.query(Question).filter(Question.id == id).first()
    if not obj:
        raise HTTPException(404, "Vraag niet gevonden")
    data = question.model_dump(exclude_unset=True)
    version = data.pop("version", None)
    if version and version != V.BASE:
        # Omschrijving, antwoord, punten and leerdoel belong to this versie; the rest
        # (routes, domein, niveaulaag, order) is shared by all versies.
        if version not in V.test_versions(obj.test):
            raise HTTPException(400, "Deze versie bestaat niet.")
        per_version = {f: data.pop(f) for f in list(data) if f in V.VERSION_FIELDS}
        if per_version:
            all_versions = dict(obj.versions or {})
            current = dict(all_versions.get(version) or V.base_fields(obj))
            current.update(per_version)
            all_versions[version] = current
            obj.versions = all_versions
    for field, value in data.items():
        setattr(obj, field, value)
    db.commit()
    db.refresh(obj)
    return obj


@router.delete("/{id}")
def delete_question(id: int, db: Session = Depends(get_db)):
    obj = db.query(Question).filter(Question.id == id).first()
    if not obj:
        raise HTTPException(404, "Vraag niet gevonden")
    db.delete(obj)
    db.commit()
    return {"ok": True}
