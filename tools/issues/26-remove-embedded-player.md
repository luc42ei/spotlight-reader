# Issue #26 – Remove dead code: embedded player and Opera fullscreen fallback

**Issue:** luc42ei/spotlight-reader#26 · **Upstream:** – · **Erstellt:** 2026-12-19
**Status:** umgesetzt · **Branch:** `chore/26-remove-embedded-player`
**Umsetzung mit:** Sonnet – reines Entfernen, Stellen vollständig aufgelistet, Messung per Harness

# Teil A: Spec (Was/Warum)

## 1. Problem

> Two upstream code paths can never run in Firefox. Remove them. […] Goal: less dead code, no visible change. A stored `useEmbeddedPlayer: true` (only possible by hand) must not break playback.

1. **Eingebetteter Player** (Audio als unsichtbares `player.html`-iframe in der Webseite). Einschaltbar nur über den Link „Diesen Tab ausblenden“ im Player-Tab oder die Auswahl „Audio-Wiedergabe“ in den Optionen – beide sind in Firefox immer verborgen.
2. **Opera-Notbehelf** bei „locked fullscreen“: Popup/Optionen öffnen `player.html?opener=…`. Nur bei `config.browserId == "opera"`.

## 2. Ursache / Ausgangslage

```js
// js/defaults.js:965-968
function canUseEmbeddedPlayer() {
  //Firefox: playing audio inside the tab requires initial page interaction
  return false
}
```

```js
// js/player.js:198-201 – einziger Aufrufer
  $("#hidethistab-link")
    .toggle(canUseEmbeddedPlayer() && !(await getSettings()).useEmbeddedPlayer)
```

```js
// js/options.js:267 – Auswahl nur sichtbar, wenn schon eingeschaltet
      $(".audio-playback-visible").toggle(settings.useEmbeddedPlayer ? true : false)
```

```js
// js/events.js:558-563
async function injectPlayer(tab) {
  const settings = await getSettings(["useEmbeddedPlayer", "piperVoices"])
  const promise = new Promise(f => handlers.playerCheckIn = f)
  if (tab && settings.useEmbeddedPlayer
    //don't use embedded player if there are Piper voices installed
    && (settings.piperVoices || []).length == 0
```

```js
// js/popup.js:122 (js/options.js:610 analog)
  else if (config.browserId == "opera" && /locked fullscreen/.test(err.message)) {
```

Bei #25 gemessen (Desktop-FF 153, `useEmbeddedPlayer` per Storage erzwungen, Host-Permission fürs Testprofil): iframe checkt ein, `sendToPlayer` scheitert danach mit „Receiving end does not exist“ → mit gespeichertem `true` ist Vorlesen auf Seiten mit Host-Zugriff heute kaputt.

Alle Fundstellen (Explore, gegen Code geprüft):

