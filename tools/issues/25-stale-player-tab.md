# Issue #25 – Android: stale player tab after restart leads to a second player tab

**Issue:** luc42ei/spotlight-reader#25 · **Upstream:** ken107/read-aloud#545 (gemerged, nur Chromium geprüft) · **Erstellt:** 2026-12-19
**Status:** umgesetzt · **Branch:** `fix/25-stale-player-tab`
**Umsetzung mit:** Opus – Messaging über mehrere Kontexte (Background ↔ Player-Tab ↔ iframe-Player), Fenix-Gerätetest mit Deutung

# Teil A: Spec (Was/Warum)

## 1. Problem

> Reproduced on Firefox for Android: start reading (player tab is created), quit Fenix from recent apps, restart, start reading again → **two player tabs**.
> Fix (as upstream ken107/read-aloud#545): In `createPlayerTab()`, first close any existing tabs matching `runtime.getURL("player.html*")` … Check this also holds on Fenix.

## 2. Ursache / Ausgangslage

Pfad: `playText`/`playTab` fragen per `stop()` nach einem Player; antwortet keiner, folgt `injectPlayer` → `createPlayerTab`.

```js
// js/events.js:331-335 (playTab; playText analog :198-201)
  const hasPlayer = await stop().then(res => res == true, err => false)
  ...
  if (!hasPlayer) await injectPlayer(tab)
  await sendToPlayer({method: "playTab"})
```

```js
// js/events.js:596-604
async function createPlayerTab() {
  const tab = await brapi.tabs.create({
    url: brapi.runtime.getURL("player.html?autoclose"),
    index: 0,
    active: false,
  })
  //Firefox for Android cannot pin tabs
  try { await brapi.tabs.update(tab.id, {pinned: true}) }
  catch (err) { console.warn(err) }
}
```

Der Player registriert sich beim Laden synchron als Empfänger `dest: "player"` und meldet sich an:

```js
// js/player.js:144-151
registerMessageListener("player", messageHandlers)

if (queryString.has("opener")) {
  brapi.runtime.sendMessage({dest: queryString.get("opener"), method: "playerCheckIn"})
    .catch(console.error)
} else {
  bgPageInvoke("playerCheckIn")
    .catch(console.error)
}
```

`registerMessageListener` (`js/messaging.js:95-110`) beantwortet jede Nachricht mit passendem `dest`. Laufen zwei Player, antworten beide; `runtime.sendMessage` nimmt die erste Antwort. Ein veralteter Player kann so z. B. `getPlaybackState` mit `STOPPED` beantworten, während der echte spielt.

### Messungen bei der Planung (2026-12-19)

**Desktop-Firefox 153 ESR** (Test-Add-on nur mit `storage`, sowie echtes Add-on über `web-ext run` + RDP):
- `tabs.query({url: runtime.getURL("player.html*")})` liefert eigene Tabs mit `url`, auch mit `discarded: true`; fremde Tabs kommen ohne `url`. `tabs.remove` auf den verworfenen Tab klappt. **Keine neue Permission nötig.**
- Echtes Add-on: Player-Tab per `tabs.discard` verworfen → `stop()` wirft „Receiving end does not exist“ → `injectPlayer()` → **2 Player-Tabs** (alter verworfen + neuer).
- Zweiter `player.html?autoclose`-Tab, während ein Player läuft → bleibt offen, **2 Player-Tabs**.

**Fenix 162.0.1** (AMO-Version 3.5.2, Pixel per USB, RDP über `adb forward`):
- Neustart per `am force-stop` + Start: **nicht reproduziert** (1 Tab vorher, 1 nachher).
- Issue-Variante (Lucas, Hervorhebung „In der Seite“, Firefox aus Recents gewischt, neu geöffnet, wieder vorgelesen): Tab-Übersicht zeigt **2 SR-Tabs**. `tabs.query({})` aus dem Background liefert aber nur **2 Tabs gesamt** (Webseite + neuer Player, id 10021). **Der wiederhergestellte, nicht geladene Tab existiert für die Tab-API nicht** – weder per URL-Filter noch in `tabs.query({})`.
- Ein früherer Durchlauf zeigte: Sobald der alte Tab angetippt wird (lädt), ist er per `tabs.query` sichtbar und läuft als zweiter Player (zwei `player.html`-Targets im RDP).

**Folge:** Der Upstream-Fix (alte Tabs in `createPlayerTab` per `tabs.query` schließen) greift auf Fenix für genau diesen Fall **nicht**. Der alte Tab ist erst erreichbar, wenn er lädt – dann läuft dort `player.js`.

## 3. Lösung

Zwei kleine Teile, die verschiedene Fälle abdecken (kein zweiter Weg für denselben Fall):

1. **`createPlayerTab()` (Upstream-Port, #545):** vor `tabs.create` alle per `tabs.query({url: runtime.getURL("player.html*")})` sichtbaren Player-Tabs schließen. Läuft nur, wenn kein Player auf `stop` geantwortet hat → jeder sichtbare Player-Tab ist verworfen/unresponsiv. Deckt Desktop (verworfene Tabs) und auf Fenix geladene, aber hängende Tabs ab.
2. **`player.js` – Selbstschließen beim Laden (Fenix-Fall):** Ein Player-**Tab** (`!isEmbedded`) fragt vor seiner Registrierung, ob schon ein Player antwortet (`runtime.sendMessage({dest: "player", method: "getPlaybackState", args: [{peek: true}]})`). Antwortet einer mit einem `state`, checkt der neue Tab trotzdem ein (damit ein wartendes `injectPlayer` nicht hängt; `sendToPlayer` erreicht dann den laufenden Player), registriert sich nicht und schließt sich per `tabs.getCurrent()` + `tabs.remove()`. Scheitert `tabs.remove`, registriert er sich doch normal (= heutiges Verhalten, autoclose räumt später). Sonst wie bisher: `registerMessageListener` + Check-in. Damit verschwindet der lazily wiederhergestellte Tab, sobald Fenix ihn lädt (Antippen), und es laufen nie zwei Player.

- **Begründung:** Auf Fenix ist der alte Tab bis zum Laden für die Extension unsichtbar (gemessen) – nur der Tab selbst kann sich dann wegräumen. Teil 1 bleibt nötig für Fälle, in denen der alte Tab sichtbar ist, aber nie lädt (Desktop-discard).
- **Pflaster-Check:** (1) Absicht „kein zweiter Player-Tab bleibt stehen“: auf Desktop vollständig, auf Fenix soweit technisch möglich (Tab bleibt sichtbar bis zum Antippen – siehe Bekannte Grenzen). (2) Kein späterer Umbau. (3) Nutzt bestehendes Messaging (`dest: "player"`, `getPlaybackState`), keine neue Nachricht.
- **Verworfen:**
  - `runtime.onStartup`-Aufräumen (Issue: „optionally“) – auf Fenix unsichtbar, auf Desktop werden angeheftete Player-Tabs beim Start geladen und schließen sich per autoclose; weckt die Event-Page bei jedem Browserstart ohne Nutzen.
  - Eingebetteter Player (iframe) auf Android – Upstream-Entscheidung für Standalone-Player (`2191ab0`), #20 (Sperrbildschirm) hängt am Tab.
  - `window.close()` (`closePlayer`) zum Selbstschließen – bei vom Browser wiederhergestellten Tabs nicht sicher erlaubt (nicht per Skript geöffnet); `tabs.remove` auf den eigenen Tab braucht keine Permission (Desktop gemessen).

## 4. Messung (Baseline = Abnahme)

Harness: `tools/rdp-eval/rdp_eval.js` (Anhang A, neu) + `web-ext run` headless (Desktop) bzw. `adb forward` (Fenix). Ausdruck `Q` = `browser.tabs.query({url: browser.runtime.getURL("player.html*")}).then(t=>t.map(x=>x.id+" "+x.status+" d="+x.discarded))`.

| KPI | Methode | Baseline (2026-12-19) | Ziel |
| --- | --- | --- | --- |
| K1 Desktop: Player-Tabs nach discard + `injectPlayer()` | Anhang B, Schritte 1–4 | 2 | 1 (neuer, nicht discarded) |
| K2 Desktop: Player-Tabs, wenn ein 2. `player.html?autoclose` bei laufendem Player lädt | Anhang B, Schritt 5 | 2 (beide offen) | 1 (2. schließt sich ≤ 2 s) |
| K3 Fenix: wie K2, Testbuild per `web-ext run -t firefox-android` | Anhang B auf Fenix | 2 | 1 |
| K4 Desktop: normales Vorlesen | `playText("Hallo Welt. Zweiter Satz.")` per RDP, dann `getPlaybackState()` | Player antwortet | unverändert, genau 1 Player-Tab |
| K4b Desktop: eingebetteter Player + Piper-Popout | `updateSettings({useEmbeddedPlayer:true})`, Webseite als aktiver Tab, `playText(…)` → `Q` leer, Player antwortet; danach `managePiperVoices()` → Promise löst auf, `Q` = 1 Tab; Einstellung zurücksetzen | eingebettet: `playText` wirft „Receiving end does not exist“ (headless, vorbestehend); Piper-Popout löst auf, `Q` = 1 Tab | unverändert |
| K5 Fenix Ende-zu-Ende (Recents-Protokoll, §9) | Lucas nach Release | Tab-Übersicht 2 SR-Tabs; alter Tab nach Antippen bleibt | alter Tab schließt sich beim Antippen |

## Entschieden vom Agenten

| Entscheidung | Verworfen | Warum | Prinzip |
| --- | --- | --- | --- |
| Zusätzlich Selbstschließen in `player.js` | nur Upstream-Port wie im Issue | Upstream-Port wirkt auf Fenix nachweislich nicht (Tab unsichtbar) | 3 |
| Kein `runtime.onStartup`-Aufräumen | Issue-Option „optionally on onStartup“ | ohne Wirkung auf Fenix, Desktop braucht es nicht; weckt Event-Page bei jedem Start | 4 |
| Alter Tab auf Fenix bleibt in der Tab-Übersicht, bis er angetippt wird | — | technisch nicht anders lösbar ohne neue Permission/Architektur | 2, 4 |

## 5. UX

Keine neue Oberfläche, keine Texte. Fenix: alter Tab verschwindet beim Antippen sofort statt nach 5 min idle.

## 6. Risiken

| Risiko | Schwere | Umgang |
| --- | --- | --- |
| Legitimer neuer Player schließt sich fälschlich | hoch | Nur wenn ein anderer Player mit `state` antwortet; `injectPlayer` läuft nur, wenn keiner antwortete, und Teil 1 schließt vorher sichtbare Alt-Tabs. K4 prüft. |
| Check-in verzögert sich um eine Nachrichtenrunde | niedrig | ohne anderen Player: `sendMessage` wirft „Receiving end does not exist“ (gemessen) oder liefert `undefined` (wacher Background ohne Antwort) – beides „kein Player“; `injectPlayer` wartet ohnehin auf Check-in |
| Neuer Tab schließt sich, während `injectPlayer` auf Check-in wartet (Piper-Popout-Race, eingebetteter Player hängt) | mittel | Tab checkt vor dem Schließen ein → kein Hänger; K4b prüft Popout-Pfad |
| Piper-Popout: eingebetteter Player bekommt `close`, danach neuer Tab (`events.js:504-510`) | niedrig | iframe navigiert nach `about:blank`, bevor der neue Tab geladen ist; falls nicht: Check-in vor Selbstschließen (s. o.) |
| Doppelter `injectPlayer` (zwei schnelle Play-Klicks): Teil 1 schließt den ladenden ersten Tab | niedrig | heute schon defekt (`handlers.playerCheckIn` wird überschrieben, erster Aufruf hängt); nicht verschlimmert → Bekannte Grenze |

## 7. Nicht im Umfang

| Punkt | warum nicht | Auslöser zum Nachrüsten |
| --- | --- | --- |
| Alten Fenix-Tab ohne Antippen entfernen | für die Tab-API unsichtbar | Fenix-API ändert sich |
| Race bei doppeltem `injectPlayer` | vorbestehend | Nutzerbericht |
| Zwei Alt-Player-Tabs laden gleichzeitig: beide fragen vor Registrierung, keiner antwortet, beide bleiben | selten (Bekannte Grenze), autoclose räumt nach 5 min | Nutzerbericht |
| Fenix-Ende-zu-Ende vor Release über signiertes unlisted XPI | Aufwand (Versionsnummer, AMO-Signatur) für S-Issue zu hoch | K5 scheitert |

## 8. Geklärte Fragen

| Frage | Antwort | Datum |
| --- | --- | --- |
| Fenix-Messung mit dauerhaft installiertem Add-on? | Lucas hat AMO-Version 3.5.2 installiert; Repro gelungen (Recents wischen, In-Page-Modus) | 2026-12-19 |

## 9. Offene Punkte

| Nr | Punkt | Warum nicht klärbar | Folge, wenn anders |
| --- | --- | --- | --- |
| 1 | K5: Ende-zu-Ende auf Fenix (wiederhergestellter Tab schließt sich beim Antippen) | temporär installierte Testbuilds verschwinden beim Fenix-Neustart; nur mit signiertem Release prüfbar | Scheitert `tabs.remove` im wiederhergestellten Tab: Tab registriert sich normal (heutiges Verhalten, autoclose nach 5 min) → Folge-Issue |

Protokoll K5 (nach Release, Lucas): Hervorhebung „In der Seite“ → auf Webseite vorlesen, pausieren → Firefox aus Recents wischen → öffnen → wieder vorlesen, pausieren → Tab-Übersicht: SR-Tabs zählen (erwartet 2) → alten SR-Tab antippen → verschwindet er sofort? Danach vorlesen: läuft normal?

## 10. Definition of Done

- [x] K1 = 1, K2 = 1, K3 = 1, K4/K4b unverändert
- [x] Vorher/Nachher-Zahlen im Umsetzungsbericht
- [x] Desktop-Firefox: normales Vorlesen, Pause/Weiter, Stop, autoclose unverändert
- [x] keine neue Permission (`manifest.json` unverändert)
- [x] Review ohne offene Blocker/High

# Teil B: Plan (Wie)

## 11. Pflichtlektüre

| Datei | Zeilen | Warum |
| --- | --- | --- |
| `js/events.js` | 198-201, 331-335, 504-511, 558-614 | Aufrufer, `injectPlayer`, `createPlayerTab`, `sendToPlayer` |
| `js/player.js` | 1-3, 105-118, 144-151, 233-254, 432-435, 469 | `isEmbedded`, autoclose, Registrierung, `getPlaybackState`, `closePlayer`, `tabs.getCurrent`-Muster |
| `js/messaging.js` | 95-110 | Empfänger-Logik |

## 12. Muster zum Übernehmen

```js
// QUELLE: js/events.js:600-601 – Fehler bei optionalen Tab-Operationen loggen statt werfen
  try { await brapi.tabs.update(tab.id, {pinned: true}) }
  catch (err) { console.warn(err) }
```

```js
// QUELLE: js/player.js:469 – eigenen Tab ermitteln (ohne Permission)
    const thisTab = await brapi.tabs.getCurrent()
```

```js
// QUELLE: js/events.js:379 – getPlaybackState mit opts
    return await sendToPlayer({method: "getPlaybackState", args: opts ? [opts] : undefined}) || {state: "STOPPED"}
```

## 13. Schritte

### Schritt 0: Harness anlegen, Baseline messen

- [x] erledigt
- **Umsetzen:** Anhang A als `tools/rdp-eval/rdp_eval.js` anlegen (plus 5-zeilige `README.md` mit Aufruf Desktop/Fenix). Anhang B auf unverändertem Stand ausführen (Desktop), Werte mit §4 vergleichen; K4/K4b messen. K3: Fenix-Testbuild per `npx --yes web-ext@10.8.0 run -s . -t firefox-android --android-device <id> --firefox-apk org.mozilla.firefox` installieren (überlagert die AMO-Version mit gleicher gecko-ID vermutlich temporär; falls nicht, AMO-Version vorher in Fenix deaktivieren), `adb forward tcp:6123 localabstract:org.mozilla.firefox/firefox-debugger-socket`, Anhang B Schritte 1 und 5 mit Port 6123.
- **Falle:** Background-Event-Page kann schlafen → Harness meldet „no target“. Desktop: direkt nach Start messen; Fenix: Popup des Add-ons öffnen lassen (weckt Background) oder `TARGET=player.html` nutzen, solange ein Player-Tab offen ist. **Kein** `RELOAD=1`, solange Player-Tabs gemessen werden (Reload schließt Extension-Tabs).
- **Prüfen:** K1 = 2, K2 = 2, K3 notiert in §4

### Schritt 1: `js/events.js` – `createPlayerTab()` räumt sichtbare Alt-Tabs ab

- [x] erledigt
- **Aktion:** UPDATE · **Datei:** `js/events.js` · **Zeilen:** 596-604
- **Umsetzen:** Am Anfang von `createPlayerTab()`: `tabs.query({url: brapi.runtime.getURL("player.html*")})`, IDs per `tabs.remove` schließen; beides in `try { … } catch (err) { console.warn(err) }`, damit ein Fehler das Öffnen des neuen Tabs nicht verhindert. Kurzer Kommentar: läuft nur, wenn kein Player auf `stop` antwortete → vorhandene Tabs sind verworfen/unresponsiv (#25, upstream #545). Leere Trefferliste → kein `remove`-Aufruf.
- **Muster:** `js/events.js:600-601`
- **Falle:** Nicht in `injectPlayer` verschieben – der iframe-Zweig (`createPlayerFrame`) braucht es nicht, nur Tab-Erzeugung.
- **Prüfen:** `node --check js/events.js`; Anhang B Schritte 1–4 → K1 = 1

### Schritt 2: `js/player.js` – Selbstschließen, wenn schon ein Player läuft

- [x] erledigt
- **Aktion:** UPDATE · **Datei:** `js/player.js` · **Zeilen:** 144-151
- **Umsetzen:** Registrierung + Check-in hinter eine Prüfung legen:
  - Prüfung nur für Tabs: `isEmbedded` → sofort „kein anderer Player“.
  - Sonst `brapi.runtime.sendMessage({dest: "player", method: "getPlaybackState", args: [{peek: true}]})`; Ergebnis mit `state` → anderer Player läuft; Fehler/leeres Ergebnis → keiner.
  - Check-in-Block (bisher Zeilen 146-151) in eine Funktion ziehen; er läuft in **beiden** Zweigen.
  - Anderer Player läuft: `console.info` mit Grund (#25), Check-in, nicht registrieren, dann `brapi.tabs.getCurrent().then(tab => brapi.tabs.remove(tab.id))`; bei Fehler `console.error` und doch `registerMessageListener("player", messageHandlers)` (heutiges Verhalten).
  - Sonst: `registerMessageListener("player", messageHandlers)`, dann Check-in – Reihenfolge wie heute.
  - `document.addEventListener("DOMContentLoaded", initialize)` (Zeile 154) bleibt synchron und unverändert.
- **Muster:** `js/player.js:469`, `js/events.js:379`
- **Falle:** `peek: true` übergeben, sonst löscht der echte Player seinen `playbackError` (`player.js:245`). Die Anfrage geht nicht an den eigenen Frame (eigener Listener ist noch nicht registriert). autoclose-Abo (Zeile 105-118) bleibt; der Tab ist ohnehin gleich zu.
- **Prüfen:** `node --check js/player.js`; Anhang B Schritt 5 → K2 = 1; K4, K4b

### Schritt 3: Abnahme

- [x] erledigt
- **Umsetzen:** Anhang B komplett auf Desktop (K1, K2, K4, K4b) und Schritte 1+5 auf Fenix-Testbuild (K3). Desktop-Smoke mit echtem Firefox (Lucas oder `web-ext run` mit Fenster): Seite vorlesen, Pause/Weiter, Stop, erneut vorlesen → genau 1 Player-Tab (`Q`). Werte in Umsetzungsbericht.
- **Prüfen:** §10 erfüllt

## 14. Prüfungen

| Prüfung | Befehl / Protokoll | Sichert ab |
| --- | --- | --- |
| Syntax | `node --check js/events.js js/player.js tools/rdp-eval/rdp_eval.js` | — |
| Paket | `bash tools/build.sh` | XPI baut |
| Lint | `npx --yes web-ext lint -s . --ignore-files 'tools/**' 'docs/**'` | AMO-Validierung |
| Permissions | `git diff master -- manifest.json` leer | Prinzip 2 |
| Verhalten | Anhang B (K1–K4), §9 Protokoll (K5 nach Release) | Fix wirkt |

## 15. Umfang

`js/events.js` (~8 Zeilen), `js/player.js` (~15 Zeilen), neu `tools/rdp-eval/` (Harness, nicht im XPI). Regressionsrisiko: Player-Start (Check-in) – durch K4 abgedeckt.

## Gegenlese

| Runde | Version | Urteil | Wichtigste Befunde |
| --- | --- | --- | --- |
| 1 (Opus) | v1 | Go | MEDIUM: Hänger bei Selbstschließen ohne Check-in → Check-in vor Schließen; K4b (eingebetteter Player, Piper-Popout) ergänzt; Fallback widersprach §3 → Fallback = normal registrieren. LOW: Zeilen korrigiert, 2 Alt-Tabs gleichzeitig + unlisted XPI unter §7, Fehlertext §6, K3-Überlagerung. |

## Umsetzungsbericht

**Datum:** 2026-12-19

| Aspekt | Plan | Tatsächlich | Grund |
| --- | --- | --- | --- |
| `createPlayerTab` | alle Treffer schließen | nur Tabs mit `status != "loading"` | Review R2: zwei schnelle Starts hätten den frisch erzeugten Tab des ersten geschlossen; Alt-Tabs sind gemessen `complete`, ein ladender Doppel-Tab schließt sich über Teil 2 selbst |
| `isOtherPlayerRunning` | nur `isEmbedded` überspringt | auch `?opener=` überspringt | Review R1: Opera-Fallback (locked fullscreen) öffnet bewusst einen Ersatz-Player, während der alte noch antwortet |
| Fehler der Prüfung | `.catch` → kein Player | unerwartete Fehler und `{error}`-Antworten per `console.warn` geloggt | Silent-Failure-Check |
| K4b | Desktop headless | Host-Permission fürs Testprofil per privilegiertem RDP (`ExtensionPermissions.add`, Scratch-Skript) | file:// und `permissions.request` ohne Nutzergeste gesperrt |
| Desktop-Smoke | Lucas oder `web-ext run` | Lucas, Fenster-Firefox mit Testbuild | headless keine lokale Stimme |

| KPI | Vorher | Nachher |
| --- | --- | --- |
| K1 Desktop discard + `injectPlayer` | 2 Tabs | 1 |
| K2 Desktop 2. Player-Tab bei laufendem Player | 2 | 1 |
| K3 Fenix 162 (Testbuild) wie K2 | 2 | 1 |
| K4 Desktop normales Vorlesen | Player antwortet, 1 Tab | unverändert |
| K4b eingebettet + Piper-Popout | `playText` wirft (s. u.), Popout löst auf, 1 Tab | unverändert |
| Doppelstart (2× `injectPlayer` parallel) | 2 Tabs, B ok | 2 Tabs, B ok (§7-Grenze: beide laden gleichzeitig) |
| K5 Fenix Ende-zu-Ende (3.6.0 von AMO, Lucas 2026-12-19) | 2 SR-Tabs, alter bleibt | 2 SR-Tabs bis zum Antippen, alter verschwindet beim Antippen sofort ✓ |

| Syntax/Build/Lint | Verhalten | Silent-Failure | Review |
| --- | --- | --- | --- |
| ✓ / ✓ / 0 Fehler, 12 Warnungen (= master) | K1–K4b ✓, Smoke Lucas ✓ | 1 Befund übernommen (Logging) | 2 Runden (R1: 1 von 3 übernommen, R2: 1 von 2 entschärft) |

Entschieden vom Agenten (Umsetzung):

| Entscheidung | Verworfen | Warum | Prinzip |
| --- | --- | --- | --- |
| Ladende Player-Tabs nicht aufräumen | alle Treffer schließen | schützt parallelen Start; Ziel-Fälle (verworfen/hängend) sind `complete` | 3 |
| Opener-Tabs ohne Prüfung | Prüfung für alle Tabs | Opera-Fallback bliebe sonst wirkungslos | 3 |

Behobene Review-Befunde: R1 Opera-Opener; R2 Doppelstart (entschärft). Nicht behoben:
- R1 „Timeout für die Prüfung“: `injectPlayer` läuft nur, wenn `stop()` keine Antwort bekam; ein eingefrorener Player ließe bereits `stop()` hängen.
- R1 „Check-in des Alt-Tabs löst fremdes `injectPlayer` aus“: setzt einen antwortenden Player voraus, während `injectPlayer` wartet – widerspricht dessen Vorbedingung.
- R2 „Piper-Popout: Frame antwortet noch, neuer Tab schließt sich“: gemessen (headless und mit Fenster, auch master) empfängt der eingebettete Player in Firefox keine Nachrichten → POPOUT-Zweig in Firefox unerreichbar.

Randbefund (nicht gefixt): eingebetteter Player (`useEmbeddedPlayer`) empfängt in Firefox 153 keine `runtime`-Nachrichten – Check-in klappt, `sendToPlayer` scheitert mit „Receiving end does not exist“; vorbestehend. Für Nutzer nicht erreichbar: `canUseEmbeddedPlayer()` liefert in Firefox `false`, Link „Diesen Tab ausblenden“ und Optionsauswahl bleiben verborgen.

---

## Anhang A: `tools/rdp-eval/rdp_eval.js`

Bei der Planung erprobt (Desktop-FF 153 über `web-ext run`, Fenix 162 über `adb forward`). Aufruf: `node tools/rdp-eval/rdp_eval.js <port> <AddonName-Teil> '<JS-Ausdruck, darf Promise sein>'`. Env: `TARGET=<Regex>` (Default `_generated_background_page`, z. B. `player.html`), `RELOAD=1` (Add-on neu laden, falls Background schläft – schließt Extension-Tabs!), `V=1` (Protokoll-Log). Ausgabe: JSON-String des Ergebnisses auf stdout, Ziel-URLs auf stderr.

```js
// usage: node rdp_eval.js <port> <addonNameSubstr> <jsExpression>
const net = require("net")
const [port, addonName, expr] = process.argv.slice(2)
const sock = net.connect(+port, "127.0.0.1")
let buf = Buffer.alloc(0), waiters = [], events = []
sock.on("data", d => { buf = Buffer.concat([buf, d]); parse() })
function parse() {
  for (;;) {
    const i = buf.indexOf(":"); if (i < 0) return
    const len = +buf.slice(0, i).toString(); if (buf.length < i + 1 + len) return
    const msg = JSON.parse(buf.slice(i + 1, i + 1 + len).toString()); buf = buf.slice(i + 1 + len); if (process.env.V) console.error("<", JSON.stringify(msg).slice(0, 300))
    const w = waiters.findIndex(w => w.pred(msg))
    if (w >= 0) waiters.splice(w, 1)[0].f(msg); else events.push(msg)
  }
}
const wait = (pred, ms = 15000) => new Promise((f, r) => {
  const e = events.findIndex(pred); if (e >= 0) return f(events.splice(e, 1)[0])
  const t = setTimeout(() => r(new Error("timeout")), ms)
  waiters.push({pred, f: m => { clearTimeout(t); f(m) }})
})
const send = m => { const s = JSON.stringify(m); sock.write(Buffer.byteLength(s) + ":" + s) }
const req = async (to, type, extra = {}) => { send({to, type, ...extra}); return wait(m => m.from == to && !m.type || (m.from == to && m.error)) }
;(async () => {
  await wait(m => m.applicationType || m.from == "root")
  const addons = await req("root", "listAddons")
  const a = addons.addons.find(a => a.name.includes(addonName))
  if (!a) throw new Error("addon not found: " + addons.addons.map(a => a.name))
  const w = await req(a.actor, "getWatcher")
  send({to: w.actor, type: "watchTargets", targetType: "frame"})
  await new Promise(f => setTimeout(f, 2000))
  const forms = events.filter(m => m.type == "target-available-form").map(m => m.target)
  console.error("targets:", forms.map(t => t.url).join(" | "))
  const re = new RegExp(process.env.TARGET || "_generated_background_page")
  let target = forms.find(t => re.test(t.url || ""))
  if (!target && process.env.RELOAD) {
    await req(a.actor, "reload").catch(() => {})
    target = await wait(m => m.type == "target-available-form" && re.test(m.target.url), 10000).then(m => m.target)
  }
  if (!target) throw new Error("no target matching " + re)
  const con = target.consoleActor
  const code = `window.__r=undefined;(async()=>{try{window.__r=JSON.stringify(await (${expr}))}catch(e){window.__r="ERR "+e}})()`
  await req(con, "evaluateJSAsync", {text: code})
  for (let i = 0; i < 40; i++) {
    await new Promise(f => setTimeout(f, 300))
    send({to: con, type: "evaluateJSAsync", text: "window.__r"})
    const ev = await wait(m => m.type == "evaluationResult" && m.from == con && m.input == "window.__r")
    const r = ev.result
    if (r && r.type != "undefined") { console.log(typeof r == "object" && r.type == "longString" ? "(longString) " + r.initial : r); process.exit(0) }
  }
  console.log("no result"); process.exit(1)
})().catch(e => { console.error("ERR", e.message); process.exit(1) })
```

## Anhang B: Mess-Ablauf Desktop

```bash
cd <repo>; L=<scratchpad>/we.log
(timeout 170 npx --yes web-ext@10.8.0 run -s . -t firefox-desktop --firefox=/usr/bin/firefox \
   --no-reload --arg=--headless --verbose > $L 2>&1 &); sleep 18
P=$(grep -o "start-debugger-server [0-9]*" $L | head -1 | awk '{print $2}')
R="timeout 60 node tools/rdp-eval/rdp_eval.js $P Spotlight"
Q='browser.tabs.query({url: browser.runtime.getURL("player.html*")}).then(t=>t.map(x=>x.id+" "+x.status+" d="+x.discarded))'
$R "injectPlayer().then(()=>$Q)"                                    # 1) 1 Player-Tab
$R "browser.tabs.query({url: browser.runtime.getURL('player.html*')}).then(t=>browser.tabs.discard(t[0].id)).then(()=>new Promise(f=>setTimeout(f,800))).then(()=>$Q)"   # 2) d=true
$R "stop().then(r=>r, e=>'ERR '+e.message)"                        # 3) ERR Receiving end…
$R "injectPlayer().then(()=>$Q)"                                    # 4) K1
$R "browser.tabs.create({url: browser.runtime.getURL('player.html?autoclose'), active:false}).then(()=>new Promise(f=>setTimeout(f,2000))).then(()=>$Q)"   # 5) K2
pkill -f "web-ext@10.8.0 run"
```

Hinweis: `--start-debugger-server` per `--arg` und `--pref=devtools.debugger.prompt-connection` funktionieren mit web-ext nicht; der Port steht nur im `--verbose`-Log. Baseline-Ausgabe 2026-12-19: 1) `["2 loading d=false"]` 2) `["2 complete d=true"]` 3) `"ERR Could not establish connection. Receiving end does not exist."` 4) `["2 complete d=true","3 loading d=false"]` 5) `["2 complete d=true","3 complete d=false","4 complete d=false"]`.
