"""Claude-connector (MCP + OAuth). Run from the repo root: python -m pytest backend/tests"""
import base64
import hashlib
import html
import re
import secrets
import time
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend import models
from backend.connector import access, oauth, tools
from backend.connector.config import Settings, set_override
from backend.database import Base, get_db
from backend.main import app

BASE = "https://rubric.example"
OWNER = "eigenaar@school.nl"
TEAM = "team.cloudflareaccess.com"
AUD = "aud-tag-123"
CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback"
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def access_jwt(email=OWNER, aud=AUD, iss=f"https://{TEAM}", key=KEY, exp=300):
    now = int(time.time())
    return jwt.encode({"email": email, "aud": [aud], "iss": iss, "iat": now, "exp": now + exp}, key, algorithm="RS256")


@pytest.fixture
def client(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Local = sessionmaker(bind=engine)

    def override():
        db = Local()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    set_override(Settings(public_url=BASE, owner_email=OWNER, team_domain=TEAM, access_aud=AUD))
    monkeypatch.setattr(access, "key_for", lambda token, settings: KEY.public_key())
    oauth.limiter.reset()
    oauth._nonces.clear()
    c = TestClient(app, base_url=BASE)
    c.db = Local
    yield c
    app.dependency_overrides.clear()
    set_override(None)


def pkce():
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def register(c, uris=(CLAUDE_CB,)):
    r = c.post("/mcp/oauth/register", json={"redirect_uris": list(uris), "client_name": "Claude",
                                            "token_endpoint_auth_method": "none"})
    assert r.status_code == 201, r.text
    return r.json()["client_id"]


def auth_params(client_id, challenge, redirect=CLAUDE_CB, **extra):
    p = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect, "code_challenge": challenge,
         "code_challenge_method": "S256", "state": "st8", "scope": "rubricmaker", "resource": f"{BASE}/mcp"}
    p.update(extra)
    return {k: v for k, v in p.items() if v is not None}


def back_url(r):
    """The address the page after the consent form sends the browser to."""
    assert r.status_code == 200, r.text
    url = html.unescape(re.search(r'<meta http-equiv="refresh" content="0;url=([^"]+)">', r.text).group(1))
    assert html.unescape(re.search(r'<a href="([^"]+)">', r.text).group(1)) == url
    return url


def get_code(c, client_id, challenge, redirect=CLAUDE_CB):
    r = c.get("/oauth/authorize", params=auth_params(client_id, challenge, redirect),
              headers={"Cf-Access-Jwt-Assertion": access_jwt()})
    assert r.status_code == 200, r.text
    assert "Toestaan" in r.text and "Weigeren" in r.text
    nonce = re.search(r'name="nonce" value="([^"]+)"', r.text).group(1)
    r = c.post("/oauth/authorize", data={"nonce": nonce, "keuze": "toestaan"},
               headers={"Cf-Access-Jwt-Assertion": access_jwt()}, follow_redirects=False)
    # No redirect: Chrome blocks a redirect to another site after a form post (CSP form-action 'self').
    url = back_url(r)
    assert url.startswith(redirect + "?")
    loc = urlsplit(url)
    q = parse_qs(loc.query)
    assert q["state"] == ["st8"]
    return q["code"][0]


def exchange(c, client_id, code, verifier, redirect=CLAUDE_CB):
    return c.post("/mcp/oauth/token", data={"grant_type": "authorization_code", "code": code, "client_id": client_id,
                                            "redirect_uri": redirect, "code_verifier": verifier})


def full_login(c):
    client_id = register(c)
    verifier, challenge = pkce()
    code = get_code(c, client_id, challenge)
    r = exchange(c, client_id, code, verifier)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return client_id, r.json()


