"""The tools Claude can call through the connector.

Only what Claude may do exists as a tool: reading klassen, toetsen and resultaten, adding
new toetsen, and adding vragen to toetsen Claude made itself. There is no tool to delete,
to enter or change scores, or to change the teacher's own toetsen.

Privacy: a leerling is only shown as initialen + klas + route. Names, opmerkingen per
leerling, comments on scores and gespreksnotities are never read here.
"""
from datetime import datetime
from typing import Optional

from sqlalchemy.orm import Session as DBSession

from .. import versions as V
from ..class_levels import all_levels, clean_labels, label as level_label
from ..models import (ClaudeItem, ClaudeLog, Question, Score, Session as SessionModel,
                      Student, StudentGrade, Test)
from ..route_history import effective_routes

ROUTES = ["oranje", "geel", "blauw"]
DOMAINS = ["Algebra", "Meetkunde", "Rekenen", "Statistiek"]
LEVELS = ["reproductie", "verbinding", "reflectie"]
MAX_LINES = 400


class InputError(Exception):
    pass


# ── Minimal JSON Schema check (the subset the schemas below use) ───────────────

def check(value, schema, path="invoer"):
    t = schema.get("type")
    if t == "object":
        if not isinstance(value, dict):
            raise InputError(f"{path} moet een object zijn.")
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value or value[key] is None:
                raise InputError(f"{path}.{key} ontbreekt.")
        if schema.get("additionalProperties") is False:
            extra = [k for k in value if k not in props]
            if extra:
                raise InputError(f"{path}: onbekend veld '{extra[0]}'. Toegestaan: {', '.join(props)}.")
        for key, sub in props.items():
            if key in value and value[key] is not None:
                check(value[key], sub, f"{path}.{key}")
    elif t == "array":
        if not isinstance(value, list):
            raise InputError(f"{path} moet een lijst zijn.")
        if len(value) < schema.get("minItems", 0):
            raise InputError(f"{path} moet minstens {schema['minItems']} item(s) hebben.")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            raise InputError(f"{path} mag hoogstens {schema['maxItems']} items hebben.")
        for i, item in enumerate(value):
            check(item, schema.get("items", {}), f"{path}[{i}]")
    elif t == "string":
        if not isinstance(value, str):
            raise InputError(f"{path} moet tekst zijn.")
        if len(value) < schema.get("minLength", 0):
            raise InputError(f"{path} mag niet leeg zijn.")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            raise InputError(f"{path} is te lang (max {schema['maxLength']} tekens).")
    elif t in ("integer", "number"):
        ok = isinstance(value, int) if t == "integer" else isinstance(value, (int, float))
        if isinstance(value, bool) or not ok:
            raise InputError(f"{path} moet een {'geheel ' if t == 'integer' else ''}getal zijn.")
        if "minimum" in schema and value < schema["minimum"]:
            raise InputError(f"{path} moet minstens {schema['minimum']} zijn.")
        if "maximum" in schema and value > schema["maximum"]:
            raise InputError(f"{path} mag hoogstens {schema['maximum']} zijn.")
    elif t == "boolean":
        if not isinstance(value, bool):
            raise InputError(f"{path} moet true of false zijn.")
    if "enum" in schema and value not in schema["enum"]:
        raise InputError(f"{path} moet een van deze zijn: {', '.join(map(str, schema['enum']))}.")


# ── Schemas ────────────────────────────────────────────────────────────────────

S_STR = lambda n, **kw: {"type": "string", "maxLength": n, **kw}  # noqa: E731
DATE = {"type": "string", "maxLength": 10, "description": "Datum JJJJ-MM-DD"}

