<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <b><a href="README.es.md">Español</a></b></p>

> **Convierte cualquier flujo web en una guía SOP limpia y censurada paso a paso — 100 % en local, sin subir nada a la nube.**

**SOPTape (映步)** (`soptape@isot.si`) es una extensión de navegador Manifest V3 100 % local, sin nube y sin telemetría para **Firefox 140.0+** (escritorio y Android `142.0+`) y **Chrome / Edge 120+**. Captura interacciones web, destruye de forma irreversible los datos sensibles en memoria antes de exportar y genera directamente en tu navegador guías HTML interactivas, PDF A4 listos para imprimir, documentos nativos de Word `.docx`, paquetes Markdown `.zip` y archivos `.soptape.zip` reeditables.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Instalar en Microsoft Edge</a></b> · <a href="https://isot.si/soptape/">Página principal</a> · <a href="BUILD.md">Guía de compilación AMO</a> · <a href="CHROMEWEBSTORE.md">Especificación Chrome Web Store</a> · <a href="LICENSE">Licencia</a></p>

---

## Capacidades principales y arquitectura

| Área | Arquitectura e implementación | Garantías clave |
|---|---|---|
| **Arquitectura local aislada (100 % air-gapped)** | Declara `data_collection_permissions: { required: ["none"] }` en Firefox y aplica una CSP estricta: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` | Sin registro, sin cuentas, sin servidores en la nube, sin marcas de agua y sin límites de guías. Segura para ERP, banca interna, portales sanitarios e intranets aisladas |
| **Inyección dinámica bajo demanda** | Sin script de contenido `<all_urls>` estático (0 bytes de carga en reposo). Se inyecta mediante `scripting.executeScript` (`injectImmediately: true`) en `loading`, `complete`, `tabs.onCreated` y `tabs.onActivated` | Indicador HUD opcional en Shadow DOM cerrado, limpieza inmediata con `SOPTAPE_DISPOSE` al terminar, control de cadencia de `520ms` y deduplicación de ráfagas de `350ms` |
| **Escudo de privacidad en captura y censura irreversible** | Detecta automáticamente `input[type="password"]`, `autocomplete="cc-*"`, `[data-sensitive]` y campos de claves/secretos; escudo manual de ventana (`SOPTAPE_COLLECT_VIEWPORT_SHIELD` para `Alt+Shift+S`); escáner PII visible mediante `Range.getClientRects()` (correos, tarjetas validadas con Luhn, `Bearer` / `Basic` / `x-api-key` y tokens `sk-` / `ghp_` / `glpat-` / `AKIA`) | Destrucción irreversible de píxeles antes de exportar: `pixelate` (promediado por bloques RGB), `blur` (submuestreo 12× + desenfoque de caja de 3 pasadas + tramado determinista de luminancia ±3 sin depender de `ctx.filter`) o `solid` (bloqueo opaco `#0F172A`) |
| **Títulos semánticos sin keylogging e IME CJK** | Cascada accesible de 7 niveles (`aria-label` → `aria-labelledby` → `<label>` → texto de botón → `placeholder`/`alt` → `name` legible → respaldo por rol) en **EN** / **`zh-CN`**; resolución de objetivos en Shadow DOM abierto con `ev.composedPath()[0]` | Soporte en fase de captura para `compositionstart` / `compositionend` / `input` (IME CJK, pegado y autorrelleno) sin leer jamás `element.value` ni `InputEvent.data`. Depura `token`, `access_token`, `api_key`, `key`, `code`, `secret`, `jwt`, `session` y `password` en consultas y fragmentos de URL |
| **Estudio no destructivo de 2 paneles** | IndexedDB atómico `soptape_db` v1 (`projects` / `steps` / `step_blobs`) con borrado en cascada en una sola transacción, reordenación O(1) con huecos en coma flotante y sincronización de insignias en vivo, y `DebouncedProjectSaver` contra sobrescrituras entre proyectos | Reordenación por arrastre y botones, tiradores de 4 esquinas (`nw`/`ne`/`sw`/`se` con inversión cruzada), arrastre independiente de extremos de flecha (`tail`/`tip`), doble clic para editar etiquetas o colocar marcadores, paleta de 4 colores de alto contraste (`#EF4444`, `#0284C7`, `#10B981`, `#F59E0B`), recorte con autozoom inteligente acotado (`1×` / `1.5×` / `2×`), Deshacer/Rehacer de 30 pasos (`StepHistoryManager`), pegado de capturas del sistema con `Ctrl+V`, navegación `Alt+ArrowUp` / `Alt+ArrowDown`, regeneración global y por cuadro de miniaturas censuradas y selector de tema de 3 estados (`Auto` / `Light` / `Dark`) en ventana emergente, panel lateral y Estudio |

---

## Cinco exportadores sin conexión y sin dependencias + portapapeles en 1 clic

Todos los exportadores se ejecutan al 100 % en local en TypeScript puro, sin dependencias npm en tiempo de ejecución ni peticiones de red.

