from sqlalchemy import Column, Integer, String, DateTime, ForeignKey, Boolean, JSON, UniqueConstraint
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from .database import Base


class Student(Base):
    __tablename__ = "students"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    class_name = Column(String, nullable=False)
    route = Column(String, nullable=False)  # "oranje" | "geel" | "blauw"
    share_key = Column(String, nullable=True, index=True)  # stable id across colleagues' copies (Klas overdragen)

    scores = relationship("Score", back_populates="student", cascade="all, delete-orphan")
    grades = relationship("StudentGrade", back_populates="student", cascade="all, delete-orphan")
    year_snapshots = relationship("StudentYearSnapshot", back_populates="student", cascade="all, delete-orphan")
    session_routes = relationship("SessionStudentRoute", back_populates="student", cascade="all, delete-orphan")
    session_versions = relationship("SessionStudentVersion", cascade="all, delete-orphan")
    session_comments = relationship("SessionStudentComment", cascade="all, delete-orphan")
    opdracht_entries = relationship("OpdrachtEntry", cascade="all, delete-orphan")
    opdracht_scores = relationship("OpdrachtScore", cascade="all, delete-orphan")
    note = relationship("StudentNote", cascade="all, delete-orphan", uselist=False)


class Test(Base):
    __tablename__ = "tests"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    created_at = Column(DateTime, server_default=func.now())
    grading_method = Column(String, nullable=True)   # "points" | "goals" | "cijfer" | null
    grade_config = Column(JSON, nullable=True)        # points/goals: {oranje:{beheerst:N,expert:N},...}; cijfer: {cijfer:{multiplier:9,offset:1}}
    share_id = Column(String, nullable=True, index=True)  # "family id": copies of the same rubric on colleagues' computers share it
    levels = Column(JSON, nullable=True)  # leerjaar groups, e.g. ["2mhv", "3h"]; null = never set (auto-fill offered), [] = none
    versions = Column(JSON, nullable=True)  # versies, e.g. ["A", "B"]; null = only A (see versions.py)
    version_grading = Column(JSON, nullable=True)  # normering per versie other than A: {"B": {"grading_method", "grade_config"}}

    questions = relationship(
        "Question", back_populates="test", cascade="all, delete-orphan",
        order_by="Question.order"
    )
    sessions = relationship("Session", back_populates="test", cascade="all, delete-orphan")


class Question(Base):
    __tablename__ = "questions"

    id = Column(Integer, primary_key=True, index=True)
    test_id = Column(Integer, ForeignKey("tests.id"), nullable=False)
    order = Column(Integer, nullable=False, default=0)
    description = Column(String, nullable=False)
    answer = Column(String, default="")
    max_score = Column(Integer, nullable=False)
    routes = Column(JSON, default=list)        # ["oranje", "geel", "blauw"]
    domain = Column(String, default="")
    pyramid_level = Column(String, nullable=False)  # "reproductie"|"verbinding"|"reflectie"
    learning_goal = Column(String, nullable=True)             # goal name/label; groups questions under the same goal
    learning_goal_threshold = Column(Integer, nullable=True)  # min points to achieve this learning goal; null = not a goal
    share_key = Column(String, nullable=True)  # stable id of this vraag across shared copies of the rubric
    version = Column(String, nullable=True)    # versie this vraag belongs to ("B", "C" ...); null = versie A
    title = Column(String, nullable=True)      # vraagtitel, e.g. "1a"; null = derived from the omschrijving when shown
    criteria = Column(JSON, nullable=True)     # voorwaarden [{name, required}] (see criteria.py); null = graded with points
    criteria_thresholds = Column(JSON, nullable=True)  # {route: aantal andere voorwaarden nodig}
    versions = Column(JSON, nullable=True)     # legacy (before versies were separate): per-versie overrides, converted by _migrate_db

    test = relationship("Test", back_populates="questions")
    scores = relationship("Score", back_populates="question", cascade="all, delete-orphan")


