<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <b><a href="README.de.md">Deutsch</a></b> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **Verwandelt jeden Web-Workflow in eine saubere, geschwärzte Schritt-für-Schritt-SOP-Anleitung – 100 % lokal und ohne Cloud-Upload.**

**SOPTape (映步)** (`soptape@isot.si`) ist eine zu 100 % lokale Manifest-V3-Browsererweiterung ohne Cloud-Anbindung und ohne Telemetrie für **Firefox 140.0+** (Desktop & Android `142.0+`) sowie **Chrome / Edge 120+**. Sie zeichnet Web-Interaktionen auf, zerstört sensible Bildbereiche vor dem Export unwiderruflich im Arbeitsspeicher und erstellt direkt im Browser interaktives HTML, druckfertiges A4-PDF, natives Word-`.docx`, Markdown-`.zip` sowie wieder bearbeitbare `.soptape.zip`-Archive.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Für Microsoft Edge installieren</a></b> · <a href="https://isot.si/soptape/">Webseite</a> · <a href="BUILD.md">AMO-Build-Anleitung</a> · <a href="CHROMEWEBSTORE.md">Chrome-Web-Store-Spezifikation</a> · <a href="LICENSE">Lizenz</a></p>

---

## Kernfunktionen & Architektur

| Bereich | Architektur & Umsetzung | Garantien |
|---|---|---|
| **100 % abgeschottete lokale Architektur (Air-Gapped)** | Deklariert `data_collection_permissions: { required: ["none"] }` für Firefox und erzwingt eine strikte Erweiterungs-CSP: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` | Keine Registrierung, keine Konten, keine Cloud-Server, keine Wasserzeichen, keine Anleitungslimits. Geeignet für ERP-Systeme, Bank-Backoffices, Gesundheitsportale und isolierte Intranets |
| **Bedarfsabhängige dynamische Injektion** | Kein statisches `<all_urls>`-Content-Script (0 Byte Leerlauf-Overhead). Dynamisches Einbinden per `scripting.executeScript` (`injectImmediately: true`) bei `loading`, `complete`, `tabs.onCreated` und `tabs.onActivated` | Optionale geschlossene Shadow-DOM-HUD-Pille, sauberes Entfernen via `SOPTAPE_DISPOSE` beim Beenden, `520ms`-Aufnahme-Taktbegrenzung und `350ms`-Burst-Deduplizierung |
| **Datenschutzschild & Anti-Dekonvolutions-Schwärzung** | Erkennt automatisch `input[type="password"]`, `autocomplete="cc-*"`, `[data-sensitive]` und Schlüssel-/Geheimnisfelder; manueller Viewport-Schutz (`SOPTAPE_COLLECT_VIEWPORT_SHIELD` für `Alt+Shift+S`); Scan sichtbarer personenbezogener Daten via `Range.getClientRects()` (E-Mails, Luhn-geprüfte Kartennummern, `Bearer` / `Basic` / `x-api-key`, `sk-` / `ghp_` / `glpat-` / `AKIA`-Tokens) | Unwiderrufliche Pixelzerstörung vor dem Export: `pixelate` (RGB-Blockmittelung), `blur` (12×-Downsampling + 3-Pass-Box-Blur + ±3 deterministisches Luminanz-Dithering ohne `ctx.filter`-Abhängigkeit) oder `solid` (`#0F172A`-Vollschwärzung) |
| **Semantische Titel ohne Keylogging & CJK-IME** | 7-stufige Barrierefreiheits-Kaskade (`aria-label` → `aria-labelledby` → `<label>` → Schaltflächentext → `placeholder`/`alt` → lesbarer `name` → Rollen-Fallback) in **EN** / **`zh-CN`**; offene Shadow-DOM-Zielauflösung über `ev.composedPath()[0]` | Capture-Phase-Unterstützung für `compositionstart` / `compositionend` / `input` (CJK-IME, Einfügen, Autofill), ohne jemals `element.value` oder `InputEvent.data` auszulesen. Bereinigt `token`, `access_token`, `api_key`, `key`, `code`, `secret`, `jwt`, `session` und `password` in URL-Query-Parametern und Hashes |
| **Zweispaltige, zerstörungsfreie Studio-Werkbank** | Atomares IndexedDB-Schema `soptape_db` v1 (`projects` / `steps` / `step_blobs`) mit Single-Transaction-Kaskadenlöschung, O(1)-Umsortierung über Gleitkomma-Abstände inkl. Live-Badge-Sync und `DebouncedProjectSaver` zum Schutz vor projektübergreifendem Überschreiben | Drag-and-Drop- & Button-Sortierung, 4-Ecken-Ziehpunkte (`nw`/`ne`/`sw`/`se` mit Kanten-Spiegelung), unabhängiges Ziehen von Pfeil-Start/Endpunkten (`tail`/`tip`), Doppelklick für Callout-Texte und Beacon-Platzierung, kontrastreiche 4-Farben-Palette (`#EF4444`, `#0284C7`, `#10B981`, `#F59E0B`), randbegrenzter Smart-Auto-Zoom (`1×` / `1.5×` / `2×`), 30-stufiges Rückgängig/Wiederherstellen (`StepHistoryManager`), `Ctrl+V`-Screenshot-Import aus der Zwischenablage, `Alt+ArrowUp` / `Alt+ArrowDown`-Schrittnavigation, globales & feldbezogenes Neu-Rendern geschwärzter Vorschaubilder sowie 3-stufiger Designwechsel (`Auto` / `Light` / `Dark`) in Popup, Seitenleiste & Studio |

---

## Fünf abhängigkeitsfreie Offline-Exporter + Zwischenablage-Teilen

Alle Exporter laufen zu 100 % lokal in reinem TypeScript – ohne Laufzeit-npm-Abhängigkeiten und ohne Netzwerkzugriffe.

