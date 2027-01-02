<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><a href="README.md">English</a> · <b><a href="README.zh-CN.md">简体中文</a></b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **将任意网页操作流程一键录制成干净、已脱敏的分步 SOP 指南 —— 100% 本地运行，零云端上传。**

**SOPTape (映步)**（`soptape@isot.si`）是一款 100% 本地、零云端、零遥测的 Manifest V3 浏览器扩展，原生支持 **Firefox 140.0+**（桌面端及 Android `142.0+`）与 **Chrome / Edge 120+**。它可自动捕获网页交互步骤，在导出前于本地内存中对敏感信息执行不可逆像素销毁，并离线直出交互式 HTML、A4 打印级 PDF、原生 Word `.docx`、Markdown `.zip` 与可重编辑的 `.soptape.zip` 工程包。

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Microsoft Edge 商店安装</a></b> · <a href="https://isot.si/soptape/">产品主页</a> · <a href="BUILD.md">AMO 构建指南</a> · <a href="CHROMEWEBSTORE.md">Chrome 商店规范</a> · <a href="LICENSE">开源协议</a></p>

---

## 核心能力矩阵

| 模块 | 架构与实现 | 核心保障 |
|---|---|---|
| **100% 离线气隙架构** | Firefox 显式声明 `data_collection_permissions: { required: ["none"] }`；扩展页面锁死严格离线 CSP：`script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` | 零注册、零账号、零云端服务器、零水印、不限指南数量；安全适配 ERP、银行后台、医疗门户与政企隔离内网 |
| **按需动态注入（闲置零开销）** | 无静态 `<all_urls>` 常驻脚本（日常浏览 0 字节开销）；仅在录制时通过 `scripting.executeScript`（`injectImmediately: true`）在 `loading`、`complete`、`tabs.onCreated`、`tabs.onActivated` 阶段动态挂载 | 可选闭合 Shadow DOM 悬浮胶囊，结束即发送 `SOPTAPE_DISPOSE` 彻底卸载；内置 `520ms` 截图限速器与 `350ms` 突发去重窗口 |
| **采集期隐私护盾与防反卷积打码** | 自动识别 `input[type="password"]`、`autocomplete="cc-*"`、`[data-sensitive]` 及密钥输入框；手动截图支持视口隐私护盾（`Alt+Shift+S` 触发 `SOPTAPE_COLLECT_VIEWPORT_SHIELD`）；基于 `Range.getClientRects()` 扫描可见敏感文本（邮箱、Luhn 校验银行卡号、`Bearer` / `Basic` / `x-api-key`、`sk-` / `ghp_` / `glpat-` / `AKIA` 密钥） | 导出前不可逆像素销毁：`pixelate` RGB 块均值覆写、`blur` 12× 降采样 + 3 遍盒式模糊 + ±3 确定性亮度抖动（零 `ctx.filter` 依赖），以及 `solid` `#0F172A` 纯黑遮挡 |
| **零键盘明文记录与中文输入法支持** | 7 级无障碍语义瀑布流（`aria-label` → `aria-labelledby` → `<label>` → 按钮文案 → `placeholder`/`alt` → 可读化 `name` → 角色兜底），支持 **EN** / **`zh-CN`**；通过 `ev.composedPath()[0]` 穿透开放 Shadow DOM 解析真实目标 | 捕获阶段监听 `compositionstart` / `compositionend` / `input`，完整支持中日韩 IME 输入法、粘贴与自动填充，且绝不读取 `element.value` 或 `InputEvent.data`；自动净化 URL Query/Hash 中的 `token`、`access_token`、`api_key`、`key`、`code`、`secret`、`jwt`、`session` 与 `password` |
| **Studio 双栏无损工作台** | 原子化 IndexedDB `soptape_db` v1（`projects` / `steps` / `step_blobs`），单事务级联安全删除、浮点间隔 O(1) 重排 + 角标实时同步，`DebouncedProjectSaver` 严防跨项目写入覆盖 | 拖拽与按钮重排、四角缩放手柄（`nw`/`ne`/`sw`/`se`，支持跨边翻转）、箭头 `tail`/`tip` 端点独立拖拽、双击编辑气泡文案或放置点击序号、四色高对比度调色盘（`#EF4444`、`#0284C7`、`#10B981`、`#F59E0B`）、`1×` / `1.5×` / `2×` 边界钳制智能自动缩放裁剪、30 步撤销/重做（`StepHistoryManager`）、`Ctrl+V` 粘贴系统截图、`Alt+ArrowUp` / `Alt+ArrowDown` 快速切步、全局与单框打码缩略图重烘焙，以及覆盖弹窗、侧栏与工作台的 `Auto` / `Light` / `Dark` 三态主题切换 |

---

## 五大零依赖离线导出器 + 一键剪贴板分享

全部导出器均基于纯 TypeScript 在本地浏览器内运行，零运行时 npm 依赖、零外部网络请求。

