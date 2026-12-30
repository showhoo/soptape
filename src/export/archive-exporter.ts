/**
 * `.soptape.zip` Project Archive Exporter & Importer (`src/export/archive-exporter.ts`).
 *
 * Defaults to `mode: "redacted"` (pre-bakes irreversible redactions into base PNGs and strips
 * raw redaction coordinates from `project.json` so sharing an archive with teammates NEVER
 * leaks underlying passwords or PII, while keeping titles, notes, beacons, arrows, and crop editable!).
 * Also supports `mode: "raw"` for personal lossless device backup.
 */
import { canvasToBlob, renderStepToCanvas } from "../canvas/renderer.js";
import { addStepWithBlobs, createProject } from "../storage/idb.js";
import {
  defaultCropViewport,
  ORDER_STEP,
  type SopProject,
  type SopStep,
} from "../storage/schema.js";
import {
  buildZip,
  decodeUtf8,
  readZipEntries,
  type ZipEntryInput,
} from "./zip-writer.js";

export type ArchiveExportMode = "redacted" | "raw";

export interface ArchiveStepInput {
  step: SopStep;
  /** Pre-redacted PNG bytes when `mode === "redacted"`, or raw PNG bytes when `mode === "raw"`. */
  imageBytes: Uint8Array;
}

export interface BuildArchiveInput {
  project: SopProject;
  steps: readonly ArchiveStepInput[];
  mode?: ArchiveExportMode;
}

export interface SopArchiveManifest {
  format: "soptape-archive";
  manifestVersion: 1;
  mode: ArchiveExportMode;
  exportedAt: number;
  project: SopProject;
  steps: Array<{
    step: SopStep;
    imagePath: string;
  }>;
}

export interface ParsedProjectArchive {
  manifestVersion: 1;
  mode: ArchiveExportMode;
  exportedAt: number;
  project: SopProject;
  steps: Array<{
    step: SopStep;
    imageBytes: Uint8Array;
  }>;
}

export async function buildProjectArchiveZip(
  input: BuildArchiveInput,
): Promise<Uint8Array> {
  const mode: ArchiveExportMode = input.mode ?? "redacted";
  const stepEntries: SopArchiveManifest["steps"] = [];
  const zipEntries: ZipEntryInput[] = [];

  input.steps.forEach((item, idx) => {
    const pad = String(idx + 1).padStart(3, "0");
    const imagePath = `images/step-${pad}.png`;
    const serializedStep: SopStep = {
      ...structuredClone(item.step),
      order: (idx + 1) * ORDER_STEP,
      // In safe "redacted" sharing mode, redactions are already permanently baked into imageBytes
      redactions: mode === "redacted" ? [] : structuredClone(item.step.redactions),
    };

    stepEntries.push({
      step: serializedStep,
      imagePath,
    });

    zipEntries.push({
      path: imagePath,
      data: item.imageBytes,
      store: true,
    });
  });

  const manifest: SopArchiveManifest = {
    format: "soptape-archive",
    manifestVersion: 1,
    mode,
    exportedAt: Date.now(),
    project: {
      ...structuredClone(input.project),
      stepCount: input.steps.length,
    },
    steps: stepEntries,
  };

  zipEntries.unshift({
    path: "project.json",
    data: JSON.stringify(manifest, null, 2),
  });

  return buildZip(zipEntries);
}

export async function parseProjectArchiveZip(
  zipBytes: Uint8Array,
): Promise<ParsedProjectArchive> {
  const files = await readZipEntries(zipBytes);
  const manifestBytes = files.get("project.json");
  if (!manifestBytes) {
    throw new Error("Invalid .soptape.zip archive: missing project.json");
  }

  let parsed: SopArchiveManifest;
  try {
    parsed = JSON.parse(decodeUtf8(manifestBytes)) as SopArchiveManifest;
  } catch {
    throw new Error("Invalid .soptape.zip archive: malformed project.json");
  }

  if (parsed?.format !== "soptape-archive" || !parsed.project || !Array.isArray(parsed.steps)) {
    throw new Error("Unsupported .soptape.zip archive format");
  }

  const loadedSteps: ParsedProjectArchive["steps"] = [];
  for (const item of parsed.steps) {
    if (!item?.step || typeof item.imagePath !== "string") continue;
    const imgBytes = files.get(item.imagePath);
    if (!imgBytes) {
      throw new Error(`Archive missing step image: ${item.imagePath}`);
    }
    loadedSteps.push({
      step: {
        ...item.step,
        redactions: Array.isArray(item.step.redactions) ? item.step.redactions : [],
        annotations: Array.isArray(item.step.annotations) ? item.step.annotations : [],
        crop: item.step.crop ?? defaultCropViewport(),
      },
      imageBytes: imgBytes,
    });
  }

  return {
    manifestVersion: 1,
    mode: parsed.mode === "raw" ? "raw" : "redacted",
    exportedAt: parsed.exportedAt || Date.now(),
    project: parsed.project,
    steps: loadedSteps,
  };
}

/**
 * Imports a `.soptape.zip` archive into IndexedDB under a fresh UUID so existing guides
 * are never overwritten, regenerating pre-redacted `320px` `thumbBlob` previews when
 * `OffscreenCanvas` / `createImageBitmap` are available.
 */
export async function importProjectArchiveToDb(zipBytes: Uint8Array): Promise<SopProject> {
  const archive = await parseProjectArchiveZip(zipBytes);
  const now = Date.now();
  const newProject = await createProject({
    title: archive.project.title || "Imported SOP Guide",
    description: archive.project.description || "",
    language: archive.project.language === "zh-CN" ? "zh-CN" : "en",
    createdAt: now,
    updatedAt: now,
    stepCount: 0,
    startOrigin: archive.project.startOrigin || "",
    redactionDefaultStyle: archive.project.redactionDefaultStyle || "pixelate",
    autoZoomDefault: Boolean(archive.project.autoZoomDefault),
  });

  for (let idx = 0; idx < archive.steps.length; idx++) {
    const entry = archive.steps[idx]!;
    const rawBlob = new Blob([entry.imageBytes as unknown as BlobPart], { type: "image/png" });
    let thumbBlob: Blob = rawBlob;

    const newStep: SopStep = {
      ...entry.step,
      id: crypto.randomUUID(),
      projectId: newProject.id,
      order: (idx + 1) * ORDER_STEP,
      createdAt: entry.step.createdAt || now + idx,
    };

    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined") {
      try {
        const bmp = await createImageBitmap(rawBlob);
        try {
          newStep.imageWidth = bmp.width;
          newStep.imageHeight = bmp.height;
          const rendered = renderStepToCanvas({
            source: bmp,
            step: newStep,
            stepNumber: idx + 1,
            maxWidth: 320,
          });
          thumbBlob = await canvasToBlob(rendered.canvas, "image/png");
        } finally {
          bmp.close();
        }
      } catch {
        thumbBlob = rawBlob;
      }
    }

    await addStepWithBlobs(newStep, rawBlob, thumbBlob);
  }

  newProject.stepCount = archive.steps.length;
  return newProject;
}