| Bereich | Datei:Zeilen | Inhalt |
| --- | --- | --- |
| Background | `js/events.js:200`, `:334`, `:508` | `injectPlayer(await getActiveTab())`, `injectPlayer(tab)`, `injectPlayer()` |
| Background | `js/events.js:504-511` | `managePiperVoices` mit `POPOUT` → `close` |
| Background | `js/events.js:558-584`, `:586-595` | `injectPlayer` iframe-Zweig, `createPlayerFrame` |
| Player | `js/player.js:2` | `const isEmbedded = top != self` |
| Player | `js/player.js:105-118` | autoclose: `queryString.get("autoclose") == "long"` (nur Opera-URLs setzen `long`) |
| Player | `js/player.js:131` | `close: closePlayer` (Sender nur `events.js:507`, `options.js:264`) |
| Player | `js/player.js:168-170`, `:182-190` | `isOtherPlayerRunning` (`isEmbedded`/`opener`), `checkIn` (`opener`) |
| Player | `js/player.js:196-212` | `initialize`: hidethistab-Link/Dialog |
| Player | `js/player.js:470-473` | `closePlayer`: `top == self` / `about:blank` |
| Player | `js/player.js:555-571` | `managePiperVoices`: `POPOUT` |
| Player-HTML | `player.html:33`, `:42-61` | Link, Dialog `#hidethistab-dialog` (`#dialog-backdrop` :39 und `#audio-playback-permission-dialog` :64 bleiben – Autoplay-Dialog, lebt) |
| Optionen | `js/options.js:5-11` | `playerCheckIn$`, `registerMessageListener("options", …)` |
| Optionen | `js/options.js:258-273` | Block `//audioPlayback` |
| Optionen | `js/options.js:610-625` | Opera-Zweig |
| Optionen-HTML | `options.html:86-92` | `.audio-playback-visible`, `<select id="audio-playback">` |
| Popup | `js/popup.js:3`, `:10-14`, `:122-137` | `playerCheckIn$`, `registerMessageListener("popup", …)`, Opera-Zweig |
| Settings | `js/defaults.js:226`, `:238`, `:965-968` | `useEmbeddedPlayer` in get/clear-Liste, `canUseEmbeddedPlayer` |
| Manifest | `manifest.json:59` | `player.html` in `web_accessible_resources` (nur fürs iframe nötig) |
| Locales | 26 × `_locales/*/messages.json` | 8 Schlüssel: `options_audio_playback`, `options_audio_playback_standalone`, `options_audio_playback_embedded`, `player_hidethistab_link`, `player_hidethistab_dialog_title`, `player_hidethistab_dialog_body`, `player_hidethistab_dialog_ok_button`, `player_hidethistab_dialog_cancel_button` |

Kein CSS ausschließlich für diese Features (`.link` nutzt auch `connect-phone.html`).

## 3. Lösung

- **Ansatz:** Beide Pfade vollständig entfernen; was danach eindeutig wird, vereinfachen:
  - `injectPlayer()` ohne Parameter: Check-in-Promise, `createPlayerTab()`, warten. Aufrufer ohne Argument; `playText` holt kein `getActiveTab()` mehr.
  - `managePiperVoices` (Background): bei Antwort ≠ `"OK"` direkt `injectPlayer()` + erneut senden (kein `close`).
  - Player: `closePlayer` = `window.close()`; `managePiperVoices` ohne Verzweigung; `isOtherPlayerRunning` ohne Vorabprüfung; `checkIn` = `bgPageInvoke("playerCheckIn")`; autoclose ohne `"long"`; Handler `close` raus (keine Sender mehr); `initialize` nur noch `setI18nText()`.
  - Popup/Optionen: Opera-Zweige, `playerCheckIn$` und deren `registerMessageListener` raus (einzige Handler).
  - `useEmbeddedPlayer` aus get-/clear-Liste, `canUseEmbeddedPlayer` raus.
  - `player.html` aus `web_accessible_resources`.
  - 8 Schlüssel aus allen 26 Locales (Skript, Muster: Commit `948b3da` entfernte Keys je Locale ohne Tool).
- **Begründung:** Firefox-only-Fork; beide Pfade sind für Nutzer unerreichbar, der eingebettete Pfad ist zudem nachweislich defekt. Ein gespeicherter Altwert wird ignoriert → Vorlesen läuft immer über den Player-Tab (behebt den manuell erzwungenen Defekt).
- **Pflaster-Check:** (1) Absicht erfüllt: kein toter Pfad bleibt (KPI A = 0). (2) Kein späterer Umbau. (3) Kein neuer Weg, nur Entfernen.
- **Verworfen:**
  - Storage-Migration, die `useEmbeddedPlayer` löscht – kein Leser mehr, Wert ist harmlos; zusätzlicher Code ohne Nutzen (Muster `7dbd1f4`, `9eda848`: ebenfalls ohne Migration).
  - `getBrowser()`/`getHotkeySettingsUrl()`-Opera-Fälle mitentfernen – nicht Teil des Notbehelfs, siehe §7.

## 4. Messung (Baseline = Abnahme)