| # | 格式 | 输出内容与技术亮点 |
|---|---|---|
| 1 | **交互式单文件 HTML + A4 打印 PDF** | 内嵌 base64 PNG 图片的单文件 `<slug>.html`，内置吸顶目录与自动清空搜索筛选、`beforeprint` / `afterprint` A4 分页打印钩子、单步复制按钮、原生 `<dialog>` 缩放灯箱、浅/深主题切换；`zh-CN` 环境下自动呈现本地化品牌 `SOPTape 映步` |
| 2 | **原生 Word（`.docx`）** | 纯 TS ECMA-376 OOXML 引擎，精确 A4 版心宽度缩放（`5,733,288 EMUs`），截图自动添加 `0.75pt` `#CBD5E1` 细边框，并严格剥离 XML 1.0 非法孤立代理项同时完整保留合法 Emoji |
| 3 | **Markdown + PNG 资源包（`.zip`）** | 适配 Wiki 与 Git 仓库，包含 YAML frontmatter 与 URL 反引号转义；配套一键 **复制 Markdown** 与 **复制当前步骤 PNG**，直粘 GitHub、Notion、Linear、飞书与 Slack |
| 4 | **安全共享工程包（`.soptape.zip`）** | 默认预烘焙不可逆打码结果，确保接收方绝不拿到原始敏感像素，同时完整保留点击序号、箭头、裁剪区域、标题与说明的可重编辑性 |
| 5 | **无损个人备份（`.soptape.zip` 原始模式）** | 保留原始未烘焙截图便于个人二次编辑；内置加固离线导入器：最多 `300` 个条目、`150 MB` 流式解压上限、拦截 Zip-Slip 路径穿越与加密位 bit-0、`images/*.png` 白名单、8 字节 PNG 魔数校验及 `[0, 1]` 坐标边界钳制 |

---

## 键盘快捷键

| 操作 | 默认快捷键 |
|---|---|
| 开始 / 结束 SOP 录制 | `Alt+Shift+R` |
| 手动捕获当前步骤截图（含视口隐私护盾） | `Alt+Shift+S` |
| Studio：粘贴系统剪贴板截图为新步骤 | `Ctrl+V` |
| Studio：切换至上一步 / 下一步 | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Studio 画布：选择 / 打码 / 高亮 / 箭头 | `V` / `R` / `H` / `A` |
| Studio 画布：撤销 / 重做 / 删除选中图层 | `Ctrl+Z` / `Ctrl+Y`（`Ctrl+Shift+Z`）/ `Delete` |

---

## 从源码构建、测试与打包

环境要求：**Node.js >= 22.0.0**（无需原生二进制库、无需 Python、零运行时 npm 依赖）：

```bash
npm install
npm run check
```

该命令将依次执行 TypeScript 严格类型检查、未压缩 esbuild 打包、完整自动化测试套件（**41/41** 项通过，含真实无头 Chrome CDP 端到端测试）以及 Mozilla AMO 静态合规门禁（`web-ext lint --warnings-as-errors`：**0 errors / 0 warnings / 0 notices**）。

`dist-extension/` 构建产物：

- `dist-extension/soptape-firefox-0.1.0.xpi` — Mozilla Firefox `140.0+`（桌面端与 Android `142.0+`）MV3 安装包
- `dist-extension/soptape-firefox-0.1.0-source.zip` — 自包含 AMO 审核复现源码包
- `dist-extension/soptape-chromium-0.1.0.zip` — Chrome / Edge `120+` MV3 安装包

---

## 浏览器本地加载（解包模式）

- **Firefox 140+**：打开 `about:debugging#/runtime/this-firefox` → 点击「临时载入附加组件…」→ 选择 `dist-firefox/manifest.json`。
- **Microsoft Edge（商店一键安装）**：[前往 Microsoft Edge 扩展商店安装](https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki)
- **Chrome / Edge 120+（本地加载）**：打开 `chrome://extensions` → 开启「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择 `dist-chromium/`。

---

## 隐私、安全与 AMO 合规

- **零动态代码与危险 DOM 写入**：构建产物内零 `eval()`、零 `new Function()`、零 `.innerHTML` 赋值、零内联事件处理器、零远程 CDN 或字体地址。
- **未压缩可读构建产物**：`scripts/build-extension.mjs` 以 `minify: false` 与 `keepNames: true` 输出全部扩展脚本，确保 `dist-firefox/` 与 `src/` 一一清晰对应，便于人工代码审计。
- **内核级离线 CSP**：`script-src 'self'; object-src 'self'; connect-src 'self' data: blob:` 从浏览器内核层面杜绝扩展页面外联。
- **零数据采集声明**：Firefox 清单显式声明 `data_collection_permissions: { required: ["none"] }`，不包含任何分析统计、账号体系或遥测上报。

---

## 主页与开源协议

- **产品主页**：[https://isot.si/soptape/](https://isot.si/soptape/)
- **AMO 构建指南**：[BUILD.md](BUILD.md)
- **Chrome 商店规范**：[CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **开源协议**：[MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## 维护方

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