VRAAG = {
    "type": "object",
    "additionalProperties": False,
    "required": ["bron_id", "omschrijving", "max_punten", "niveau"],
    "properties": {
        "bron_id": S_STR(200, minLength=1, description="Vaste eigen sleutel van deze vraag, bijv. 'H3-toets-A-1a'. Zelfde bron_id = wordt overgeslagen."),
        "titel": S_STR(20, description="Vraagnummer zoals op de toets, bijv. '1a'"),
        "omschrijving": S_STR(2000, minLength=1, description="Korte omschrijving van de vraag. LaTeX tussen $...$ mag."),
        "antwoord": S_STR(4000, description="Antwoordmodel / correctievoorschrift"),
        "max_punten": {"type": "integer", "minimum": 0, "maximum": 100},
        "routes": {"type": "array", "maxItems": 3, "minItems": 1, "items": {"type": "string", "enum": ROUTES},
                   "description": "Routes die deze vraag maken. Standaard alle drie."},
        "domein": {"type": "string", "enum": DOMAINS},
        "niveau": {"type": "string", "enum": LEVELS, "description": "Laag in de piramide van De Lange"},
        "leerdoel": S_STR(200, description="Naam van het leerdoel (nodig bij normering 'leerdoelen')"),
        "leerdoel_drempel": {"type": "integer", "minimum": 0, "maximum": 100,
                             "description": "Minimaal aantal punten om dit leerdoel te halen"},
    },
}

DREMPEL = {"type": "object", "additionalProperties": False, "required": ["beheerst", "expert"],
           "properties": {"beheerst": {"type": "number", "minimum": 0, "maximum": 100},
                          "expert": {"type": "number", "minimum": 0, "maximum": 100}}}

NORMERING = {
    "type": "object",
    "additionalProperties": False,
    "required": ["methode"],
    "description": "cijfer: cijfer = punten/max * vermenigvuldiger + plus (standaard 9 en 1). "
                   "punten: drempels per route in procenten. leerdoelen: drempels per route in aantal leerdoelen.",
    "properties": {
        "methode": {"type": "string", "enum": ["cijfer", "punten", "leerdoelen"]},
        "vermenigvuldiger": {"type": "number", "minimum": 0, "maximum": 100},
        "plus": {"type": "number", "minimum": -10, "maximum": 10},
        "drempels": {"type": "object", "additionalProperties": False,
                     "properties": {r: DREMPEL for r in ROUTES}},
    },
}

TOOLS = [
    {
        "name": "klassen_ophalen",
        "title": "Klassen ophalen",
        "description": "Klassen met leerjaar en aantal leerlingen. Met met_leerlingen: per leerling id, initialen en route "
                       "(nooit volledige namen). Regel: klas | leerjaar | aantal.",
        "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
            "klas": S_STR(20, description="Alleen deze klas, bijv. '2a'"),
            "met_leerlingen": {"type": "boolean"},
        }},
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "toetsen_ophalen",
        "title": "Toetsen ophalen",
        "description": "Toetsen met leerjaren, normering en aantal vragen. Regel: id | naam | leerjaren | normering | vragen | "
                       "versies | door claude. Met met_vragen ook elke vraag: vraag_id | titel | omschrijving | max | routes | "
                       "domein | niveau | leerdoel.",
        "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
            "toets_ids": {"type": "array", "maxItems": 50, "items": {"type": "integer", "minimum": 1}},
            "naam_bevat": S_STR(100),
            "leerjaar": S_STR(10, description="Leerjaargroep, bijv. '2' of '2mhv'"),
            "aangemaakt_sinds": DATE,
            "alleen_door_claude": {"type": "boolean"},
            "met_vragen": {"type": "boolean"},
        }},
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "resultaten_ophalen",
        "title": "Resultaten ophalen",
        "description": "Resultaten per toetsafname. Regel afname: afname_id | toets | klas | datum. Daaronder per leerling: "
                       "lln_id | initialen | route | versie | cijfer of niveau | punten. Met met_vraagscores ook punten per vraag. "
                       "Leerlingen alleen als initialen + klas; geen opmerkingen.",
        "inputSchema": {"type": "object", "additionalProperties": False, "properties": {
            "toets_id": {"type": "integer", "minimum": 1},
            "klas": S_STR(20),
            "leerling_id": {"type": "integer", "minimum": 1},
            "sinds": DATE,
            "met_vraagscores": {"type": "boolean"},
        }},
        "annotations": {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "toetsen_toevoegen",
        "title": "Toetsen toevoegen",
        "description": "Maak nieuwe toetsen aan (max 20 per keer, max 100 vragen per toets), elk met een vaste bron_id. "
                       "Een bron_id die al eerder gebruikt is wordt overgeslagen, ook als de toets inmiddels verwijderd is. "
                       "Een fout in een toets houdt de rest niet tegen. Antwoord: toegevoegd, dubbel, fout.",
        "inputSchema": {"type": "object", "additionalProperties": False, "required": ["toetsen"], "properties": {
            "toetsen": {"type": "array", "minItems": 1, "maxItems": 20, "items": {
                "type": "object", "additionalProperties": False, "required": ["bron_id", "naam"], "properties": {
                    "bron_id": S_STR(200, minLength=1, description="Vaste eigen sleutel, bijv. '2mhv-H3-kennisproef'"),
                    "naam": S_STR(200, minLength=1),
                    "leerjaren": {"type": "array", "maxItems": 10, "items": S_STR(10),
                                  "description": "Leerjaargroepen, bijv. ['2mhv']"},
                    "normering": NORMERING,
                    "vragen": {"type": "array", "maxItems": 100, "items": VRAAG},
                }}},
        }},
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
    {
        "name": "vragen_toevoegen",
        "title": "Vragen toevoegen",
        "description": "Voeg vragen toe aan een toets die Claude zelf aanmaakte, zolang er nog geen punten zijn ingevoerd "
                       "(max 100 per keer). Elke vraag heeft een vaste bron_id; dubbele worden overgeslagen. "
                       "Antwoord: toegevoegd, dubbel, fout.",
        "inputSchema": {"type": "object", "additionalProperties": False, "required": ["toets_id", "vragen"], "properties": {
            "toets_id": {"type": "integer", "minimum": 1},
            "vragen": {"type": "array", "minItems": 1, "maxItems": 100, "items": VRAAG},
        }},
        "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
    },
]
TOOL_BY_NAME = {t["name"]: t for t in TOOLS}


