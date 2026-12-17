"""MCP endpoint: POST /mcp (and /mcp/), Streamable HTTP without sessions, plain JSON answers.

GET and DELETE give 405. Notifications (no id) get 202 without a body. Batches are supported.
Without a valid access token the answer is 401 with a WWW-Authenticate header that points
Claude to the OAuth discovery document.
"""
import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy.orm import Session as DBSession

from ..database import get_db
from . import oauth, tools
from .config import SCOPE, get_settings

router = APIRouter(include_in_schema=False)

PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
SERVER_INFO = {"name": "rubricmaker", "title": "Rubricmaker", "version": "1.0.0"}

INSTRUCTIONS = """Rubricmaker: nakijk- en rubricprogramma van een wiskundedocent (Nederlands voortgezet onderwijs).
Werkwijze:
1) Lees eerst wat er is: toetsen_ophalen (filters gebruiken), klassen_ophalen of resultaten_ophalen.
2) Nieuwe toetsen: toetsen_toevoegen met alles tegelijk en altijd een vaste bron_id per toets en per vraag. De app slaat dubbele bron_id's over, ook als de docent het item zelf verwijderd heeft; probeer het dan niet opnieuw onder een andere bron_id.
3) Vragen bijvoegen kan alleen bij toetsen die Claude zelf maakte en waar nog geen punten zijn ingevoerd (vragen_toevoegen).
4) Verwijderen, scores invoeren en bestaande toetsen van de docent wijzigen kan niet. Vraag de docent dat zelf te doen.
Privacy: leerlingen alleen met initialen en klas noemen, nooit proberen volledige namen te achterhalen. Geen gezondheids- of zorginformatie vastleggen of afleiden. Resultaten niet buiten het gesprek delen."""


def rpc_result(msg_id, result):
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def rpc_error(msg_id, code, message):
    return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def unauthorized(settings, with_error: bool) -> Response:
    value = f'Bearer resource_metadata="{settings.resource_metadata_url}", scope="{SCOPE}"'
    if with_error:
        value += ', error="invalid_token", error_description="Token ongeldig of verlopen"'
    return JSONResponse({"error": "invalid_token" if with_error else "unauthorized"}, status_code=401,
                        headers={"WWW-Authenticate": value, "Cache-Control": "no-store"})


def handle(db: DBSession, msg):
    """One JSON-RPC message -> response dict, or None for a notification."""
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return rpc_error(msg.get("id") if isinstance(msg, dict) else None, -32600, "Invalid Request")
    method = msg.get("method")
    is_request = "id" in msg
    if not isinstance(method, str):
        # A response from the client (we never ask anything) or garbage.
        return rpc_error(msg.get("id"), -32600, "Invalid Request") if is_request and "result" not in msg and "error" not in msg else None
    if not is_request:
        return None  # notifications/initialized, notifications/cancelled ...
    msg_id = msg["id"]
    params = msg.get("params") or {}
    if not isinstance(params, dict):
        return rpc_error(msg_id, -32602, "params moet een object zijn")

    if method == "initialize":
        asked = params.get("protocolVersion")
        version = asked if asked in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0]
        return rpc_result(msg_id, {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": False}, "resources": {"listChanged": False},
                             "prompts": {"listChanged": False}},
            "serverInfo": SERVER_INFO,
            "instructions": INSTRUCTIONS,
        })
    if method == "ping":
        return rpc_result(msg_id, {})
    if method == "tools/list":
        return rpc_result(msg_id, {"tools": tools.TOOLS})
    if method == "tools/call":
        name = params.get("name")
        args = params.get("arguments")
        if not isinstance(name, str):
            return rpc_result(msg_id, {"content": [{"type": "text", "text": "Fout: name ontbreekt."}], "isError": True})
        text, is_error = tools.call(db, name, args)
        return rpc_result(msg_id, {"content": [{"type": "text", "text": text}], "isError": is_error})
    if method == "resources/list":
        return rpc_result(msg_id, {"resources": []})
    if method == "resources/templates/list":
        return rpc_result(msg_id, {"resourceTemplates": []})
    if method == "prompts/list":
        return rpc_result(msg_id, {"prompts": []})
    return rpc_error(msg_id, -32601, f"Method not found: {method}")


@router.post("/mcp")
@router.post("/mcp/")
async def mcp_post(request: Request, db: DBSession = Depends(get_db)):
    settings = get_settings()
    if not settings:
        return oauth.disabled()
    ip = oauth.client_ip(request)
    if oauth.limiter.blocked(ip):
        return oauth.too_many()
    auth = request.headers.get("authorization", "")
    raw = auth[7:].strip() if auth[:7].lower() == "bearer " else ""
    if oauth.valid_access_token(db, raw) is None:
        if raw:
            oauth.limiter.fail(ip)
        return unauthorized(settings, with_error=bool(raw))

    try:
        payload = json.loads(await request.body())
    except ValueError:
        return JSONResponse(rpc_error(None, -32700, "Parse error"), status_code=400)

    if isinstance(payload, list):
        if not payload:
            return JSONResponse(rpc_error(None, -32600, "Invalid Request"), status_code=400)
        out = [r for r in (handle(db, m) for m in payload[:100]) if r is not None]
        return JSONResponse(out) if out else Response(status_code=202)
    result = handle(db, payload)
    if result is None:
        return Response(status_code=202)
    return JSONResponse(result)


@router.get("/mcp")
@router.get("/mcp/")
@router.delete("/mcp")
@router.delete("/mcp/")
def mcp_other():
    if not get_settings():
        return oauth.disabled()
    return Response(status_code=405, headers={"Allow": "POST"})