def rpc(c, token, method, params=None, msg_id=1):
    body = {"jsonrpc": "2.0", "id": msg_id, "method": method}
    if params is not None:
        body["params"] = params
    r = c.post("/mcp", json=body, headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text
    return r.json()


def call_tool(c, token, name, args):
    res = rpc(c, token, "tools/call", {"name": name, "arguments": args})["result"]
    return res["content"][0]["text"], res["isError"]


# ── Discovery and 401 ──────────────────────────────────────────────────────────

def test_well_known_documents(client):
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        d = client.get(path).json()
        assert d["resource"] == f"{BASE}/mcp"
        assert d["authorization_servers"] == [BASE]
        assert d["bearer_methods_supported"] == ["header"]
    for path in ("/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/mcp"):
        d = client.get(path).json()
        assert d["issuer"] == BASE
        assert d["authorization_endpoint"] == f"{BASE}/oauth/authorize"
        assert d["token_endpoint"] == f"{BASE}/mcp/oauth/token"
        assert d["registration_endpoint"] == f"{BASE}/mcp/oauth/register"
        assert d["code_challenge_methods_supported"] == ["S256"]
        assert d["token_endpoint_auth_methods_supported"] == ["none"]
        assert d["response_types_supported"] == ["code"]


def test_disabled_without_settings(client, monkeypatch, tmp_path):
    import backend.connector.config as cfg
    set_override(None)
    monkeypatch.setattr(cfg, "CONF_FILE", tmp_path / "bestaat-niet.conf")
    for key in ("PUBLIC_URL", "OWNER_EMAIL", "CF_TEAM_DOMAIN", "CF_ACCESS_AUD"):
        monkeypatch.delenv(f"CLAUDE_CONNECTOR_{key}", raising=False)
    assert client.post("/mcp", json={}).status_code == 404
    assert client.get("/.well-known/oauth-protected-resource").status_code == 404
    assert client.get("/oauth/authorize").status_code == 404


def test_settings_file(monkeypatch, tmp_path):
    import backend.connector.config as cfg
    conf = tmp_path / "claude-connector.conf"
    conf.write_text("PUBLIC_URL=https://rubric.example/\nOWNER_EMAIL=Eigenaar@School.nl\n"
                    "CF_TEAM_DOMAIN=https://team.cloudflareaccess.com\nCF_ACCESS_AUD=abc\n")
    monkeypatch.setattr(cfg, "CONF_FILE", conf)
    set_override(None)
    s = cfg.get_settings()
    assert s.resource == "https://rubric.example/mcp"
    assert s.owner_email == "eigenaar@school.nl" and s.team_domain == "team.cloudflareaccess.com"


def test_mcp_without_token_gives_401_with_pointer(client):
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert r.status_code == 401
    h = r.headers["www-authenticate"]
    assert f'resource_metadata="{BASE}/.well-known/oauth-protected-resource"' in h
    assert 'scope="rubricmaker"' in h


def test_invalid_expired_and_revoked_tokens_refused(client):
    client_id, tok = full_login(client)
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                       headers={"Authorization": "Bearer nonsense"}).status_code == 401
    # Refresh token is not an access token
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                       headers={"Authorization": f"Bearer {tok['refresh_token']}"}).status_code == 401
    db = client.db()
    row = db.query(models.OAuthToken).filter_by(token_hash=oauth.sha256(tok["access_token"])).one()
    row.expires_at = oauth.utcnow() - timedelta(seconds=1)
    db.commit()
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                    headers={"Authorization": f"Bearer {tok['access_token']}"})
    assert r.status_code == 401 and 'error="invalid_token"' in r.headers["www-authenticate"]

    _, tok2 = full_login(client)
    assert rpc(client, tok2["access_token"], "ping")["result"] == {}
    oauth.revoke_all(db)
    db.close()
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                       headers={"Authorization": f"Bearer {tok2['access_token']}"}).status_code == 401


# ── Registration ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("uri", [
    "https://evil.example/callback", "https://claude.ai/other", "http://localhost:3000/other",
    "http://evil.example:1234/callback", "https://claude.ai.evil.example/api/mcp/auth_callback", "javascript:alert(1)",
])
def test_register_refuses_strange_redirects(client, uri):
    r = client.post("/mcp/oauth/register", json={"redirect_uris": [uri]})
    assert r.status_code == 400


def test_register_accepts_claude_and_loopback(client):
    register(client, [CLAUDE_CB])
    register(client, ["http://localhost:51234/callback"])
    register(client, ["http://127.0.0.1/callback"])


def test_register_keeps_at_most_20_clients(client):
    for _ in range(25):
        register(client)
    db = client.db()
    assert db.query(models.OAuthClient).count() == 20
    db.close()


def test_loopback_port_may_differ(client):
    client_id = register(client, ["http://localhost/callback"])
    verifier, challenge = pkce()
    code = get_code(client, client_id, challenge, redirect="http://localhost:40123/callback")
    assert exchange(client, client_id, code, verifier, redirect="http://localhost:40123/callback").status_code == 200