# ── Helpers ────────────────────────────────────────────────────────────────────

def initials(name: str) -> str:
    """'Anna de Vries' -> 'AdV'. Never the full name."""
    parts = [p for p in (name or "").replace("-", " ").split() if p]
    return "".join(p[0] for p in parts) or "?"


def line(*fields) -> str:
    """Compact line; empty fields are left out."""
    return " | ".join(str(f) for f in fields if f not in (None, "", [], False))


def parse_date(value: Optional[str], name: str) -> Optional[datetime]:
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        raise InputError(f"{name} moet een datum zijn als JJJJ-MM-DD.")


def claude_test_ids(db: DBSession) -> set:
    return {r.object_id for r in db.query(ClaudeItem).filter(ClaudeItem.kind == "toets").all() if r.object_id}


def grading_text(method, config) -> str:
    if not method:
        return "geen normering"
    if method == "cijfer":
        c = (config or {}).get("cijfer") or {}
        return f"cijfer x{c.get('multiplier', 9)}+{c.get('offset', 1)}"
    if method in ("points", "goals"):
        unit = "%" if method == "points" else " doelen"
        parts = []
        for r in ROUTES:
            c = (config or {}).get(r)
            if c:
                parts.append(f"{r} {c.get('beheerst')}/{c.get('expert')}{unit}")
        return ("punten " if method == "points" else "leerdoelen ") + ", ".join(parts)
    if method == "opdracht":
        return "grote opdracht"
    return method


def limit(lines: list) -> str:
    if len(lines) > MAX_LINES:
        lines = lines[:MAX_LINES] + [f"... ingekort tot {MAX_LINES} regels. Gebruik filters voor de rest."]
    return "\n".join(lines) if lines else "Niets gevonden."


# ── Reading ────────────────────────────────────────────────────────────────────