class Session(Base):
    __tablename__ = "sessions"

    id = Column(Integer, primary_key=True, index=True)
    test_id = Column(Integer, ForeignKey("tests.id"), nullable=False)
    class_name = Column(String, nullable=False)
    created_at = Column(DateTime, server_default=func.now())
    student_order = Column(JSON, default=list)        # list[int] — student IDs in grading order
    dismissed_inhalers = Column(JSON, default=list)   # list[int] — student IDs dismissed from retakes
    grading_mode = Column(String, default="horizontal")  # "horizontal" (per question) | "vertical" (per student) | "matrix" (Beoordelingen invoeren)
    stack_closed = Column(Boolean, default=False)     # True once the teacher has entered the whole stack (any grading mode)
    share_key = Column(String, nullable=True, index=True)  # stable id across colleagues' copies (Klas overdragen)
    versions = Column(JSON, nullable=True)  # versies ticked when starting this nakijkronde; null = all versies of the toets

    test = relationship("Test", back_populates="sessions")
    scores = relationship("Score", back_populates="session", cascade="all, delete-orphan")
    grades = relationship("StudentGrade", back_populates="session", cascade="all, delete-orphan")
    student_routes = relationship("SessionStudentRoute", back_populates="session", cascade="all, delete-orphan")
    student_versions = relationship("SessionStudentVersion", cascade="all, delete-orphan")
    student_comments = relationship("SessionStudentComment", cascade="all, delete-orphan")
    opdracht_state = relationship("OpdrachtSessionState", cascade="all, delete-orphan", uselist=False)
    opdracht_groups = relationship("OpdrachtGroup", cascade="all, delete-orphan")
    opdracht_entries = relationship("OpdrachtEntry", cascade="all, delete-orphan")
    opdracht_scores = relationship("OpdrachtScore", cascade="all, delete-orphan")


class SessionStudentRoute(Base):
    """The route a student had in one session, stored when their route changes later.

    A session without a row for a student uses the student's current route. When a route
    changes, sessions graded earlier get a row with the old route, so they are not
    recalculated with the new one."""
    __tablename__ = "session_student_routes"
    __table_args__ = (UniqueConstraint("session_id", "student_id", name="uq_session_student_route"),)

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, index=True)
    route = Column(String, nullable=False)

    session = relationship("Session", back_populates="student_routes")
    student = relationship("Student", back_populates="session_routes")


class SessionStudentVersion(Base):
    """The versie (B, C ...) a student made in one session. No row = versie A.
    New table, so create_all() adds it; no migration needed."""
    __tablename__ = "session_student_versions"
    __table_args__ = (UniqueConstraint("session_id", "student_id", name="uq_session_student_version"),)

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, index=True)
    version = Column(String, nullable=False)


class SessionStudentComment(Base):
    """Opmerking for one student in one nakijkronde (Beoordelingen invoeren, beoordelingsronde).
    New table, so create_all() adds it; no migration needed."""
    __tablename__ = "session_student_comments"
    __table_args__ = (UniqueConstraint("session_id", "student_id", name="uq_session_student_comment"),)

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, index=True)
    comment = Column(String, nullable=False, default="")


class Score(Base):
    __tablename__ = "scores"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    question_id = Column(Integer, ForeignKey("questions.id"), nullable=False)
    points = Column(Integer, nullable=True)  # null = not yet graded
    excluded = Column(Boolean, default=False)
    comment = Column(String, nullable=True)
    checks = Column(JSON, nullable=True)    # voorwaarden: [bool per voorwaarde] | {"required_ok": false} | null (see criteria.py)

    session = relationship("Session", back_populates="scores")
    student = relationship("Student", back_populates="scores")
    question = relationship("Question", back_populates="scores")


class StudentGrade(Base):
    __tablename__ = "student_grades"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    grade = Column(String, nullable=False)   # "beheerst" | "expert" | "in_ontwikkeling" | cijfer as string, e.g. "7.4"
    is_manual = Column(Boolean, default=False)
    review_done = Column(Boolean, default=False)
    stars = Column(Integer, nullable=True, default=0)   # "sterretjes": 0.5 point off each (cijfer grading only)
    needs_check = Column(Boolean, default=False)        # "te controleren": result changed by a rubric update

    session = relationship("Session", back_populates="grades")
    student = relationship("Student", back_populates="grades")


class StudentYearSnapshot(Base):
    __tablename__ = "student_year_snapshots"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    school_year = Column(String, nullable=False)   # e.g. "2024-2025"
    radar_data = Column(JSON, nullable=False)       # [{domain, pyramid_level, scored, max, percentage}]
    grades = Column(JSON, nullable=True)            # [{test_name, grade, date}]
    created_at = Column(DateTime, server_default=func.now())

    student = relationship("Student", back_populates="year_snapshots")


