/**
 * Studio Non-Destructive Layer Undo / Redo History & Clipboard Image Helper (`src/canvas/layer-history.ts`).
 */
import type {
  AnnotationItem,
  CropViewport,
  RedactionBox,
  SopProject,
  SopStep,
} from "../storage/schema.js";

export const ANNOTATION_PALETTE = [
  "#EF4444", // Crimson
  "#0284C7", // Sky Blue
  "#10B981", // Emerald
  "#F59E0B", // Amber
] as const;

export type AnnotationPaletteColor = (typeof ANNOTATION_PALETTE)[number];

export interface StepLayerSnapshot {
  redactions: RedactionBox[];
  annotations: AnnotationItem[];
  crop: CropViewport;
  clickPoint?: { x: number; y: number };
  targetHighlightColor?: string;
}

export function captureLayerSnapshot(step: SopStep): StepLayerSnapshot {
  return {
    redactions: structuredClone(step.redactions),
    annotations: structuredClone(step.annotations),
    crop: structuredClone(step.crop),
    clickPoint: step.clickPoint ? { ...step.clickPoint } : undefined,
    targetHighlightColor: step.targetHighlightColor,
  };
}

export function applyLayerSnapshot(step: SopStep, snap: StepLayerSnapshot): void {
  step.redactions = structuredClone(snap.redactions);
  step.annotations = structuredClone(snap.annotations);
  step.crop = structuredClone(snap.crop);
  step.clickPoint = snap.clickPoint ? { ...snap.clickPoint } : undefined;
  step.targetHighlightColor = snap.targetHighlightColor;
}

export class StepHistoryManager {
  readonly undoStacks = new Map<string, StepLayerSnapshot[]>();
  readonly redoStacks = new Map<string, StepLayerSnapshot[]>();
  private readonly maxDepth: number;

  constructor(maxDepth = 30) {
    this.maxDepth = Math.max(1, maxDepth);
  }

  /**
   * Records current step state onto `undoStacks` before a user edit,
   * clearing `redoStacks` for that step when `clearRedo` is true.
   */
  pushUndo(step: SopStep, clearRedo = true): void {
    const stack = this.undoStacks.get(step.id) ?? [];
    stack.push(captureLayerSnapshot(step));
    if (stack.length > this.maxDepth) {
      stack.shift();
    }
    this.undoStacks.set(step.id, stack);
    if (clearRedo) {
      this.redoStacks.delete(step.id);
    }
  }

  /**
   * Discards the top speculative undo entry when a `pointerdown` in Select mode
   * ended without actually dragging/mutating the layer.
   */
  discardTopUndo(stepId: string): void {
    const stack = this.undoStacks.get(stepId);
    if (stack && stack.length > 0) {
      stack.pop();
    }
  }

  /**
   * Commits a speculative edit (clears `redoStacks` for `stepId` once a drag actually moved).
   */
  commitSpeculativeEdit(stepId: string): void {
    this.redoStacks.delete(stepId);
  }

  canUndo(stepId: string): boolean {
    const stack = this.undoStacks.get(stepId);
    return Boolean(stack && stack.length > 0);
  }

  canRedo(stepId: string): boolean {
    const stack = this.redoStacks.get(stepId);
    return Boolean(stack && stack.length > 0);
  }

  undo(step: SopStep): boolean {
    const uStack = this.undoStacks.get(step.id);
    const prevSnap = uStack?.pop();
    if (!prevSnap) return false;

    const rStack = this.redoStacks.get(step.id) ?? [];
    rStack.push(captureLayerSnapshot(step));
    if (rStack.length > this.maxDepth) {
      rStack.shift();
    }
    this.redoStacks.set(step.id, rStack);

    applyLayerSnapshot(step, prevSnap);
    return true;
  }

  redo(step: SopStep): boolean {
    const rStack = this.redoStacks.get(step.id);
    const nextSnap = rStack?.pop();
    if (!nextSnap) return false;

    const uStack = this.undoStacks.get(step.id) ?? [];
    uStack.push(captureLayerSnapshot(step));
    if (uStack.length > this.maxDepth) {
      uStack.shift();
    }
    this.undoStacks.set(step.id, uStack);

    applyLayerSnapshot(step, nextSnap);
    return true;
  }

  /**
   * Reverts an un-committed speculative edit (e.g. on `pointercancel` mid-drag)
   * without pushing onto `redoStacks`.
   */
  revertSpeculativeEdit(step: SopStep): boolean {
    const stack = this.undoStacks.get(step.id);
    const prevSnap = stack?.pop();
    if (!prevSnap) return false;
    applyLayerSnapshot(step, prevSnap);
    return true;
  }

