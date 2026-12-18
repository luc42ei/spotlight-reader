# Issue #24 – In-page control bar: speed control

**Issue:** luc42ei/spotlight-reader#24 · **Upstream:** inspiriert von ken107/read-aloud#543 (deren sofortiges `playbackRate` nicht Teil) · **Erstellt:** 2026-12-18
**Status:** umgesetzt · **Branch:** `feat/24-control-bar-speed`
**Umsetzung mit:** Sonnet – Schritte, Stellen und Prüfungen eindeutig; Harness zeigt Fehler, Gerätetest ist reines Abhaken

# Teil A: Spec (Was/Warum)

## 1. Problem

> In in-page mode the floating control bar (`js/control-bar.js`) has rewind / play / pause / stop / forward, but no speed control. Changing speed means opening the toolbar popup (`popup.html:42`, ±0.1 buttons).

Akzeptanzkriterien aus dem Issue:
- `−` · `1.2×` · `+` mit 0,1-Schritten, Key `rate<voiceName>` wie Popup.
- Schreibt über `storage`; der Live-Listener in `js/speech.js` übernimmt ab dem nächsten Satz.
- Anzeige folgt Änderungen von anderswo (Popup, Hotkeys).
- Leiste kompakt, minimierter Zustand unverändert.
- Tooltips in allen Locales.

## 2. Ursache / Ausgangslage

Die Leiste kennt nur Transport-Knöpfe, `js/control-bar.js:101-109`:
```js
bar.append(
  button("rewind", "bar_rewind", "Rewind", function() { invoke("rewind") }),
  btnPlay = button("play", "bar_play", "Play", function() { invoke("resume"); setPlaying(true) }),
  ...
  button("forward", "bar_forward", "Forward", function() { invoke("forward") }),
  sep(),
  button("minimize", "bar_minimize", "Minimize", function() { setMinimized(true) }),
```

Rate-Logik existiert **zweimal** gleich:
- Hotkeys, `js/events.js:399-405` (`adjustRate(delta)`, nicht in `handlers` Z. 12-25):
  ```js
  async function adjustRate(delta) {
    const {voiceName} = await getSettings(["voiceName"])
    const key = "rate" + (voiceName || "")
    const {[key]: current} = await getSettings([key])
    const rate = Math.round(((current || defaults.rate) + delta) * 1000) / 1000
    await updateSettings({[key]: Math.min(10, Math.max(0.1, rate))})
  }
  ```
- Popup, `js/popup.js:325-336` (`changeSpeed(delta)`, identische Rundung/Klammer).

Anzeigeformat nur im Popup, `js/popup.js:184-189`:
```js
const rateKey = "rate" + (settings.voiceName || "")
brapi.storage.local.get(rateKey).then(function(s) {
  const rate = s[rateKey] || defaults.rate
  $("#speed-display").text(rate.toFixed(2).replace(/\.?0+$/, "") + "×")
})
```

Key ist überall `"rate" + (voiceName || "")` (auch `js/document.js:323,333`, `js/options.js:218`); bei Auto-Stimme also `"rate"`. Live-Übernahme: `js/speech.js:6-13` (`onChanged` auf `options.rateSettingKey`) → wirkt ab nächstem `engine.speak`.

Content-Script-Kontext hat `rxjs`, `defaults.js` (`observeSetting`, `settingsChange$`, `defaults`, `bgPageInvoke`) – `js/events.js:523-529`. Live-Beobachtungs-Muster: `js/options.js:216-220`.

Bar-Breite heute (gemessen, Playwright-Firefox, Stub): **223 px** – bei 1280 und 360 px Viewport gleich.

## 3. Lösung

- **Ansatz:**
  1. `adjustRate` in `handlers` (`js/events.js`) aufnehmen → **ein** Schreibweg für Hotkey, Popup und Leiste.
  2. Leiste: nach `forward` ein Trenner, dann `−` (`bar_slower`) · Anzeige `1.2×` · `+` (`bar_faster`); Klick → `bgPageInvoke("adjustRate", [∓0.1])`.
  3. Anzeige per `observeSetting("voiceName").pipe(switchMap(v => observeSetting("rate" + (v || ""))))` (Muster `js/options.js:216-220`); Abo in `build()`, Abmeldung in `hide()`.
  4. `formatRate(rate)` nach `js/defaults.js`, Popup nutzt es mit; Popup-`changeSpeed` ruft ebenfalls `adjustRate` per `bgPageInvoke` (Duplikat entfällt).
  5. CSS: Tempo-Knöpfe 32 px breit, Anzeige min. 40 px; unter 400 px Viewport alle übrigen Knöpfe 36 px.
