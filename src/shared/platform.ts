import type { SopLanguage } from "../storage/schema.js";
import type { RuntimeMessage, RuntimeResponse } from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;

export const ext: any = g.browser ?? g.chrome ?? null;
export const chromeLike: any = g.chrome ?? g.browser ?? null;

export function isFirefox(): boolean {
  return Boolean(g.browser?.sidebarAction || g.chrome?.sidebarAction);
}

export const HOST_ORIGINS = ["http://*/*", "https://*/*"];

export interface OpenSidebarSyncResult {
  invoked: boolean;
  promise?: Promise<void>;
}

/**
 * Returns true if the current browser exposes a native sidebar (`sidebarAction.open`)
 * or side panel (`sidePanel.open`) API. (Returns false on e.g. Firefox for Android.)
 */
export function supportsSidebarApi(): boolean {
  const b = g.browser;
  const c = g.chrome;
  return Boolean(
    typeof b?.sidebarAction?.open === "function" ||
      typeof c?.sidebarAction?.open === "function" ||
      typeof c?.sidePanel?.open === "function",
  );
}

/**
 * Returns true when opening the sidebar requires a resolved numeric `windowId`
 * (Chromium `chrome.sidePanel.open({ windowId })` without Firefox `sidebarAction.open`).
 */
export function requiresWindowIdForSidebar(): boolean {
  const b = g.browser;
  const c = g.chrome;
  if (
    typeof b?.sidebarAction?.open === "function" ||
    typeof c?.sidebarAction?.open === "function"
  ) {
    return false;
  }
  return typeof c?.sidePanel?.open === "function";
}

/**
 * Opens the browser sidebar / side panel SYNCHRONOUSLY inside a user click gesture.
 * IMPORTANT: Callers MUST NOT place any `await` before calling this function!
 */
export function openSidebarSync(windowId?: number): OpenSidebarSyncResult {
  const b = g.browser;
  const c = g.chrome;
  if (typeof b?.sidebarAction?.open === "function") {
    const res = b.sidebarAction.open();
    return { invoked: true, promise: Promise.resolve(res) };
  }
  if (typeof c?.sidebarAction?.open === "function") {
    const res = c.sidebarAction.open();
    return { invoked: true, promise: Promise.resolve(res) };
  }
  if (typeof c?.sidePanel?.open === "function" && typeof windowId === "number") {
    const res = c.sidePanel.open({ windowId });
    return { invoked: true, promise: Promise.resolve(res) };
  }
  return { invoked: false };
}

export type ThemePreference = "auto" | "light" | "dark";

const THEME_STORAGE_KEY = "soptape_theme_v1";

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (raw === "light" || raw === "dark" || raw === "auto") return raw;
  return "auto";
}

export function cycleThemePreference(current: ThemePreference): ThemePreference {
  if (current === "auto") return "light";
  if (current === "light") return "dark";
  return "auto";
}

export function applyThemeToDocument(
  theme: ThemePreference,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  if (!doc?.documentElement) return;
  const root = doc.documentElement;
  const meta = doc.querySelector('meta[name="color-scheme"]');
  if (theme === "light") {
    root.setAttribute("data-theme", "light");
    if (meta) meta.setAttribute("content", "light");
  } else if (theme === "dark") {
    root.setAttribute("data-theme", "dark");
    if (meta) meta.setAttribute("content", "dark");
  } else {
    root.removeAttribute("data-theme");
    if (meta) meta.setAttribute("content", "light dark");
  }
}

export async function loadThemePreference(): Promise<ThemePreference> {
  let cached: ThemePreference = "auto";
  try {
    if (typeof localStorage !== "undefined") {
      cached = normalizeThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
    }
  } catch {
    // ignore
  }

  const localArea = g.browser?.storage?.local ?? g.chrome?.storage?.local;
  if (localArea?.get) {
    try {
      const res = await localArea.get(THEME_STORAGE_KEY);
      if (res && typeof res === "object" && THEME_STORAGE_KEY in res) {
        const stored = normalizeThemePreference(res[THEME_STORAGE_KEY]);
        try {
          if (typeof localStorage !== "undefined") {
            if (stored === "auto") localStorage.removeItem(THEME_STORAGE_KEY);
            else localStorage.setItem(THEME_STORAGE_KEY, stored);
          }
        } catch {
          // ignore
        }
        return stored;
      }
    } catch {
      // fall back to cached
    }
  }
  return cached;
}