| # | Format | Ausgabe & technische Merkmale |
|---|---|---|
| 1 | **Interaktives HTML + A4-Druck-PDF** | Eigenständige Einzeldatei `<slug>.html` mit Base64-eingebetteten PNGs, fixiertem Inhaltsverzeichnis mit sich selbst leerendem Suchfilter, `beforeprint` / `afterprint`-Hooks für sauberen A4-Druck, Kopierbutton je Schritt, nativer `<dialog>`-Lightbox, Hell-/Dunkel-Umschalter und lokalisierter Marke `SOPTape 映步` in `zh-CN` |
| 2 | **Natives Word (`.docx`)** | Reiner TS-ECMA-376-OOXML-Generator mit exakter A4-Druckbreitenskala (`5,733,288 EMUs`), `0.75pt`-Bildrahmen (`#CBD5E1`) und strikter Entfernung ungültiger XML-1.0-Surrogate unter Beibehaltung regulärer Emojis |
| 3 | **Markdown + PNG-Assets (`.zip`)** | Wiki- und Git-taugliches Paket mit YAML-Frontmatter und maskierten Backticks in URLs – ergänzt um Ein-Klick-**Markdown kopieren** und **Schritt-PNG kopieren** für GitHub, Notion, Linear, Feishu und Slack |
| 4 | **Sicher geteiltes Projektarchiv (`.soptape.zip`)** | Brennt unwiderrufliche Schwärzungen standardmäßig fest in die Bilder ein, sodass Empfänger niemals ungeschwärzte Rohpixel erhalten, während Nummern-Beacons, Pfeile, Zuschneidebereiche und Texte editierbar bleiben |
| 5 | **Verlustfreies Privat-Backup (`.soptape.zip`-Raw-Modus)** | Bewahrt unbearbeitete Original-Screenshots für spätere Korrekturen; gehärteter Offline-Importer mit max. `300` Einträgen, `150 MB`-Streaming-Dekompressionslimit, Zip-Slip-Abwehr, Ablehnung von Einträgen mit gesetztem Verschlüsselungsbit (Bit 0), `images/*.png`-Whitelist, 8-Byte-PNG-Header-Prüfung und `[0, 1]`-Koordinatenbegrenzung |

---

## Tastaturkürzel

| Aktion | Standardkürzel |
|---|---|
| SOP-Aufzeichnung starten / beenden | `Alt+Shift+R` |
| Manuellen Screenshot-Schritt aufnehmen (inkl. Viewport-Schutzschild) | `Alt+Shift+S` |
| Studio: Betriebssystem-Screenshot als neuen Schritt einfügen | `Ctrl+V` |
| Studio: Vorheriger / nächster Schritt | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Studio-Zeichenfläche: Auswählen / Schwärzen / Hervorheben / Pfeil | `V` / `R` / `H` / `A` |
| Studio-Zeichenfläche: Rückgängig / Wiederherstellen / Ebene löschen | `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) / `Delete` |

---

## Aus dem Quellcode bauen, testen & paketieren

Erfordert **Node.js >= 22.0.0** (keine nativen Binärbibliotheken, kein Python, keine Laufzeit-npm-Abhängigkeiten):

```bash
npm install
npm run check
```

Führt strikte TypeScript-Typprüfungen, unminimiertes esbuild-Bundling, die komplette Testsuite (**41/41** Tests bestanden, inklusive Live-Headless-Chrome-CDP-E2E) sowie die statische Mozilla-AMO-Konformitätsprüfung (`web-ext lint --warnings-as-errors`: **0 errors / 0 warnings / 0 notices**) aus.

Erzeugte Pakete in `dist-extension/`:

- `dist-extension/soptape-firefox-0.1.0.xpi` – MV3-Paket für Mozilla Firefox `140.0+` (Desktop & Android `142.0+`)
- `dist-extension/soptape-firefox-0.1.0-source.zip` – Eigenständiges Quellcode-Archiv für die AMO-Prüfung
- `dist-extension/soptape-chromium-0.1.0.zip` – MV3-Paket für Chrome / Edge `120+`

---

## Entpackt im Browser laden

- **Firefox 140+**: `about:debugging#/runtime/this-firefox` öffnen → **Temporäres Add-on laden…** → `dist-firefox/manifest.json` wählen.
- **Chrome / Edge 120+**: `chrome://extensions` öffnen → **Entwicklermodus** aktivieren → **Entpackte Erweiterung laden** → `dist-chromium/` wählen.

---

## Datenschutz, Sicherheit & AMO-Konformität

- **Keine dynamische Codeausführung oder unsicheren DOM-Senken**: Weder `eval()`, `new Function()`, `.innerHTML`-Zuweisungen, Inline-Event-Handler noch externe CDN- oder Schriftart-URLs im fertigen Paket.
- **Unminimierter, prüfbarer Code**: `scripts/build-extension.mjs` bündelt sämtliche Skripte mit `minify: false` und `keepNames: true`, sodass die Dateien in `dist-firefox/` direkt auf `src/` abbilden.
- **Durch den Browser erzwungene Offline-CSP**: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` unterbindet ausgehende Netzwerkverbindungen von Erweiterungsseiten.
- **Explizite Null-Daten-Erklärung**: Das Firefox-Manifest deklariert `data_collection_permissions: { required: ["none"] }` ohne Analyse-SDKs, Konten oder Telemetrie.

---

## Webseite & Lizenz

- **Webseite**: [https://isot.si/soptape/](https://isot.si/soptape/)
- **AMO-Build-Anleitung**: [BUILD.md](BUILD.md)
- **Chrome-Web-Store-Spezifikation**: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **Lizenz**: [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## Betreuer

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