# ── Authorize ──────────────────────────────────────────────────────────────────

def test_authorize_without_owner_is_403(client):
    client_id = register(client)
    _, challenge = pkce()
    params = auth_params(client_id, challenge)
    assert client.get("/oauth/authorize", params=params).status_code == 403
    for bad in (access_jwt(email="collega@school.nl"), access_jwt(aud="other"), access_jwt(key=OTHER_KEY),
                access_jwt(iss="https://other.cloudflareaccess.com"), access_jwt(exp=-120)):
        r = client.get("/oauth/authorize", params=params, headers={"Cf-Access-Jwt-Assertion": bad})
        assert r.status_code == 403, bad
    # A loose e-mail header is never trusted
    r = client.get("/oauth/authorize", params=params, headers={"Cf-Access-Authenticated-User-Email": OWNER})
    assert r.status_code == 403


def test_authorize_post_also_needs_owner(client):
    client_id = register(client)
    _, challenge = pkce()
    r = client.get("/oauth/authorize", params=auth_params(client_id, challenge),
                   headers={"Cf-Access-Jwt-Assertion": access_jwt()})
    nonce = re.search(r'name="nonce" value="([^"]+)"', r.text).group(1)
    r = client.post("/oauth/authorize", data={"nonce": nonce, "keuze": "toestaan"},
                    headers={"Cf-Access-Jwt-Assertion": access_jwt(email="collega@school.nl")}, follow_redirects=False)
    assert r.status_code == 403


def test_authorize_without_pkce_refused(client):
    client_id = register(client)
    h = {"Cf-Access-Jwt-Assertion": access_jwt()}
    assert client.get("/oauth/authorize", params=auth_params(client_id, None), headers=h).status_code == 400
    _, challenge = pkce()
    r = client.get("/oauth/authorize", params=auth_params(client_id, challenge, code_challenge_method="plain"), headers=h)
    assert r.status_code == 400


def test_authorize_checks_client_and_redirect(client):
    client_id = register(client)
    _, challenge = pkce()
    h = {"Cf-Access-Jwt-Assertion": access_jwt()}
    assert client.get("/oauth/authorize", params=auth_params("onbekend", challenge), headers=h).status_code == 400
    r = client.get("/oauth/authorize", params=auth_params(client_id, challenge, redirect="https://evil.example/cb"), headers=h)
    assert r.status_code == 400


def test_nonce_is_single_use_and_deny_works(client):
    client_id = register(client)
    _, challenge = pkce()
    h = {"Cf-Access-Jwt-Assertion": access_jwt()}
    r = client.get("/oauth/authorize", params=auth_params(client_id, challenge), headers=h)
    nonce = re.search(r'name="nonce" value="([^"]+)"', r.text).group(1)
    r = client.post("/oauth/authorize", data={"nonce": nonce, "keuze": "weigeren"}, headers=h, follow_redirects=False)
    assert "error=access_denied" in back_url(r)
    r = client.post("/oauth/authorize", data={"nonce": nonce, "keuze": "toestaan"}, headers=h, follow_redirects=False)
    assert r.status_code == 400


# ── Token ──────────────────────────────────────────────────────────────────────

def test_code_works_only_once(client):
    client_id = register(client)
    verifier, challenge = pkce()
    code = get_code(client, client_id, challenge)
    first = exchange(client, client_id, code, verifier)
    assert first.status_code == 200
    again = exchange(client, client_id, code, verifier)
    assert again.status_code == 400 and again.json()["error"] == "invalid_grant"
    # Reuse of the code withdrew the tokens issued with it
    r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                    headers={"Authorization": f"Bearer {first.json()['access_token']}"})
    assert r.status_code == 401


def test_wrong_verifier_redirect_or_client_refused(client):
    client_id = register(client)
    other = register(client)
    verifier, challenge = pkce()
    code = get_code(client, client_id, challenge)
    assert exchange(client, client_id, code, pkce()[0]).status_code == 400
    assert exchange(client, other, code, verifier).status_code == 400
    assert exchange(client, client_id, code, verifier, redirect="http://localhost:1/callback").status_code == 400
    # None of these used up the code
    assert exchange(client, client_id, code, verifier).status_code == 200


