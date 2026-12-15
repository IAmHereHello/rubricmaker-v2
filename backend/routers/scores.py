from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from typing import List

from ..database import get_db
from ..models import Score, Question
from .. import criteria as C
from ..schemas import ScoreUpsert, ScoreOut

router = APIRouter(prefix="/scores", tags=["scores"])


@router.put("", response_model=ScoreOut)
def upsert_score(score: ScoreUpsert, db: Session = Depends(get_db)):
    q = db.query(Question).filter(Question.id == score.question_id).first()
    has_checks = "checks" in score.model_fields_set
    checks, points = score.checks, score.points
    if q is not None and C.criteria(q):
        if has_checks:
            if isinstance(checks, list) or points is not None:
                checks, points = C.clean_checks(q, checks, points)
            else:
                checks = None   # cleared
    else:
        checks = None
    existing = (
        db.query(Score)
        .filter(
            Score.session_id == score.session_id,
            Score.student_id == score.student_id,
            Score.question_id == score.question_id,
        )
        .first()
    )

    if existing:
        if has_checks or (q is not None and not C.criteria(q)):
            existing.checks = checks
        elif points != existing.points and isinstance(existing.checks, list):
            existing.checks = None   # a new count without vakjes: only the count is known now
        existing.points = points
        existing.excluded = score.excluded
        existing.comment = score.comment
        db.commit()
        db.refresh(existing)
        return existing

    data = score.model_dump()
    data.update(points=points, checks=checks if has_checks else None)
    obj = Score(**data)
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


@router.get("/session/{session_id}", response_model=List[ScoreOut])
def get_session_scores(session_id: int, db: Session = Depends(get_db)):
    return db.query(Score).filter(Score.session_id == session_id).all()
