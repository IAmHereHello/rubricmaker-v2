"""Small OAuth 2.1 authorization server for the Claude-connector.

Routes (the paths matter for Cloudflare, see docs/claude-connector.md):
  /.well-known/oauth-protected-resource[/mcp]    open for Anthropic (bypass)
  /.well-known/oauth-authorization-server[/mcp]  open for Anthropic (bypass)
  /mcp/oauth/register                            open for Anthropic (bypass)
  /mcp/oauth/token                               open for Anthropic (bypass)
  /oauth/authorize                               stays behind the Cloudflare Access login

Codes and tokens are stored only as sha256 hashes. Nonces of the consent form and the
counters of failed attempts live in memory: the API runs as one process (see
deploy/rubricmaker-api.service), and losing them on a restart is harmless.
"""
import base64
import hashlib
import html
import json
import secrets
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import parse_qs, urlencode, urlsplit

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response
from sqlalchemy.orm import Session as DBSession

from ..database import get_db
from ..models import ClaudeLog, OAuthClient, OAuthCode, OAuthToken
from . import access
from .config import SCOPE, Settings, get_settings

router = APIRouter(include_in_schema=False)

CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback"
LOOPBACK_HOSTS = ("localhost", "127.0.0.1")
MAX_CLIENTS = 20
CODE_TTL = timedelta(minutes=10)
ACCESS_TTL = timedelta(hours=1)
REFRESH_TTL = timedelta(days=90)
NONCE_TTL = 15 * 60
FAIL_LIMIT = 20
FAIL_WINDOW = 10 * 60
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}


# ── Helpers ────────────────────────────────────────────────────────────────────

def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def pkce_s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii", "ignore")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def log(db: DBSession, actor: str, action: str, details: Optional[dict] = None) -> None:
    db.add(ClaudeLog(actor=actor, action=action, details=details))


def client_ip(request: Request) -> str:
    # Cloudflare sets cf-connecting-ip and overwrites any value a caller sends.
    ip = request.headers.get("cf-connecting-ip")
    if ip:
        return ip.strip()
    return request.client.host if request.client else "?"


class FailLimiter:
    """At most FAIL_LIMIT failed attempts per IP in FAIL_WINDOW seconds, then 429."""

    def __init__(self):
        self.fails = {}

    def _recent(self, ip: str) -> deque:
        q = self.fails.setdefault(ip, deque())
        cutoff = time.monotonic() - FAIL_WINDOW
        while q and q[0] < cutoff:
            q.popleft()
        return q

    def blocked(self, ip: str) -> bool:
        return len(self._recent(ip)) >= FAIL_LIMIT

    def fail(self, ip: str) -> None:
        self._recent(ip).append(time.monotonic())
        if len(self.fails) > 10000:  # keep memory bounded
            self.fails.clear()

    def reset(self) -> None:
        self.fails.clear()


limiter = FailLimiter()
_nonces = {}


def too_many() -> JSONResponse:
    return JSONResponse({"error": "too_many_requests",
                         "error_description": "Te veel mislukte pogingen. Probeer het over 10 minuten opnieuw."},
                        status_code=429, headers={**NO_STORE, "Retry-After": "600"})


def disabled() -> JSONResponse:
    return JSONResponse({"detail": "Not Found"}, status_code=404)


def is_loopback(uri: str) -> bool:
    try:
        p = urlsplit(uri)
        p.port  # raises on a bad port
    except ValueError:
        return False
    return (p.scheme == "http" and p.hostname in LOOPBACK_HOSTS and p.path == "/callback"
            and not p.query and not p.fragment and not p.username and not p.password)


def allowed_redirect(uri) -> bool:
    return isinstance(uri, str) and (uri == CLAUDE_CALLBACK or is_loopback(uri))


def redirect_matches(registered: list, uri: str) -> bool:
    """Exact match; for loopback (Claude Code) the port is ignored."""
    if uri in registered:
        return True
    if not is_loopback(uri):
        return False
    host = urlsplit(uri).hostname
    return any(is_loopback(r) and urlsplit(r).hostname == host for r in registered)


async def form_body(request: Request) -> dict:
    raw = (await request.body()).decode("utf-8", "replace")
    ctype = request.headers.get("content-type", "")
    if "json" in ctype:
        try:
            data = json.loads(raw)
            return {k: str(v) for k, v in data.items()} if isinstance(data, dict) else {}
        except ValueError:
            return {}
    return {k: v[0] for k, v in parse_qs(raw, keep_blank_values=True).items()}


