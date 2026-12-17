"""Settings of the Claude-connector.

The connector is off unless the file claude-connector.conf exists in the project folder
(next to update.sh) with all four settings below. deploy/setup-claude-connector.sh writes it.
Colleagues' Mac installs have no such file, so there the connector does not exist.

    PUBLIC_URL=https://rubricmaker.example
    OWNER_EMAIL=teacher@school.nl
    CF_TEAM_DOMAIN=myteam.cloudflareaccess.com
    CF_ACCESS_AUD=<Application Audience (AUD) Tag of the Access application for the site>

Environment variables with the prefix CLAUDE_CONNECTOR_ (e.g. CLAUDE_CONNECTOR_PUBLIC_URL)
win over the file.
"""
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

CONF_FILE = Path(__file__).resolve().parent.parent.parent / "claude-connector.conf"
SCOPE = "rubricmaker"


@dataclass(frozen=True)
class Settings:
    public_url: str
    owner_email: str
    team_domain: str
    access_aud: str

    @property
    def resource(self) -> str:
        return f"{self.public_url}/mcp"

    @property
    def resource_metadata_url(self) -> str:
        return f"{self.public_url}/.well-known/oauth-protected-resource"


_override: Optional[Settings] = None
_cache = {"mtime": None, "settings": None}


def set_override(settings: Optional[Settings]) -> None:
    """Used by the tests."""
    global _override
    _override = settings


def _read_file() -> dict:
    out = {}
    try:
        mtime = CONF_FILE.stat().st_mtime
    except OSError:
        return out
    if _cache["mtime"] == mtime:
        return _cache["settings"] or {}
    for line in CONF_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        out[key.strip().upper()] = value.strip().strip('"').strip("'")
    _cache.update(mtime=mtime, settings=out)
    return out


def get_settings() -> Optional[Settings]:
    """The settings, or None when the connector is off."""
    if _override is not None:
        return _override
    values = _read_file()
    for key in ("PUBLIC_URL", "OWNER_EMAIL", "CF_TEAM_DOMAIN", "CF_ACCESS_AUD"):
        env = os.environ.get(f"CLAUDE_CONNECTOR_{key}")
        if env:
            values[key] = env
    if (os.environ.get("CLAUDE_CONNECTOR_ENABLED") or values.get("ENABLED", "1")) in ("0", "false", "nee"):
        return None
    try:
        public_url = values["PUBLIC_URL"].rstrip("/")
        owner = values["OWNER_EMAIL"].strip().lower()
        team = values["CF_TEAM_DOMAIN"].strip().lower()
        aud = values["CF_ACCESS_AUD"].strip()
    except KeyError:
        return None
    team = team.removeprefix("https://").rstrip("/")
    if not (public_url.startswith("https://") and owner and team and aud):
        return None
    return Settings(public_url=public_url, owner_email=owner, team_domain=team, access_aud=aud)
