<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b><a href="README.ja.md">日本語</a></b> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **あらゆる Web 操作手順を、クラウド送信ゼロ・完全ローカルで機密情報を墨消ししたステップバイステップの SOP ガイドに変換します。**

**SOPTape (映步)**（`soptape@isot.si`）は、**Firefox 140.0+**（デスクトップおよび Android `142.0+`）と **Chrome / Edge 120+** に対応した、完全ローカル・クラウド不要・テレメトリゼロの Manifest V3 ブラウザ拡張機能です。Web 操作を自動記録し、機密情報をエクスポート前にメモリ上で不可逆的にピクセル破壊したうえで、インタラクティブ HTML、印刷用 A4 PDF、ネイティブ Word `.docx`、Markdown `.zip`、再編集可能な `.soptape.zip` アーカイブをブラウザから直接出力します。

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Microsoft Edge でインストール</a></b> · <a href="https://isot.si/soptape/">ホームページ</a> · <a href="BUILD.md">AMO ビルドガイド</a> · <a href="CHROMEWEBSTORE.md">Chrome ウェブストア仕様</a> · <a href="LICENSE">ライセンス</a></p>

---

## 主な機能とアーキテクチャ

| 領域 | 構成・実装 | 提供される保証 |
|---|---|---|
| **完全エアギャップのローカル構成** | Firefox 向け `data_collection_permissions: { required: ["none"] }` を宣言し、厳格なオフライン CSP `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` を強制 | 登録・アカウント・クラウドサーバー・透かし・作成数上限は一切なし。ERP、金融バックオフィス、医療ポータル、閉域イントラネットでも安心して利用可能 |
| **オンデマンド動的インジェクション** | 静的な `<all_urls>` コンテンツスクリプトを排除（アイドル時オーバーヘッド 0 バイト）。`scripting.executeScript`（`injectImmediately: true`）で `loading` / `complete` / `tabs.onCreated` / `tabs.onActivated` 時にのみ動的注入 | 任意のクローズド Shadow DOM HUD ピル、終了時の `SOPTAPE_DISPOSE` による即時クリーンアップ、`520ms` キャプチャ間隔制御、`350ms` バースト重複排除を搭載 |
| **キャプチャ時のプライバシー保護と不可逆墨消し** | `input[type="password"]`、`autocomplete="cc-*"`、`[data-sensitive]`、シークレット／キー入力欄を自動検出。手動キャプチャ用ビューポートシールド（`Alt+Shift+S` 向け `SOPTAPE_COLLECT_VIEWPORT_SHIELD`）と、`Range.getClientRects()` による可視 PII スキャン（メール、Luhn 検証済みカード番号、`Bearer` / `Basic` / `x-api-key`、`sk-` / `ghp_` / `glpat-` / `AKIA` トークン）を搭載 | エクスポート前にピクセルを不可逆破壊：`pixelate`（RGB ブロック平均化）、`blur`（12× ダウンサンプル＋3 パスボックスブラー＋±3 決定論的輝度ディザ、`ctx.filter` 非依存）、`solid`（`#0F172A` 塗りつぶし） |
| **ゼロキーロギング・7 階層セマンティック見出し & CJK IME 対応** | **EN** / **`zh-CN`** 対応の 7 階層アクセシブルフォールバック（`aria-label` → `aria-labelledby` → `<label>` → ボタンテキスト → `placeholder`/`alt` → 可読化 `name` → ロール既定値）。オープン Shadow DOM は `ev.composedPath()[0]` で正確にターゲットを特定 | キャプチャフェーズの `compositionstart` / `compositionend` / `input` で CJK IME・貼り付け・自動入力に対応し、`element.value` や `InputEvent.data` は一切読み取りません。URL クエリ／ハッシュ内の `token`、`access_token`、`api_key`、`key`、`code`、`secret`、`jwt`、`session`、`password` を自動サニタイズ |
| **Studio 2 ペイン非破壊ワークベンチ** | アトミックな IndexedDB `soptape_db` v1（`projects` / `steps` / `step_blobs`）、単一トランザクションのカスケード安全削除、フロートギャップ O(1) 並び替え＋バッジ即時同期、`DebouncedProjectSaver` によるプロジェクト横断上書き防止 | ドラッグ＆ボタンでの並び替え、4 隅リサイズハンドル（`nw`/`ne`/`sw`/`se`、辺のクロス反転対応）、矢印 `tail`/`tip` 端点の独立ドラッグ、ダブルクリックでの吹き出し編集／ビーコン配置、高コントラスト 4 色パレット（`#EF4444`、`#0284C7`、`#10B981`、`#F59E0B`）、`1×` / `1.5×` / `2×` 境界クランプ付きスマート自動ズームトリミング、30 段階の元に戻す／やり直し（`StepHistoryManager`）、`Ctrl+V` での OS スクリーンショット貼り付け、`Alt+ArrowUp` / `Alt+ArrowDown` ステップ移動、一括・個別の墨消しサムネイル再焼き込み、ポップアップ・サイドバー・Studio 共通の 3 状態テーマ切替（`Auto` / `Light` / `Dark`） |

---

## 依存ゼロの 5 つのオフラインエクスポーター＋ワンクリック共有

すべてのエクスポーターは純粋な TypeScript でローカル実行され、ランタイム npm 依存や外部通信を一切必要としません。