# ── Discovery ──────────────────────────────────────────────────────────────────

def protected_resource(settings: Settings) -> dict:
    return {
        "resource": settings.resource,
        "authorization_servers": [settings.public_url],
        "scopes_supported": [SCOPE],
        "bearer_methods_supported": ["header"],
        "resource_name": "Rubricmaker",
    }


def authorization_server(settings: Settings) -> dict:
    base = settings.public_url
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/mcp/oauth/token",
        "registration_endpoint": f"{base}/mcp/oauth/register",
        "scopes_supported": [SCOPE],
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none"],
        "authorization_response_iss_parameter_supported": True,
    }


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp")
def well_known_resource():
    settings = get_settings()
    if not settings:
        return disabled()
    return JSONResponse(protected_resource(settings))


@router.get("/.well-known/oauth-authorization-server")
@router.get("/.well-known/oauth-authorization-server/mcp")
def well_known_server():
    settings = get_settings()
    if not settings:
        return disabled()
    return JSONResponse(authorization_server(settings))


# ── Dynamic client registration ────────────────────────────────────────────────

def _reg_error(desc: str, ip: str) -> JSONResponse:
    limiter.fail(ip)
    return JSONResponse({"error": "invalid_client_metadata", "error_description": desc},
                        status_code=400, headers=NO_STORE)


@router.post("/mcp/oauth/register")
async def register(request: Request, db: DBSession = Depends(get_db)):
    settings = get_settings()
    if not settings:
        return disabled()
    ip = client_ip(request)
    if limiter.blocked(ip):
        return too_many()
    try:
        data = json.loads(await request.body() or b"{}")
    except ValueError:
        return _reg_error("Geen geldige JSON.", ip)
    if not isinstance(data, dict):
        return _reg_error("Geen geldige JSON.", ip)
    uris = data.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > 5:
        return _reg_error("redirect_uris ontbreekt.", ip)
    for uri in uris:
        if not allowed_redirect(uri):
            limiter.fail(ip)
            return JSONResponse({"error": "invalid_redirect_uri",
                                 "error_description": "Dit redirect-adres is niet toegestaan."},
                                status_code=400, headers=NO_STORE)
    method = data.get("token_endpoint_auth_method", "none")
    if method != "none":
        return _reg_error("Alleen token_endpoint_auth_method 'none' wordt ondersteund.", ip)
    grants = data.get("grant_types") or ["authorization_code", "refresh_token"]
    if not isinstance(grants, list) or not set(grants) <= {"authorization_code", "refresh_token"}:
        return _reg_error("Alleen authorization_code en refresh_token worden ondersteund.", ip)
    rtypes = data.get("response_types") or ["code"]
    if rtypes != ["code"]:
        return _reg_error("Alleen response_type 'code' wordt ondersteund.", ip)
    name = data.get("client_name")
    name = name[:100] if isinstance(name, str) else ""

    client = OAuthClient(client_id=secrets.token_urlsafe(24), client_name=name, redirect_uris=list(dict.fromkeys(uris)))
    db.add(client)
    db.flush()
    # Keep at most MAX_CLIENTS: claude.ai registers a new client on every fresh connection.
    old = db.query(OAuthClient).order_by(OAuthClient.created_at.desc(), OAuthClient.id.desc()).offset(MAX_CLIENTS).all()
    for c in old:
        _remove_client(db, c.client_id)
    log(db, "systeem", "client geregistreerd", {"client": name or "?", "redirect": uris[0][:100]})
    db.commit()
    return JSONResponse({
        "client_id": client.client_id,
        "client_id_issued_at": int(time.time()),
        "client_name": name,
        "redirect_uris": client.redirect_uris,
        "grant_types": grants,
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
        "scope": SCOPE,
    }, status_code=201, headers=NO_STORE)


def _remove_client(db: DBSession, client_id: str) -> None:
    db.query(OAuthToken).filter(OAuthToken.client_id == client_id).delete()
    db.query(OAuthCode).filter(OAuthCode.client_id == client_id).delete()
    db.query(OAuthClient).filter(OAuthClient.client_id == client_id).delete()


# ── Consent page ───────────────────────────────────────────────────────────────

