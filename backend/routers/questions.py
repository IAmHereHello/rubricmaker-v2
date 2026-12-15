from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List

from ..database import get_db
from ..models import Question, Test, Score
from .. import versions as V
from .. import criteria as C
from ..schemas import QuestionCreate, QuestionUpdate, QuestionOut, QuestionReorder

router = APIRouter(prefix="/questions", tags=["questions"])


@router.post("", response_model=QuestionOut)
def create_question(question: QuestionCreate, db: Session = Depends(get_db)):
    data = question.model_dump()
    version = data.pop("version", None) or V.BASE
    test = db.query(Test).filter(Test.id == question.test_id).first()
    if test is None:
        raise HTTPException(404, "Toets niet gevonden")
    if version not in V.test_versions(test):
        raise HTTPException(400, "Deze versie bestaat niet.")
    _clean_criteria(data, data.get("routes"))
    # A vraag belongs to one versie only
    obj = Question(**data, version=None if version == V.BASE else version)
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
    if version and version != V.qversion(obj):
        # Every versie has vragen of its own; this vraag belongs to another versie.
        raise HTTPException(400, f"Deze vraag hoort bij versie {V.qversion(obj)}.")
    old_crit = C.criteria(obj)
    if "criteria" in data or "criteria_thresholds" in data or "routes" in data:
        if "criteria" not in data:
            data["criteria"] = old_crit
        if "criteria_thresholds" not in data:
            data["criteria_thresholds"] = C.thresholds(obj)
        _clean_criteria(data, data.get("routes", obj.routes))
        if data["criteria"] and not old_crit:
            graded = db.query(Score).filter(Score.question_id == obj.id, Score.points.isnot(None)).count()
            if graded:
                raise HTTPException(400, "Deze vraag heeft al punten. Een vraag met punten kan niet "
                                         "omgezet worden naar voorwaarden.")
    for field, value in data.items():
        setattr(obj, field, value)
    if "criteria" in data:
        C.mark_needs_check(db, C.remap_scores(db, obj, old_crit, data["criteria"] or []))
    db.commit()
    db.refresh(obj)
    return obj


def _clean_criteria(data, routes):
    """Voorwaarden: clean list (verplichte first), drempel per route, max punten = aantal."""
    crit = C.normalize(data.get("criteria"))
    data["criteria"] = crit or None
    data["criteria_thresholds"] = C.clean_thresholds(crit, data.get("criteria_thresholds"), routes)
    if crit:
        data["max_score"] = len(crit)


@router.delete("/{id}")
def delete_question(id: int, db: Session = Depends(get_db)):
    obj = db.query(Question).filter(Question.id == id).first()
    if not obj:
        raise HTTPException(404, "Vraag niet gevonden")
    db.delete(obj)
    db.commit()
    return {"ok": True}