| # | 形式 | 出力内容・技術的特徴 |
|---|---|---|
| 1 | **インタラクティブ単一 HTML + A4 印刷 PDF** | PNG を base64 埋め込みした単一ファイル `<slug>.html`。検索時に自動クリアされる固定目次、`beforeprint` / `afterprint` による美しい A4 印刷制御、ステップ単位のコピーボタン、ネイティブ `<dialog>` 拡大ライトボックス、ライト／ダーク切替を備え、`zh-CN` 出力では `SOPTape 映步` のローカライズ表記を表示 |
| 2 | **ネイティブ Word (`.docx`)** | 純 TS 製 ECMA-376 OOXML ジェネレーター。A4 印刷幅 `5,733,288 EMUs` に精密スケーリングし、`0.75pt` `#CBD5E1` の枠線を自動付与。有効な絵文字を保持しつつ XML 1.0 で無効な孤立サロゲートを厳密に除去 |
| 3 | **Markdown + PNG アセット (`.zip`)** | YAML frontmatter と URL 内バッククォートエスケープを備えた Wiki・Git 向けパッケージ。GitHub、Notion、Linear、Feishu、Slack へそのまま貼れるワンクリック **Markdown コピー**／**ステップ PNG コピー** にも対応 |
| 4 | **安全共有プロジェクトアーカイブ (`.soptape.zip`)** | 既定で不可逆な墨消しを焼き込み済み画像として出力し、生の機密ピクセルを共有先に渡しません。番号ビーコン・矢印・トリミング領域・テキストは引き続き再編集可能 |
| 5 | **可逆バックアップ (`.soptape.zip` Raw モード)** | 再編集用に未焼き込み画像を保持。強化されたオフラインインポーターを内蔵：最大 `300` エントリ、`150 MB` ストリーミング展開上限、Zip-Slip 拒否、暗号化フラグ（bit 0）の拒否、`images/*.png` ホワイトリスト、8 バイト PNG マジックチェック、`[0, 1]` 座標クランプ |

---

## キーボードショートカット

| 操作 | 既定ショートカット |
|---|---|
| SOP 記録の開始 / 終了 | `Alt+Shift+R` |
| 手動スクリーンショットの記録（ビューポート保護付き） | `Alt+Shift+S` |
| Studio：OS スクリーンショットを新規ステップとして貼り付け | `Ctrl+V` |
| Studio：前 / 次のステップへ移動 | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Studio キャンバス：選択 / 墨消し / 強調 / 矢印 | `V` / `R` / `H` / `A` |
| Studio キャンバス：元に戻す / やり直し / 選択レイヤー削除 | `Ctrl+Z` / `Ctrl+Y`（`Ctrl+Shift+Z`）/ `Delete` |

---

## ソースからのビルド・テスト・パッケージ作成

**Node.js >= 22.0.0** が必要です（ネイティブバイナリ、Python、ランタイム npm 依存はすべて不要）。

```bash
npm install
npm run check
```

TypeScript の厳密な型チェック、非圧縮 esbuild バンドル、全自動テストスイート（ライブ Headless Chrome CDP E2E を含む **41/41** 合格）、および Mozilla AMO 静的コンプライアンス検証（`web-ext lint --warnings-as-errors`: **0 errors / 0 warnings / 0 notices**）を一括で実行します。

`dist-extension/` に生成される成果物：

- `dist-extension/soptape-firefox-0.1.0.xpi` — Mozilla Firefox `140.0+`（デスクトップおよび Android `142.0+`）MV3 パッケージ
- `dist-extension/soptape-firefox-0.1.0-source.zip` — AMO レビュー提出用の自己完結ソースバンドル
- `dist-extension/soptape-chromium-0.1.0.zip` — Chrome / Edge `120+` MV3 パッケージ

---

## ブラウザへの開発版読み込み

- **Firefox 140+**: `about:debugging#/runtime/this-firefox` を開き、「**一時的なアドオンを読み込む…**」から `dist-firefox/manifest.json` を選択します。
- **Chrome / Edge 120+**: `chrome://extensions` を開き、「**デベロッパーモード**」を有効にしたうえで、「**パッケージ化されていない拡張機能を読み込む**」から `dist-chromium/` を選択します。

---

## プライバシー・セキュリティ・AMO 準拠

- **動的コード実行・危険な DOM 操作ゼロ**: ビルド済み拡張機能内に `eval()`、`new Function()`、`.innerHTML` 代入、インラインイベントハンドラ、外部 CDN／フォント URL を一切含みません。
- **監査しやすい非圧縮 JS**: `scripts/build-extension.mjs` は `minify: false`・`keepNames: true` でバンドルし、`dist-firefox/` のコードが `src/` にそのまま対応します。
- **カーネル強制のオフライン CSP**: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` により、拡張機能ページからの外部ネットワーク通信を遮断します。
- **データ収集ゼロの明示宣言**: Firefox マニフェストで `data_collection_permissions: { required: ["none"] }` を宣言しており、アクセス解析・アカウント・テレメトリは一切ありません。

---

## ホームページとライセンス

- **ホームページ**: [https://isot.si/soptape/](https://isot.si/soptape/)
- **AMO ビルドガイド**: [BUILD.md](BUILD.md)
- **Chrome ウェブストア仕様**: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **ライセンス**: [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## メンテナー

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