export async function saveThemePreference(theme: ThemePreference): Promise<void> {
  const safe = normalizeThemePreference(theme);
  try {
    if (typeof localStorage !== "undefined") {
      if (safe === "auto") localStorage.removeItem(THEME_STORAGE_KEY);
      else localStorage.setItem(THEME_STORAGE_KEY, safe);
    }
  } catch {
    // ignore
  }

  const localArea = g.browser?.storage?.local ?? g.chrome?.storage?.local;
  if (localArea?.set) {
    try {
      await localArea.set({ [THEME_STORAGE_KEY]: safe });
    } catch {
      // ignore
    }
  }
}

export function subscribeThemePreference(
  onChange: (theme: ThemePreference) => void,
): void {
  const storageApi = g.browser?.storage ?? g.chrome?.storage;
  storageApi?.onChanged?.addListener?.(
    (changes: Record<string, { newValue?: unknown }>, areaName?: string) => {
      if ((!areaName || areaName === "local") && changes?.[THEME_STORAGE_KEY]) {
        onChange(normalizeThemePreference(changes[THEME_STORAGE_KEY]?.newValue));
      }
    },
  );
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", (ev: StorageEvent) => {
      if (ev.key === THEME_STORAGE_KEY) {
        onChange(normalizeThemePreference(ev.newValue));
      }
    });
  }
}

export function formatThemeButtonLabel(
  lang: SopLanguage,
  theme: ThemePreference,
  compact = false,
): { text: string; ariaLabel: string } {
  const icon = theme === "light" ? "☀" : theme === "dark" ? "☾" : "◐";
  const word =
    theme === "light"
      ? uiText(lang, "themeLight")
      : theme === "dark"
        ? uiText(lang, "themeDark")
        : uiText(lang, "themeAuto");
  const ariaLabel =
    lang === "zh-CN" ? `外观主题：${word}（点击切换）` : `Theme: ${word} (click to switch)`;
  return {
    text: compact ? icon : `${icon} ${word}`,
    ariaLabel,
  };
}

/**
 * Requests host permissions SYNCHRONOUSLY inside a user click gesture.
 * IMPORTANT: Callers MUST NOT place any `await` before calling this function!
 */
export function requestHostPermissionsSync(): Promise<boolean> {
  const api = g.browser?.permissions ?? g.chrome?.permissions;
  if (!api?.request) {
    return Promise.resolve(true);
  }
  return api.request({ origins: HOST_ORIGINS });
}

export async function hasHostPermissions(): Promise<boolean> {
  const api = g.browser?.permissions ?? g.chrome?.permissions;
  if (!api?.contains) return true;
  try {
    return Boolean(await api.contains({ origins: HOST_ORIGINS }));
  } catch {
    return false;
  }
}