  clearStep(stepId: string): void {
    this.undoStacks.delete(stepId);
    this.redoStacks.delete(stepId);
  }
}

export type ProjectPatchPersister = (
  projectId: string,
  patch: Partial<SopProject>,
) => Promise<SopProject>;

/**
 * Accumulates rapid debounced metadata edits (`title`, `description`, `autoZoomDefault`)
 * per `projectId` and flushes them atomically so:
 *  (a) editing multiple fields within the debounce window never drops earlier fields, and
 *  (b) switching, creating, or deleting projects flushes to the original `pendingProjectId`
 *      and never overwrites the newly selected `activeProject`.
 */
export class DebouncedProjectSaver {
  private pendingProjectId: string | null = null;
  private pendingProjectPatch: Partial<SopProject> = {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlightFlush: Promise<void> = Promise.resolve();
  private readonly persistFn: ProjectPatchPersister;
  private readonly debounceMs: number;

  constructor(persistFn: ProjectPatchPersister, debounceMs = 300) {
    this.persistFn = persistFn;
    this.debounceMs = Math.max(1, debounceMs);
  }

  hasPending(): boolean {
    return (
      this.pendingProjectId !== null &&
      Object.keys(this.pendingProjectPatch).length > 0
    );
  }

  getPendingProjectId(): string | null {
    return this.pendingProjectId;
  }

  schedule(
    project: SopProject | null,
    patch: Partial<SopProject>,
    onSaved?: (saved: SopProject, savedId: string) => void,
  ): void {
    if (!project) return;
    if (this.pendingProjectId !== null && this.pendingProjectId !== project.id) {
      void this.flush();
    }
    Object.assign(project, patch);
    this.pendingProjectId = project.id;
    Object.assign(this.pendingProjectPatch, patch);

    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush(onSaved);
    }, this.debounceMs);
  }

  flush(onSaved?: (saved: SopProject, savedId: string) => void): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const targetId = this.pendingProjectId;
    const patchToSave = { ...this.pendingProjectPatch };
    this.pendingProjectId = null;
    this.pendingProjectPatch = {};

    if (!targetId || Object.keys(patchToSave).length === 0) {
      return this.inFlightFlush;
    }

    const run = async (): Promise<void> => {
      try {
        const saved = await this.persistFn(targetId, patchToSave);
        onSaved?.(saved, targetId);
      } catch {
        // Target project may have been deleted concurrently; ignore safely
      }
    };

    const next = this.inFlightFlush.then(run, run);
    this.inFlightFlush = next;
    return next;
  }
}

export interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile(): File | Blob | null;
}

export interface ClipboardDataLike {
  items?: ArrayLike<ClipboardItemLike> | null;
  files?: ArrayLike<File | Blob> | null;
  types?: readonly string[] | ArrayLike<string> | null;
  getData?(format: string): string;
}

/**
 * Extracts an `image/*` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) Blob
 * from a DOM `paste` event's `clipboardData`.
 *
 * When `isTextInputTarget` is true (`<input>`, `<textarea>`, or `[contenteditable]`)
 * AND the clipboard also carries non-empty `text/plain` (e.g. rich text/table copied from docs),
 * returns `null` so native text pasting inside text fields works untouched!
 * Pure OS screenshots (`Win+Shift+S` / `Cmd+Shift+4`) carry only `image/*` and no `text/plain`,
 * so they always extract cleanly.
 */
export function extractClipboardImageForStudio(
  clipboardData: ClipboardDataLike | null | undefined,
  isTextInputTarget: boolean,
): Blob | null {
  if (!clipboardData) return null;

  if (isTextInputTarget) {
    let hasText = false;
    if (typeof clipboardData.getData === "function") {
      try {
        hasText = clipboardData.getData("text/plain").length > 0;
      } catch {
        hasText = false;
      }
    } else if (clipboardData.types) {
      for (let i = 0; i < clipboardData.types.length; i++) {
        if (clipboardData.types[i] === "text/plain") {
          hasText = true;
          break;
        }
      }
    }
    if (hasText) {
      return null;
    }
  }

  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item && item.kind === "file" && /^image\//i.test(item.type)) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }

  if (clipboardData.files) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i];
      if (file && /^image\//i.test(file.type)) {
        return file;
      }
    }
  }

  return null;
}
