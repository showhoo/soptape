# SOPTape 映步 — 本地隐私优先 SOP 操作步骤录制器

[English README](./README.md) · [AMO 源码复现指南](./BUILD.md) · [Chrome 商店提审规范](./CHROMEWEBSTORE.md)

**SOPTape 映步（`soptape`）** 是一款 **100% 本地零云端、零账号、零遥测** 的双端 Manifest V3 浏览器扩展（原生支持 **Firefox 140.0+** 与 **Chrome / Edge 120+**）。按下录制即可自动捕获网页点击与无障碍语义步骤、在采集瞬间识别密码与敏感文本并执行不可逆像素打码，一键离线直出 **单文件交互式 HTML / A4 矢量打印 PDF**、**原生 Word `.docx`**、**Markdown + PNG `.zip`** 与 **`.soptape.zip` 可重编辑工程包**。

---

## 核心特性

1. **内核级断网隐私保障（Air-Gapped CSP）**
   - Firefox 显式声明 `data_collection_permissions: { required: ["none"] }`；
   - 双端 `manifest.json` 锁死 `content_security_policy.extension_pages` 为 `"script-src 'self'; object-src 'self'; connect-src 'self' data: blob:"`，从浏览器内核层面阻断扩展页面发起任何外部网络请求，适配政企内网、金融后台、ERP 与医疗系统。
2. **平时零注入、按需动态挂载**
   - 拒绝常驻 `<all_urls>` 静态脚本拖慢日常浏览；仅在用户主动点击「开始录制」时按需注入 `recorder-content.js`，点击「完成」立即发送 `SOPTAPE_DISPOSE` 彻底卸载监听器与闭合 Shadow DOM 胶囊。
3. **采集期自动隐私护盾 + 防反卷积不可逆打码**
   - 自动框选视口内所有可见密码框（`input[type="password"]`）、信用卡自动填充框（`autocomplete*="cc-"`）、`[data-sensitive]`、密钥输入框，以及可见敏感文本（邮箱、通过 Luhn 校验的银行卡号、`Bearer` / `Basic` / `x-api-key` 认证头与 `sk-`/`ghp_`/`glpat-`/`AKIA` 密钥）；
   - 提供 **像素马赛克（RGB 块均值覆写）**、**安全高斯模糊（12× 块降采样 + 3 遍盒式模糊 + ±3 确定性亮度抖动，彻底免疫 Wiener / Depix 反卷积还原，零 `ctx.filter` 依赖）** 与 **高安全纯黑遮挡（`#0F172A`）**。
4. **零键盘明文记录铁律（Zero-Keylogging）与 7 级无障碍语义标题**
   - 绝不读取或保存 `<input>` / `<textarea>` 中的用户输入明文，自动剥离 URL Query 中的 `token`/`access_token`/`api_key`/`code`/`secret`/`jwt`/`session`/`password` 参数；
   - 自动生成干净的中英双语动作标题（如 `点击「创建发票」` / `Click "Create Invoice"`、`在「密码」中输入凭据`）。
5. **Studio 双栏无损工作台、一键剪贴板分享与五种零依赖离线导出**
   - 左侧支持拖拽与上下移动重排（浮点间隔 `order` 单条 O(1) 更新）、`Alt+↑/↓` 键盘快速切步、`Ctrl+V` 直接粘贴系统剪贴板截图作为新步骤、插入手动说明步骤、中英模板与全局打码样式一键切换重烘焙；
   - 右侧支持 60fps 非破坏性画布二次标注（四色高对比度标注调色盘、四角拖拽缩放打码框/高亮框、独立拖拽箭头首尾端点、双击编辑箭头文字气泡或放置点击序号、`1× / 1.5× / 2×` 智能边界聚焦裁剪、30 步撤销与重做栈 `Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z`、自动/浅色/深色三态主题切换）；
   - 支持一键 **复制当前步骤图（PNG）** 与 **复制 Markdown** 直粘至 GitHub、飞书、Notion、Linear 或 Slack，并纯 TypeScript 零依赖离线直出：**单文件 HTML（含 A4 分页打印 PDF 样式）**、**原生 Word `.docx`（ECMA-376 OOXML）**、**Markdown + PNG `.zip`**、**`.soptape.zip` 安全加固工程导入/导出**。

---

## 本地构建与自动化验收

环境要求：**Node.js >= 22.0.0**（无需安装 Python 或任何 C++ 原生图像库）：

```bash
npm install
npm run check
```

构建产物位于：
- `dist-firefox/` 与 `dist-extension/soptape-firefox-0.1.0.xpi`（Firefox 140.0+ 安装包，未压缩可读源码级 JS）
- `dist-extension/soptape-firefox-0.1.0-source.zip`（AMO 审核复现源码包）
- `dist-chromium/` 与 `dist-extension/soptape-chromium-0.1.0.zip`（Chrome / Edge 120+ 安装包）

## 开源许可

[MIT License](./LICENSE) © 2026 showhoo