def test_expired_code_refused(client):
    client_id = register(client)
    verifier, challenge = pkce()
    code = get_code(client, client_id, challenge)
    db = client.db()
    row = db.query(models.OAuthCode).one()
    row.expires_at = oauth.utcnow() - timedelta(seconds=1)
    db.commit()
    db.close()
    assert exchange(client, client_id, code, verifier).status_code == 400


def test_codes_and_tokens_stored_as_hash(client):
    client_id, tok = full_login(client)
    db = client.db()
    hashes = {t.token_hash for t in db.query(models.OAuthToken).all()}
    assert tok["access_token"] not in hashes and oauth.sha256(tok["access_token"]) in hashes
    db.close()
    assert tok["expires_in"] == 3600


def test_refresh_rotation_and_reuse_revokes_everything(client):
    client_id, tok = full_login(client)
    r = client.post("/mcp/oauth/token", data={"grant_type": "refresh_token", "refresh_token": tok["refresh_token"],
                                              "client_id": client_id})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    new = r.json()
    assert new["refresh_token"] != tok["refresh_token"]
    assert rpc(client, new["access_token"], "ping")["result"] == {}
    # Old refresh token again: possibly stolen, so all tokens of this client are withdrawn
    r = client.post("/mcp/oauth/token", data={"grant_type": "refresh_token", "refresh_token": tok["refresh_token"],
                                              "client_id": client_id})
    assert r.status_code == 400 and r.json()["error"] == "invalid_grant"
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                       headers={"Authorization": f"Bearer {new['access_token']}"}).status_code == 401
    r = client.post("/mcp/oauth/token", data={"grant_type": "refresh_token", "refresh_token": new["refresh_token"],
                                              "client_id": client_id})
    assert r.status_code == 400


def test_rate_limit_after_20_failures(client):
    client_id = register(client)
    for _ in range(20):
        r = client.post("/mcp/oauth/token", data={"grant_type": "authorization_code", "code": "x", "client_id": client_id},
                        headers={"cf-connecting-ip": "1.2.3.4"})
        assert r.status_code == 400
    r = client.post("/mcp/oauth/token", data={"grant_type": "authorization_code", "code": "x", "client_id": client_id},
                    headers={"cf-connecting-ip": "1.2.3.4"})
    assert r.status_code == 429
    # Another IP is not blocked
    r = client.post("/mcp/oauth/token", data={"grant_type": "authorization_code", "code": "x", "client_id": client_id},
                    headers={"cf-connecting-ip": "5.6.7.8"})
    assert r.status_code == 400


# ── MCP protocol ───────────────────────────────────────────────────────────────

def test_full_flow_and_protocol(client):
    _, tok = full_login(client)
    t = tok["access_token"]
    init = rpc(client, t, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                          "clientInfo": {"name": "claude", "version": "1"}})["result"]
    assert init["protocolVersion"] == "2025-06-18"
    assert init["serverInfo"]["name"] == "rubricmaker"
    assert "initialen" in init["instructions"]
    unknown = rpc(client, t, "initialize", {"protocolVersion": "1999-01-01"})["result"]
    assert unknown["protocolVersion"] == "2025-11-25"
    r = client.post("/mcp/", json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                    headers={"Authorization": f"Bearer {t}"})
    assert r.status_code == 202 and r.content == b""
    listed = rpc(client, t, "tools/list")["result"]["tools"]
    assert {x["name"] for x in listed} == {"klassen_ophalen", "toetsen_ophalen", "resultaten_ophalen",
                                           "toetsen_toevoegen", "vragen_toevoegen"}
    for x in listed:
        assert x["inputSchema"]["additionalProperties"] is False
        assert x["annotations"]["destructiveHint"] is False
        assert "idempotentHint" in x["annotations"] and "readOnlyHint" in x["annotations"]
    assert rpc(client, t, "resources/list")["result"] == {"resources": []}
    assert rpc(client, t, "prompts/list")["result"] == {"prompts": []}
    assert rpc(client, t, "nope")["error"]["code"] == -32601
    text, err = call_tool(client, t, "toetsen_ophalen", {})
    assert not err and text == "Niets gevonden."


