#!/bin/bash
# Rubricmaker voor macOS: installeren, starten en bijwerken.
#
# Installeren (eenmalig, in Terminal):
#   curl -fsSL https://raw.githubusercontent.com/IAmHereHello/rubricmaker-v2/main/mac/rubricmaker.sh | bash
#
# Daarna start de app "Rubricmaker" op het bureaublad dit script met "start".
# Bij elke start wordt gekeken of er een nieuwe versie op GitHub staat.
#
# Alles komt in ~/Rubricmaker (of ~/Rubricmaker-app als er al een andere map met die naam is):
#   app/      de code (wordt bij een update vervangen)
#   data/     rubricmaker.db en backups/ (blijft altijd staan)
#   tools/    eigen Node.js, Python en uv (niets systeembreed, geen beheerdersrechten)
#   venv/     Python-omgeving van de backend
#   logs/     logbestanden
#
# Dit script roept bewust nooit git of de systeem-python aan: op een Mac zonder
# Xcode-hulpmiddelen opent dat een installatievenster.

set -euo pipefail

REPO_OWNER="IAmHereHello"
REPO_NAME="rubricmaker-v2"
# Testversie: installeer met RUBRICMAKER_BRANCH=<branch>; de snelkoppeling blijft die
# branch volgen tot je opnieuw installeert zonder deze variabele (dan weer main).
BRANCH="${RUBRICMAKER_BRANCH:-main}"
MARKER=".rubricmaker-install"
if [ -n "${RUBRICMAKER_HOME:-}" ]; then
    INSTALL_DIR="$RUBRICMAKER_HOME"
elif [ ! -e "$HOME/Rubricmaker" ] || [ -f "$HOME/Rubricmaker/$MARKER" ]; then
    INSTALL_DIR="$HOME/Rubricmaker"
else
    # Er staat al een andere map Rubricmaker (macOS ziet rubricmaker en Rubricmaker als
    # dezelfde map). Die laten we met rust.
    INSTALL_DIR="$HOME/Rubricmaker-app"
fi
NODE_VERSION="v22.23.5"
PYTHON_VERSION="3.12"
FIRST_PORT=8765

APP_DIR="$INSTALL_DIR/app"
DATA_DIR="$INSTALL_DIR/data"
BACKUP_DIR="$DATA_DIR/backups"
TOOLS_DIR="$INSTALL_DIR/tools"
VENV_DIR="$INSTALL_DIR/venv"
LOG_DIR="$INSTALL_DIR/logs"
VERSION_FILE="$INSTALL_DIR/version"
PORT_FILE="$DATA_DIR/port"
PID_FILE="$DATA_DIR/server.pid"
LOCK_DIR="$INSTALL_DIR/.lock"
MAC_APP="$HOME/Applications/Rubricmaker.app"

export UV_PYTHON_INSTALL_DIR="$TOOLS_DIR/python"
export UV_CACHE_DIR="$TOOLS_DIR/uv-cache"
export UV_PYTHON_PREFERENCE="only-managed"
export npm_config_cache="$TOOLS_DIR/npm-cache"
export npm_config_update_notifier=false
export PATH="$TOOLS_DIR/node/bin:$TOOLS_DIR/uv:$PATH"

IS_MAC=0
[ "$(uname -s)" = "Darwin" ] && IS_MAC=1

# ---------- meldingen ----------

say() { printf '%s\n' "$*"; }

notify() {
    say "$1"
    if [ "$IS_MAC" = 1 ]; then
        osascript -e "display notification \"$1\" with title \"Rubricmaker\"" >/dev/null 2>&1 || true
    fi
}

alert() {
    say "FOUT: $1" >&2
    if [ "$IS_MAC" = 1 ] && [ ! -t 1 ]; then
        osascript -e "display dialog \"$1\" with title \"Rubricmaker\" buttons {\"OK\"} default button \"OK\" with icon caution" >/dev/null 2>&1 || true
    fi
}

open_url() {
    if [ -n "${RUBRICMAKER_OPEN_CMD:-}" ]; then
        $RUBRICMAKER_OPEN_CMD "$1"
    elif [ "$IS_MAC" = 1 ]; then
        open "$1"
    else
        say "Open in je browser: $1"
    fi
}

# ---------- platform ----------

