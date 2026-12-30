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

/**
 * Opens the browser sidebar / side panel SYNCHRONOUSLY inside a user click gesture.
 * IMPORTANT: Callers MUST NOT place any `await` before calling this function!
 */
export function openSidebarSync(windowId?: number): Promise<void> | void {
  const b = g.browser;
  const c = g.chrome;
  if (b?.sidebarAction?.open) {
    return b.sidebarAction.open();
  }
  if (c?.sidebarAction?.open) {
    return c.sidebarAction.open();
  }
  if (c?.sidePanel?.open && typeof windowId === "number") {
    return c.sidePanel.open({ windowId });
  }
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
  const safeRevoke = () => {
    if (!revoked) {
      revoked = true;
      URL.revokeObjectURL(blobUrl);
    }
  };

  // Fallback timer guarantees cleanup after 60s
  const timer = setTimeout(safeRevoke, 60_000);

  if (downloadsApi?.download) {
    try {
      const downloadId: number = await downloadsApi.download({
        url: blobUrl,
        filename,
        saveAs,
      });
      if (downloadsApi.onChanged?.addListener) {
        const listener = (delta: { id?: number; state?: { current?: string } }) => {
          if (
            delta?.id === downloadId &&
            (delta.state?.current === "complete" || delta.state?.current === "interrupted")
          ) {
            downloadsApi.onChanged.removeListener(listener);
            clearTimeout(timer);
            setTimeout(safeRevoke, 500);
          }
        };
        downloadsApi.onChanged.addListener(listener);
      }
      return;
    } catch {
      // Fall back to anchor download below
    }
  }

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
    deleteProject: "Delete",
    confirmDeleteTitle: "Delete this local SOP guide?",
    confirmDeleteBody: "All steps and local screenshots in this project will be permanently removed from IndexedDB.",
    cancel: "Cancel",
    confirmDeleteBtn: "Delete Guide",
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
    zoomLabel: "Smart Zoom",
    emptyStudio: "Select or record a guide to edit steps, apply irreversible redactions, and export offline.",
    savedStatus: "Saved locally to IndexedDB",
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
    deleteProject: "删除",
    confirmDeleteTitle: "确认删除该本地 SOP 指南？",
    confirmDeleteBody: "此操作将从本地 IndexedDB 永久清理该指南的全部步骤与原始截图。",
    cancel: "取消",
    confirmDeleteBtn: "确认删除",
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
    zoomLabel: "聚焦倍率",
    emptyStudio: "请在左侧选择或新建一份指南，进行无损画布打码标注与五格式离线导出。",
    savedStatus: "已保存至本地 IndexedDB",
  },
};

export function uiText(lang: SopLanguage, key: string): string {
  return UI_STRINGS[lang]?.[key] ?? UI_STRINGS.en[key] ?? key;
}