def klassen_ophalen(db: DBSession, args: dict) -> str:
    students = db.query(Student).order_by(Student.class_name, Student.name).all()
    if args.get("klas"):
        want = args["klas"].strip().lower()
        students = [s for s in students if s.class_name.lower() == want]
    levels = all_levels(db)
    by_class = {}
    for s in students:
        by_class.setdefault(s.class_name, []).append(s)
    lines = []
    for klas in sorted(by_class):
        lv = levels.get(klas)
        lines.append(line(klas, level_label(lv["leerjaar"], lv["niveaus"]) if lv else "", f"{len(by_class[klas])} lln"))
        if args.get("met_leerlingen"):
            for s in by_class[klas]:
                lines.append("  " + line(s.id, initials(s.name), s.route))
    return limit(lines)


def toetsen_ophalen(db: DBSession, args: dict) -> str:
    q = db.query(Test).order_by(Test.created_at.desc(), Test.id.desc())
    if args.get("toets_ids"):
        q = q.filter(Test.id.in_(args["toets_ids"]))
    since = parse_date(args.get("aangemaakt_sinds"), "aangemaakt_sinds")
    if since:
        q = q.filter(Test.created_at >= since)
    tests = q.all()
    if args.get("naam_bevat"):
        needle = args["naam_bevat"].lower()
        tests = [t for t in tests if needle in (t.name or "").lower()]
    if args.get("leerjaar"):
        want = args["leerjaar"].strip().lower()
        tests = [t for t in tests if any(lv == want or lv.startswith(want) and want.isdigit() for lv in (t.levels or []))]
    mine = claude_test_ids(db)
    if args.get("alleen_door_claude"):
        tests = [t for t in tests if t.id in mine]
    lines = []
    for t in tests:
        vs = V.test_versions(t)
        lines.append(line(t.id, t.name, ",".join(t.levels or []), grading_text(t.grading_method, t.grade_config),
                          f"{len(t.questions)} vragen", "versies " + "".join(vs) if len(vs) > 1 else "",
                          "door claude" if t.id in mine else ""))
        if args.get("met_vragen"):
            for v in vs:
                for qq in V.questions_of(t, v):
                    lines.append("  " + line(
                        qq.id, (f"{v}:" if len(vs) > 1 else "") + (qq.title or ""), (qq.description or "")[:200],
                        f"max {qq.max_score}", ",".join(qq.routes or []), qq.domain, qq.pyramid_level,
                        f"leerdoel {qq.learning_goal} (drempel {qq.learning_goal_threshold})" if qq.learning_goal else ""))
    return limit(lines)


def resultaten_ophalen(db: DBSession, args: dict) -> str:
    q = db.query(SessionModel).order_by(SessionModel.created_at.desc(), SessionModel.id.desc())
    if args.get("toets_id"):
        q = q.filter(SessionModel.test_id == args["toets_id"])
    if args.get("klas"):
        q = q.filter(SessionModel.class_name == args["klas"].strip())
    since = parse_date(args.get("sinds"), "sinds")
    if since:
        q = q.filter(SessionModel.created_at >= since)
    sessions = q.limit(200).all()
    only = args.get("leerling_id")
    with_scores = args.get("met_vraagscores")

    lines = []
    for s in sessions:
        test = s.test
        if test is None:
            continue
        scores = db.query(Score).filter(Score.session_id == s.id).all()
        grades = {g.student_id: g for g in db.query(StudentGrade).filter(StudentGrade.session_id == s.id).all()}
        student_ids = {sc.student_id for sc in scores} | set(grades)
        if only:
            if only not in student_ids:
                continue
            student_ids = {only}
        if not student_ids:
            continue
        students = db.query(Student).filter(Student.id.in_(student_ids)).all()
        students.sort(key=lambda st: (st.name or "").lower())
        routes = effective_routes(db, s.id, students)
        versions = V.session_versions(db, s.id)
        by_student = {}
        for sc in scores:
            by_student.setdefault(sc.student_id, {})[sc.question_id] = sc
        date = s.created_at.strftime("%Y-%m-%d") if s.created_at else ""
        lines.append(line(f"afname {s.id}", f"toets {test.id} {test.name}", f"klas {s.class_name}", date))
        for st in students:
            route = routes.get(st.id, st.route)
            version = versions.get(st.id, V.BASE)
            qs = [qq for qq in V.questions_of(test, version) if route in (qq.routes or [])]
            mine = by_student.get(st.id, {})
            counted = [qq for qq in qs if qq.id in mine and not mine[qq.id].excluded and mine[qq.id].points is not None]
            pts = f"{sum(mine[qq.id].points for qq in counted)}/{sum(qq.max_score for qq in counted)} pt" if counted else ""
            g = grades.get(st.id)
            grade = g.grade.replace("_", " ") if g and g.grade else ""
            parts = ["  " + line(st.id, initials(st.name), route, f"versie {version}" if V.has_versions(test) else "",
                                 grade, pts)]
            if with_scores and qs:
                cells = []
                for i, qq in enumerate(qs, 1):
                    sc = mine.get(qq.id)
                    val = "-" if sc is None or sc.excluded or sc.points is None else str(sc.points)
                    cells.append(f"{qq.title or i}={val}/{qq.max_score}")
                parts.append("vragen: " + " ".join(cells))
            lines.append(" | ".join(parts))
    return limit(lines)


