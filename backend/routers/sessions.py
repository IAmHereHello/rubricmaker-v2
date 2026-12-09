from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session as DBSession
from typing import List

from ..database import get_db
from ..models import Session as SessionModel, Score, Test as TestModel, Student as StudentModel, StudentGrade
from .. import opdracht_logic
from ..models import SessionStudentRoute
from ..route_history import change_student_route, session_route_overrides
from ..schemas import SessionCreate, SessionOut, SessionListOut, SessionOrderUpdate, SessionModeUpdate, InhalerDismissBody, StudentRouteUpdate, StudentVersionUpdate
from .. import versions as V
from ..sharing import _local_questions, compute_grade

router = APIRouter(prefix="/sessions", tags=["sessions"])


@router.get("", response_model=List[SessionListOut])
def list_sessions(db: DBSession = Depends(get_db)):
    sessions = db.query(SessionModel).order_by(SessionModel.created_at.desc()).all()
    result = []
    for s in sessions:
        test = db.query(TestModel).filter(TestModel.id == s.test_id).first()
        order = s.student_order or []

        if test and test.grading_method == "opdracht":
            result.append(_opdracht_list_item(db, s, test))
            continue

        mode = s.grading_mode or "horizontal"
        overrides = session_route_overrides(db, s.id)
        # While the stack is still open the expected total covers the whole class, so a
        # fully graded stack does not make the session look complete.
        count_ids = order
        if not s.stack_closed:
            count_ids = [st.id for st in db.query(StudentModel).filter(StudentModel.class_name == s.class_name).all()]

        if not order:
            total = 0
            graded = 0
        else:
            stud_rows = db.query(StudentModel).filter(StudentModel.id.in_(count_ids)).all()
            route_map = {st.id: overrides.get(st.id, st.route) for st in stud_rows}
            svs = V.session_versions(db, s.id)
            by_version = {v: V.questions_of(test, v) for v in V.test_versions(test)} if test else {}
            total = sum(
                sum(1 for q in by_version.get(svs.get(sid, V.BASE), []) if route_map.get(sid) in (q.routes or []))
                for sid in count_ids
            )
            graded = db.query(Score).filter(
                Score.session_id == s.id,
                Score.excluded.is_(False),
                Score.points.isnot(None),
            ).count()

        has_grading = bool(test and test.grading_method)
        review_count = 0
        if has_grading and order:
            review_count = db.query(StudentGrade).filter(
                StudentGrade.session_id == s.id,
                StudentGrade.review_done.is_(True),
            ).count()

        # Compute the set of routes that have at least one applicable question
        applicable_routes = list(set(
            r for q in (test.questions if test else [])
            for r in (q.routes or [])
        ))

        result.append(SessionListOut(
            id=s.id,
            test_id=s.test_id,
            test_name=test.name if test else "Onbekende toets",
            class_name=s.class_name,
            created_at=s.created_at,
            student_order=order,
            graded_count=graded,
            total_count=total,
            review_count=review_count,
            student_count=len(order),
            has_grading=has_grading,
            dismissed_inhalers=s.dismissed_inhalers or [],
            applicable_routes=applicable_routes,
            grading_mode=mode,
            student_routes=overrides,
            student_versions=V.session_versions(db, s.id),
            versions=V.session_version_list(s) if test else [V.BASE],
            version_chosen=sorted(V.chosen_students(db, s.id)),
        ))
    return result


def _opdracht_list_item(db, s, test):
    ctx = opdracht_logic.Context(db, s)
    sums = opdracht_logic.summaries(ctx)
    entered = [sid for sid, v in sums.items() if any(p["status"] in ("open", "complete", "missing") for p in v["parts"].values())]
    complete = [sid for sid, v in sums.items() if v["complete"]]
    dismissed = set(s.dismissed_inhalers or [])
    return SessionListOut(
        id=s.id,
        test_id=s.test_id,
        test_name=test.name,
        class_name=s.class_name,
        created_at=s.created_at,
        student_order=entered,
        graded_count=len(complete),
        total_count=len(entered),
        review_count=len(complete),
        student_count=len(entered),
        has_grading=True,
        dismissed_inhalers=list(dismissed),
        applicable_routes=[],
        grading_mode=ctx.mode or "opdracht",
        is_opdracht=True,
        opdracht_done=opdracht_logic.session_done(ctx, sums),
        opdracht_complete_count=len(complete),
        opdracht_inhalers=[
            {"student_id": sid, "parts": v["inhaler_parts"]}
            for sid, v in sums.items() if v["inhaler_parts"] and sid not in dismissed
        ],
    )


