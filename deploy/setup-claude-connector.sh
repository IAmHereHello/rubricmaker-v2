#!/bin/bash
# Eenmalig: zet de Claude-connector aan op de Raspberry Pi.
# Vraagt vier gegevens, schrijft claude-connector.conf, werkt nginx bij en herstart de app.
# Daarna nog de stappen in Cloudflare en Claude doen (zie docs/claude-connector.md).
#
# Gebruik: bash ~/rubricgrader/deploy/setup-claude-connector.sh
set -e

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONF="$PROJECT_DIR/claude-connector.conf"
NGINX_SITE=/etc/nginx/sites-available/rubricmaker-cloudflare

echo "=== Claude-connector instellen ==="
echo ""

DEFAULT_DOMAIN=""
if [ -f "$NGINX_SITE" ]; then
    DEFAULT_DOMAIN=$(awk '/server_name/ {gsub(";",""); print $2; exit}' "$NGINX_SITE")
fi
read -r -p "Domein van je site [${DEFAULT_DOMAIN}]: " DOMAIN
DOMAIN="${DOMAIN:-$DEFAULT_DOMAIN}"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
read -r -p "E-mailadres waarmee jij inlogt bij Cloudflare Access: " OWNER
read -r -p "Team domain (bijv. jouwteam.cloudflareaccess.com): " TEAM
TEAM="${TEAM#https://}"; TEAM="${TEAM%%/*}"
case "$TEAM" in *.*) ;; *) TEAM="$TEAM.cloudflareaccess.com" ;; esac
read -r -p "Application Audience (AUD) Tag van je Rubricmaker-app in Access: " AUD

if [ -z "$DOMAIN" ] || [ -z "$OWNER" ] || [ -z "$TEAM" ] || [ -z "$AUD" ]; then
    echo "Niet alles ingevuld, er is niets veranderd."
    exit 1
fi

umask 077
cat > "$CONF" <<CONFEOF
# Claude-connector (zie docs/claude-connector.md). Verwijder dit bestand om de connector uit te zetten.
PUBLIC_URL=https://$DOMAIN
OWNER_EMAIL=$OWNER
CF_TEAM_DOMAIN=$TEAM
CF_ACCESS_AUD=$AUD
CONFEOF
echo "[1/3] Instellingen opgeslagen in $CONF"

echo "[2/3] Python-pakketten bijwerken en nginx bijwerken..."
"$PROJECT_DIR/.venv/bin/pip" install --quiet -r "$PROJECT_DIR/backend/requirements.txt"
if [ -f "$NGINX_SITE" ]; then
    sudo cp "$NGINX_SITE" /tmp/rubricmaker-cloudflare.backup
    sed "s/DOMAIN_PLACEHOLDER/$DOMAIN/" "$PROJECT_DIR/deploy/nginx-cloudflare.conf" | sudo tee "$NGINX_SITE" > /dev/null
    if ! sudo nginx -t; then
        echo "nginx-config klopt niet, oude config teruggezet."
        sudo cp /tmp/rubricmaker-cloudflare.backup "$NGINX_SITE"
        exit 1
    fi
    sudo systemctl reload nginx
else
    echo "Let op: $NGINX_SITE niet gevonden. Is de Cloudflare Tunnel al ingesteld?"
fi

echo "[3/3] Rubricmaker herstarten..."
sudo systemctl restart rubricmaker-api
sleep 3

echo ""
if curl -fsS "http://127.0.0.1:8080/.well-known/oauth-protected-resource" > /dev/null; then
    echo "Klaar. De connector staat aan op https://$DOMAIN/mcp"
else
    echo "De app antwoordt nog niet op /.well-known. Kijk met: sudo journalctl -u rubricmaker-api -n 50"
fi
echo "Volgende stap: Cloudflare en Claude, zie docs/claude-connector.md"
