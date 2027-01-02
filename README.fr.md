<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <b><a href="README.fr.md">Français</a></b> · <a href="README.es.md">Español</a></p>

> **Transformez n’importe quel parcours web en guide SOP clair et masqué, étape par étape — 100 % en local, sans aucun envoi vers le cloud.**

**SOPTape (映步)** (`soptape@isot.si`) est une extension navigateur Manifest V3 100 % locale, sans cloud et sans télémétrie, compatible avec **Firefox 140.0+** (ordinateur et Android `142.0+`) ainsi que **Chrome / Edge 120+**. Elle capture vos interactions web, détruit définitivement les données sensibles en mémoire avant exportation et génère directement dans le navigateur des guides HTML interactifs, des PDF A4 prêts à imprimer, des documents Word `.docx` natifs, des lots Markdown `.zip` et des archives `.soptape.zip` modifiables.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Installer sur Microsoft Edge</a></b> · <a href="https://isot.si/soptape/">Site officiel</a> · <a href="BUILD.md">Guide de build AMO</a> · <a href="CHROMEWEBSTORE.md">Spécification Chrome Web Store</a> · <a href="LICENSE">Licence</a></p>

---

## Capacités principales et architecture

| Domaine | Architecture et implémentation | Garanties clés |
|---|---|---|
| **Architecture locale cloisonnée (100 % air-gapped)** | Déclare `data_collection_permissions: { required: ["none"] }` sous Firefox et applique une CSP stricte : `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` | Sans inscription, sans compte, sans serveur cloud, sans filigrane et sans limite de guides. Adaptée aux ERP, back-offices bancaires, portails de santé et intranets isolés |
| **Injection dynamique à la demande** | Aucun script de contenu `<all_urls>` statique (0 octet de surcoût au repos). Injection via `scripting.executeScript` (`injectImmediately: true`) sur `loading`, `complete`, `tabs.onCreated` et `tabs.onActivated` | Pastille HUD optionnelle en Shadow DOM fermé, nettoyage immédiat via `SOPTAPE_DISPOSE` à la fin, cadence de capture à `520ms` et déduplication des rafales à `350ms` |
| **Bouclier de confidentialité et masquage irréversible** | Détection automatique de `input[type="password"]`, `autocomplete="cc-*"`, `[data-sensitive]` et des champs secrets ; bouclier manuel de fenêtre (`SOPTAPE_COLLECT_VIEWPORT_SHIELD` pour `Alt+Shift+S`) ; analyse PII visible via `Range.getClientRects()` (e-mails, cartes validées par Luhn, `Bearer` / `Basic` / `x-api-key`, jetons `sk-` / `ghp_` / `glpat-` / `AKIA`) | Destruction irréversible des pixels avant export : `pixelate` (moyenne par bloc RVB), `blur` (sous-échantillonnage 12× + flou en boîte 3 passes + tramage de luminance déterministe ±3 sans dépendance à `ctx.filter`) ou `solid` (noircissement `#0F172A`) |
| **Titres sémantiques sans enregistrement de frappe et IME CJK** | Cascade d’accessibilité à 7 niveaux (`aria-label` → `aria-labelledby` → `<label>` → texte de bouton → `placeholder`/`alt` → `name` lisible → repli par rôle) en **EN** / **`zh-CN`** ; résolution des cibles Shadow DOM ouvertes via `ev.composedPath()[0]` | Écoute en phase de capture de `compositionstart` / `compositionend` / `input` pour les IME CJK, le collage et la saisie automatique, sans jamais lire `element.value` ni `InputEvent.data`. Assainit `token`, `access_token`, `api_key`, `key`, `code`, `secret`, `jwt`, `session` et `password` dans les paramètres et fragments d’URL |
| **Atelier Studio 2 panneaux non destructif** | Base IndexedDB atomique `soptape_db` v1 (`projects` / `steps` / `step_blobs`) avec suppression en cascade en transaction unique, réorganisation O(1) à intervalles flottants avec synchronisation du badge, et `DebouncedProjectSaver` protégeant contre l’écrasement inter-projets | Réorganisation par glisser-déposer ou boutons, poignées de redimensionnement aux 4 coins (`nw`/`ne`/`sw`/`se` avec retournement au croisement), déplacement indépendant des extrémités de flèche (`tail`/`tip`), double-clic pour éditer une légende ou placer un marqueur, palette 4 couleurs à fort contraste (`#EF4444`, `#0284C7`, `#10B981`, `#F59E0B`), recadrage auto-zoom intelligent borné (`1×` / `1.5×` / `2×`), historique Annuler/Rétablir à 30 niveaux (`StepHistoryManager`), collage de capture système via `Ctrl+V`, navigation `Alt+ArrowUp` / `Alt+ArrowDown`, regénération globale ou par zone des miniatures masquées et thème à 3 états (`Auto` / `Light` / `Dark`) dans la fenêtre contextuelle, le panneau latéral et Studio |

---

## Cinq exportateurs hors ligne sans dépendance et partage presse-papiers