# ── Grote opdracht ─────────────────────────────────────────────────────────────
# A Grote opdracht is a Test with grading_method "opdracht". Its rubric (groups of
# onderdelen with descriptions and points per level) lives in Test.grade_config.
# The tables below are new, so create_all() adds them; no migration needed.

class OpdrachtSessionState(Base):
    __tablename__ = "opdracht_session_states"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False, unique=True)
    mode = Column(String, nullable=True)            # "samen" | "apart" | "individueel" | "groep"
    group_closed = Column(Boolean, default=False)       # stack of the groepsdeel finished
    individual_closed = Column(Boolean, default=False)  # stack of the individuele deel finished


class OpdrachtGroup(Base):
    __tablename__ = "opdracht_groups"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False)
    order = Column(Integer, nullable=False, default=0)

    scores = relationship("OpdrachtGroupScore", cascade="all, delete-orphan")


class OpdrachtGroupScore(Base):
    """Level for an onderdeel of a groepsdeel, shared by every member of the group."""
    __tablename__ = "opdracht_group_scores"
    __table_args__ = (UniqueConstraint("group_id", "criterion_id"),)

    id = Column(Integer, primary_key=True, index=True)
    group_id = Column(Integer, ForeignKey("opdracht_groups.id"), nullable=False)
    criterion_id = Column(String, nullable=False)
    level = Column(String, nullable=True)     # "niet" | "voldoende" | "goed"
    comment = Column(String, nullable=True)


class OpdrachtEntry(Base):
    """A student entered for one part (groep or individueel) of a Grote opdracht."""
    __tablename__ = "opdracht_entries"
    __table_args__ = (UniqueConstraint("session_id", "student_id", "part"),)

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    part = Column(String, nullable=False)            # "groep" | "individueel"
    status = Column(String, nullable=False, default="ingeleverd")  # "ingeleverd" | "niet_ingeleverd"
    group_id = Column(Integer, ForeignKey("opdracht_groups.id"), nullable=True)
    order = Column(Integer, nullable=False, default=0)


class OpdrachtScore(Base):
    """Level for one student: an individual onderdeel, or an override of a group level."""
    __tablename__ = "opdracht_scores"
    __table_args__ = (UniqueConstraint("session_id", "student_id", "criterion_id"),)

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("sessions.id"), nullable=False)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False)
    criterion_id = Column(String, nullable=False)
    level = Column(String, nullable=True)
    comment = Column(String, nullable=True)


# ── Leerlingrapport ────────────────────────────────────────────────────────────
# New table, so create_all() adds it; no migration needed.

class StudentNote(Base):
    """Teacher's notes for the oudergesprek, one row per student. Kept across school years."""
    __tablename__ = "student_notes"

    id = Column(Integer, primary_key=True, index=True)
    student_id = Column(Integer, ForeignKey("students.id"), nullable=False, unique=True)
    gesprekspunten = Column(String, nullable=False, default="")
    afspraken = Column(String, nullable=False, default="")
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


# ── Delen met collega's ────────────────────────────────────────────────────────
# New tables, so create_all() adds them; no migration needed.

class AppSetting(Base):
    """Small key/value store: teacher name and installation id for results files."""
    __tablename__ = "app_settings"

    key = Column(String, primary_key=True)
    value = Column(String, nullable=True)


class ComparisonImport(Base):
    """A colleague's results file, imported on the Vergelijken page.

    One row per (rubric family, colleague installation): importing the same colleague's
    file again replaces it. `data` holds the whole file (rubric copy + anonymous results)."""
    __tablename__ = "comparison_imports"
    __table_args__ = (UniqueConstraint("share_id", "installation_id", name="uq_comparison_source"),)

    id = Column(Integer, primary_key=True, index=True)
    share_id = Column(String, nullable=False, index=True)
    installation_id = Column(String, nullable=False)
    teacher_name = Column(String, nullable=False, default="")
    test_name = Column(String, nullable=False, default="")
    exported_at = Column(String, nullable=True)
    imported_at = Column(DateTime, server_default=func.now())
    data = Column(JSON, nullable=False)


class ClassLevel(Base):
    """Leerjaar (1-6) and niveaus ("m", "h", "v", any combination) of a class. Classes are just
    names on students, so this is keyed by class name. Group label = leerjaar + niveaus, e.g. "2mhv"."""
    __tablename__ = "class_levels"

    class_name = Column(String, primary_key=True)
    leerjaar = Column(Integer, nullable=False)
    niveaus = Column(String, nullable=False, default="")


