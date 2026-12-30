import type {
  ActionKind,
  NormalizedRect,
  RedactionBox,
  RedactionStyle,
  SopLanguage,
} from "../storage/schema.js";

export type RecordingStatus = "idle" | "arming" | "recording" | "paused" | "finishing";

export interface SessionState {
  status: RecordingStatus;
  projectId: string | null;
  windowId: number | null;
  tabId: number | null;
  stepCount: number;
  nextOrder: number;
  startedAt: number | null;
  updatedAt: number;
  autoRedact: boolean;
  piiScan: boolean;
  inPageHud: boolean;
  language: SopLanguage;
  redactionStyle: RedactionStyle;
  autoZoom: boolean;
}

export interface CapturedInteractionPayload {
  actionKind: ActionKind;
  targetLabel: string;
  optionText?: string;
  shortcutCombo?: string;
  isSensitiveTarget: boolean;
  targetSignature: string;
  rawUrl: string;
  pageTitle: string;
  viewportWidth: number;
  viewportHeight: number;
  clickPoint?: { x: number; y: number };
  targetRect?: NormalizedRect;
  redactions: RedactionBox[];
  clientTimestamp: number;
}

export interface ViewportShieldSnapshot {
  viewportWidth: number;
  viewportHeight: number;
  rawUrl: string;
  pageTitle: string;
  redactions: RedactionBox[];
}

export type RuntimeMessage =
  | { type: "SOPTAPE_GET_STATE" }
  | {
      type: "SOPTAPE_START_RECORDING";
      windowId?: number;
      tabId?: number;
      title?: string;
      language?: SopLanguage;
      autoRedact?: boolean;
      piiScan?: boolean;
      inPageHud?: boolean;
    }
  | { type: "SOPTAPE_PAUSE_RECORDING" }
  | { type: "SOPTAPE_RESUME_RECORDING" }
  | { type: "SOPTAPE_FINISH_RECORDING"; openStudio?: boolean }
  | {
      type: "SOPTAPE_UPDATE_SETTINGS";
      patch: Partial<
        Pick<
          SessionState,
          "autoRedact" | "piiScan" | "inPageHud" | "language" | "redactionStyle" | "autoZoom"
        >
      >;
    }
  | { type: "SOPTAPE_MANUAL_CAPTURE"; noteTitle?: string }
  | { type: "SOPTAPE_SYNC_PROJECT_COUNT"; projectId?: string }
  | {
      type: "SOPTAPE_COLLECT_VIEWPORT_SHIELD";
      autoRedact?: boolean;
      piiScan?: boolean;
      redactionStyle?: RedactionStyle;
    }
  | { type: "SOPTAPE_RECORDED_EVENT"; payload: CapturedInteractionPayload }
  | { type: "SOPTAPE_CONTENT_PING" }
  | {
      type: "SOPTAPE_CONTENT_SYNC";
      status: RecordingStatus;
      stepCount: number;
      inPageHud: boolean;
      piiScan: boolean;
      autoRedact: boolean;
      language: SopLanguage;
      redactionStyle: RedactionStyle;
    }
  | { type: "SOPTAPE_DISPOSE" }
  | {
      type: "SOPTAPE_STATE_BROADCAST";
      state: SessionState;
      latestStepId?: string;
    };

export interface RuntimeResponse<T = unknown> {
  ok: boolean;
  data?: T;
  state?: SessionState;
  error?: string;
}