detect_arch() {
    local arch
    arch="$(uname -m)"
    # Terminal kan onder Rosetta draaien op een Apple Silicon Mac; dan toch arm64 kiezen.
    if [ "$IS_MAC" = 1 ] && [ "$(sysctl -in sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then
        arch="arm64"
    fi
    case "$arch" in
        arm64|aarch64) echo "arm64" ;;
        x86_64) echo "x64" ;;
        *) alert "Onbekend type processor: $arch"; exit 1 ;;
    esac
}

# ---------- hulpmiddelen ----------

download() { # url bestand
    curl -fL --retry 3 --connect-timeout 15 -sS -o "$2" "$1"
}

ensure_uv() {
    [ -x "$TOOLS_DIR/uv/uv" ] && return 0
    say "  uv (Python-installatiehulp) downloaden..."
    local target
    if [ "$IS_MAC" = 1 ]; then
        [ "$ARCH" = arm64 ] && target="aarch64-apple-darwin" || target="x86_64-apple-darwin"
    else
        [ "$ARCH" = arm64 ] && target="aarch64-unknown-linux-gnu" || target="x86_64-unknown-linux-gnu"
    fi
    local tmp
    tmp="$(mktemp -d)"
    download "https://github.com/astral-sh/uv/releases/latest/download/uv-$target.tar.gz" "$tmp/uv.tar.gz"
    mkdir -p "$TOOLS_DIR/uv"
    tar -xzf "$tmp/uv.tar.gz" -C "$TOOLS_DIR/uv" --strip-components=1
    rm -rf "$tmp"
}

ensure_node() {
    if [ -x "$TOOLS_DIR/node/bin/node" ] && [ "$(cat "$TOOLS_DIR/node/.version" 2>/dev/null)" = "$NODE_VERSION" ]; then
        return 0
    fi
    say "  Node.js $NODE_VERSION downloaden..."
    local os name tmp
    [ "$IS_MAC" = 1 ] && os="darwin" || os="linux"
    name="node-$NODE_VERSION-$os-$ARCH"
    tmp="$(mktemp -d)"
    download "https://nodejs.org/dist/$NODE_VERSION/$name.tar.gz" "$tmp/node.tar.gz"
    rm -rf "$TOOLS_DIR/node"
    mkdir -p "$TOOLS_DIR/node"
    tar -xzf "$tmp/node.tar.gz" -C "$TOOLS_DIR/node" --strip-components=1
    echo "$NODE_VERSION" > "$TOOLS_DIR/node/.version"
    rm -rf "$tmp"
}

ensure_venv() {
    [ -x "$VENV_DIR/bin/python" ] && return 0
    say "  Python $PYTHON_VERSION installeren..."
    uv venv --quiet --python "$PYTHON_VERSION" "$VENV_DIR"
}

# ---------- versies ----------

latest_version() { # print commit-id van de nieuwste versie, of niets bij geen internet
    if [ -n "${RUBRICMAKER_VERSION:-}" ]; then echo "$RUBRICMAKER_VERSION"; return 0; fi
    curl -fsS --max-time 5 "https://github.com/$REPO_OWNER/$REPO_NAME.git/info/refs?service=git-upload-pack" 2>/dev/null \
        | grep -ao "[0-9a-f]\{40\} refs/heads/$BRANCH\$" | head -1 | cut -c1-40 || true
}

installed_version() { cat "$VERSION_FILE" 2>/dev/null || true; }

# ---------- server ----------

current_port() { cat "$PORT_FILE" 2>/dev/null || echo "$FIRST_PORT"; }

server_running() {
    curl -fsS --max-time 2 "http://127.0.0.1:$(current_port)/api/" 2>/dev/null | grep -q "Rubricmaker API"
}

stop_server() {
    local pid
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$pid" ] && ps -p "$pid" -o command= 2>/dev/null | grep -q "backend.local_server"; then
        kill "$pid" 2>/dev/null || true
        for _ in $(seq 1 20); do
            ps -p "$pid" >/dev/null 2>&1 || break
            sleep 0.25
        done
    fi
    rm -f "$PID_FILE"
}