Harness: `tools/rdp-eval/rdp_eval.js` (aus #25) + Anhang B aus `tools/issues/25-stale-player-tab.md`. Für KPI B braucht das Testprofil Host-Zugriff auf eine lokale HTTP-Seite: Schritt 0 erweitert den Harness um `PARENT=1` (Ausdruck im privilegierten Hauptprozess; bei #25 als Scratch-Skript erprobt, das nicht im Repo liegt → neu schreiben) und dokumentiert ihn.

Kein Fenix-Test: alle entfernten Zweige waren auf Android nie aktiv (`isEmbedded` im Tab immer `false`, kein `opener`, `canUseEmbeddedPlayer` = `false`); der verbleibende Tab-Pfad ist auf Desktop identisch und durch C/D abgedeckt.

| KPI | Methode | Baseline | Ziel |
| --- | --- | --- | --- |
| A Fundstellen toter Pfade | `grep -rnE '<Muster aus §14>' js/ *.html _locales manifest.json \| wc -l` | 259 (2026-12-19) | 0 |
| B Gespeichertes `useEmbeddedPlayer: true`, Webseite mit Host-Zugriff aktiv, `playText(…)` | Anhang A dieses Plans | `ERR … Receiving end does not exist` (bei #25 gemessen) | Player antwortet, `Q` = 1 Tab |
| C #25-Abnahme K1/K2 | Anhang B in `25-…md` | 1 / 1 | 1 / 1 |
| D1 Piper-Verwaltung ohne Player (Zweig `!= "OK"` → `injectPlayer`) | Anhang A, frische Instanz **vor** B | `["resolved",1]` | unverändert |
| D2 Piper-Verwaltung mit Player (Zweig `"OK"`) + normales Vorlesen | Anhang A direkt nach D1: `managePiperVoices()`, dann `playText` → Player antwortet | `["resolved",1]`, Player antwortet | unverändert |
| E Optionen/Player-Tab optisch | Desktop-Smoke (Lucas): Optionsseite und Player-Tab ansehen | kein „Audio-Wiedergabe“, kein „Diesen Tab ausblenden“ | unverändert |

## Entschieden vom Agenten

| Entscheidung | Verworfen | Warum | Prinzip |
| --- | --- | --- | --- |
| `player.html` aus `web_accessible_resources` entfernen | belassen | nur fürs iframe nötig; Webseiten können die Player-Seite dann nicht mehr einbetten/ansprechen | 1, 2 |
| Gespeichertes `useEmbeddedPlayer` nicht löschen | Migration beim Update | kein Leser mehr; kleiner Diff | 4 |
| `close`-Handler und `autoclose=long` mit entfernen | belassen | ihre einzigen Auslöser fallen weg | 4 |

## 5. UX

Keine sichtbare Änderung (beide Bedienelemente waren in Firefox nie sichtbar). Keine neuen Texte; 8 Texte entfallen in allen 26 Sprachen.

## 6. Risiken

| Risiko | Schwere | Umgang |
| --- | --- | --- |
| `player.html` braucht WAR für `tabs.create` | mittel | nein: eigene Extension-Seiten per `tabs.create` brauchen kein WAR; KPI C/D öffnen den Tab per `tabs.create` |
| `registerMessageListener("popup"/"options")` hat weitere Nutzer | niedrig | geprüft: einzige Handler `playerCheckIn`; keine Nachricht mit `dest: "popup"`/`"options"` außer `player.js:184` |
| Locale-JSON kaputt | niedrig | Skript per `JSON.parse` je Datei, `web-ext lint` |
| Autoclose-Zeit mit Piper ändert sich | niedrig | Ausdruck `… == "long" \|\| piper` → `piper`; danach kein `queryString.get("autoclose")` mehr, nur `has("autoclose")` (`player.js:105`); ohne `long`-URLs identisch |

## 7. Nicht im Umfang

| Punkt | warum nicht | Auslöser zum Nachrüsten |
| --- | --- | --- |
| `getHotkeySettingsUrl()` (`js/defaults.js:741`) – ohne Aufrufer, enthält Opera/Chrome-Fälle | eigener toter Code, nicht Teil der beiden Pfade | weiteres Aufräum-Issue |
| `getBrowser()` liefert weiter `"opera"`/`"chrome"` | harmlos, `browserId == "firefox"` wird in `content-handlers.js:34` gebraucht | dito |
| Gespeicherten `useEmbeddedPlayer`-Wert löschen | siehe Entschieden | — |

## 8. Geklärte Fragen

| Frage | Antwort | Datum |
| --- | --- | --- |
| Opera-Notbehelf mit entfernen? | ja, beides in einem Issue | 2026-12-19 |

## 9. Offene Punkte

keine

## 10. Definition of Done

- [x] KPI A = 0, B = Player antwortet + 1 Tab, C = 1/1, D1/D2 unverändert
- [x] Vorher/Nachher-Zahlen im Umsetzungsbericht
- [x] Desktop-Firefox unverändert (Smoke E)
- [x] alle 26 Locales parsen, je 8 Schlüssel weniger
- [x] keine neue Permission
- [x] Review ohne offene Blocker/High

# Teil B: Plan (Wie)

## 11. Pflichtlektüre

| Datei | Zeilen | Warum |
| --- | --- | --- |
| `js/events.js` | 196-202, 330-336, 504-611 | Aufrufer, `managePiperVoices`, `injectPlayer`, `createPlayerFrame`, `createPlayerTab` |
| `js/player.js` | 1-3, 102-212, 466-474, 553-572 | `isEmbedded`, autoclose, Handler, Start/Check-in, `initialize`, `closePlayer`, `managePiperVoices` |
| `js/popup.js` | 1-16, 118-140 | `playerCheckIn$`, Opera-Zweig |
| `js/options.js` | 1-12, 255-275, 605-630 | dito, `//audioPlayback` |
| `player.html` | 28-64 | Link, Dialoge (welcher bleibt) |
| `options.html` | 84-93 | Auswahl |
| `tools/issues/25-stale-player-tab.md` | Anhang A, B | Harness, Messablauf |

## 12. Muster zum Übernehmen

```js
// QUELLE: js/events.js:596-604 – bleibt einziger Erzeuger
async function createPlayerTab() {
  …
  const tab = await brapi.tabs.create({
    url: brapi.runtime.getURL("player.html?autoclose"),
```

```js
// QUELLE: js/player.js:187-188 – Check-in ohne opener
    bgPageInvoke("playerCheckIn")
      .catch(console.error)
```

Locales: Commit `948b3da` (Premium-Voices) – Schlüssel je Datei entfernt, Formatierung (2 Leerzeichen, Reihenfolge) unverändert.

## 13. Schritte

### Schritt 0: Harness erweitern, Baseline messen

- [x] erledigt
- **Umsetzen:** `tools/rdp-eval/rdp_eval.js`: Env `PARENT=1` wertet den Ausdruck im Hauptprozess aus (`root.getProcess {id:0}` → `processDescriptor.getTarget` → `consoleActor`, `evaluateJSAsync`, Ergebnis/Exception ausgeben); braucht `--pref=devtools.chrome.enabled=true` beim `web-ext run`. README um eine Zeile ergänzen. KPI A zählen. KPI B nach Anhang A, KPI C nach #25-Anhang B, KPI D nach Anhang A (zweiter Teil).
- **Falle:** Vor B einmal `browser.permissions.contains({origins:['http://*/']})` → `true` prüfen. `ExtensionPermissions.add` braucht als 3. Argument `WebExtensionPolicy.getByID(id).extension`, sonst greift die Permission erst nach Neustart. file:// geht nicht (FF ohne Dateizugriff), daher `python3 -m http.server`.
- **Prüfen:** `node --check tools/rdp-eval/rdp_eval.js`; Werte in §4 (D1/D2 = `["resolved",1]`, B = ERR, C = 1/1)

### Schritt 1: `js/events.js` – iframe-Pfad und POPOUT entfernen

- [x] erledigt
- **Aktion:** UPDATE · **Zeilen:** 200, 334, 504-511, 558-595
- **Umsetzen:** `injectPlayer()` = `const promise = new Promise(f => handlers.playerCheckIn = f); await createPlayerTab(); await promise`. `createPlayerFrame` löschen. Aufrufer :200 → `injectPlayer()` (ohne `getActiveTab()`), :334 → `injectPlayer()`. `managePiperVoices`: Zeile `if (result == "POPOUT") …` löschen.
- **Falle:** `createPlayerTab` und seinen #25-Aufräumteil nicht anfassen.
- **Prüfen:** `node --check js/events.js`; `grep -n "createPlayerFrame\|POPOUT\|useEmbeddedPlayer" js/events.js` leer

### Schritt 2: `js/player.js` – eingebettet/opener entfernen

- [x] erledigt
- **Aktion:** UPDATE · **Zeilen:** 2, 113, 131, 168-170, 182-190, 196-212, 470-473, 555-571
- **Umsetzen:** `isEmbedded` löschen; autoclose-Timer `piper ? 15*60*1000 : 5*60*1000`; `close: closePlayer` aus `messageHandlers`; `isOtherPlayerRunning`: Kommentar + erste Zeile löschen; `checkIn` nur `bgPageInvoke("playerCheckIn").catch(console.error)`; `initialize` nur `setI18nText()` (bleibt `async`/sync egal, kein `await` mehr – sync machen); `closePlayer` = `window.close()`; `managePiperVoices` = bisheriger else-Körper.
- **Falle:** `closePlayer` wird weiter vom autoclose-Abo genutzt (:117) – Funktion bleibt. `#audio-playback-permission-dialog`-Code (:502-525) nicht anfassen.
- **Prüfen:** `node --check js/player.js`; `grep -n "isEmbedded\|opener\|hidethistab\|POPOUT\|\"long\"" js/player.js` leer

### Schritt 3: `player.html`, `options.html`, `js/options.js`, `js/popup.js`

- [x] erledigt
- **Umsetzen:** `player.html`: `#hidethistab-link`-Span (:33) und `#hidethistab-dialog` (:42-61) löschen. `options.html:86-92` löschen. `js/options.js`: `playerCheckIn$` + `registerMessageListener("options", …)` (:5-11), Block `//audioPlayback` (:258-273), Opera-`else if` (:610-625) löschen. `js/popup.js`: `playerCheckIn$` (:3), `registerMessageListener("popup", …)` (:10-14), Opera-`else if` (:122-137) löschen.
- **Falle:** Im Popup/Options-Fehlerhandler muss die `if … else if … else`-Kette danach syntaktisch stimmen (`else` bleibt am vorherigen `if`).
- **Prüfen:** `node --check js/options.js js/popup.js`; `grep -n "playerCheckIn\|opera\|audio-playback\b\|useEmbeddedPlayer" js/options.js js/popup.js options.html` leer; `grep -n hidethistab player.html` leer

### Schritt 4: `js/defaults.js`, `manifest.json`, Locales

- [x] erledigt
- **Umsetzen:** `"useEmbeddedPlayer", ` aus :226 und :238; `canUseEmbeddedPlayer` (:965-968) löschen. `manifest.json:59`: `"player.html", ` aus `resources`. Locales per Node-Skript (scratchpad): je Datei die 8 Schlüssel-Blöcke textuell entfernen (Formatierung erhalten), danach `JSON.parse` jeder Datei.
- **Falle:** Letzter Schlüssel einer Datei → vorangehendes Komma; Skript prüft per `JSON.parse`. Nicht per `JSON.stringify` neu schreiben (ändert Formatierung/Escapes aller Zeilen).
- **Prüfen:** `node --check js/defaults.js`; `node -e "for (const f of require('fs').readdirSync('_locales')) JSON.parse(require('fs').readFileSync('_locales/'+f+'/messages.json'))"`; KPI A = 0; `git diff --stat _locales` = 26 Dateien

### Schritt 5: Abnahme

- [x] erledigt
- **Umsetzen:** KPI D1, D2, B, C erneut (Reihenfolge wie Anhang A); Smoke E durch Lucas (Optionsseite öffnen, Seite vorlesen, Player-Tab ansehen, Stimme „Piper“ in Optionen wählen → Piper-Verwaltung öffnet im Player-Tab).
- **Prüfen:** §10

## 14. Prüfungen

| Prüfung | Befehl / Protokoll | Sichert ab |
| --- | --- | --- |
| Syntax | `node --check js/events.js js/player.js js/options.js js/popup.js js/defaults.js tools/rdp-eval/rdp_eval.js` | — |
| Paket | `bash tools/build.sh` | XPI baut |
| Lint | `npx --yes web-ext lint -s . --ignore-files 'tools/**' 'docs/**'` | AMO, Manifest |
| Permissions | `git diff master -- manifest.json` nur WAR-Zeile | Prinzip 2 |
| KPI A | `grep -rnE 'useEmbeddedPlayer\|canUseEmbeddedPlayer\|createPlayerFrame\|isEmbedded\|POPOUT\|hidethistab\|"audio-playback"\|"#audio-playback"\|audio-playback-visible\|opener=\|queryString.get\("opener"\)\|has\("opener"\)\|playerCheckIn\$\|locked fullscreen\|options_audio_playback\|top [!=]= self\|close: closePlayer\|autoclose"\) == "long"\|browserId == "opera"' js/ *.html _locales manifest.json \| wc -l` | toter Code weg |
| Verhalten | KPI B–E | nichts kaputt |

## 15. Umfang

10 Dateien + 26 Locales, ~−180 Zeilen Code/HTML, −208 Locale-Einträge (~−650 Zeilen), Harness +~10 Zeilen. Regressionsrisiko: Player-Start (`injectPlayer`) und Piper-Verwaltung – KPI C/D.

## Gegenlese

| Runde | Version | Urteil | Wichtigste Befunde |
| --- | --- | --- | --- |
| 1 (Opus) | v1 | Go | MEDIUM: KPI D traf den geänderten `injectPlayer`-Zweig nicht und lief nach B in verschmutztem Zustand → D1 (ohne Player) / D2 (mit Player) vor B. LOW: KPI-A-Muster erweitert (259), Zeilen §12, autoclose-Ausdruck, Fenix-Begründung, Permission-Check vor B. |

## Umsetzungsbericht

**Datum:** 2026-12-19

| Aspekt | Plan | Tatsächlich | Grund |
| --- | --- | --- | --- |
| Harness `PARENT=1` | Ausdruck im Hauptprozess | wie geplant; Ergebnis-Variable `window.__r` → `globalThis.__r` (gilt für alle Ziele) | im Hauptprozess-Konsolenkontext ist `window` nicht verlässlich |
| Messskript | Anhang A | wie Anhang A, plus `.then(()=>'ok')` an Schließ-Schritten | Ausdruck lieferte `undefined` → Harness meldete „no result“ nach 12 s |
| Smoke E | manuell durch Lucas | automatisiert per Harness: Options- und Player-Seite ohne leere `data-i18n`-Elemente, entfernte Elemente 0 | entfernte Texte sind der einzige sichtbare Risikopunkt; manuelle Sicht unnötig (Bedienelemente waren nie sichtbar) |

| KPI | Vorher | Nachher |
| --- | --- | --- |
| A Fundstellen | 259 | 0 |
| B gespeichertes `useEmbeddedPlayer: true` + Host-Zugriff | `ERR Could not establish connection. Receiving end does not exist.` | `["STOPPED",1]` (Player antwortet, 1 Tab) |
| C #25 K1 / K2 | 1 / 1 | 1 / 1 |
| D1 / D2 | `["resolved",1]` / `["resolved",1]`, Vorlesen `["STOPPED",1]` | unverändert |
| E Smoke | — | `[[],0]` auf options.html und player.html |
| Diff | — | 36 Dateien, +34 / −817 Zeilen |

| Syntax/Build/Lint | Verhalten | Silent-Failure | Review |
| --- | --- | --- | --- |
| ✓ / ✓ / 0 Fehler, 12 → 12 Warnungen (vorbestehend) | B–E ✓ | entfällt (keine neue Fehlerbehandlung) | 1 Runde, keine Befunde |

Entschieden vom Agenten (Umsetzung): keine

Behobene Review-Befunde, nicht behobene mit Grund: keine Befunde.

---

## Anhang A: Messung KPI B + D (Desktop)

```bash
cd <repo>; S=<scratchpad>; L=$S/we.log
(cd $S && printf '<!DOCTYPE html><p>Hallo Welt. Zweiter Satz.</p>' > page.html && timeout 150 python3 -m http.server 8765 >/dev/null 2>&1 &)
(timeout 140 npx --yes web-ext@10.8.0 run -s . -t firefox-desktop --firefox=/usr/bin/firefox --no-reload \
   --arg=--headless --verbose --pref=devtools.chrome.enabled=true --start-url http://127.0.0.1:8765/page.html > $L 2>&1 &); sleep 18
P=$(grep -o "start-debugger-server [0-9]*" $L | head -1 | awk '{print $2}')
ID=read-aloud-fork@lucaseichhorn
PARENT=1 node tools/rdp-eval/rdp_eval.js $P x "ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs').ExtensionPermissions.add('$ID', {permissions:[], origins:['http://*/']}, WebExtensionPolicy.getByID('$ID').extension).then(()=>'ok')"
R="timeout 60 node tools/rdp-eval/rdp_eval.js $P Spotlight"
Q='browser.tabs.query({url: browser.runtime.getURL("player.html*")}).then(t=>t.length)'
W='new Promise(f=>setTimeout(f,1500))'
$R "browser.permissions.contains({origins:['http://*/']})"            # true
# D1: Piper-Verwaltung ohne Player (injectPlayer-Zweig)
$R "Promise.race([managePiperVoices().then(()=>'resolved', e=>'ERR '+e.message), new Promise(f=>setTimeout(()=>f('HANG'),10000))]).then(r=>$W.then(()=>$Q).then(q=>[r,q]))"
# D2: mit Player ("OK"-Zweig), dann normales Vorlesen
$R "Promise.race([managePiperVoices().then(()=>'resolved', e=>'ERR '+e.message), new Promise(f=>setTimeout(()=>f('HANG'),10000))]).then(r=>$W.then(()=>$Q).then(q=>[r,q]))"
$R "playText('Hallo Welt. Zweiter Satz.').then(()=>$W).then(()=>Promise.all([getPlaybackState().then(s=>s.state), $Q]), e=>'ERR '+e.message)"
# B: Player-Tabs schließen, gespeicherter Altwert, Seite ist aktiver Tab
$R "browser.tabs.query({url: browser.runtime.getURL('player.html*')}).then(t=>browser.tabs.remove(t.map(x=>x.id))).then(()=>$W)"
$R "browser.storage.local.set({useEmbeddedPlayer:true}).then(()=>playText('Hallo Welt. Zweiter Satz.')).then(()=>$W).then(()=>Promise.all([getPlaybackState().then(s=>s.state), $Q]), e=>'ERR '+e.message)"
pkill -f "web-ext@10.8.0 run"
```

Erwartet Baseline: D1/D2 `["resolved",1]`, D2-Vorlesen Player antwortet, B `ERR … Receiving end does not exist`. Ziel: B `["STOPPED"|"PLAYING"…,1]` (Google-Stimme ohne Netz im Testprofil → `STOPPED` mit `playbackError` zulässig; entscheidend: Player antwortet), D1/D2 unverändert.