# ── Adding ─────────────────────────────────────────────────────────────────────

def _grading(norm: Optional[dict]):
    if not norm:
        return None, None
    method = norm["methode"]
    if method == "cijfer":
        return "cijfer", {"cijfer": {"multiplier": norm.get("vermenigvuldiger", 9), "offset": norm.get("plus", 1)}}
    drempels = norm.get("drempels") or {}
    if not drempels:
        raise InputError(f"normering '{method}' heeft drempels per route nodig.")
    for r, d in drempels.items():
        if d["expert"] < d["beheerst"]:
            raise InputError(f"drempel van {r}: expert moet minstens beheerst zijn.")
    return ("points" if method == "punten" else "goals"), {r: dict(d) for r, d in drempels.items()}


def _new_question(test_id: int, order: int, v: dict) -> Question:
    if v.get("leerdoel_drempel") is not None and not v.get("leerdoel"):
        raise InputError("leerdoel_drempel zonder leerdoel.")
    if v.get("leerdoel_drempel") is not None and v["leerdoel_drempel"] > v["max_punten"]:
        raise InputError("leerdoel_drempel is hoger dan max_punten.")
    routes = [r for r in ROUTES if r in (v.get("routes") or ROUTES)]
    return Question(test_id=test_id, order=order, title=(v.get("titel") or None), description=v["omschrijving"],
                    answer=v.get("antwoord") or "", max_score=v["max_punten"], routes=routes,
                    domain=v.get("domein") or "", pyramid_level=v["niveau"], learning_goal=v.get("leerdoel") or None,
                    learning_goal_threshold=v.get("leerdoel_drempel") if v.get("leerdoel") else None)


def _seen(db: DBSession, kind: str, bron_id: str) -> bool:
    return db.query(ClaudeItem).filter(ClaudeItem.kind == kind, ClaudeItem.bron_id == bron_id).first() is not None


def _add_questions(db: DBSession, test: Test, vragen: list, start_order: int, out: dict, prefix: str = "") -> int:
    order = start_order
    batch = set()
    for i, v in enumerate(vragen):
        label = f"{prefix}vraag {v.get('titel') or i + 1} ({v['bron_id']})"
        if v["bron_id"] in batch or _seen(db, "vraag", v["bron_id"]):
            out["dubbel"].append(label)
            continue
        try:
            qq = _new_question(test.id, order, v)  # checks everything before adding
        except InputError as e:
            out["fout"].append(f"{label}: {e}")
            continue
        db.add(qq)
        db.flush()
        db.add(ClaudeItem(kind="vraag", bron_id=v["bron_id"], object_id=qq.id, test_id=test.id))
        batch.add(v["bron_id"])
        order += 1
        out["vragen"] += 1
    return order