start_server() {
    mkdir -p "$DATA_DIR" "$LOG_DIR"
    rm -f "$PORT_FILE"
    (
        cd "$DATA_DIR"
        PYTHONPATH="$APP_DIR" nohup "$VENV_DIR/bin/python" -m backend.local_server \
            --port "$FIRST_PORT" --port-file "$PORT_FILE" >> "$LOG_DIR/server.log" 2>&1 &
        echo $! > "$PID_FILE"
    )
    for _ in $(seq 1 60); do
        if [ -f "$PORT_FILE" ] && server_running; then return 0; fi
        sleep 0.5
    done
    return 1
}

# ---------- backups ----------

backup_db() { # reden
    local db="$DATA_DIR/rubricmaker.db"
    [ -f "$db" ] || return 0
    mkdir -p "$BACKUP_DIR"
    local dest
    dest="$BACKUP_DIR/rubricmaker-$(date +%Y-%m-%d_%H%M%S)-$1.db"
    "$VENV_DIR/bin/python" -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()" "$db" "$dest"
    # Bewaar de nieuwste 20 backups.
    ls -1t "$BACKUP_DIR"/rubricmaker-*.db 2>/dev/null | tail -n +21 | while read -r old; do rm -f "$old"; done
}

daily_backup() {
    ls "$BACKUP_DIR"/rubricmaker-"$(date +%Y-%m-%d)"_*.db >/dev/null 2>&1 && return 0
    backup_db "dagelijks"
}

# ---------- voortgangspagina tijdens bijwerken ----------
# Bij een update opent de browser meteen een pagina die laat zien waar het bijwerken is.
# Een klein Python-servertje (uit de eigen venv) serveert die pagina vanuit $STATUS_DIR.
# Als alles klaar is, springt de pagina vanzelf door naar Rubricmaker.

STATUS_DIR="$INSTALL_DIR/status"
STATUS_ACTIVE=0

STATUS_SERVER_PY=$(cat <<'PY'
import http.server, json, os, sys, threading, time
home = sys.argv[1]
os.chdir(home)
inode = os.stat(home).st_ino
class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
    def log_message(self, *args):
        pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
with open("port.tmp", "w") as f:
    f.write(str(srv.server_address[1]))
os.replace("port.tmp", "port")
def watch():
    start, done_at = time.time(), None
    while True:
        time.sleep(1)
        try:
            with open("status.json") as f:
                done = json.load(f).get("done")
        except Exception:
            done = False
        if done and done_at is None:
            done_at = time.time()
        try:
            replaced = os.stat(home).st_ino != inode  # nieuwe update gestart
        except OSError:
            replaced = True
        if replaced or (done_at and time.time() - done_at > 600) or time.time() - start > 3600:
            srv.shutdown()
            return
threading.Thread(target=watch, daemon=True).start()
srv.serve_forever()
PY
)

status_write() { # stap(0-5) melding [url] [fout]
    [ "$STATUS_ACTIVE" = 1 ] || return 0
    local done=false
    [ -n "${3:-}${4:-}" ] && done=true
    printf '{"step": %s, "message": "%s", "done": %s, "url": "%s", "error": "%s"}\n' \
        "$1" "$2" "$done" "${3:-}" "${4:-}" > "$STATUS_DIR/status.tmp"
    mv -f "$STATUS_DIR/status.tmp" "$STATUS_DIR/status.json"
}

status_step() {
    if [ "$INSTALL_PAGE" = 1 ]; then
        # Stappen van install_version vertalen naar de stappen van de installatiepagina.
        case "$1" in 1) install_page_write 2 ;; 2) install_page_write 3 ;; 3) install_page_write 4 ;; esac
        return 0
    fi
    status_write "$1" "$2"
}

status_url() { # adres van de voortgangspagina als die nog draait
    local port
    port="$(cat "$STATUS_DIR/port" 2>/dev/null || true)"
    [ -n "$port" ] && curl -fsS --max-time 1 "http://127.0.0.1:$port/status.json" >/dev/null 2>&1 \
        && echo "http://127.0.0.1:$port/"
    return 0
}

status_begin() {
    [ -n "${RUBRICMAKER_NO_STATUS_PAGE:-}" ] && return 1
    rm -rf "$STATUS_DIR"
    mkdir -p "$STATUS_DIR"
    write_status_page | sed "s/__APP_PORT__/$FIRST_PORT/" > "$STATUS_DIR/index.html"
    STATUS_ACTIVE=1
    status_step 0 "Nieuwe versie gevonden"
    (
        nohup "$VENV_DIR/bin/python" -c "$STATUS_SERVER_PY" "$STATUS_DIR" >> "$LOG_DIR/status.log" 2>&1 &
    )
    for _ in $(seq 1 20); do
        if [ -n "$(status_url)" ]; then
            open_url "$(status_url)"
            return 0
        fi
        sleep 0.25
    done
    STATUS_ACTIVE=0
    return 1
}