class PrintSheet(Base):
    """One printed page of a rubric (blank or per leerling), so a scan of it can be read back.

    The QR code on the page holds only `id`; `layout` stores where every tick box sits on
    the page in mm (measured when the PDF was made), so the rubric may be edited later.
    """
    __tablename__ = "print_sheets"

    id = Column(Integer, primary_key=True, index=True)
    test_id = Column(Integer, ForeignKey("tests.id", ondelete="CASCADE"), nullable=False, index=True)
    student_id = Column(Integer, nullable=True)   # null = blank sheet (name written by hand)
    route = Column(String, nullable=True)
    page = Column(Integer, nullable=False, default=1)    # 1-based page within this student's sheet
    pages = Column(Integer, nullable=False, default=1)
    layout = Column(JSON, nullable=False)
    created_at = Column(DateTime, server_default=func.now())


class ScanImport(Base):
    """A scan import that is being checked (Importeer scans). `state` holds what was read and
    what the teacher chose; the page images live as JPEG files in scans/<id>/ next to the
    database. Removed (with its files) when every leerling is checked or the teacher deletes it."""
    __tablename__ = "scan_imports"

    id = Column(Integer, primary_key=True, index=True)
    created_at = Column(DateTime, server_default=func.now())
    summary = Column(String, nullable=False, default="")
    done_count = Column(Integer, nullable=False, default=0)
    total_count = Column(Integer, nullable=False, default=0)
    state = Column(JSON, nullable=False)


# ── Claude-connector (MCP + OAuth, see backend/connector/) ─────────────────────
# New tables, so create_all() adds them; no migration needed.

class ClaudeItem(Base):
    """Something Claude added through the connector, by its fixed bron_id. The row stays when
    the teacher deletes the toets or vraag later, so Claude never adds it again."""
    __tablename__ = "claude_items"
    __table_args__ = (UniqueConstraint("kind", "bron_id", name="uq_claude_item"),)

    id = Column(Integer, primary_key=True, index=True)
    kind = Column(String, nullable=False)        # "toets" | "vraag"
    bron_id = Column(String, nullable=False)
    object_id = Column(Integer, nullable=True)   # Test.id or Question.id
    test_id = Column(Integer, nullable=True, index=True)
    created_at = Column(DateTime, server_default=func.now())


class ClaudeLog(Base):
    """Logboek of every action through the connector (actor "claude") and of koppelingen."""
    __tablename__ = "claude_log"

    id = Column(Integer, primary_key=True, index=True)
    at = Column(DateTime, server_default=func.now())
    actor = Column(String, nullable=False)       # "claude" | "eigenaar" | "systeem"
    action = Column(String, nullable=False)
    details = Column(JSON, nullable=True)


class OAuthClient(Base):
    """A client registered through dynamic registration (claude.ai or Claude Code)."""
    __tablename__ = "oauth_clients"

    id = Column(Integer, primary_key=True, index=True)
    client_id = Column(String, nullable=False, unique=True, index=True)
    client_name = Column(String, nullable=False, default="")
    redirect_uris = Column(JSON, nullable=False)
    created_at = Column(DateTime, server_default=func.now())


class OAuthCode(Base):
    """Authorization code, stored only as sha256 hash; single use, 10 minutes."""
    __tablename__ = "oauth_codes"

    code_hash = Column(String, primary_key=True)
    client_id = Column(String, nullable=False, index=True)
    redirect_uri = Column(String, nullable=False)
    code_challenge = Column(String, nullable=False)
    scope = Column(String, nullable=False, default="")
    expires_at = Column(DateTime, nullable=False)
    used = Column(Boolean, nullable=False, default=False)


class OAuthToken(Base):
    """Access (1 hour) or refresh token (90 days), stored only as sha256 hash."""
    __tablename__ = "oauth_tokens"

    token_hash = Column(String, primary_key=True)
    kind = Column(String, nullable=False)        # "access" | "refresh"
    client_id = Column(String, nullable=False, index=True)
    scope = Column(String, nullable=False, default="")
    expires_at = Column(DateTime, nullable=False)
    revoked = Column(Boolean, nullable=False, default=False)
    used = Column(Boolean, nullable=False, default=False)   # refresh token already swapped for a new one
    created_at = Column(DateTime, server_default=func.now())