- **Begründung:** Nutzt vorhandene Settings-/Messaging-Muster, Anzeige folgt jeder Quelle (Popup, Hotkey, Optionen, Stimmwechsel) ohne Poll; Clamp/Rundung nur noch an einer Stelle.
- **Pflaster-Check:** (1) alle Kriterien aus §1 abgedeckt. (2) Kein Umbau nötig. (3) Kein dritter Schreibweg – bestehender `adjustRate` wird geteilt, Popup-Duplikat entfällt; Formatierung geteilt.
- **Verworfen:**
  - Rate im bestehenden `poll()` (700 ms) mitlesen – Verzögerung bis 0,7 s, zusätzlicher Storage-Read pro Tick; `observeSetting` ist das etablierte Muster.
  - `getSettings`/`updateSettings` direkt im Content-Script – dritte Kopie von Klammer/Rundung.
  - Sofortiges `playbackRate` (upstream #543) – laut Issue nicht im Umfang.

## 4. Messung (Baseline = Abnahme)

Neues Harness `tools/hltest/bar_probe.py` (Playwright, Firefox headless): lädt leere Seite, Stub für `chrome.*` (Storage mit `onChanged`, `runtime.sendMessage` protokolliert Aufrufe, `getPlaybackState` → `PLAYING`), erzwingt `attachShadow` im Modus `open`, injiziert echte `js/rxjs.umd.min.js`, `js/defaults.js`, `js/control-bar.js`, ruft `raControlBar.show()`. Läuft auf altem und neuem Stand (fehlende Elemente → `n/a`).

| KPI | Methode | Baseline | Ziel |
| --- | --- | --- | --- |
| K1 Bar-Breite Desktop (1280 px) | bar_probe | 223 px | ≤ 380 px |
| K2 Bar-Breite / Rand bei 360 px Viewport | bar_probe `--width 360` | 223 px / Rand 69 px | Rand ≥ 8 px je Seite |
| K3 Breite minimiert | bar_probe | 48 px | = Baseline |
| K4 Tempo-Anzeige in Leiste | bar_probe (`.rate` vorhanden, Text) | n/a | „1×“ bei leerem Storage |
| K5 Klick `+` / `−` sendet | bar_probe (protokollierte Nachricht) | n/a | `adjustRate [0.1]` / `[-0.1]` |
| K6 Anzeige folgt externer Änderung | bar_probe: `storage.set({rate: 1.5})` → Text `1.5×` (Stub-Timing, nur Verdrahtung); echte Latenz aus P1 (c) | n/a | ja; P1: ≤ 1 s |
| K7 Anzeige folgt Stimmwechsel | bar_probe: `set({rateX: 0.8})`, dann `set({voiceName: "X"})` | n/a | `0.8×` |
| K8 `onChanged`-Listener nach `hide()` | bar_probe (Zahl registrierter Listener) | 0 | 0 |
| K9 Echte Wiedergabe Desktop-FF | Protokoll P1 (§14) | Popup nötig (3 Klicks) | 1 Klick, hörbar ab nächstem Satz, Popup zeigt gleichen Wert |
| K10 Android | Protokoll P2 (§14) | Bar passt | Bar passt, Tippen wirkt |

## Entschieden vom Agenten

| Entscheidung | Verworfen | Warum | Prinzip |
| --- | --- | --- | --- |
| Popup-`changeSpeed` auf `bgPageInvoke("adjustRate")` umstellen | Popup-Duplikat lassen | sonst bleiben zwei gleiche Schreibwege neben dem nun geteilten Handler | 4 |
| Tooltip der Anzeige nutzt vorhandenen Key `options_rate_label` („Speed“) | neuer Key `bar_speed` | in allen 26 Locales schon übersetzt | 4/5 |
| Übersetzungen der 2 neuen Keys von Hand (26 Locales) | `tools/i18n.js` | Skript braucht Google-Cloud-Translate-Zugang (Projekt upstream) | 1/4 |
| Kompaktere Knöpfe unter 400 px Viewport (36 px) | zweite Zeile / Tempo nur auf Desktop | Höhe der Leiste bleibt 48 px (Toast-Abstand `js/events.js:276`), Funktion überall gleich | 3/4 |
| Anzeige mit Punkt („1.2×“) wie Popup | Dezimalkomma je Locale | gleiches Format in Popup und Leiste | 4 |

## 5. UX

```
Vorher:  [⏪][⏸][⏹][⏩] | [▾]
Nachher: [⏪][⏸][⏹][⏩] | [−] 1.2× [+] | [▾]
Minimiert (unverändert):                 [🔊]
```
Neue Texte: `bar_slower` „Slower“, `bar_faster` „Faster“ (26 Locales). Anzeige: `title` = `options_rate_label`, `aria-live="polite"`.

## 6. Risiken

| Risiko | Schwere | Umgang |
| --- | --- | --- |
| Leiste auf 360-px-Handy zu breit | mittel | K2 im Probe, P2 am Gerät |
| `storage.local.onChanged` im Content-Script (FF ≥ 101, Mindestversion 121) | niedrig | K6/K7 + P1 |
| Listener-Leck bei `hide()`/Reinjektion | niedrig | Abmeldung in `hide()`, K8 |
| Supertonic: Prefetch mit alter Rate verworfen → kurze Latenz | niedrig | bestehendes Verhalten bei Hotkey/Popup, unverändert |

## 7. Nicht im Umfang

| Punkt | warum nicht | Auslöser zum Nachrüsten |
| --- | --- | --- |
| Sofortiges `playbackRate` mitten im Satz | Issue schließt es aus | eigenes Issue |
| Popup-Anzeige live (heute 500-ms-Intervall) | funktioniert | — |
| Options-Seite: Format „x“ statt „×“ | Randbefund | — |

## 8. Geklärte Fragen

| Frage | Antwort | Datum |
| --- | --- | --- |
| Bedienform | `−` · `1.2×` · `+` wie im Popup, auf schmalen Bildschirmen kompakter | 2026-12-18 |
| Tipp auf Anzeige | keine Funktion | 2026-12-18 |

## 9. Offene Punkte

keine

## 10. Definition of Done

- [x] Leiste zeigt `−` · Tempo · `+`; Klick ändert Rate über `adjustRate`; Anzeige folgt Popup/Hotkey/Stimmwechsel; minimiert unverändert (K3–K8)
- [x] Messung nachher ≥ Ziel, Vorher/Nachher-Zahlen im Umsetzungsbericht
- [x] Desktop-Firefox: Transport-Knöpfe, Hotkeys, Popup-Tempo unverändert (P1)
- [x] `bar_slower`/`bar_faster` in allen 26 Locales
- [x] Review ohne offene Blocker/High

# Teil B: Plan (Wie)

## 11. Pflichtlektüre

| Datei | Zeilen | Warum |
| --- | --- | --- |
| `js/control-bar.js` | 1-205 | ganze Leiste: `button()`, `build()`, `hide()`, CSS |
| `js/events.js` | 12-29, 130-136, 399-405, 523-529 | `handlers`, Hotkey-Aufruf, `adjustRate`, Inject-Liste |
| `js/defaults.js` | 215-261, 865-872 | `settingsChange$`, `observeSetting`, `bgPageInvoke` |
| `js/options.js` | 216-220 | Rate-Beobachtungs-Muster |
| `js/popup.js` | 76-77, 146, 184-189, 325-336 | Popup-Tempo |
| `tools/hltest/hl_probe.py` | 50-75, 128-160 | Stub-/Playwright-Muster |

## 12. Muster zum Übernehmen

QUELLE: `js/options.js:216-220`
```js
observeSetting("voiceName").pipe(
  rxjs.switchMap(voiceName => observeSetting("rate" + (voiceName || ""))),
  rxjs.share()
)
```

QUELLE: `js/control-bar.js:102,106` (Knopf + Aktion)
```js
button("rewind", "bar_rewind", "Rewind", function() { invoke("rewind") }),
```
`invoke(method)` (Z. 69-75) nimmt bisher keine Argumente; `bgPageInvoke(method, args)` schon (`js/defaults.js:865`).

QUELLE: `js/control-bar.js:16-23` (Icons als Material-Pfade, `viewBox 0 0 24 24`).

## 13. Schritte

### Schritt 0: Harness bauen, Baseline messen

- [x] erledigt
- **Aktion:** CREATE · **Datei:** `tools/hltest/bar_probe.py` (~90 Zeilen) + 3 Zeilen in `tools/hltest/README.md`
- **Umsetzen:**
  - Argumente `--width` (Default 1280), `--browser` (Default firefox).
  - Seite per `set_content("<html><body><p>x</p></body></html>")`.
  - Stub als `window.chrome` **vor** `defaults.js` (dort `var brapi = chrome || browser`): `storage.local.get(keys)` (String **oder** Array, `getSetting` übergibt `[name]`; liefert z. B. `voiceName`) → Promise aus `window.__store`; `set(obj)` → schreibt und ruft per `setTimeout` alle Listener aus `window.__ls` mit `{key: {oldValue, newValue}}`; `onChanged.addListener/removeListener` pflegen `__ls`; `runtime.sendMessage(msg, cb)` → protokolliert in `window.__sent`, antwortet `{state:"PLAYING"}` für `getPlaybackState`, sonst `null`; `i18n.getMessage` → `""`; `runtime.getURL` → Pfad. `Element.prototype.attachShadow` umbiegen auf `mode: "open"`.
  - Injizieren: `js/rxjs.umd.min.js`, `js/defaults.js`, `js/control-bar.js`; `raControlBar.show()`, 500 ms warten.
  - Messen und als JSON-Zeile + lesbare Tabelle ausgeben: K1/K2 (`.bar` `getBoundingClientRect`: width, left, `innerWidth - right`), K4 (`.rate` Text oder `n/a`), K5 (Klick `.faster`, dann `.slower`; letzte zwei `__sent` mit `method == "adjustRate"`), K6 (`__store`-Set `rate: 1.5` per `chrome.storage.local.set`, alle 50 ms pollen bis `.rate` = `1.5×`, ms ausgeben, Timeout 3000), K7 (`set({rateX: 0.8})`, dann `set({voiceName: "X"})`, nach 300 ms Text), K3 (Klick Minimieren-Knopf = `button.full` mit `title`/Reihenfolge: letzter `.full`-Button; dann `.bar`-Breite), K8 (`raControlBar.hide()`, dann `__ls.length`).
  - Machbarkeit ist geprüft (Prototyp lieferte 223 px bei 1280 und 360).
- **Prüfen:** `python3 tools/hltest/bar_probe.py` und `--width 360` auf unverändertem Stand; Werte in §4 „Baseline“ eintragen (K3 neu messen).

### Schritt 1: `js/events.js` – `adjustRate` als Handler

- [x] erledigt
- **Aktion:** UPDATE · **Datei:** `js/events.js` · **Zeilen:** 12-25
- **Umsetzen:** `adjustRate,` in `handlers` ergänzen (nach `seek`). Funktion selbst unverändert (Z. 399-405).
- **Falle:** Handler gibt `undefined` zurück → `bgPageInvoke` löst mit `undefined` auf; ok.
- **Prüfen:** `node --check js/events.js`

### Schritt 2: `js/defaults.js` – `formatRate`

- [x] erledigt
- **Aktion:** UPDATE · **Datei:** `js/defaults.js` · direkt nach `observeSetting` (endet Z. 261)
- **Umsetzen:**
  `function formatRate(rate) { return (rate || defaults.rate).toFixed(2).replace(/\.?0+$/, "") + "×" }`
- **Prüfen:** `node --check js/defaults.js`; `node -e` mit kopierter Funktion: `1→"1×"`, `1.2→"1.2×"`, `0.1→"0.1×"`, `10→"10×"`, `1.25→"1.25×"`, `undefined→"1×"`.

### Schritt 3: `js/popup.js` – geteilte Wege nutzen

- [x] erledigt
- **Aktion:** UPDATE · **Datei:** `js/popup.js` · **Zeilen:** 184-189, 325-336
- **Umsetzen:**
  - Z. 187-188: `$("#speed-display").text(formatRate(s[rateKey]))`.
  - `changeSpeed(delta)` → `return bgPageInvoke("adjustRate", [delta]).catch(handleError)`.
- **Falle:** `popup.html` lädt `js/defaults.js` – prüfen (`grep defaults.js popup.html`).
- **Prüfen:** `node --check js/popup.js`; P1 Punkt „Popup ±“.

### Schritt 4: `js/control-bar.js` – Tempo-Gruppe

- [x] erledigt
- **Aktion:** UPDATE · **Datei:** `js/control-bar.js`
- **Umsetzen:**
  - Zustand (Z. 12-13): `rateLabel = null, rateSub = null` ergänzen.
  - `ICONS`: `slower: "M19 13H5v-2h14v2z"`, `faster: "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"`.
  - `invoke(method, args)`: `bgPageInvoke(method, args)` durchreichen.
  - CSS ergänzen:
    ```
    button.slower, button.faster { width: 32px; }
    .rate { display: flex; align-items: center; justify-content: center; min-width: 40px;
      font-size: 13px; font-variant-numeric: tabular-nums; user-select: none; }
    @media (max-width: 400px) { button { width: 36px; } }
    ```
    (`.min .full` (0,2,0) schlägt `.rate` → minimiert ausgeblendet; `button.slower` (0,1,1) schlägt Media-`button`.)
  - `build()` nach `forward`: `sep()`, `button("slower", "bar_slower", "Slower", function() { invoke("adjustRate", [-0.1]) }, "full slower")`, `rateLabel = rateDisplay()`, `button("faster", "bar_faster", "Faster", function() { invoke("adjustRate", [0.1]) }, "full faster")`, dann bestehender `sep()` + Minimieren.
  - `rateDisplay()`: `span`, `className = "full rate"`, `title = msg("options_rate_label", "Speed")`, `aria-live="polite"`, Text `formatRate()`.
  - Abo am Ende von `build()`:
    ```js
    rateSub = observeSetting("voiceName").pipe(
      rxjs.switchMap(function(v) { return observeSetting("rate" + (v || "")) })
    ).subscribe(function(rate) { if (rateLabel) rateLabel.textContent = formatRate(rate) })
    ```
  - `hide()`: `if (rateSub) rateSub.unsubscribe()`; `rateSub = rateLabel = null` zu den Nullsetzungen.
- **Muster:** `js/options.js:216-220`, `js/control-bar.js:102`
- **Falle:** Fehler im Abo (Kontext invalidiert) darf Leiste nicht reißen → `subscribe` mit Fehler-Callback `function(err) { console.warn("Spotlight Reader:", err) }`. Optimistische Anzeige beim Klick **nicht** – Anzeige kommt aus Storage (eine Quelle).
- **Prüfen:** `node --check js/control-bar.js`; bar_probe 1280 und 360 → K1–K8 erfüllt.

### Schritt 5: `_locales/*/messages.json` – 2 Keys

- [x] erledigt
- **Aktion:** UPDATE · **Dateien:** alle 26 `_locales/*/messages.json`
- **Umsetzen:** nach `bar_expand` `bar_slower` („Slower“) und `bar_faster` („Faster“), von Hand übersetzt (de: „Langsamer“/„Schneller“), Format wie bestehende `bar_*`.
- **Prüfen:** `for f in _locales/*/messages.json; do node -e "const m=require('./$f'); if(!m.bar_slower||!m.bar_faster) throw '$f'"; done` ohne Ausgabe.

### Schritt 6: Abnahme

- [x] erledigt
- **Umsetzen:** bar_probe (1280, 360), P1, P2; Werte in §4/Umsetzungsbericht.
- **Prüfen:** alle Ziele aus §4 erreicht.

## 14. Prüfungen

| Prüfung | Befehl / Protokoll | Sichert ab |
| --- | --- | --- |
| Syntax | `node --check` für `js/events.js`, `js/defaults.js`, `js/popup.js`, `js/control-bar.js` | — |
| Paket | `bash tools/build.sh` | XPI baut |
| Lint | `npx --yes web-ext lint -s . --ignore-files 'tools/**' 'docs/**'` | AMO-Validierung |
| Verhalten | `python3 tools/hltest/bar_probe.py` / `--width 360` | K1–K8 |
| P1 Desktop-FF | Add-on temporär laden, Highlight-Modus „auf der Seite“, Wikipedia-Artikel vorlesen: (a) Leiste zeigt aktuellen Wert; (b) `+` 3× → Anzeige +0,3, hörbar schneller ab nächstem Satz; (c) Popup öffnen → gleicher Wert; Popup `−` → Leiste folgt ≤ 1 s; (d) Hotkey rate-down → Leiste folgt; (e) Optionen: andere Stimme → Leiste zeigt deren Rate; (f) Rewind/Pause/Play/Stop/Forward/Minimieren wie vorher; (g) Stop → Leiste weg, erneut starten → Wert korrekt; (h) `+` schnell doppelt klicken → Ergebnis notieren (+0,1 oder +0,2; bekanntes Lese-/Schreib-Rennen in `adjustRate`, nur dokumentieren) | K9, Desktop unverändert |
| P2 Android | Fenix per USB, Add-on laden, In-Page-Modus: Leiste vollständig sichtbar (Hochformat) auf einer Seite **mit** `meta viewport width=device-width` (Wikipedia mobil) und einer **ohne** (alte Desktop-Seite; dort greift die 400-px-Regel nicht, Fenix rechnet mit 980 px), `+`/`−` tippen wirkt, minimiert wie vorher | K10 |

## 15. Umfang

5 Code-Dateien (~45 Zeilen) + 26 Locales (je 6 Zeilen) + Harness (~90 Zeilen, nicht im XPI). Regressionsrisiko gering: Transport-Logik unberührt; Popup-Tempo läuft künftig über Background-Handler (P1 c).

## Gegenlese

| Runde | Version | Urteil | Wichtigste Befunde |
| --- | --- | --- | --- |
| 1 (Opus) | v1 | Go | nur LOW: K6 Stub-Timing → ja/nein + P1; Stub-`get` mit Arrays; P2 mit/ohne meta viewport; Doppelklick-Rennen in P1 notieren; Modell-Empfehlung ergänzt – alle eingearbeitet |

## Umsetzungsbericht

**Datum:** 2026-12-18

| Aspekt | Plan | Tatsächlich | Grund |
| --- | --- | --- | --- |
| Media-Regel < 400 px | `button { width: 36px }` | `button.full { width: 36px; height: 36px; align-self: center }`, vor Tempo-Regel | `button` traf auch Expand-Knopf (K3 bei 360 px 44 statt 48); 36 × 40 war beim Hover oval |
| Tempo-Knöpfe | 32 px breit | 32 × 32, `align-self: center` | 32 × 40 → Hover-Kreis oval (Lucas, P1) |
| `adjustRate` | unverändert, Rennen nur dokumentieren | Aufrufe serialisiert (Promise-Kette, ~6 Zeilen) | Review Runde 2 (important); Leiste macht schnelles Doppelklicken wahrscheinlicher |
| bar_probe | K8 = Listener nach `hide()` | zusätzlich Listener im sichtbaren Zustand | sonst ist K8 = 0 auch ohne Abo trivial erfüllt |
| Baseline K2 | Rand 68 px | 69 px | Rundung |

| KPI | Vorher | Nachher |
| --- | --- | --- |
| K1 Bar-Breite 1280 px | 223 px | 340 px (≤ 380) |
| K2 Breite / Rand 360 px | 223 px / 69 px | 320 px / 20 px (≥ 8) |
| K3 minimiert | 48 px | 48 px (1280 und 360) |
| K4 Anzeige | n/a | `1×` |
| K5 `+`/`−` | n/a | `adjustRate [0.1]` / `[-0.1]` |
| K6 folgt externer Änderung | n/a | ja (Stub ~50 ms); P1: Popup `−` → Leiste folgt |
| K7 folgt Stimmwechsel | n/a | `0.8×` |
| K8 Listener sichtbar / nach `hide()` | 0 / 0 | 1 / 0 |
| K9 Desktop-FF (P1) | Popup nötig | 1 Klick, alle Punkte a–h ok |
| K10 Android (P2, Pixel 7a) | Bar passt | Wikipedia mobil: passt, Tippen wirkt, minimiert unverändert; Desktop-Seite ohne viewport: Leiste klein (Fenix-Zoom 980 px, wie bisher) |
| Doppel-`adjustRate` (4 schnelle Aufrufe + + − +, Node-Sim) | 1.1 | 1.2 |
| Bar-Höhe < 400 px | 48 px | 44 px |

| Syntax/Build/Lint | Verhalten | Silent-Failure | Review |
| --- | --- | --- | --- |
| ✓ / ✓ / 0 Fehler, 12 Warnungen (= master) | bar_probe 1280 + 360 ✓, P1 ✓, P2 ✓ | 4 Hinweise, keiner behoben: Fehler geloggt wie bei Transport-Knöpfen, Default = tatsächliche Rate | 2 Runden |

Entschieden vom Agenten (Umsetzung):

| Entscheidung | Verworfen | Warum | Prinzip |
| --- | --- | --- | --- |
| Leiste < 400 px 44 statt 48 px hoch (Knöpfe 36 × 36) | 36 × 40 (oval) | runde Hover-Kreise; Toast-Abstand wird nur größer | 3/4 |
| `adjustRate` serialisiert | Rennen nur dokumentieren | Klicks gehen sonst verloren, Fix klein | 2/4 |

Behobene Review-Befunde: R1 `bar_probe.py` lag als Sync-Konfliktkopie `bar_probe [conflicted].py` im Index → umbenannt; R2 Lese-/Schreib-Rennen in `adjustRate` → serialisiert. Offen: keine.
