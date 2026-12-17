"""Check the Cloudflare Access login on the consent page.

Cloudflare Access puts a signed token (JWT) in the header Cf-Access-Jwt-Assertion. It is
checked against the public keys (JWKS) of the team and the AUD tag of the site's Access
application. A loose e-mail header is never trusted.
"""
from typing import Optional

from .config import Settings

_clients = {}


def _key_for(token: str, settings: Settings):
    from jwt import PyJWKClient  # imported here so the app still starts if PyJWT is not installed yet
    url = f"https://{settings.team_domain}/cdn-cgi/access/certs"
    client = _clients.get(url)
    if client is None:
        client = PyJWKClient(url, cache_keys=True, lifespan=3600, timeout=5)
        _clients[url] = client
    return client.get_signing_key_from_jwt(token).key


# Tests replace this to use their own key.
key_for = _key_for


def access_email(request, settings: Settings) -> Optional[str]:
    """E-mail address of the Cloudflare Access login, or None when the token is missing or wrong."""
    token = request.headers.get("cf-access-jwt-assertion")
    if not token:
        return None
    try:
        import jwt
        key = key_for(token, settings)
        claims = jwt.decode(
            token,
            key,
            algorithms=["RS256"],
            audience=settings.access_aud,
            issuer=f"https://{settings.team_domain}",
            options={"require": ["exp", "iat", "aud", "iss"]},
            leeway=30,
        )
    except Exception:
        return None
    email = claims.get("email")
    if not isinstance(email, str) or not email:
        return None
    return email.strip().lower()


def is_owner(request, settings: Settings) -> bool:
    email = access_email(request, settings)
    return email is not None and email == settings.owner_email