def toetsen_toevoegen(db: DBSession, args: dict) -> str:
    out = {"toegevoegd": [], "dubbel": [], "fout": [], "vragen": 0}
    batch = set()
    for t in args["toetsen"]:
        label = f"{t['naam']} ({t['bron_id']})"
        if t["bron_id"] in batch or _seen(db, "toets", t["bron_id"]):
            out["dubbel"].append(label)
            continue
        try:
            method, config = _grading(t.get("normering"))
            levels = clean_labels(t.get("leerjaren"))
            bad = [lv for lv in (t.get("leerjaren") or []) if lv.strip().lower() not in levels]
            if bad:
                raise InputError(f"onbekende leerjaargroep '{bad[0]}' (gebruik bijv. '2' of '2mhv').")
        except InputError as e:
            out["fout"].append(f"{label}: {e}")
            continue
        test = Test(name=t["naam"], grading_method=method, grade_config=config, levels=levels or [])
        db.add(test)
        db.flush()
        db.add(ClaudeItem(kind="toets", bron_id=t["bron_id"], object_id=test.id, test_id=test.id))
        batch.add(t["bron_id"])
        _add_questions(db, test, t.get("vragen") or [], 0, out, prefix=f"{t['naam']}: ")
        out["toegevoegd"].append(f"{test.id} {t['naam']}")
    db.add(ClaudeLog(actor="claude", action="toetsen_toevoegen",
                     details={k: out[k] for k in ("toegevoegd", "dubbel", "fout", "vragen")}))
    db.commit()
    return _report(out)


def vragen_toevoegen(db: DBSession, args: dict) -> str:
    test = db.query(Test).filter(Test.id == args["toets_id"]).first()
    if test is None:
        raise InputError(f"toets {args['toets_id']} bestaat niet.")
    if test.id not in claude_test_ids(db):
        raise InputError(f"toets {test.id} is niet door Claude aangemaakt; daar mag Claude geen vragen aan toevoegen.")
    if test.grading_method == "opdracht":
        raise InputError("dit is een grote opdracht; daar kunnen geen vragen bij.")
    graded = (db.query(Score).join(Question, Score.question_id == Question.id)
              .filter(Question.test_id == test.id, Score.points.isnot(None)).count())
    if graded:
        raise InputError(f"toets {test.id} heeft al ingevoerde punten; er kunnen geen vragen meer bij.")
    out = {"toegevoegd": [], "dubbel": [], "fout": [], "vragen": 0}
    start = max([qq.order or 0 for qq in V.questions_of(test, V.BASE)] or [-1]) + 1
    _add_questions(db, test, args["vragen"], start, out)
    db.add(ClaudeLog(actor="claude", action="vragen_toevoegen",
                     details={"toets": test.id, "vragen": out["vragen"], "dubbel": out["dubbel"], "fout": out["fout"]}))
    db.commit()
    return _report(out, toets=test)


def _report(out: dict, toets: Optional[Test] = None) -> str:
    lines = []
    if toets is None:
        lines.append(f"toegevoegd: {len(out['toegevoegd'])} toets(en), {out['vragen']} vragen")
        lines += [f"  {t}" for t in out["toegevoegd"]]
    else:
        lines.append(f"toegevoegd: {out['vragen']} vragen aan toets {toets.id} {toets.name}")
    lines.append(f"dubbel (overgeslagen): {len(out['dubbel'])}")
    lines += [f"  {d}" for d in out["dubbel"]]
    lines.append(f"fout: {len(out['fout'])}")
    lines += [f"  {f}" for f in out["fout"]]
    return "\n".join(lines)


HANDLERS = {
    "klassen_ophalen": klassen_ophalen,
    "toetsen_ophalen": toetsen_ophalen,
    "resultaten_ophalen": resultaten_ophalen,
    "toetsen_toevoegen": toetsen_toevoegen,
    "vragen_toevoegen": vragen_toevoegen,
}


def call(db: DBSession, name: str, args) -> tuple:
    """(text, is_error)"""
    tool = TOOL_BY_NAME.get(name)
    if tool is None:
        return f"Onbekende tool '{name}'. Beschikbaar: {', '.join(TOOL_BY_NAME)}.", True
    if args is None:
        args = {}
    try:
        check(args, tool["inputSchema"], "invoer")
        text = HANDLERS[name](db, args)
    except InputError as e:
        db.rollback()
        return f"Fout: {e}", True
    if tool["annotations"]["readOnlyHint"]:
        db.add(ClaudeLog(actor="claude", action=name, details={k: v for k, v in args.items()}))
        db.commit()
    return text, False