status_finish() { # url [fout]
    status_write 5 "Klaar" "${1:-}" "${2:-}"
    STATUS_ACTIVE=0
}

write_status_page() {
    cat <<'HTML'
<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Rubricmaker wordt bijgewerkt</title>
<style>
  :root { --navy: #1e3a5f; --line: #e0e3ea; --bg: #f0f3f8; --muted: #5b6577; --red: #c0392b; --green: #2e7d4f; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: var(--bg); color: #1d2433; padding: 16px;
         font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  .card { background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 32px 36px;
          width: 100%; max-width: 460px; box-shadow: 0 8px 30px rgba(30, 58, 95, .08); }
  h1 { margin: 0 0 6px; font-size: 22px; color: var(--navy); }
  p.sub { margin: 0 0 22px; color: var(--muted); line-height: 1.45; }
  .bar { height: 8px; background: var(--line); border-radius: 99px; overflow: hidden; margin-bottom: 22px; }
  .bar > div { height: 100%; width: 3%; background: var(--navy); border-radius: 99px; transition: width .8s ease; }
  ol { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 12px; padding: 7px 0; color: var(--muted); }
  li .dot { width: 22px; height: 22px; flex: none; border-radius: 50%; border: 2px solid var(--line);
            display: flex; align-items: center; justify-content: center; font-size: 13px; color: #fff; }
  li.now { color: #1d2433; font-weight: 600; }
  li.now .dot { border-color: var(--navy); border-top-color: transparent; animation: spin 0.9s linear infinite; }
  li.done .dot { background: var(--green); border-color: var(--green); }
  li.done .dot::after { content: "\2713"; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .note { margin-top: 22px; font-size: 14px; color: var(--muted); }
  .note.err { color: var(--red); }
</style>
</head>
<body>
<div class="card">
  <h1 id="title">Rubricmaker wordt bijgewerkt</h1>
  <p class="sub" id="sub">Er is een nieuwe versie. Dit duurt meestal een à twee minuten. Je hoeft niets te doen: zodra het klaar is, opent Rubricmaker vanzelf in dit venster.</p>
  <div class="bar"><div id="bar"></div></div>
  <ol id="steps">
    <li><span class="dot"></span>Nieuwe versie downloaden</li>
    <li><span class="dot"></span>Onderdelen installeren</li>
    <li><span class="dot"></span>App opbouwen</li>
    <li><span class="dot"></span>Backup van je gegevens maken (voordat de nieuwe versie start)</li>
    <li><span class="dot"></span>Rubricmaker starten</li>
  </ol>
  <p class="note" id="note">Je gegevens blijven gewoon bewaard.</p>
</div>
<script>
  var fails = 0, shown = 0, target = 0;
  var steps = document.querySelectorAll("#steps li");
  function render(step) {
    for (var i = 0; i < steps.length; i++) {
      steps[i].className = i < step - 1 ? "done" : (i === step - 1 ? "now" : "");
    }
    target = Math.max(3, Math.round((step - 1) / steps.length * 100));
  }
  // Laat de balk binnen een stap langzaam doorlopen, zodat zichtbaar is dat er iets gebeurt.
  setInterval(function () {
    var cap = target + 100 / steps.length - 2;
    shown = shown < target ? target : Math.min(cap, shown + 0.4);
    document.getElementById("bar").style.width = shown + "%";
  }, 500);
  var appUrl = "http://127.0.0.1:__APP_PORT__", timer = null, finished = false;
  function schedule(ms) { clearTimeout(timer); timer = setTimeout(poll, ms); }
  function finish(s) {
    finished = true;
    for (var i = 0; i < steps.length; i++) steps[i].className = "done";
    target = shown = 100;
    document.getElementById("bar").style.width = "100%";
    var note = document.getElementById("note");
    document.getElementById("sub").style.display = "none";
    if (s.error) {
      document.getElementById("steps").style.display = "none";
      document.getElementById("title").textContent = "Bijwerken is niet gelukt";
      note.className = "note err";
      note.textContent = s.url ? s.error + " Rubricmaker opent zo." : s.error + " Klik opnieuw op het Rubricmaker-icoon. Lukt het dan nog niet, vraag hulp.";
    } else {
      document.getElementById("title").textContent = "Klaar!";
      note.textContent = "Rubricmaker wordt geopend...";
    }
    if (s.url) setTimeout(function () { location.replace(s.url); }, s.error ? 4000 : 800);
  }
  // Geen contact met het bijwerken (bijv. omdat de browser dit tabblad een tijd stil heeft
  // gezet): kijk dan of Rubricmaker zelf al draait en ga er in dat geval meteen heen.
  function probeApp() {
    fetch(appUrl + "/api/?" + Date.now(), { mode: "no-cors", cache: "no-store" })
      .then(function () { finish({ url: appUrl }); })
      .catch(function () {
        if (++fails > 15) {
          var note = document.getElementById("note");
          note.className = "note err";
          note.textContent = "Nog even geduld. Gebeurt er na een minuut niets, klik dan opnieuw op het Rubricmaker-icoon.";
        }
        schedule(2000);
      });
  }
  function poll() {
    if (finished) return;
    fetch("status.json?" + Date.now(), { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (s) {
      fails = 0;
      if (s.done) { finish(s); return; }
      render(s.step || 1);
      schedule(1000);
    }).catch(probeApp);
  }
  // Komt het tabblad weer in beeld, dan meteen opnieuw kijken.
  document.addEventListener("visibilitychange", function () { if (!document.hidden) schedule(0); });
  window.addEventListener("focus", function () { schedule(0); });
  window.addEventListener("pageshow", function () { schedule(0); });
  render(1);
  poll();
</script>
</body>
</html>
HTML
}

# ---------- installatiepagina (eerste installatie) ----------
# Bij installeren is er nog geen Python, dus geen servertje. Daarom een gewoon HTML-bestand
# dat het script bij elke stap opnieuw schrijft en dat zichzelf elke 2 seconden ververst.

INSTALL_PAGE=0
INSTALL_PAGE_FILE="$STATUS_DIR/installeren.html"
INSTALL_STEP=0
INSTALL_HAD_DATA=0
INSTALL_STEPS=("Programma's klaarzetten" "Rubricmaker downloaden" "Onderdelen installeren" "App opbouwen" "Snelkoppeling maken" "Rubricmaker starten")

install_page_write() { # stap(1-6) [klaar|fout] [foutmelding]
    [ "$INSTALL_PAGE" = 1 ] || return 0
    local step="$1" state="${2:-}" msg="${3:-}" i cls title sub note refresh pct n=${#INSTALL_STEPS[@]}
    INSTALL_STEP="$step"
    title="Rubricmaker wordt geïnstalleerd"
    sub="Eerste installatie, dit duurt een paar minuten. Sluit het Terminal-venster niet."
    note="Je hoeft niets te doen. Aan het eind opent Rubricmaker vanzelf in een nieuw tabblad."
    if [ "$INSTALL_HAD_DATA" = 1 ]; then
        title="Rubricmaker wordt opnieuw geïnstalleerd"
        sub="Dit duurt een paar minuten. Sluit het Terminal-venster niet."
        note="$note Je gegevens blijven bewaard."
    fi
    refresh='<meta http-equiv="refresh" content="2">'
    pct=$(( (step - 1) * 100 / n )); [ "$pct" -lt 3 ] && pct=3
    case "$state" in
        klaar) title="Klaar!"; sub=""; note="Rubricmaker staat open in een nieuw tabblad. Je kunt dit tabblad en het Terminal-venster sluiten. Volgende keer start je Rubricmaker met het icoon op je bureaublad."; refresh=""; pct=100 ;;
        fout) title="Installeren is niet gelukt"; sub=""; note="$msg"; refresh="" ;;
    esac
    {
        printf '<!doctype html>\n<html lang="nl">\n<head>\n<meta charset="utf-8">\n%s\n<title>%s</title>\n' "$refresh" "$title"
        write_status_page | sed -n '/<style>/,/<\/style>/p'
        printf '</head>\n<body>\n<div class="card">\n<h1>%s</h1>\n' "$title"
        [ -n "$sub" ] && printf '<p class="sub">%s</p>\n' "$sub"
        printf '<div class="bar"><div style="width:%s%%;transition:none"></div></div>\n' "$pct"
        if [ "$state" != fout ]; then
            printf '<ol>\n'
            for ((i = 1; i <= n; i++)); do
                cls=""
                if [ "$state" = klaar ] || [ "$i" -lt "$step" ]; then cls="done"; elif [ "$i" -eq "$step" ]; then cls="now"; fi
                printf '<li class="%s"><span class="dot"></span>%s</li>\n' "$cls" "${INSTALL_STEPS[$((i - 1))]}"
            done
            printf '</ol>\n'
        fi
        [ "$state" = fout ] && printf '<p class="note err">%s</p>\n' "$note" || printf '<p class="note">%s</p>\n' "$note"
        printf '</div>\n</body>\n</html>\n'
    } > "$INSTALL_PAGE_FILE.tmp" && mv -f "$INSTALL_PAGE_FILE.tmp" "$INSTALL_PAGE_FILE"
}

install_page_begin() {
    [ -n "${RUBRICMAKER_NO_STATUS_PAGE:-}" ] && return 0
    [ -f "$DATA_DIR/rubricmaker.db" ] && INSTALL_HAD_DATA=1
    rm -rf "$STATUS_DIR"
    mkdir -p "$STATUS_DIR"
    INSTALL_PAGE=1
    install_page_write 1
    open_url "file://$INSTALL_PAGE_FILE" || true
    say "Er is een venster in je browser geopend dat laat zien hoe ver de installatie is."
    say "Sluit dit Terminal-venster niet tot er 'Klaar!' staat."
    say ""
}

install_fail() { # melding voor de pagina, melding voor Terminal
    install_page_write "$INSTALL_STEP" fout "$1"
    INSTALL_PAGE=0
    alert "${2:-$1}"
    exit 1
}

INSTALL_HELP="Vraag Michael om hulp en noem dit logbestand: $LOG_DIR/install.log"

# ---------- code ophalen en bouwen ----------

install_version() { # commit-id
    local version="$1" new="$INSTALL_DIR/app.new" tmp
    tmp="$(mktemp -d)"
    rm -rf "$new"
    mkdir -p "$new"

    say "  Code downloaden..."
    status_step 1 "Nieuwe versie downloaden"
    download "${RUBRICMAKER_TARBALL:-https://codeload.github.com/$REPO_OWNER/$REPO_NAME/tar.gz/$version}" "$tmp/src.tar.gz" || return 1
    tar -xzf "$tmp/src.tar.gz" -C "$new" --strip-components=1 || return 1
    rm -rf "$tmp"

    say "  Backend-onderdelen installeren..."
    status_step 2 "Onderdelen installeren"
    uv pip install --quiet --python "$VENV_DIR/bin/python" -r "$new/backend/requirements.txt" || return 1

    say "  Frontend bouwen (kan een minuut duren)..."
    status_step 3 "App opbouwen"
    (
        cd "$new/frontend" &&
        npm ci --no-audit --no-fund --loglevel=error >> "$LOG_DIR/install.log" 2>&1 &&
        npm run build >> "$LOG_DIR/install.log" 2>&1 &&
        rm -rf node_modules
    ) || return 1
    [ -f "$new/frontend/dist/index.html" ] || return 1

    status_step 4 "Backup maken"
    backup_db "voor-update" || return 1
    rm -rf "$INSTALL_DIR/app.old"
    [ -d "$APP_DIR" ] && mv "$APP_DIR" "$INSTALL_DIR/app.old"
    mv "$new" "$APP_DIR"
    rm -rf "$INSTALL_DIR/app.old"
    echo "$version" > "$VERSION_FILE"
}

# ---------- snelkoppeling ----------

write_if_changed() { # bestand: schrijft stdin alleen weg als de inhoud anders is
    local tmp
    tmp="$(mktemp)"
    cat > "$tmp"
    if cmp -s "$tmp" "$1"; then rm -f "$tmp"; return 0; fi
    cat "$tmp" > "$1"
    rm -f "$tmp"
    MAC_APP_CHANGED=1
}

# Pas de app alleen aan als er echt iets verandert. macOS kan het aanpassen van een app
# die op dat moment draait blokkeren; dan stopte het script vroeger halverwege.
create_mac_app() {
    [ "$IS_MAC" = 1 ] || return 0
    MAC_APP_CHANGED=0
    mkdir -p "$MAC_APP/Contents/MacOS" "$MAC_APP/Contents/Resources"
    write_if_changed "$MAC_APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>Rubricmaker</string>
    <key>CFBundleDisplayName</key><string>Rubricmaker</string>
    <key>CFBundleIdentifier</key><string>nl.rubricmaker.launcher</string>
    <key>CFBundleExecutable</key><string>Rubricmaker</string>
    <key>CFBundleIconFile</key><string>AppIcon</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>1</string>
    <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
    write_if_changed "$MAC_APP/Contents/MacOS/Rubricmaker" <<LAUNCHER
#!/bin/bash
export RUBRICMAKER_HOME="$INSTALL_DIR"
export RUBRICMAKER_BRANCH="$BRANCH"
exec /bin/bash "$APP_DIR/mac/rubricmaker.sh" start
LAUNCHER
    [ -x "$MAC_APP/Contents/MacOS/Rubricmaker" ] || chmod +x "$MAC_APP/Contents/MacOS/Rubricmaker"
    if [ -f "$APP_DIR/mac/AppIcon.icns" ] && ! cmp -s "$APP_DIR/mac/AppIcon.icns" "$MAC_APP/Contents/Resources/AppIcon.icns"; then
        cp "$APP_DIR/mac/AppIcon.icns" "$MAC_APP/Contents/Resources/AppIcon.icns"
        MAC_APP_CHANGED=1
    fi
    # Bureaublad-snelkoppeling (verwijst naar de app in ~/Applications).
    if [ "$(readlink "$HOME/Desktop/Rubricmaker.app" 2>/dev/null)" != "$MAC_APP" ]; then
        ln -sfn "$MAC_APP" "$HOME/Desktop/Rubricmaker.app"
    fi
    if [ "$MAC_APP_CHANGED" = 1 ]; then touch "$MAC_APP"; fi
    return 0
}

# ---------- vergrendeling (dubbel klikken) ----------

take_lock() {
    if [ -d "$LOCK_DIR" ] && [ -n "$(find "$LOCK_DIR" -maxdepth 0 -mmin +15 2>/dev/null)" ]; then
        rm -rf "$LOCK_DIR"
    fi
    mkdir "$LOCK_DIR" 2>/dev/null || return 1
    trap 'on_exit' EXIT
}

# Stopt het script onverwacht terwijl de voortgangspagina openstaat, start Rubricmaker
# dan toch en laat de pagina doorgaan, zodat die niet blijft hangen.
on_exit() {
    set +e
    if [ "$STATUS_ACTIVE" = 1 ]; then
        say "Onverwacht gestopt tijdens het bijwerken; Rubricmaker toch starten." >&2
        if server_running || { stop_server; start_server; }; then
            status_finish "http://127.0.0.1:$(current_port)"
        else
            status_finish "" "Rubricmaker start niet."
        fi
    fi
    if [ "$INSTALL_PAGE" = 1 ]; then
        install_page_write "$INSTALL_STEP" fout "Er ging iets mis. Controleer je internet en plak het installatiecommando opnieuw in Terminal. Lukt het dan nog niet? $INSTALL_HELP"
    fi
    rm -rf "$LOCK_DIR"
}

# ---------- commando's ----------

cmd_install() {
    say ""
    say "=== Rubricmaker installeren ==="
    say ""
    if [ "$IS_MAC" != 1 ] && [ -z "${RUBRICMAKER_ALLOW_OTHER_OS:-}" ]; then
        alert "Dit installatiescript is bedoeld voor macOS."
        exit 1
    fi
    mkdir -p "$INSTALL_DIR" "$DATA_DIR" "$TOOLS_DIR" "$LOG_DIR"
    touch "$INSTALL_DIR/$MARKER"
    take_lock || { alert "Er draait al een installatie of start van Rubricmaker."; exit 1; }
    install_page_begin

    say "[1/4] Benodigde programma's klaarzetten..."
    ensure_uv
    ensure_node
    ensure_venv

    say "[2/4] Nieuwste versie van Rubricmaker ophalen..."
    local version
    version="$(latest_version)"
    if [ -z "$version" ]; then
        install_fail "Rubricmaker kan GitHub niet bereiken. Controleer je internet en plak het installatiecommando opnieuw in Terminal." \
            "Kan GitHub niet bereiken. Controleer je internetverbinding en probeer het opnieuw."
    fi
    stop_server
    install_version "$version" || install_fail "Het opbouwen van de app is mislukt. Plak het installatiecommando nog een keer in Terminal. Lukt het dan nog niet? $INSTALL_HELP" \
        "Bouwen mislukt. Zie $LOG_DIR/install.log"

    say "[3/4] Snelkoppeling op het bureaublad maken..."
    install_page_write 5
    create_mac_app

    say "[4/4] Rubricmaker starten..."
    install_page_write 6
    start_server || install_fail "Rubricmaker start niet. Plak het installatiecommando nog een keer in Terminal. Lukt het dan nog niet? Vraag Michael om hulp en noem dit logbestand: $LOG_DIR/server.log" \
        "Rubricmaker start niet. Zie $LOG_DIR/server.log"
    install_page_write 6 klaar
    INSTALL_PAGE=0
    open_url "http://127.0.0.1:$(current_port)"

    say ""
    say "Klaar! Rubricmaker staat open in je browser."
    say "Volgende keer: dubbelklik op 'Rubricmaker' op je bureaublad."
    say "Je gegevens staan in $DATA_DIR (alleen op deze computer)."
}

cmd_start() {
    if [ ! -x "$VENV_DIR/bin/python" ] || [ ! -f "$APP_DIR/frontend/dist/index.html" ]; then
        alert "Rubricmaker is niet (volledig) geïnstalleerd. Voer het installatiecommando opnieuw uit."
        exit 1
    fi
    if ! take_lock; then
        # Er wordt al gestart. Wordt er bijgewerkt, toon dan de voortgangspagina opnieuw;
        # anders alleen de browser openen zodra de server er is.
        local busy
        busy="$(status_url)"
        if [ -n "$busy" ]; then open_url "$busy"; exit 0; fi
        for _ in $(seq 1 120); do server_running && break; sleep 1; done
        server_running && open_url "http://127.0.0.1:$(current_port)"
        exit 0
    fi

    local latest update_error=""
    latest="$(latest_version)"
    if [ -n "$latest" ] && [ "$latest" != "$(installed_version)" ]; then
        mkdir -p "$LOG_DIR"
        # Voortgangspagina in de browser; lukt dat niet, dan alleen een melding.
        status_begin || notify "Nieuwe versie gevonden. Rubricmaker wordt bijgewerkt, dit duurt ongeveer een minuut."
        ensure_uv && ensure_node && ensure_venv || true
        stop_server
        if install_version "$latest" >> "$LOG_DIR/install.log" 2>&1; then
            create_mac_app || say "Snelkoppeling bijwerken lukte niet." >&2
        else
            rm -rf "$INSTALL_DIR/app.new"
            update_error="Bijwerken is mislukt. Je werkt verder met de vorige versie."
            [ "$STATUS_ACTIVE" = 1 ] || alert "$update_error"
        fi
    fi

    if ! server_running; then
        status_step 5 "Rubricmaker starten"
        daily_backup || true
        stop_server
        if ! start_server; then
            status_finish "" "Rubricmaker start niet."
            alert "Rubricmaker start niet. Zie $LOG_DIR/server.log"
            exit 1
        fi
    fi
    local url="http://127.0.0.1:$(current_port)"
    if [ "$STATUS_ACTIVE" = 1 ]; then
        # De voortgangspagina springt zelf door naar Rubricmaker.
        status_finish "$url" "$update_error"
    else
        open_url "$url"
    fi
}

cmd_stop() { stop_server; say "Rubricmaker is gestopt."; }

main() {
    ARCH="$(detect_arch)"
    case "${1:-install}" in
        install|update) cmd_install ;;
        start)
            # Bij starten via het icoon is er geen Terminal: bewaar foutmeldingen in een log.
            mkdir -p "$LOG_DIR"
            exec 2>> "$LOG_DIR/start.log"
            echo "--- $(date '+%Y-%m-%d %H:%M:%S') start" >&2
            cmd_start ;;
        stop) cmd_stop ;;
        *) say "Gebruik: $0 [install|start|stop]"; exit 1 ;;
    esac
}

# Alles staat in functies, zodat bash het hele script inleest voordat het begint
# (veilig bij "curl | bash" en wanneer een update dit bestand vervangt).
main "$@" < /dev/null
exit 0