PAGE_HEAD = """<!DOCTYPE html><html lang="nl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{title}</title>
<style>body{{font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px;color:#222}}
h1{{font-size:1.4em}} .box{{border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:12px 0}}
.ok li::marker{{content:"✓  ";color:#1a7f37}} .no li::marker{{content:"✗  ";color:#b42318}}
.warn{{background:#fff4e5;border-color:#f5a623}} button{{font-size:1em;padding:10px 20px;border-radius:6px;
border:1px solid #888;cursor:pointer;margin-right:8px}} .allow{{background:#1a7f37;color:#fff;border-color:#1a7f37}}
</style></head><body>"""

HEADERS_PAGE = {**NO_STORE, "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"}


def page(title: str, body: str, status: int = 200, head: str = "") -> HTMLResponse:
    top = PAGE_HEAD.format(title=html.escape(title)).replace("</head>", head + "</head>")
    return HTMLResponse(top + body + "</body></html>", status_code=status, headers=HEADERS_PAGE)


def go_back_page(url: str, allowed: bool) -> HTMLResponse:
    """Send the browser back to Claude with a page instead of a 302.

    Chrome applies the CSP rule form-action to every redirect that follows a form post, so a
    302 to claude.ai (or on to claude.com or the desktop app) is silently blocked. A meta
    refresh is a new navigation and is not affected.
    """
    link = html.escape(url, quote=True)
    title = "Toegestaan" if allowed else "Geweigerd"
    return page(title, f'<h1>{title}</h1><p>Je gaat nu terug naar Claude. Gebeurt er niets? '
                       f'<a href="{link}">Ga verder naar Claude</a></p>',
                head=f'<meta http-equiv="refresh" content="0;url={link}">')


def error_page(text: str, status: int = 400) -> HTMLResponse:
    return page("Koppelen niet gelukt", f"<h1>Koppelen niet gelukt</h1><p>{html.escape(text)}</p>", status)


def _check_owner(request: Request, settings: Settings) -> Optional[HTMLResponse]:
    email = access.access_email(request, settings)
    if email is None:
        return error_page("Je bent niet ingelogd via Cloudflare Access. Open deze pagina via het "
                          "gewone adres van Rubricmaker.", 403)
    if email != settings.owner_email:
        return error_page("Alleen de eigenaar van deze Rubricmaker mag Claude koppelen.", 403)
    return None


def _validate_authorize(params: dict, db: DBSession, settings: Settings):
    """(client, error text)"""
    client_id = params.get("client_id") or ""
    client = db.query(OAuthClient).filter(OAuthClient.client_id == client_id).first() if client_id else None
    if client is None:
        return None, "Onbekende koppeling (client_id). Begin opnieuw in Claude."
    uri = params.get("redirect_uri") or ""
    if not redirect_matches(client.redirect_uris or [], uri):
        return None, "Het terugstuuradres hoort niet bij deze koppeling."
    if params.get("response_type") != "code":
        return None, "Alleen response_type=code wordt ondersteund."
    challenge = params.get("code_challenge") or ""
    if params.get("code_challenge_method") != "S256" or not (43 <= len(challenge) <= 128):
        return None, "PKCE met S256 is verplicht."
    resource = params.get("resource")
    if resource and resource.rstrip("/") != settings.resource:
        return None, "Deze koppeling is voor een ander adres bedoeld."
    scopes = (params.get("scope") or SCOPE).split()
    if any(s not in (SCOPE, "offline_access") for s in scopes):
        return None, "Onbekende scope gevraagd."
    return client, None


ALLOWED = [
    "Je klassen bekijken, met leerlingen alleen als initialen en route",
    "Je toetsen met vragen, routes en normering bekijken",
    "Resultaten bekijken: cijfer of niveau en punten per leerling",
    "Nieuwe toetsen aanmaken met vragen, routes en normering",
    "Vragen toevoegen aan toetsen die Claude zelf aanmaakte (zolang er nog niet is nagekeken)",
]
NOT_ALLOWED = [
    "Volledige namen van leerlingen zien",
    "Opmerkingen per leerling of gespreksnotities zien",
    "Iets verwijderen",
    "Scores of cijfers invoeren of wijzigen",
    "Jouw bestaande toetsen wijzigen",
]


