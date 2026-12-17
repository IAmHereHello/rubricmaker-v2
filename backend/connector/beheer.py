"""Manage the Claude-connector from the command line on the Pi.

    python -m backend.connector.beheer status       # is it on, how many koppelingen
    python -m backend.connector.beheer intrekken    # withdraw every koppeling
    python -m backend.connector.beheer logboek [n]  # last n entries of the logboek (default 30)

Run from the project folder (where rubricmaker.db is). deploy/claude-connector.sh wraps this.
"""
import sys

from .. import models  # noqa: F401  (registers the tables)
from ..database import Base, SessionLocal, engine
from ..models import ClaudeLog, OAuthClient, OAuthToken
from . import oauth
from .config import CONF_FILE, get_settings


def main(argv):
    Base.metadata.create_all(bind=engine)
    cmd = argv[1] if len(argv) > 1 else "status"
    db = SessionLocal()
    try:
        if cmd == "intrekken":
            n = oauth.revoke_all(db)
            print(f"Alle koppelingen ingetrokken ({n} client(s)). Claude moet opnieuw verbinden.")
        elif cmd == "logboek":
            n = int(argv[2]) if len(argv) > 2 and argv[2].isdigit() else 30
            rows = db.query(ClaudeLog).order_by(ClaudeLog.id.desc()).limit(n).all()
            for r in reversed(rows):
                at = r.at.strftime("%Y-%m-%d %H:%M") if r.at else ""
                print(f"{at} UTC | {r.actor} | {r.action} | {r.details or ''}")
            if not rows:
                print("Logboek is leeg.")
        elif cmd == "status":
            s = get_settings()
            if s is None:
                print(f"Connector staat UIT (geen geldige {CONF_FILE.name}).")
            else:
                print(f"Connector staat AAN op {s.resource}")
                print(f"Eigenaar: {s.owner_email}")
            now = oauth.utcnow()
            clients = db.query(OAuthClient).count()
            live = (db.query(OAuthToken.client_id)
                    .filter(OAuthToken.kind == "refresh", OAuthToken.revoked.is_(False),
                            OAuthToken.used.is_(False), OAuthToken.expires_at > now)
                    .distinct().count())
            print(f"Geregistreerde clients: {clients}, actieve koppelingen: {live}")
        else:
            print(__doc__)
            return 1
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