@router.post("", response_model=SessionOut)
def create_session(session: SessionCreate, db: DBSession = Depends(get_db)):
    data = session.model_dump()
    test = db.query(TestModel).filter(TestModel.id == session.test_id).first()
    if test is None:
        raise HTTPException(404, "Toets niet gevonden")
    chosen = [v for v in (data.pop("versions") or []) if v in V.test_versions(test)]
    obj = SessionModel(**data, student_order=[], dismissed_inhalers=[],
                       versions=sorted(set(chosen), key=V.LETTERS.index) if chosen else None)
    db.add(obj)
    db.commit()
    db.refresh(obj)
    return obj


@router.get("/{id}")
def get_session(id: int, db: DBSession = Depends(get_db)):
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")

    scores = db.query(Score).filter(Score.session_id == id).all()

    return {
        "id": obj.id,
        "test_id": obj.test_id,
        "class_name": obj.class_name,
        "created_at": obj.created_at,
        "student_order": obj.student_order or [],
        "dismissed_inhalers": obj.dismissed_inhalers or [],
        "grading_mode": obj.grading_mode or "horizontal",
        "stack_closed": bool(obj.stack_closed),
        "student_routes": session_route_overrides(db, id),
        "student_versions": V.session_versions(db, id),
        "versions": V.session_version_list(obj),
        "version_chosen": sorted(V.chosen_students(db, id)),
        "scores": [
            {
                "id": s.id,
                "session_id": s.session_id,
                "student_id": s.student_id,
                "question_id": s.question_id,
                "points": s.points,
                "excluded": s.excluded,
            }
            for s in scores
        ],
    }


@router.put("/{id}/order", response_model=SessionOut)
def set_student_order(id: int, body: SessionOrderUpdate, db: DBSession = Depends(get_db)):
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    obj.student_order = body.student_order
    if body.stack_closed is not None:
        obj.stack_closed = body.stack_closed
    db.commit()
    db.refresh(obj)
    return obj


@router.put("/{id}/mode", response_model=SessionOut)
def set_grading_mode(id: int, body: SessionModeUpdate, db: DBSession = Depends(get_db)):
    """Switch between per vraag (horizontal) and per leerling (vertical). Scores are kept."""
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    obj.grading_mode = body.grading_mode
    db.commit()
    db.refresh(obj)
    return obj


@router.put("/{id}/student/{student_id}/route")
def switch_student_route(id: int, student_id: int, body: StudentRouteUpdate, db: DBSession = Depends(get_db)):
    """Switch a student's route while grading: permanent from this test on, earlier tests keep theirs."""
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    student = db.query(StudentModel).filter(StudentModel.id == student_id).first()
    if not student:
        raise HTTPException(404, "Student niet gevonden")
    old_route = session_route_overrides(db, id).get(student.id, student.route)
    change_student_route(db, student, body.route, from_session_id=id)

    # A grade already given in this test no longer fits the new route: remove it so it is
    # calculated again (and reviewed again). The frontend warns about this.
    grade_reset = None
    if old_route != body.route:
        grade = db.query(StudentGrade).filter(
            StudentGrade.session_id == id, StudentGrade.student_id == student.id
        ).first()
        if grade:
            grade_reset = {
                "grade": grade.grade,
                "is_manual": bool(grade.is_manual),
                "review_done": bool(grade.review_done),
                "stars": grade.stars or 0,
            }
            db.delete(grade)

    db.commit()
    db.refresh(student)
    return {
        "student": {"id": student.id, "name": student.name, "class_name": student.class_name, "route": student.route},
        "student_routes": session_route_overrides(db, id),
        "grade_reset": grade_reset,
    }


@router.put("/{id}/versions")
def set_session_versions(id: int, body: dict, db: DBSession = Depends(get_db)):
    """Change which versies are ticked for this nakijkronde."""
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    chosen = [v for v in (body.get("versions") or []) if v in V.test_versions(obj.test)]
    obj.versions = sorted(set(chosen), key=V.LETTERS.index) if chosen else None
    db.commit()
    return {"versions": V.session_version_list(obj)}