@router.get("/oauth/authorize")
def authorize_page(request: Request, db: DBSession = Depends(get_db)):
    settings = get_settings()
    if not settings:
        return disabled()
    denied = _check_owner(request, settings)
    if denied:
        return denied
    params = {k: v for k, v in request.query_params.items()}
    client, err = _validate_authorize(params, db, settings)
    if err:
        return error_page(err)

    for n in [n for n, (_, exp) in _nonces.items() if exp < time.time()]:
        _nonces.pop(n, None)
    if len(_nonces) > 200:
        _nonces.clear()
    nonce = secrets.token_urlsafe(24)
    _nonces[nonce] = (params, time.time() + NONCE_TTL)

    host = urlsplit(params["redirect_uri"]).hostname or "?"
    warn = ""
    if is_loopback(params["redirect_uri"]):
        warn = ('<div class="box warn">Deze koppeling stuurt je terug naar een programma op deze computer '
                f'({html.escape(host)}), bijvoorbeeld Claude Code. Sta dit alleen toe als je dat zelf net hebt gestart.</div>')
    ok = "".join(f"<li>{html.escape(t)}</li>" for t in ALLOWED)
    no = "".join(f"<li>{html.escape(t)}</li>" for t in NOT_ALLOWED)
    name = html.escape(client.client_name or "Claude")
    body = f"""<h1>Claude koppelen aan Rubricmaker?</h1>
<p><b>{name}</b> vraagt toegang. Na toestaan ga je terug naar <b>{html.escape(host)}</b>.</p>
{warn}
<div class="box ok"><b>Claude mag:</b><ul>{ok}</ul></div>
<div class="box no"><b>Claude mag niet:</b><ul>{no}</ul></div>
<p>Alles wat Claude doet komt in het logboek. Intrekken kan altijd met
<code>bash deploy/claude-connector.sh intrekken</code> op de Pi.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="nonce" value="{nonce}">
<button class="allow" type="submit" name="keuze" value="toestaan">Toestaan</button>
<button type="submit" name="keuze" value="weigeren">Weigeren</button>
</form>"""
    return page("Claude koppelen", body)


@router.post("/oauth/authorize")
async def authorize_decide(request: Request, db: DBSession = Depends(get_db)):
    settings = get_settings()
    if not settings:
        return disabled()
    denied = _check_owner(request, settings)
    if denied:
        return denied
    form = await form_body(request)
    entry = _nonces.pop(form.get("nonce") or "", None)
    if entry is None or entry[1] < time.time():
        return error_page("Deze pagina is verlopen of al gebruikt. Begin opnieuw in Claude.")
    params = entry[0]
    client, err = _validate_authorize(params, db, settings)
    if err:
        return error_page(err)

    back = {"iss": settings.public_url}
    if params.get("state") is not None:
        back["state"] = params["state"]
    if form.get("keuze") != "toestaan":
        log(db, "eigenaar", "koppeling geweigerd", {"client": client.client_name})
        db.commit()
        back["error"] = "access_denied"
    else:
        code = secrets.token_urlsafe(32)
        db.add(OAuthCode(code_hash=sha256(code), client_id=client.client_id, redirect_uri=params["redirect_uri"],
                         code_challenge=params["code_challenge"], scope=SCOPE, expires_at=utcnow() + CODE_TTL))
        log(db, "eigenaar", "koppeling toegestaan", {"client": client.client_name})
        db.commit()
        back["code"] = code
    sep = "&" if "?" in params["redirect_uri"] else "?"
    return go_back_page(params["redirect_uri"] + sep + urlencode(back), "code" in back)


# ── Token endpoint ─────────────────────────────────────────────────────────────

def token_error(error: str, desc: str, ip: str, status: int = 400) -> JSONResponse:
    limiter.fail(ip)
    return JSONResponse({"error": error, "error_description": desc}, status_code=status, headers=NO_STORE)


def revoke_client_tokens(db: DBSession, client_id: str) -> int:
    n = (db.query(OAuthToken)
         .filter(OAuthToken.client_id == client_id, OAuthToken.revoked.is_(False))
         .update({OAuthToken.revoked: True}, synchronize_session=False))
    db.query(OAuthCode).filter(OAuthCode.client_id == client_id).delete()
    return n