def test_batch_and_get_delete(client):
    _, tok = full_login(client)
    h = {"Authorization": f"Bearer {tok['access_token']}"}
    r = client.post("/mcp", json=[{"jsonrpc": "2.0", "id": 1, "method": "ping"},
                                  {"jsonrpc": "2.0", "method": "notifications/initialized"},
                                  {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}], headers=h)
    assert r.status_code == 200
    assert [m["id"] for m in r.json()] == [1, 2]
    r = client.post("/mcp", json=[{"jsonrpc": "2.0", "method": "notifications/initialized"}], headers=h)
    assert r.status_code == 202
    assert client.get("/mcp").status_code == 405
    assert client.delete("/mcp").status_code == 405
    assert client.post("/mcp", content=b"{bad", headers={**h, "content-type": "application/json"}).json()["error"]["code"] == -32700


def test_input_error_is_tool_error_not_rpc_error(client):
    _, tok = full_login(client)
    t = tok["access_token"]
    for name, args in [("toetsen_ophalen", {"onzin": 1}), ("toetsen_toevoegen", {}),
                       ("toetsen_toevoegen", {"toetsen": [{"bron_id": "x", "naam": "a" * 500}]}),
                       ("resultaten_ophalen", {"sinds": "gisteren"}), ("verwijderen", {})]:
        res = rpc(client, t, "tools/call", {"name": name, "arguments": args})
        assert "result" in res, res
        assert res["result"]["isError"] is True
        assert res["result"]["content"][0]["text"].startswith(("Fout", "Onbekende tool"))


# ── Tools ──────────────────────────────────────────────────────────────────────

def seed(client):
    db = client.db()
    anna = models.Student(name="Anna de Vries", class_name="2a", route="geel")
    bob = models.Student(name="Bob Jansen", class_name="2a", route="oranje")
    cas = models.Student(name="Cas Bakker", class_name="3b", route="blauw")
    db.add_all([anna, bob, cas, models.ClassLevel(class_name="2a", leerjaar=2, niveaus="mhv")])
    test = models.Test(name="Breuken", grading_method="cijfer", grade_config={"cijfer": {"multiplier": 9, "offset": 1}},
                       levels=["2mhv"])
    db.add(test)
    db.flush()
    q1 = models.Question(test_id=test.id, order=0, title="1a", description="Optellen", max_score=3,
                         routes=["oranje", "geel", "blauw"], pyramid_level="reproductie", domain="Rekenen")
    q2 = models.Question(test_id=test.id, order=1, title="1b", description="Delen", max_score=2,
                         routes=["geel", "blauw"], pyramid_level="verbinding")
    db.add_all([q1, q2])
    db.flush()
    s = models.Session(test_id=test.id, class_name="2a", student_order=[anna.id, bob.id])
    db.add(s)
    db.flush()
    db.add_all([
        models.Score(session_id=s.id, student_id=anna.id, question_id=q1.id, points=2, comment="dyslexie, extra tijd"),
        models.Score(session_id=s.id, student_id=anna.id, question_id=q2.id, points=1),
        models.Score(session_id=s.id, student_id=bob.id, question_id=q1.id, points=3),
        models.StudentGrade(session_id=s.id, student_id=anna.id, grade="6.4"),
        models.SessionStudentComment(session_id=s.id, student_id=anna.id, comment="Was ziek tijdens toets"),
        models.StudentNote(student_id=anna.id, gesprekspunten="ADHD medicatie", afspraken="geheim"),
    ])
    db.commit()
    ids = {"anna": anna.id, "bob": bob.id, "test": test.id, "session": s.id}
    db.close()
    return ids


def test_read_tools_show_initials_and_no_private_data(client):
    ids = seed(client)
    _, tok = full_login(client)
    t = tok["access_token"]
    text, err = call_tool(client, t, "klassen_ophalen", {"met_leerlingen": True})
    assert not err
    assert "2a | 2mhv | 2 lln" in text
    assert f"{ids['anna']} | AdV | geel" in text
    text2, _ = call_tool(client, t, "resultaten_ophalen", {"toets_id": ids["test"], "met_vraagscores": True})
    assert f"afname {ids['session']} | toets {ids['test']} Breuken | klas 2a" in text2
    assert f"{ids['anna']} | AdV | geel | 6.4 | 3/5 pt | vragen: 1a=2/3 1b=1/2" in text2
    assert "BJ | oranje | 3/3 pt" in text2
    text3, _ = call_tool(client, t, "toetsen_ophalen", {"met_vragen": True})
    assert "Breuken | 2mhv | cijfer x9+1 | 2 vragen" in text3
    assert "1a | Optellen | max 3" in text3
    everything = text + text2 + text3 + call_tool(client, t, "resultaten_ophalen", {"leerling_id": ids["anna"]})[0]
    for secret in ("Anna", "Vries", "Bob", "Jansen", "dyslexie", "ziek", "ADHD", "geheim"):
        assert secret not in everything


