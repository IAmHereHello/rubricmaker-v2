#!/bin/bash
# Beheer van de Claude-connector op de Pi.
#   bash ~/rubricgrader/deploy/claude-connector.sh status      # staat hij aan, hoeveel koppelingen
#   bash ~/rubricgrader/deploy/claude-connector.sh intrekken   # alle koppelingen intrekken
#   bash ~/rubricgrader/deploy/claude-connector.sh logboek 50  # laatste 50 acties van Claude
set -e
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"
exec "$PROJECT_DIR/.venv/bin/python" -m backend.connector.beheer "${@:-status}"