def issue_tokens(db: DBSession, client_id: str, scope: str) -> dict:
    access_token = secrets.token_urlsafe(32)
    refresh_token = secrets.token_urlsafe(48)
    now = utcnow()
    db.add(OAuthToken(token_hash=sha256(access_token), kind="access", client_id=client_id, scope=scope,
                      expires_at=now + ACCESS_TTL))
    db.add(OAuthToken(token_hash=sha256(refresh_token), kind="refresh", client_id=client_id, scope=scope,
                      expires_at=now + REFRESH_TTL))
    # Tidy up: expired tokens and codes are never needed again.
    db.query(OAuthToken).filter(OAuthToken.expires_at < now - timedelta(days=1)).delete()
    db.query(OAuthCode).filter(OAuthCode.expires_at < now - timedelta(days=1)).delete()
    return {"access_token": access_token, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
            "refresh_token": refresh_token, "scope": scope}


@router.post("/mcp/oauth/token")
async def token(request: Request, db: DBSession = Depends(get_db)):
    settings = get_settings()
    if not settings:
        return disabled()
    ip = client_ip(request)
    if limiter.blocked(ip):
        return too_many()
    form = await form_body(request)
    grant = form.get("grant_type")
    client_id = form.get("client_id") or ""
    client = db.query(OAuthClient).filter(OAuthClient.client_id == client_id).first() if client_id else None
    if client is None:
        return token_error("invalid_client", "Onbekende client_id.", ip, 401)

    if grant == "authorization_code":
        code = form.get("code") or ""
        row = db.query(OAuthCode).filter(OAuthCode.code_hash == sha256(code)).first() if code else None
        if row is None or row.client_id != client.client_id:
            return token_error("invalid_grant", "Ongeldige code.", ip)
        if row.used:
            # A code used twice may be stolen: withdraw everything this client got.
            revoke_client_tokens(db, client.client_id)
            log(db, "systeem", "code hergebruikt, tokens ingetrokken", {"client": client.client_name})
            db.commit()
            return token_error("invalid_grant", "Code is al gebruikt.", ip)
        if row.expires_at < utcnow():
            return token_error("invalid_grant", "Code is verlopen.", ip)
        if form.get("redirect_uri") != row.redirect_uri:
            return token_error("invalid_grant", "redirect_uri klopt niet.", ip)
        verifier = form.get("code_verifier") or ""
        if not (43 <= len(verifier) <= 128) or not secrets.compare_digest(pkce_s256(verifier), row.code_challenge):
            return token_error("invalid_grant", "PKCE-controle mislukt.", ip)
        row.used = True
        body = issue_tokens(db, client.client_id, row.scope or SCOPE)
        db.commit()
        return JSONResponse(body, headers=NO_STORE)

    if grant == "refresh_token":
        rt = form.get("refresh_token") or ""
        row = db.query(OAuthToken).filter(OAuthToken.token_hash == sha256(rt), OAuthToken.kind == "refresh").first() if rt else None
        if row is None or row.client_id != client.client_id:
            return token_error("invalid_grant", "Ongeldig verversingstoken.", ip)
        if row.used or row.revoked:
            if row.used and not row.revoked:
                # Old refresh token used again: possibly stolen. Withdraw all tokens of this client.
                revoke_client_tokens(db, client.client_id)
                log(db, "systeem", "oud verversingstoken hergebruikt, alles ingetrokken", {"client": client.client_name})
                db.commit()
            return token_error("invalid_grant", "Verversingstoken is niet meer geldig.", ip)
        if row.expires_at < utcnow():
            return token_error("invalid_grant", "Verversingstoken is verlopen.", ip)
        row.used = True
        body = issue_tokens(db, client.client_id, row.scope or SCOPE)
        db.commit()
        return JSONResponse(body, headers=NO_STORE)

    return token_error("unsupported_grant_type", "Alleen authorization_code en refresh_token.", ip)


# ── Checking a bearer token (used by /mcp) ─────────────────────────────────────

def valid_access_token(db: DBSession, raw: str) -> Optional[OAuthToken]:
    if not raw:
        return None
    row = db.query(OAuthToken).filter(OAuthToken.token_hash == sha256(raw), OAuthToken.kind == "access").first()
    if row is None or row.revoked or row.expires_at < utcnow():
        return None
    return row


def revoke_all(db: DBSession) -> int:
    """Withdraw every koppeling: all tokens, codes and registered clients."""
    n = db.query(OAuthClient).count()
    db.query(OAuthToken).delete()
    db.query(OAuthCode).delete()
    db.query(OAuthClient).delete()
    log(db, "eigenaar", "alle koppelingen ingetrokken", {"clients": n})
    db.commit()
    _nonces.clear()
    return n