def test_add_toetsen_duplicates_errors_and_log(client):
    _, tok = full_login(client)
    t = tok["access_token"]
    vraag = {"bron_id": "q1", "titel": "1", "omschrijving": "Los op $x+2=5$", "max_punten": 2, "niveau": "reproductie",
             "domein": "Algebra", "routes": ["geel", "blauw"]}
    args = {"toetsen": [
        {"bron_id": "t1", "naam": "H3 kennisproef", "leerjaren": ["2mhv"],
         "normering": {"methode": "punten", "drempels": {r: {"beheerst": 55, "expert": 80} for r in ("oranje", "geel", "blauw")}},
         "vragen": [vraag, {**vraag, "bron_id": "q2", "titel": "2", "leerdoel_drempel": 1}]},
        {"bron_id": "t2", "naam": "Fout", "normering": {"methode": "punten"}},
        {"bron_id": "t1", "naam": "Dubbel in dezelfde lijst"},
    ]}
    text, err = call_tool(client, t, "toetsen_toevoegen", args)
    assert not err
    assert "toegevoegd: 1 toets(en), 1 vragen" in text
    assert "dubbel (overgeslagen): 1" in text and "fout: 2" in text
    assert "leerdoel_drempel zonder leerdoel" in text and "drempels per route" in text
    # Same call again: everything is a duplicate
    text, _ = call_tool(client, t, "toetsen_toevoegen", {"toetsen": [args["toetsen"][0]]})
    assert "toegevoegd: 0 toets(en)" in text and "dubbel (overgeslagen): 1" in text
    db = client.db()
    test = db.query(models.Test).filter_by(name="H3 kennisproef").one()
    assert test.grading_method == "points" and test.levels == ["2mhv"]
    assert [q.routes for q in test.questions] == [["geel", "blauw"]]
    # Teacher deletes the toets; Claude must not add it again
    db.delete(test)
    db.commit()
    text, _ = call_tool(client, t, "toetsen_toevoegen", {"toetsen": [args["toetsen"][0]]})
    assert "toegevoegd: 0 toets(en)" in text
    assert db.query(models.Test).count() == 0
    logs = db.query(models.ClaudeLog).filter_by(actor="claude").all()
    assert {"toetsen_toevoegen"} <= {l.action for l in logs}
    db.close()


def test_add_vragen_only_to_own_ungraded_toetsen(client):
    ids = seed(client)
    _, tok = full_login(client)
    t = tok["access_token"]
    vraag = {"bron_id": "v1", "omschrijving": "Extra", "max_punten": 1, "niveau": "reflectie"}
    text, err = call_tool(client, t, "vragen_toevoegen", {"toets_id": ids["test"], "vragen": [vraag]})
    assert err and "niet door Claude aangemaakt" in text
    call_tool(client, t, "toetsen_toevoegen", {"toetsen": [{"bron_id": "eigen", "naam": "Eigen toets"}]})
    db = client.db()
    own = db.query(models.Test).filter_by(name="Eigen toets").one().id
    db.close()
    text, err = call_tool(client, t, "vragen_toevoegen", {"toets_id": own, "vragen": [vraag, vraag]})
    assert not err and "toegevoegd: 1 vragen" in text and "dubbel (overgeslagen): 1" in text
    # Once there are points, no more vragen
    db = client.db()
    q = db.query(models.Question).filter_by(test_id=own).one()
    s = models.Session(test_id=own, class_name="2a")
    db.add(s)
    db.flush()
    db.add(models.Score(session_id=s.id, student_id=ids["anna"], question_id=q.id, points=1))
    db.commit()
    db.close()
    text, err = call_tool(client, t, "vragen_toevoegen", {"toets_id": own, "vragen": [{**vraag, "bron_id": "v2"}]})
    assert err and "al ingevoerde punten" in text


def test_no_tool_can_delete_finish_or_change_scores(client):
    names = {x["name"] for x in tools.TOOLS}
    assert not any(w in n for n in names for w in ("verwijder", "delete", "afronden", "score", "wijzig", "hernoem"))
    for x in tools.TOOLS:
        props = x["inputSchema"]["properties"]
        assert not ({"verwijderen", "delete", "punten"} & set(props))