export async function sendRuntimeMessage<T = unknown>(
  message: RuntimeMessage,
): Promise<RuntimeResponse<T>> {
  const api = g.browser?.runtime ?? g.chrome?.runtime;
  if (!api?.sendMessage) {
    return { ok: false, error: "Extension runtime unavailable" };
  }
  try {
    const res = await api.sendMessage(message);
    return (res as RuntimeResponse<T>) ?? { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function openStudioTab(projectId?: string | null): Promise<void> {
  const runtimeApi = g.browser?.runtime ?? g.chrome?.runtime;
  const tabsApi = g.browser?.tabs ?? g.chrome?.tabs;
  if (!runtimeApi?.getURL || !tabsApi?.create) return;
  const suffix = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  const url = runtimeApi.getURL(`studio.html${suffix}`);
  await tabsApi.create({ url });
}

/**
 * Triggers a local file download from a visible extension page (`studio.html` / `sidebar.html`)
 * using `URL.createObjectURL(blob)` + `downloads.download`, avoiding Chrome SW lack of
 * `URL.createObjectURL` and Firefox restrictions on long `data:` URLs.
 */
export async function downloadBlob(
  blob: Blob,
  filename: string,
  saveAs = false,
): Promise<void> {
  const blobUrl = URL.createObjectURL(blob);
  const downloadsApi = g.browser?.downloads ?? g.chrome?.downloads;

  let revoked = false;
  let detachListener: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearSafetyTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const safeRevoke = () => {
    clearSafetyTimer();
    const detach = detachListener;
    detachListener = null;
    try {
      detach?.();
    } catch {
      // ignore listener removal errors
    }
    if (!revoked) {
      revoked = true;
      URL.revokeObjectURL(blobUrl);
    }
  };

  if (downloadsApi?.download) {
    try {
      let targetDownloadId: number | null = null;
      const completedEarly = new Set<number>();

      if (downloadsApi.onChanged?.addListener) {
        const listener = (delta: { id?: number; state?: { current?: string } }) => {
          const done =
            delta?.state?.current === "complete" || delta?.state?.current === "interrupted";
          if (!done || typeof delta.id !== "number") return;
          if (targetDownloadId === null) {
            completedEarly.add(delta.id);
            return;
          }
          if (delta.id === targetDownloadId) {
            const detach = detachListener;
            detachListener = null;
            try {
              detach?.();
            } catch {
              // ignore
            }
            clearSafetyTimer();
            timer = setTimeout(safeRevoke, 500);
          }
        };
        detachListener = () => {
          downloadsApi.onChanged?.removeListener?.(listener);
        };
        downloadsApi.onChanged.addListener(listener);
      }

      const downloadId: number = await downloadsApi.download({
        url: blobUrl,
        filename,
        saveAs,
      });
      targetDownloadId = downloadId;

      if (completedEarly.has(downloadId)) {
        const detach = detachListener;
        detachListener = null;
        try {
          detach?.();
        } catch {
          // ignore
        }
        clearSafetyTimer();
        timer = setTimeout(safeRevoke, 500);
      } else if (!revoked && timer === null) {
        timer = setTimeout(safeRevoke, detachListener ? 15 * 60_000 : 60_000);
      }
      return;
    } catch {
      const detach = detachListener;
      detachListener = null;
      try {
        detach?.();
      } catch {
        // ignore
      }
      // Fall back to anchor download below
    }
  }

  timer = setTimeout(safeRevoke, 60_000);

  if (typeof document !== "undefined") {
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    a.rel = "noopener";
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}

export function detectDefaultLanguage(): SopLanguage {
  try {
    const uiLang =
      g.browser?.i18n?.getUILanguage?.() ??
      g.chrome?.i18n?.getUILanguage?.() ??
      (typeof navigator !== "undefined" ? navigator.language : "en");
    if (typeof uiLang === "string" && /^zh/i.test(uiLang)) {
      return "zh-CN";
    }
  } catch {
    // ignore
  }
  return "en";
}

const UI_STRINGS: Record<SopLanguage, Record<string, string>> = {
  en: {
    brandSub: "100% Local Privacy SOP Recorder",
    statusIdle: "Ready · Zero Cloud",
    statusRecording: "Recording",
    statusPaused: "Paused",
    startRecording: "Start Recording",
    grantAndRecord: "Grant Page Access & Record",
    hostPermNotice: "Page permission is needed to capture clicks and viewport screenshots locally.",
    pause: "Pause",
    resume: "Resume",
    captureStep: "Capture Step",
    finishEdit: "Finish & Edit",
    openSidebar: "Open Sidebar",
    openStudio: "Open Studio",
    autoRedact: "Auto-redact passwords & secrets",
    piiScan: "Scan visible PII text (emails, cards, keys)",
    inPageHud: "Show floating mini HUD on page",
    recentGuides: "Recent Local Guides",
    noGuides: "No recorded guides yet. Start recording any tab to build your first local SOP.",
    stepsUnit: "steps",
    tabLive: "Live Stream",
    tabProjects: "Projects",
    newProject: "New Blank Guide",
    newProjectShort: "+ New",
    deleteProject: "Delete",
    confirmDeleteTitle: "Delete this local SOP guide?",
    confirmDeleteBody: "All steps and local screenshots in this project will be permanently removed from local browser storage.",
    cancel: "Cancel",
    confirmDeleteBtn: "Delete Guide",
    calloutDlgTitle: "Arrow Callout Text",
    calloutDlgDesc: "Attach a concise callout note to the selected arrow tail (leave blank for arrow only).",
    calloutInputPlaceholder: "e.g. Click Approve after verifying tax ID",
    applyLabel: "Apply Label",
    archiveDlgTitle: "Export .soptape.zip Project Archive",
    archiveDlgDesc: "Choose how sensitive redaction regions are stored inside the exported project bundle:",
    archiveRedactedTitle: "Safe Pre-Redacted Archive (Recommended)",
    archiveRedactedDesc: " — Irreversibly bakes pixel redactions before packaging while keeping beacons, arrows & text editable.",
    archiveRawTitle: "Lossless Raw Backup (Personal Device Only)",
    archiveRawDesc: " — Preserves original unredacted screenshots so redaction boxes remain movable.",
    downloadArchiveBtn: "Download .soptape.zip",
    projTitlePlaceholder: "e.g. Monthly Invoice Approval SOP",
    projDescPlaceholder: "Context, required roles, or environment notes...",
    stylePixelateShort: "Pixelate",
    styleBlurShort: "Safe Blur",
    styleSolidShort: "Solid",
    zoomPrefix: "Zoom:",
    exportHtml: "HTML / PDF",
    exportPrintPdf: "Print PDF",
    exportDocx: "Word (.docx)",
    exportMd: "Markdown (.zip)",
    copyMd: "Copy Markdown",
    copyStepPng: "Copy Step PNG",
    copiedMd: "Copied Markdown to clipboard",
    copiedStepPng: "Copied step PNG to clipboard",
    copyFailed: "Clipboard copy failed",
    placedBeacon: "Placed step click beacon",
    exportArchive: "Archive (.soptape.zip)",
    importArchive: "Import .zip",
    projectMeta: "Guide Details & Defaults",
    projectTitle: "Guide Title",
    projectDesc: "Overview / Prerequisites",
    stepLang: "Step Template Language",
    redactStyle: "Redaction Style",
    stylePixelate: "Pixelate (Mosaic)",
    styleBlur: "Safe Blur (12× Anti-Deconv)",
    styleSolid: "Solid Blackout",
    autoZoom: "Default Smart Zoom (1.5×)",
    insertNoteStep: "+ Manual Note Step",
    stepTitlePlaceholder: "Step action title",
    stepNotesPlaceholder: "Add instructions, warnings, or expected outcome...",
    toolSelect: "Select / Move",
    toolRedact: "Redact Box",
    toolHighlight: "Highlight Box",
    toolArrow: "Arrow / Callout",
    editCallout: "Label",
    deleteLayer: "Delete Layer",
    undo: "Undo",
    redo: "Redo",
    pasteImage: "Paste Image",
    pastedStepTitle: "Pasted Clipboard Screenshot",
    pastedStepSuccess: "Inserted pasted screenshot step",
    pasteNoImage: "No image found on clipboard — take a screenshot and press Ctrl+V",
    pasteUseShortcutHint: "Press Ctrl+V to paste a screenshot from clipboard",
    sidebarUnavailable: "Sidebar is unavailable on this browser — use Open Studio",
    colorCrimson: "Crimson",
    colorSky: "Sky Blue",
    colorEmerald: "Emerald",
    colorAmber: "Amber",
    themeAuto: "Auto",
    themeLight: "Light",
    themeDark: "Dark",
    zoomLabel: "Smart Zoom",
    emptyStudio: "Select or record a guide to edit steps, apply irreversible redactions, and export offline.",
    savedStatus: "Saved locally",
  },
  "zh-CN": {
    brandSub: "100% 本地零云端 SOP 步骤录制器",
    statusIdle: "就绪 · 零外联",
    statusRecording: "正在录制",
    statusPaused: "已暂停",
    startRecording: "开始录制",
    grantAndRecord: "授权页面访问并录制",
    hostPermNotice: "需授予网页访问权限以在本地捕获点击位置与视口截图（不出本机）。",
    pause: "暂停",
    resume: "继续",
    captureStep: "手动截屏",
    finishEdit: "完成并编辑",
    openSidebar: "打开侧边栏",
    openStudio: "打开工作台",
    autoRedact: "自动打码密码框与密钥字段",
    piiScan: "扫描可见敏感文本（邮箱/银行卡/API Key）",
    inPageHud: "在页面右下角显示迷你控制胶囊",
    recentGuides: "最近本地指南",
    noGuides: "暂无本地 SOP 指南。打开任意网页点击「开始录制」即可自动生成图文教程。",
    stepsUnit: "步",
    tabLive: "实时步骤流",
    tabProjects: "全部指南",
    newProject: "新建空白指南",
    newProjectShort: "+ 新建",
    deleteProject: "删除",
    confirmDeleteTitle: "确认删除该本地 SOP 指南？",
    confirmDeleteBody: "此操作将从浏览器本地存储中永久清理该指南的全部步骤与原始截图。",
    cancel: "取消",
    confirmDeleteBtn: "确认删除",
    calloutDlgTitle: "箭头批注文字",
    calloutDlgDesc: "为选中的箭头尾部添加简明批注说明（留空则仅保留箭头）。",
    calloutInputPlaceholder: "例如：核对税号后点击「审批通过」",
    applyLabel: "应用批注",
    archiveDlgTitle: "导出 .soptape.zip 工程包",
    archiveDlgDesc: "选择敏感打码区域在导出工程包中的存储方式：",
    archiveRedactedTitle: "安全预脱敏分享包（推荐）",
    archiveRedactedDesc: " — 打包前不可逆烘焙像素打码，同时保留序号、箭头和文字可编辑。",
    archiveRawTitle: "无损原始备份（仅限个人设备）",
    archiveRawDesc: " — 保留未打码原图，导入后仍可移动或修改打码框位置。",
    downloadArchiveBtn: "下载 .soptape.zip",
    projTitlePlaceholder: "例如：月度发票审批操作规范",
    projDescPlaceholder: "补充适用场景、所需权限或前置条件……",
    stylePixelateShort: "马赛克",
    styleBlurShort: "安全模糊",
    styleSolidShort: "纯黑遮挡",
    zoomPrefix: "聚焦：",
    exportHtml: "HTML / PDF",
    exportPrintPdf: "打印转 PDF",
    exportDocx: "Word (.docx)",
    exportMd: "Markdown (.zip)",
    copyMd: "复制 Markdown",
    copyStepPng: "复制当前步骤图",
    copiedMd: "已复制 Markdown 到剪贴板",
    copiedStepPng: "已复制当前步骤图到剪贴板",
    copyFailed: "复制到剪贴板失败",
    placedBeacon: "已放置步骤点击序号",
    exportArchive: "工程包 (.soptape.zip)",
    importArchive: "导入工程包",
    projectMeta: "指南信息与全局默认项",
    projectTitle: "指南标题",
    projectDesc: "流程简介 / 前置条件",
    stepLang: "步骤标题语言",
    redactStyle: "隐私打码样式",
    stylePixelate: "不可逆像素马赛克",
    styleBlur: "安全高斯模糊（12× 防还原）",
    styleSolid: "高安全纯黑遮挡",
    autoZoom: "默认智能聚焦裁剪 (1.5×)",
    insertNoteStep: "+ 插入手动说明步骤",
    stepTitlePlaceholder: "输入步骤动作标题",
    stepNotesPlaceholder: "补充操作注意事项、预期结果或参数说明……",
    toolSelect: "选择 / 拖移序号",
    toolRedact: "框选打码",
    toolHighlight: "高亮红框",
    toolArrow: "箭头批注",
    editCallout: "批注文字",
    deleteLayer: "删除选中图层",
    undo: "撤销",
    redo: "重做",
    pasteImage: "粘贴截图",
    pastedStepTitle: "剪贴板粘贴截图",
    pastedStepSuccess: "已从剪贴板插入截图步骤",
    pasteNoImage: "剪贴板中未检测到图片，截图后按 Ctrl+V 即可插入",
    pasteUseShortcutHint: "请直接按 Ctrl+V 粘贴剪贴板中的截图",
    sidebarUnavailable: "当前浏览器不支持侧边栏，请点击打开工作台",
    colorCrimson: "绯红",
    colorSky: "天蓝",
    colorEmerald: "翠绿",
    colorAmber: "琥珀",
    themeAuto: "自动",
    themeLight: "浅色",
    themeDark: "深色",
    zoomLabel: "聚焦倍率",
    emptyStudio: "请在左侧选择或新建一份指南，进行无损画布打码标注与五格式离线导出。",
    savedStatus: "已保存到本地",
  },
};

export function uiText(lang: SopLanguage, key: string): string {
  return UI_STRINGS[lang]?.[key] ?? UI_STRINGS.en[key] ?? key;
}

export interface ProductBrandLinks {
  siteUrl: string;
  siteLabel: string;
  privacyUrl: string;
  privacyLabel: string;
  navAriaLabel: string;
}

export function getBrandLinks(lang: SopLanguage): ProductBrandLinks {
  if (lang === "zh-CN") {
    return {
      siteUrl: "https://isot.si/zh/soptape/",
      siteLabel: "isot.si/soptape",
      privacyUrl: "https://isot.si/zh/soptape/privacy/",
      privacyLabel: "隐私",
      navAriaLabel: "官方链接",
    };
  }
  return {
    siteUrl: "https://isot.si/soptape/",
    siteLabel: "isot.si/soptape",
    privacyUrl: "https://isot.si/soptape/privacy/",
    privacyLabel: "Privacy",
    navAriaLabel: "Official links",
  };
}

export function syncBrandLinksInDocument(
  lang: SopLanguage,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  if (!doc) return;
  const info = getBrandLinks(lang);
  for (const nav of doc.querySelectorAll<HTMLElement>("[data-brand-links-nav]")) {
    nav.setAttribute("aria-label", info.navAriaLabel);
  }
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[data-brand-link="site"]')) {
    link.href = info.siteUrl;
    link.textContent = info.siteLabel;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[data-brand-link="privacy"]')) {
    link.href = info.privacyUrl;
    link.textContent = info.privacyLabel;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
}