@router.put("/{id}/student/{student_id}/version")
def switch_student_version(id: int, student_id: int, body: StudentVersionUpdate, db: DBSession = Depends(get_db)):
    """Choose or switch a student's versie in this nakijkronde.

    points="move" ("punten overnemen"): points go to the vraag with the same number in the
    new versie, capped at its max.; vragen the new versie lacks lose their points. A stored
    result is calculated again with the new versie's normering and marked "te controleren".
    points="wipe" ("punten wissen"): the student's points and result in this round are removed."""
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    student = db.query(StudentModel).filter(StudentModel.id == student_id).first()
    if not student:
        raise HTTPException(404, "Student niet gevonden")
    test = obj.test
    if body.version not in V.test_versions(test):
        raise HTTPException(400, "Deze versie bestaat niet.")
    old_version = V.session_versions(db, id).get(student_id, V.BASE)
    result = V.set_student_version(db, id, student_id, body.version, test, body.points)
    db.flush()

    grade_change = None
    grade = db.query(StudentGrade).filter(StudentGrade.session_id == id, StudentGrade.student_id == student_id).first()
    if grade and old_version != body.version:
        if body.points == "wipe":
            grade_change = {"old": grade.grade, "new": None, "is_manual": bool(grade.is_manual), "auto": None,
                            "removed": True}
            db.delete(grade)
        else:
            route = session_route_overrides(db, id).get(student.id, student.route)
            scores = {sc.question_id: {"points": sc.points, "excluded": sc.excluded}
                      for sc in db.query(Score).filter(Score.session_id == id, Score.student_id == student_id)}
            method, config = V.grading_of(test, body.version)
            new = compute_grade(route, _local_questions(db, test.id), scores, method, config,
                                grade.stars or 0, body.version)
            old = grade.grade
            if new is not None and not grade.is_manual:
                grade.grade = new
            grade.needs_check = True
            grade_change = {"old": old, "new": grade.grade, "is_manual": bool(grade.is_manual), "auto": new}

    db.commit()
    return {
        "student_versions": V.session_versions(db, id),
        "version_chosen": sorted(V.chosen_students(db, id)),
        "capped": result["capped"],
        "dropped": result["dropped"],
        "moved": result["moved"],
        "wiped": result["wiped"],
        "grade_change": grade_change,
    }


@router.post("/{id}/student/{student_id}/inhaler")
def make_inhaler(id: int, student_id: int, db: DBSession = Depends(get_db)):
    """Take a student without any points out of the stack: they become an inhaler.
    Empty score rows (n.v.t. placeholders) and an empty grade are removed."""
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    scores = db.query(Score).filter(Score.session_id == id, Score.student_id == student_id).all()
    if any(sc.points is not None and not sc.excluded for sc in scores):
        raise HTTPException(409, "Deze leerling heeft al punten in deze nakijkronde.")
    for sc in scores:
        db.delete(sc)
    db.query(StudentGrade).filter(StudentGrade.session_id == id, StudentGrade.student_id == student_id).delete()
    db.query(V.SessionStudentVersion).filter(V.SessionStudentVersion.session_id == id,
                                             V.SessionStudentVersion.student_id == student_id).delete()
    obj.student_order = [sid for sid in (obj.student_order or []) if sid != student_id]
    obj.dismissed_inhalers = [sid for sid in (obj.dismissed_inhalers or []) if sid != student_id]
    db.commit()
    db.refresh(obj)
    return {"student_order": obj.student_order, "dismissed_inhalers": obj.dismissed_inhalers}


@router.post("/{id}/dismiss-inhaler")
def dismiss_inhaler(id: int, body: InhalerDismissBody, db: DBSession = Depends(get_db)):
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    dismissed = list(obj.dismissed_inhalers or [])
    if body.student_id not in dismissed:
        dismissed.append(body.student_id)
    obj.dismissed_inhalers = dismissed
    db.commit()
    return {"id": obj.id, "dismissed_inhalers": dismissed}


@router.delete("/{id}")
def delete_session(id: int, db: DBSession = Depends(get_db)):
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    db.query(Score).filter(Score.session_id == id).delete()
    db.query(StudentGrade).filter(StudentGrade.session_id == id).delete()
    db.query(SessionStudentRoute).filter(SessionStudentRoute.session_id == id).delete()
    db.query(V.SessionStudentVersion).filter(V.SessionStudentVersion.session_id == id).delete()
    db.delete(obj)
    db.commit()
    return {"ok": True}


@router.delete("/{id}/dismiss-inhaler/{student_id}")
def undismiss_inhaler(id: int, student_id: int, db: DBSession = Depends(get_db)):
    obj = db.query(SessionModel).filter(SessionModel.id == id).first()
    if not obj:
        raise HTTPException(404, "Sessie niet gevonden")
    dismissed = [sid for sid in (obj.dismissed_inhalers or []) if sid != student_id]
    obj.dismissed_inhalers = dismissed
    db.commit()
    return {"id": obj.id, "dismissed_inhalers": dismissed}