Chaque exportateur s’exécute entièrement en local en TypeScript pur, sans dépendance npm d’exécution ni appel réseau.

| # | Format | Sortie et points techniques |
|---|---|---|
| 1 | **HTML interactif + impression PDF A4** | Fichier unique autonome `<slug>.html` avec PNG encodés en base64, sommaire fixe avec recherche à réinitialisation automatique, hooks `beforeprint` / `afterprint` pour une pagination A4 nette, bouton Copier par étape, visionneuse `<dialog>` native, bascule clair/sombre et marque localisée `SOPTape 映步` en `zh-CN` |
| 2 | **Word natif (`.docx`)** | Générateur ECMA-376 OOXML en TS pur, mise à l’échelle précise sur largeur imprimable A4 (`5,733,288 EMUs`), bordure de capture `0.75pt` `#CBD5E1` et suppression stricte des demi-substituts XML 1.0 isolés tout en préservant les emojis valides |
| 3 | **Markdown + ressources PNG (`.zip`)** | Paquet prêt pour Wiki et Git avec en-tête YAML frontmatter et échappement des accents graves dans les URL — accompagné des boutons **Copier le Markdown** et **Copier le PNG de l’étape** en un clic pour GitHub, Notion, Linear, Feishu et Slack |
| 4 | **Archive de projet partagée sécurisée (`.soptape.zip`)** | Intègre par défaut les masquages irréversibles afin qu’aucun pixel sensible brut ne soit transmis, tout en laissant marqueurs, flèches, recadrages et textes modifiables |
| 5 | **Sauvegarde personnelle sans perte (`.soptape.zip` mode Raw)** | Conserve les captures originales non figées pour réédition personnelle ; importateur hors ligne durci : `300` entrées max., plafond de décompression en flux de `150 MB`, blocage Zip-Slip, rejet du bit 0 de chiffrement, liste blanche `images/*.png`, contrôle de signature magique PNG sur 8 octets et bornage des coordonnées dans `[0, 1]` |

---

## Raccourcis clavier

| Action | Raccourci par défaut |
|---|---|
| Démarrer / terminer l’enregistrement SOP | `Alt+Shift+R` |
| Capturer une étape manuelle (avec bouclier de fenêtre) | `Alt+Shift+S` |
| Studio : coller une capture système comme nouvelle étape | `Ctrl+V` |
| Studio : étape précédente / suivante | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Canevas Studio : Sélection / Masquer / Surligner / Flèche | `V` / `R` / `H` / `A` |
| Canevas Studio : Annuler / Rétablir / Supprimer le calque sélectionné | `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) / `Delete` |

---

## Compiler, tester et empaqueter depuis les sources

Requiert **Node.js >= 22.0.0** (aucun binaire natif, aucun Python, aucune dépendance npm à l’exécution) :

```bash
npm install
npm run check
```

Exécute la vérification stricte TypeScript, le bundling esbuild non minifié, la suite complète de tests (**41/41** réussis, dont E2E Headless Chrome via CDP) et le contrôle statique Mozilla AMO (`web-ext lint --warnings-as-errors` : **0 errors / 0 warnings / 0 notices**).

Paquets générés dans `dist-extension/` :

- `dist-extension/soptape-firefox-0.1.0.xpi` — Paquet MV3 pour Mozilla Firefox `140.0+` (ordinateur et Android `142.0+`)
- `dist-extension/soptape-firefox-0.1.0-source.zip` — Archive source autonome pour la revue AMO
- `dist-extension/soptape-chromium-0.1.0.zip` — Paquet MV3 pour Chrome / Edge `120+`

---

## Charger en mode non empaqueté

- **Firefox 140+** : ouvrir `about:debugging#/runtime/this-firefox` → **Charger un module complémentaire temporaire…** → sélectionner `dist-firefox/manifest.json`.
- **Chrome / Edge 120+** : ouvrir `chrome://extensions` → activer le **Mode développeur** → **Charger l’extension non empaquetée** → sélectionner `dist-chromium/`.

---

## Confidentialité, sécurité et conformité AMO

- **Aucun code dynamique ni point d’injection DOM risqué** : zéro `eval()`, zéro `new Function()`, zéro affectation `.innerHTML`, zéro gestionnaire d’événement en ligne et zéro CDN ou police distante dans l’extension compilée.
- **Code JavaScript lisible et non minifié** : `scripts/build-extension.mjs` compile tous les scripts avec `minify: false` et `keepNames: true` afin que `dist-firefox/` corresponde fidèlement à `src/`.
- **CSP hors ligne imposée par le navigateur** : `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` interdit toute requête réseau sortante depuis les pages d’extension.
- **Déclaration explicite de non-collecte** : le manifeste Firefox déclare `data_collection_permissions: { required: ["none"] }` sans analyse, compte ni télémétrie.

---

## Site officiel et licence

- **Site officiel** : [https://isot.si/soptape/](https://isot.si/soptape/)
- **Guide de build AMO** : [BUILD.md](BUILD.md)
- **Spécification Chrome Web Store** : [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **Licence** : [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## Mainteneur

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
