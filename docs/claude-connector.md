# Claude-connector voor Rubricmaker: wat je zelf moet klikken

Met deze connector kan Claude (claude.ai, de apps en geplande taken in de cloud) je Rubricmaker lezen en nieuwe toetsen aanmaken. Duurt ongeveer 15 minuten.

**Claude mag:** klassen bekijken (leerlingen alleen als initialen en route), toetsen bekijken, resultaten bekijken (cijfer of niveau en punten), nieuwe toetsen aanmaken, en vragen toevoegen aan toetsen die Claude zelf maakte zolang er nog niet is nagekeken.

**Claude mag niet:** volledige namen zien, opmerkingen of gespreksnotities zien, iets verwijderen, scores invoeren of wijzigen, jouw bestaande toetsen wijzigen. Die tools bestaan gewoon niet.

---

## Stap 1. Gegevens opzoeken in Cloudflare

Open https://one.dash.cloudflare.com en kies je account.

1. **Team domain**: ga naar **Settings** (Instellingen) en zoek **Team name and domain**. Je ziet iets als `jouwteam.cloudflareaccess.com`. Noteer dit.
2. **AUD-tag**: ga naar **Access** (of **Access controls**) → **Applications**. Klik op je bestaande Rubricmaker-app (die van de e-maillogin) → **Configure** / **Edit** → tabblad **Overview** (Basic information). Kopieer de **Application Audience (AUD) Tag** (lange reeks letters en cijfers).

## Stap 2. De connector aanzetten op de Pi

1. Werk Rubricmaker bij zoals altijd (het update-icoon of `bash ~/rubricgrader/update.sh`).
2. Open een terminal op de Pi en typ:
   ```
   bash ~/rubricgrader/deploy/setup-claude-connector.sh
   ```
3. Beantwoord de vier vragen:
   - Domein: druk op Enter als `rubricmaker.party` al voorgesteld wordt.
   - E-mailadres: het adres waarmee je bij Cloudflare inlogt. Alleen dit adres kan een koppeling goedkeuren.
   - Team domain en AUD-tag: uit stap 1.
4. Aan het eind moet je zien: `Klaar. De connector staat aan op https://rubricmaker.party/mcp`.

## Stap 3. Claude doorlaten in Cloudflare

Je hele site blijft achter je e-maillogin. Alleen de paar adressen die Claude nodig heeft zet je open, en alleen voor de servers van Anthropic.

1. In het Zero Trust-dashboard: **Access** → **Applications** → **Add an application** → **Self-hosted**.
2. **Application name**: `Rubricmaker Claude-connector`.
3. Voeg drie keer een adres toe (**Add public hostname** of **Add domain**), steeds met domein `rubricmaker.party` en dit pad:
   - `mcp`
   - `mcp/*`
   - `.well-known/*`
4. Ga naar de policy (**Add a policy** / **Create new policy**):
   - Policy name: `Anthropic`
   - Action: **Bypass** (dus niet Allow en niet Service Auth)
   - Include: **IP ranges** met deze twee regels: `160.79.104.0/21` en `153.61.208.0/20`
5. Sla op. Verder niets aanpassen.

Belangrijk: `/oauth/authorize` (de toestemmingspagina) staat er bewust **niet** bij. Die moet achter je eigen login blijven, anders kan iedereen een koppeling goedkeuren.

De IP-adressen komen van https://platform.claude.com/docs/en/api/ip-addresses (stand december 2026). Verandert die lijst, pas dan de policy aan.

## Stap 4. Koppelen in Claude

1. Ga in claude.ai naar **Instellingen** → **Connectors** → **Add custom connector**.
2. Naam: `Rubricmaker toetsen` (je oude "Rubricmaker MCP" voor je takenlijst blijft gewoon bestaan).
3. URL: `https://rubricmaker.party/mcp`. Laat de geavanceerde velden (client ID en secret) leeg.
4. Klik **Add** en daarna **Connect**.
5. Je komt op je gewone Cloudflare-login, en daarna op de pagina **Claude koppelen aan Rubricmaker?**. Lees het lijstje en klik **Toestaan**.
6. Klaar. Claude ververst de toegang zelf, ook als je laptop uit staat. Een koppeling blijft 90 dagen geldig zolang hij gebruikt wordt.

Test het door Claude te vragen: "Welke toetsen staan er in Rubricmaker?"

## Beheer

Op de Pi, in een terminal:

| Wat | Typ |
|---|---|
| Staat hij aan, hoeveel koppelingen | `bash ~/rubricgrader/deploy/claude-connector.sh status` |
| Alle koppelingen intrekken | `bash ~/rubricgrader/deploy/claude-connector.sh intrekken` |
| Wat heeft Claude gedaan | `bash ~/rubricgrader/deploy/claude-connector.sh logboek 50` |
| Connector helemaal uitzetten | `rm ~/rubricgrader/claude-connector.conf` en daarna `sudo systemctl restart rubricmaker-api` |

## Als het niet lukt

- **"Couldn't reach the MCP server"** in Claude: controleer stap 3 (alle drie paden, actie Bypass, beide IP-reeksen). Staat in Cloudflare **Bot Fight Mode** aan (Security → Bots), zet die dan uit of maak een uitzondering voor dezelfde IP-reeksen.
- **"Alleen de eigenaar mag Claude koppelen"**: je bent met een ander e-mailadres ingelogd dan in stap 2. Draai het setup-script opnieuw.
- **"Je bent niet ingelogd via Cloudflare Access"**: de AUD-tag of het team domain klopt niet. Draai het setup-script opnieuw met de juiste waarden.

---

## Technische samenvatting (voor een volgende ontwikkelaar)

- Code: `backend/connector/` (`mcp.py` JSON-RPC, `oauth.py` autorisatieserver, `tools.py` tools, `access.py` Access-JWT-check, `config.py`). Staat uit zonder `claude-connector.conf` (Mac-installaties van collega's hebben die niet).
- Paden: `/mcp`, `/mcp/oauth/register`, `/mcp/oauth/token`, `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server[/mcp]` open voor Anthropic; `/oauth/authorize` achter Access en controleert zelf het `Cf-Access-Jwt-Assertion`-token (JWKS van het team, AUD, e-mail = eigenaar).
- Tokens en codes alleen als sha256-hash in de database. Code 10 min eenmalig, access 1 uur, refresh 90 dagen met rotatie; hergebruik trekt alle tokens van die client in. Max 20 clients. Max 20 mislukte pogingen per IP (`cf-connecting-ip`) per 10 minuten.
- Nonces en rem-tellers staan in het geheugen; de API draait als één proces (geen `--workers`). Het IP komt uit `cf-connecting-ip`, dus `--proxy-headers` is niet nodig.
- Nieuwe tabellen alleen (`claude_items`, `claude_log`, `oauth_clients`, `oauth_codes`, `oauth_tokens`): `create_all()` maakt ze aan, geen migratie nodig.
- `update.sh` test de nieuwe versie eerst in een aparte map en gaat alleen live als `pytest backend/tests` slaagt.
