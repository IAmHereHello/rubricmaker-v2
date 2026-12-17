from pydantic import BaseModel, field_validator
from typing import Optional, List, Literal, Dict, Any
from datetime import datetime


# ── Students ──────────────────────────────────────────────────────────────────

class StudentBase(BaseModel):
    name: str
    class_name: str
    route: str  # "oranje" | "geel" | "blauw"

class StudentCreate(StudentBase):
    pass

class StudentUpdate(StudentBase):
    pass

class StudentOut(StudentBase):
    id: int
    model_config = {"from_attributes": True}

class StudentImport(BaseModel):
    class_name: str
    route: str
    names: List[str]


# ── Tests ─────────────────────────────────────────────────────────────────────

class TestCreate(BaseModel):
    name: str

class TestUpdate(BaseModel):
    version: Optional[str] = None   # versie whose normering changes (None/"A" = A)
    name: Optional[str] = None
    grading_method: Optional[str] = None
    grade_config: Optional[dict] = None
    levels: Optional[List[str]] = None

class TestOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    grading_method: Optional[str] = None
    grade_config: Optional[dict] = None
    share_id: Optional[str] = None
    levels: Optional[List[str]] = None
    versions: Optional[List[str]] = None
    version_grading: Optional[dict] = None
    model_config = {"from_attributes": True}


# ── Questions ─────────────────────────────────────────────────────────────────

class QuestionCreate(BaseModel):
    test_id: int
    order: int = 0
    description: str
    answer: str = ""
    max_score: int
    routes: List[str] = ["oranje", "geel", "blauw"]
    domain: str = ""
    pyramid_level: str  # "reproductie" | "verbinding" | "reflectie"
    learning_goal: Optional[str] = None
    learning_goal_threshold: Optional[int] = None
    version: Optional[str] = None   # versie this vraag belongs to (None/"A" = A)
    title: Optional[str] = None     # vraagtitel, e.g. "1a" (None = derived from the omschrijving)
    criteria: Optional[List[dict]] = None            # voorwaarden (see criteria.py)
    criteria_thresholds: Optional[Dict[str, int]] = None

class QuestionUpdate(BaseModel):
    version: Optional[str] = None   # ignored: a vraag belongs to one versie (kept so older callers still work)
    order: Optional[int] = None
    description: Optional[str] = None
    answer: Optional[str] = None
    max_score: Optional[int] = None
    routes: Optional[List[str]] = None
    domain: Optional[str] = None
    pyramid_level: Optional[str] = None
    learning_goal: Optional[str] = None
    learning_goal_threshold: Optional[int] = None
    title: Optional[str] = None
    criteria: Optional[List[dict]] = None
    criteria_thresholds: Optional[Dict[str, int]] = None

class QuestionOut(BaseModel):
    id: int
    test_id: int
    order: int
    description: str
    answer: str
    max_score: int
    routes: List[str]
    domain: str
    pyramid_level: str
    learning_goal: Optional[str] = None
    learning_goal_threshold: Optional[int] = None
    version: Optional[str] = None
    title: Optional[str] = None
    criteria: Optional[List[dict]] = None
    criteria_thresholds: Optional[Dict[str, int]] = None
    model_config = {"from_attributes": True}

    @field_validator('version', mode='before')
    @classmethod
    def default_version(cls, v):
        return v or "A"

class QuestionReorder(BaseModel):
    question_id: int
    order: int


# ── Sessions ──────────────────────────────────────────────────────────────────

class SessionCreate(BaseModel):
    test_id: int
    class_name: str
    versions: Optional[List[str]] = None  # versies that occur in this nakijkronde (None = all)
    grading_mode: Literal["horizontal", "vertical", "matrix"] = "horizontal"

class SessionOut(BaseModel):
    id: int
    test_id: int
    class_name: str
    created_at: datetime
    student_order: List[int]
    dismissed_inhalers: List[int] = []
    grading_mode: str = "horizontal"
    stack_closed: bool = False
    versions: Optional[List[str]] = None
    model_config = {"from_attributes": True}

    @field_validator('grading_mode', mode='before')
    @classmethod
    def default_mode(cls, v):
        return v or "horizontal"

    @field_validator('stack_closed', mode='before')
    @classmethod
    def coerce_closed(cls, v):
        return bool(v)

    @field_validator('student_order', 'dismissed_inhalers', mode='before')
    @classmethod
    def coerce_none_to_list(cls, v):
        return v if v is not None else []

