/**
 * Atomic recording session state manager backed by `storage.session`
 * with automatic `storage.local` fallback (and in-memory fallback in Node tests).
 *
 * State transitions:
 *   idle -> arming -> recording <-> paused -> finishing -> idle
 */
import { detectDefaultLanguage } from "../shared/platform.js";
import type { RecordingStatus, SessionState } from "../shared/types.js";
import { ORDER_STEP } from "./schema.js";

const SESSION_KEY = "soptape_session_v1";
const STALE_LOCK_MS = 15_000;

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as Record<string, any>;

let memSessionState: SessionState | null = null;
let transitionChain: Promise<unknown> = Promise.resolve();

const ALLOWED_TRANSITIONS: Record<RecordingStatus, ReadonlySet<RecordingStatus>> = {
  idle: new Set(["idle", "arming"]),
  arming: new Set(["arming", "recording", "idle"]),
  recording: new Set(["recording", "paused", "finishing", "idle"]),
  paused: new Set(["paused", "recording", "finishing", "idle"]),
  finishing: new Set(["finishing", "idle"]),
};

export function createDefaultSessionState(): SessionState {
  return {
    status: "idle",
    projectId: null,
    windowId: null,
    tabId: null,
    stepCount: 0,
    nextOrder: ORDER_STEP,
    startedAt: null,
    updatedAt: Date.now(),
    autoRedact: true,
    piiScan: true,
    inPageHud: false,
    language: detectDefaultLanguage(),
    redactionStyle: "pixelate",
    autoZoom: false,
  };
}

function getStorageArea(): any | null {
  const b = g.browser?.storage;
  const c = g.chrome?.storage;
  if (b?.session) return b.session;
  if (c?.session) return c.session;
  if (b?.local) return b.local;
  if (c?.local) return c.local;
  return null;
}

async function rawReadState(): Promise<SessionState> {
  const area = getStorageArea();
  if (!area) {
    if (!memSessionState) memSessionState = createDefaultSessionState();
    return structuredClone(memSessionState);
  }
  try {
    const raw = await area.get(SESSION_KEY);
    const saved = raw?.[SESSION_KEY] as Partial<SessionState> | undefined;
    if (!saved || typeof saved !== "object") {
      return createDefaultSessionState();
    }
    return {
      ...createDefaultSessionState(),
      ...saved,
    };
  } catch {
    if (!memSessionState) memSessionState = createDefaultSessionState();
    return structuredClone(memSessionState);
  }
}

async function rawWriteState(next: SessionState): Promise<void> {
  next.updatedAt = Date.now();
  memSessionState = structuredClone(next);
  const area = getStorageArea();
  if (!area) return;
  try {
    await area.set({ [SESSION_KEY]: next });
  } catch {
    // Keep memSessionState fallback
  }
}

export async function getSessionState(): Promise<SessionState> {
  const current = await rawReadState();
  // Recover if SW crashed mid-arming or mid-finishing
  if (
    (current.status === "arming" || current.status === "finishing") &&
    Date.now() - current.updatedAt > STALE_LOCK_MS
  ) {
    const recovered: SessionState = {
      ...current,
      status: "idle",
      projectId: null,
      windowId: null,
      tabId: null,
      stepCount: 0,
      nextOrder: ORDER_STEP,
      startedAt: null,
      updatedAt: Date.now(),
    };
    await rawWriteState(recovered);
    return recovered;
  }
  return current;
}

/**
 * Serializes state mutations through a single-flight mutex and validates
 * state machine transitions so concurrent clicks or shortcuts never race.
 */
export function updateSessionStateAtomic(
  mutator: (prev: SessionState) => SessionState | Promise<SessionState>,
): Promise<SessionState> {
  const run = async (): Promise<SessionState> => {
    const prev = await getSessionState();
    const candidate = await mutator(structuredClone(prev));
    const allowed = ALLOWED_TRANSITIONS[prev.status];
    if (!allowed.has(candidate.status)) {
      throw new Error(
        `Invalid recording state transition: ${prev.status} -> ${candidate.status}`,
      );
    }
    await rawWriteState(candidate);
    return candidate;
  };

  const nextPromise = transitionChain.then(run, run);
  transitionChain = nextPromise.catch(() => undefined);
  return nextPromise;
}

export async function resetSessionToIdle(): Promise<SessionState> {
  return updateSessionStateAtomic((prev) => ({
    ...prev,
    status: "idle",
    projectId: null,
    windowId: null,
    tabId: null,
    stepCount: 0,
    nextOrder: ORDER_STEP,
    startedAt: null,
    updatedAt: Date.now(),
  }));
}
