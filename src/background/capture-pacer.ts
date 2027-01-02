/**
 * Background Capture Pacer & Single-Flight Queue (`src/background/capture-pacer.ts`).
 *
 * - Deduplicates burst synthetic events by `(tabId, targetSignature)` within `350ms`.
 * - Paces `tabs.captureVisibleTab` at `>= 520ms` intervals (safely below Chrome's 2/sec quota).
 * - Immediately bakes an irreversibly-redacted `320px` `thumbBlob` via `OffscreenCanvas`
 *   before writing `{ step, rawBlob, thumbBlob }` atomically to IndexedDB.
 */
import { computeSmartCrop } from "../canvas/auto-crop.js";
import {
  canvasToBlob,
  createNotePlaceholderBlob,
  renderStepToCanvas,
} from "../canvas/renderer.js";
import { formatStepTitle } from "../content/semantic-label.js";
import { dataUrlToBlob, sanitizeUrl } from "../shared/sanitize.js";
import type { CapturedInteractionPayload, SessionState } from "../shared/types.js";
import { addStepWithBlobs, getProject } from "../storage/idb.js";
import {
  defaultCropViewport,
  ORDER_STEP,
  type SopStep,
} from "../storage/schema.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;

export const MIN_CAPTURE_INTERVAL_MS = 520;
export const BURST_DEDUP_WINDOW_MS = 350;

interface DedupEntry {
  signature: string;
  ts: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CapturePacer {
  private lastCaptureTs = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly recentByTab = new Map<number, DedupEntry>();

  public isDuplicateBurst(tabId: number, signature: string, now = Date.now()): boolean {
    if (!signature) return false;
    const prev = this.recentByTab.get(tabId);
    if (prev && prev.signature === signature && now - prev.ts < BURST_DEDUP_WINDOW_MS) {
      return true;
    }
    this.recentByTab.set(tabId, { signature, ts: now });
    return false;
  }

  public enqueueCapture(task: () => Promise<void>): Promise<void> {
    const run = async () => {
      const elapsed = Date.now() - this.lastCaptureTs;
      if (elapsed < MIN_CAPTURE_INTERVAL_MS) {
        await sleep(MIN_CAPTURE_INTERVAL_MS - elapsed);
      }
      this.lastCaptureTs = Date.now();
      try {
        await task();
      } finally {
        this.lastCaptureTs = Date.now();
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  public async flush(): Promise<void> {
    await this.queue;
  }
}

function isCaptureQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(msg);
}

async function captureWindowPngBlob(
  windowId: number | null,
  fallbackTitle: string,
): Promise<{ blob: Blob; fallbackUsed: boolean }> {
  const tabsApi = g.browser?.tabs ?? g.chrome?.tabs;
  if (tabsApi?.captureVisibleTab) {
    const invokeCapture = (): Promise<string> =>
      typeof windowId === "number"
        ? tabsApi.captureVisibleTab(windowId, { format: "png" })
        : tabsApi.captureVisibleTab({ format: "png" });

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const dataUrl: string = await invokeCapture();
        if (dataUrl && dataUrl.startsWith("data:image/")) {
          return { blob: dataUrlToBlob(dataUrl), fallbackUsed: false };
        }
        break;
      } catch (err) {
        if (attempt === 0 && isCaptureQuotaError(err)) {
          await sleep(MIN_CAPTURE_INTERVAL_MS + 40);
          continue;
        }
        // Restricted browser page or transient tab switch -> fall back to clean slate PNG
        break;
      }
    }
  }
  const placeholder = await createNotePlaceholderBlob(
    fallbackTitle || "Captured Step",
    "Viewport screenshot unavailable on restricted browser page",
  );
  return { blob: placeholder.blob, fallbackUsed: true };
}

export async function processCapturedStep(params: {
  session: SessionState;
  payload: CapturedInteractionPayload;
  stepOrder: number;
  stepNumber: number;
}): Promise<SopStep | null> {
  const { session, payload, stepOrder, stepNumber } = params;
  if (!session.projectId) {
    throw new Error("No active recording projectId");
  }

  const project = await getProject(session.projectId);
  if (!project) {
    return null;
  }
  const lang = project.language ?? session.language;
  const autoZoom = project.autoZoomDefault ?? session.autoZoom;

  const title = formatStepTitle({
    actionKind: payload.actionKind,
    language: lang,
    targetLabel: payload.targetLabel,
    optionText: payload.optionText,
    shortcutCombo: payload.shortcutCombo,
    url: payload.rawUrl,
    isSensitive: payload.isSensitiveTarget,
  });

  const { blob: rawBlob } = await captureWindowPngBlob(session.windowId, title);

  let imageWidth = Math.max(1, payload.viewportWidth || 1280);
  let imageHeight = Math.max(1, payload.viewportHeight || 720);
  let thumbBlob: Blob = rawBlob;

  const crop = autoZoom
    ? computeSmartCrop({
        zoom: 1.5,
        targetRect: payload.targetRect,
        clickPoint: payload.clickPoint,
      })
    : defaultCropViewport();

  const step: SopStep = {
    id: crypto.randomUUID(),
    projectId: session.projectId,
    order: stepOrder || stepNumber * ORDER_STEP,
    createdAt: Date.now(),
    actionKind: payload.actionKind,
    title,
    targetLabel: payload.targetLabel,
    optionText: payload.isSensitiveTarget ? undefined : payload.optionText,
    shortcutCombo: payload.shortcutCombo,
    notes: "",
    sanitizedUrl: sanitizeUrl(payload.rawUrl),
    pageTitle: (payload.pageTitle || "").slice(0, 160),
    viewportWidth: payload.viewportWidth || imageWidth,
    viewportHeight: payload.viewportHeight || imageHeight,
    imageWidth,
    imageHeight,
    clickPoint: payload.clickPoint,
    targetRect: payload.targetRect,
    redactions: payload.redactions ?? [],
    annotations: payload.clickPoint
      ? [
          {
            id: crypto.randomUUID(),
            type: "beacon",
            color: "#EF4444",
            strokeWidth: 2.5,
            points: [payload.clickPoint.x, payload.clickPoint.y],
          },
        ]
      : [],
    crop,
  };

  if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
    const bitmap = await createImageBitmap(rawBlob);
    try {
      imageWidth = bitmap.width;
      imageHeight = bitmap.height;
      step.imageWidth = imageWidth;
      step.imageHeight = imageHeight;

      const rendered = renderStepToCanvas({
        source: bitmap,
        step,
        stepNumber,
        maxWidth: 320,
      });
      thumbBlob = await canvasToBlob(rendered.canvas, "image/png");
    } finally {
      bitmap.close();
    }
  }

  const inserted = await addStepWithBlobs(step, rawBlob, thumbBlob);
  if (!inserted) {
    return null;
  }
  return step;
}