class SessionListOut(BaseModel):
    id: int
    test_id: int
    test_name: str
    class_name: str
    created_at: datetime
    student_order: List[int]
    graded_count: int
    total_count: int
    review_count: int = 0
    student_count: int = 0
    has_grading: bool = False
    dismissed_inhalers: List[int] = []
    applicable_routes: List[str] = []
    grading_mode: str = "horizontal"
    student_routes: Dict[int, str] = {}   # route per student in this session, where it differs from the current one
    student_versions: Dict[int, str] = {}  # versie per student where it is not A
    versions: List[str] = ["A"]             # versies ticked for this nakijkronde
    version_chosen: List[int] = []          # students whose versie was chosen (also A)
    # Grote opdracht
    is_opdracht: bool = False
    opdracht_done: bool = False
    opdracht_complete_count: int = 0
    opdracht_inhalers: List[dict] = []

class SessionOrderUpdate(BaseModel):
    student_order: List[int]
    stack_closed: Optional[bool] = None

class StudentVersionUpdate(BaseModel):
    version: str
    points: Literal["move", "wipe"] = "move"  # "punten overnemen" (per vraagnummer) or "punten wissen"

class StudentRouteUpdate(BaseModel):
    route: Literal["oranje", "geel", "blauw"]

class SessionModeUpdate(BaseModel):
    grading_mode: Literal["horizontal", "vertical", "matrix"]

class InhalerDismissBody(BaseModel):
    student_id: int


# ── Scores ────────────────────────────────────────────────────────────────────

class ScoreUpsert(BaseModel):
    session_id: int
    student_id: int
    question_id: int
    points: Optional[int] = None
    excluded: bool = False
    comment: Optional[str] = None
    checks: Optional[Any] = None   # voorwaarden (see criteria.py); left out = keep

class ScoreOut(BaseModel):
    id: int
    session_id: int
    student_id: int
    question_id: int
    points: Optional[int]
    excluded: bool
    comment: Optional[str] = None
    checks: Optional[Any] = None
    model_config = {"from_attributes": True}


# ── School year transition ────────────────────────────────────────────────────

class SchoolYearStudentTransfer(BaseModel):
    student_id: int
    new_class_name: str
    new_route: Optional[str] = None

class SchoolYearNewStudent(BaseModel):
    name: str
    class_name: str
    route: str = "geel"

class SchoolYearClassLevel(BaseModel):
    class_name: str
    leerjaar: Optional[int] = None
    niveaus: str = ""

class SchoolYearAdvanceRequest(BaseModel):
    outgoing_year: str                                    # "2024-2025"
    continuing_students: List[SchoolYearStudentTransfer]  # kept students with new class name
    new_students: List[SchoolYearNewStudent]
    class_levels: Optional[List[SchoolYearClassLevel]] = None  # leerjaar + niveaus of next year's classes


# ── Student grades ────────────────────────────────────────────────────────────

class StudentGradeUpsert(BaseModel):
    grade: str       # "beheerst" | "expert" | "in_ontwikkeling" | cijfer, e.g. "7.4"
    is_manual: bool = False
    review_done: bool = False
    stars: int = 0

class StudentGradeOut(BaseModel):
    id: int
    session_id: int
    student_id: int
    grade: str
    is_manual: bool
    review_done: bool
    stars: Optional[int] = 0
    needs_check: Optional[bool] = False
    model_config = {"from_attributes": True}


# ── Beoordelingen invoeren ─────────────────────────────────────────────────────

class MatrixRow(BaseModel):
    student_id: int
    route: Optional[str] = None
    version: Optional[str] = None
    scores: Dict[str, Optional[int]] = {}   # vraag id -> points (None = not filled in yet)
    required_fail: List[str] = []           # voorwaarden-vragen (ids) pasted with "f": a verplichte voorwaarde fout
    keep: List[int] = []                    # vraag ids whose stored score stays untouched (cell with a red error during autosave)
    comment: Optional[str] = None

class MatrixSave(BaseModel):
    rows: List[MatrixRow] = []
    remove: List[int] = []
    close: bool = True   # False for automatisch opslaan: the stack stays open until "Klaar"

class StudentCommentUpdate(BaseModel):
    comment: str = ""