| # | Formato | Salida y detalles técnicos |
|---|---|---|
| 1 | **HTML interactivo + PDF A4 imprimible** | Archivo único autónomo `<slug>.html` con PNG incrustados en base64, índice fijo con búsqueda de limpieza automática, eventos `beforeprint` / `afterprint` para paginación A4 nítida, botón Copiar por paso, visor `<dialog>` nativo, cambio claro/oscuro y marca localizada `SOPTape 映步` en `zh-CN` |
| 2 | **Word nativo (`.docx`)** | Generador ECMA-376 OOXML en TS puro con escalado exacto al ancho imprimible A4 (`5,733,288 EMUs`), borde de captura `0.75pt` `#CBD5E1` y eliminación estricta de sustitutos aislados XML 1.0 preservando emojis válidos |
| 3 | **Markdown + recursos PNG (`.zip`)** | Paquete listo para wikis y repositorios Git con YAML frontmatter y comillas invertidas escapadas en URL — acompañado de **Copiar Markdown** y **Copiar PNG del paso** en 1 clic para GitHub, Notion, Linear, Feishu y Slack |
| 4 | **Archivo de proyecto compartido seguro (`.soptape.zip`)** | Incorpora por defecto las censuras irreversibles para que el destinatario nunca reciba píxeles sensibles originales, manteniendo editables los marcadores, flechas, recortes y textos |
| 5 | **Copia personal sin pérdida (`.soptape.zip` modo Raw)** | Conserva las capturas originales sin fijar para reedición personal; importador sin conexión endurecido: máx. `300` entradas, límite de descompresión en flujo de `150 MB`, rechazo de Zip-Slip, rechazo del bit 0 de cifrado, lista blanca `images/*.png`, verificación de cabecera mágica PNG de 8 bytes y acotación de coordenadas en `[0, 1]` |

---

## Atajos de teclado

| Acción | Atajo predeterminado |
|---|---|
| Iniciar / finalizar grabación SOP | `Alt+Shift+R` |
| Capturar paso manual (con escudo de privacidad en ventana) | `Alt+Shift+S` |
| Estudio: pegar captura del sistema como nuevo paso | `Ctrl+V` |
| Estudio: paso anterior / siguiente | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Lienzo del Estudio: Seleccionar / Censurar / Resaltar / Flecha | `V` / `R` / `H` / `A` |
| Lienzo del Estudio: Deshacer / Rehacer / Eliminar capa seleccionada | `Ctrl+Z` / `Ctrl+Y` (`Ctrl+Shift+Z`) / `Delete` |

---

## Compilar, probar y empaquetar desde el código fuente

Requiere **Node.js >= 22.0.0** (sin binarios nativos, sin Python y sin dependencias npm en tiempo de ejecución):

```bash
npm install
npm run check
```

Ejecuta comprobación estricta de tipos TypeScript, empaquetado esbuild sin minificar, la batería completa de pruebas (**41/41** superadas, incluidas pruebas E2E reales en Headless Chrome por CDP) y la puerta estática de cumplimiento Mozilla AMO (`web-ext lint --warnings-as-errors`: **0 errors / 0 warnings / 0 notices**).

Paquetes generados en `dist-extension/`:

- `dist-extension/soptape-firefox-0.1.0.xpi` — Paquete MV3 para Mozilla Firefox `140.0+` (escritorio y Android `142.0+`)
- `dist-extension/soptape-firefox-0.1.0-source.zip` — Código fuente autónomo para revisión en AMO
- `dist-extension/soptape-chromium-0.1.0.zip` — Paquete MV3 para Chrome / Edge `120+`

---

## Cargar sin empaquetar en el navegador

- **Firefox 140+**: abre `about:debugging#/runtime/this-firefox` → **Cargar complemento temporal…** → selecciona `dist-firefox/manifest.json`.
- **Chrome / Edge 120+**: abre `chrome://extensions` → activa el **Modo de desarrollador** → **Cargar descomprimida** → selecciona `dist-chromium/`.

---

## Privacidad, seguridad y cumplimiento AMO

- **Sin código dinámico ni sumideros DOM inseguros**: cero `eval()`, cero `new Function()`, cero asignaciones `.innerHTML`, cero manejadores de eventos en línea y cero URL de CDN o fuentes remotas en la extensión compilada.
- **JavaScript legible y sin minificar**: `scripts/build-extension.mjs` empaqueta todos los scripts con `minify: false` y `keepNames: true` para que `dist-firefox/` se corresponda directamente con `src/`.
- **CSP sin conexión impuesta por el navegador**: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` impide cualquier conexión saliente desde las páginas de la extensión.
- **Declaración explícita de cero recopilación**: el manifiesto de Firefox declara `data_collection_permissions: { required: ["none"] }` sin analíticas, cuentas ni telemetría.

---

## Página principal y licencia

- **Página principal**: [https://isot.si/soptape/](https://isot.si/soptape/)
- **Guía de compilación AMO**: [BUILD.md](BUILD.md)
- **Especificación Chrome Web Store**: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **Licencia**: [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## Mantenedor

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
