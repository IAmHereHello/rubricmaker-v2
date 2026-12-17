#!/bin/bash
# Update Rubricmaker naar de nieuwste versie van de main branch.
# Dit script wordt ook gebruikt door rubricmaker-update.desktop.
#
# De nieuwe versie wordt eerst apart getest. Alleen als alle tests slagen gaat hij live;
# anders blijft de app gewoon op de huidige versie draaien.
set -e

# Laad nvm zodat npm/node vindbaar zijn vanuit de desktop-launcher
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
PY="$SCRIPT_DIR/.venv/bin/python"

echo "=== Rubricmaker updater ==="
echo ""

echo "[1/5] Nieuwste code ophalen van GitHub..."
git fetch origin main

echo ""
echo "[2/5] Nieuwe versie testen..."
TEST_DIR="$(mktemp -d)"
cleanup() {
    git -C "$SCRIPT_DIR" worktree remove --force "$TEST_DIR" >/dev/null 2>&1 || rm -rf "$TEST_DIR"
    git -C "$SCRIPT_DIR" worktree prune >/dev/null 2>&1 || true
}
trap cleanup EXIT
git worktree add --detach --quiet "$TEST_DIR" origin/main
"$PY" -m pip install --quiet -r "$TEST_DIR/backend/requirements.txt" -r "$TEST_DIR/backend/requirements-dev.txt"
if ! (cd "$TEST_DIR" && "$PY" -m pytest -q -p no:cacheprovider backend/tests); then
    echo ""
    echo "TESTS MISLUKT: de update is gestopt. Rubricmaker draait gewoon door op de huidige versie."
    exit 1
fi
cleanup
trap - EXIT

echo ""
echo "[3/5] Tests geslaagd, nieuwe versie overnemen..."
git pull --autostash origin main

echo ""
echo "[4/5] Frontend bouwen..."
cd frontend
npm install --silent
npm run build
cd "$SCRIPT_DIR"

echo ""
echo "[5/5] Backend herstarten..."
sudo systemctl restart rubricmaker-api
sudo nginx -t && sudo systemctl reload nginx

echo ""
echo "Klaar! Rubricmaker is bijgewerkt."
