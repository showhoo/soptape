/**
 * IndexedDB Storage Layer (`soptape_db` v1) with full cascade delete,
 * float-gap O(1) step reordering, and automatic in-memory fallback for Node unit tests.
 */
import {
  computeOrderBetween,
  defaultCropViewport,
  ORDER_STEP,
  type SopProject,
  type SopStep,
  type SopStepBlobs,
} from "./schema.js";

export const DB_NAME = "soptape_db";
export const DB_VERSION = 1;

const hasNativeIdb = typeof globalThis.indexedDB !== "undefined";

// In-memory store used seamlessly when running in Node.js unit tests
const memProjects = new Map<string, SopProject>();
const memSteps = new Map<string, SopStep>();
const memBlobs = new Map<string, SopStepBlobs>();

let dbPromise: Promise<IDBDatabase> | null = null;

export function openSopDb(): Promise<IDBDatabase> {
  if (!hasNativeIdb) {
    return Promise.reject(new Error("IndexedDB not available in current runtime"));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("projects")) {
        const projectStore = db.createObjectStore("projects", { keyPath: "id" });
        projectStore.createIndex("by_updatedAt", "updatedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains("steps")) {
        const stepStore = db.createObjectStore("steps", { keyPath: "id" });
        stepStore.createIndex("by_project_order", ["projectId", "order"], { unique: false });
      }
      if (!db.objectStoreNames.contains("step_blobs")) {
        const blobStore = db.createObjectStore("step_blobs", { keyPath: "stepId" });
        blobStore.createIndex("by_projectId", "projectId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open soptape_db"));
    };
  });

  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("IDB transaction aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("IDB transaction error"));
  });
}

export async function createProject(input: Partial<SopProject> = {}): Promise<SopProject> {
  const now = Date.now();
  const project: SopProject = {
    id: input.id ?? crypto.randomUUID(),
    title:
      input.title?.trim() ||
      (input.language === "zh-CN"
        ? `操作指南 ${new Date(now).toLocaleDateString("zh-CN")}`
        : `SOP Guide ${new Date(now).toISOString().slice(0, 10)}`),
    description: input.description ?? "",
    language: input.language ?? "en",
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
    stepCount: input.stepCount ?? 0,
    startOrigin: input.startOrigin ?? "",
    redactionDefaultStyle: input.redactionDefaultStyle ?? "pixelate",
    autoZoomDefault: input.autoZoomDefault ?? false,
  };

  if (!hasNativeIdb) {
    memProjects.set(project.id, structuredClone(project));
    return project;
  }

  const db = await openSopDb();
  const tx = db.transaction("projects", "readwrite");
  tx.objectStore("projects").put(project);
  await txDone(tx);
  return project;
}

export async function getProject(projectId: string): Promise<SopProject | undefined> {
  if (!hasNativeIdb) {
    const p = memProjects.get(projectId);
    return p ? structuredClone(p) : undefined;
  }
  const db = await openSopDb();
  const tx = db.transaction("projects", "readonly");
  return reqToPromise(tx.objectStore("projects").get(projectId));
}

export async function listProjects(limit?: number): Promise<SopProject[]> {
  if (!hasNativeIdb) {
    const all = Array.from(memProjects.values())
      .map((p) => structuredClone(p))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return typeof limit === "number" ? all.slice(0, limit) : all;
  }

  const db = await openSopDb();
  const tx = db.transaction("projects", "readonly");
  const idx = tx.objectStore("projects").index("by_updatedAt");
  const items: SopProject[] = [];

  await new Promise<void>((resolve, reject) => {
    const cursorReq = idx.openCursor(null, "prev");
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) {
        resolve();
        return;
      }
      items.push(cursor.value as SopProject);
      if (typeof limit === "number" && items.length >= limit) {
        resolve();
        return;
      }
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });

  return items;
}

export async function updateProject(
  projectId: string,
  patch: Partial<SopProject>,
): Promise<SopProject> {
  if (!hasNativeIdb) {
    const existing = memProjects.get(projectId);
    if (!existing) {
      throw new Error(`Project not found: ${projectId}`);
    }
    const updated: SopProject = {
      ...structuredClone(existing),
      ...patch,
      id: existing.id,
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    memProjects.set(projectId, structuredClone(updated));
    return updated;
  }

  const db = await openSopDb();
  const tx = db.transaction("projects", "readwrite");
  const store = tx.objectStore("projects");
  let updatedResult: SopProject | undefined;
  const getReq = store.get(projectId);
  getReq.onsuccess = () => {
    const existing = getReq.result as SopProject | undefined;
    if (!existing) return;
    updatedResult = {
      ...existing,
      ...patch,
      id: existing.id,
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    store.put(updatedResult);
  };
  await txDone(tx);
  if (!updatedResult) {
    throw new Error(`Project not found: ${projectId}`);
  }
  return updatedResult;
}

/**
 * Full cascade delete across `projects`, `steps`, and `step_blobs` in a single atomic transaction.
 */
export async function deleteProjectCascade(projectId: string): Promise<void> {
  if (!hasNativeIdb) {
    memProjects.delete(projectId);
    for (const [id, step] of memSteps.entries()) {
      if (step.projectId === projectId) memSteps.delete(id);
    }
    for (const [stepId, blob] of memBlobs.entries()) {
      if (blob.projectId === projectId) memBlobs.delete(stepId);
    }
    return;
  }

  const db = await openSopDb();
  const tx = db.transaction(["projects", "steps", "step_blobs"], "readwrite");
  tx.objectStore("projects").delete(projectId);

  const stepIndex = tx.objectStore("steps").index("by_project_order");
  const stepRange = IDBKeyRange.bound([projectId, -Infinity], [projectId, Infinity]);
  const stepCursorReq = stepIndex.openKeyCursor(stepRange);
  stepCursorReq.onsuccess = () => {
    const cursor = stepCursorReq.result;
    if (cursor) {
      tx.objectStore("steps").delete(cursor.primaryKey);
      cursor.continue();
    }
  };

  const blobIndex = tx.objectStore("step_blobs").index("by_projectId");
  const blobCursorReq = blobIndex.openKeyCursor(IDBKeyRange.only(projectId));
  blobCursorReq.onsuccess = () => {
    const cursor = blobCursorReq.result;
    if (cursor) {
      tx.objectStore("step_blobs").delete(cursor.primaryKey);
      cursor.continue();
    }
  };

  await txDone(tx);
}

export async function addStepWithBlobs(
  step: SopStep,
  rawBlob: Blob,
  thumbBlob: Blob,
): Promise<boolean> {
  const blobsRecord: SopStepBlobs = {
    stepId: step.id,
    projectId: step.projectId,
    rawBlob,
    thumbBlob,
  };

  if (!hasNativeIdb) {
    const proj = memProjects.get(step.projectId);
    if (!proj) {
      return false;
    }
    memSteps.set(step.id, structuredClone(step));
    memBlobs.set(step.id, blobsRecord);
    const count = Array.from(memSteps.values()).filter((s) => s.projectId === proj.id).length;
    proj.stepCount = count;
    proj.updatedAt = Date.now();
    return true;
  }

  const db = await openSopDb();
  const tx = db.transaction(["projects", "steps", "step_blobs"], "readwrite");
  const projStore = tx.objectStore("projects");
  const projReq = projStore.get(step.projectId);
  let inserted = false;
  projReq.onsuccess = () => {
    const proj = projReq.result as SopProject | undefined;
    if (!proj) {
      return;
    }
    inserted = true;
    tx.objectStore("steps").put(step);
    tx.objectStore("step_blobs").put(blobsRecord);
    proj.stepCount = (proj.stepCount || 0) + 1;
    proj.updatedAt = Date.now();
    projStore.put(proj);
  };

  await txDone(tx);
  return inserted;
}

export async function listSteps(projectId: string): Promise<SopStep[]> {
  if (!hasNativeIdb) {
    return Array.from(memSteps.values())
      .filter((s) => s.projectId === projectId)
      .map((s) => structuredClone(s))
      .sort((a, b) => a.order - b.order);
  }

  const db = await openSopDb();
  const tx = db.transaction("steps", "readonly");
  const idx = tx.objectStore("steps").index("by_project_order");
  const range = IDBKeyRange.bound([projectId, -Infinity], [projectId, Infinity]);
  const rows = await reqToPromise(idx.getAll(range));
  return (rows as SopStep[]).sort((a, b) => a.order - b.order);
}

export async function getStep(stepId: string): Promise<SopStep | undefined> {
  if (!hasNativeIdb) {
    const s = memSteps.get(stepId);
    return s ? structuredClone(s) : undefined;
  }
  const db = await openSopDb();
  const tx = db.transaction("steps", "readonly");
  return reqToPromise(tx.objectStore("steps").get(stepId));
}

export async function getStepBlobs(stepId: string): Promise<SopStepBlobs | undefined> {
  if (!hasNativeIdb) {
    return memBlobs.get(stepId);
  }
  const db = await openSopDb();
  const tx = db.transaction("step_blobs", "readonly");
  return reqToPromise(tx.objectStore("step_blobs").get(stepId));
}

export async function updateStep(
  stepId: string,
  patch: Partial<SopStep>,
  newThumbBlob?: Blob,
): Promise<SopStep> {
  if (!hasNativeIdb) {
    const existing = memSteps.get(stepId);
    const proj = existing ? memProjects.get(existing.projectId) : undefined;
    if (!existing || !proj) {
      throw new Error(`Step not found: ${stepId}`);
    }
    const updated: SopStep = {
      ...structuredClone(existing),
      ...patch,
      id: existing.id,
      projectId: existing.projectId,
    };
    memSteps.set(stepId, structuredClone(updated));
    if (newThumbBlob) {
      const b = memBlobs.get(stepId);
      if (b) {
        memBlobs.set(stepId, { ...b, thumbBlob: newThumbBlob });
      }
    }
    proj.updatedAt = Date.now();
    return updated;
  }

  const db = await openSopDb();
  const tx = db.transaction(["projects", "steps", "step_blobs"], "readwrite");
  const stepStore = tx.objectStore("steps");
  let updatedResult: SopStep | undefined;
  const stepReq = stepStore.get(stepId);
  stepReq.onsuccess = () => {
    const existing = stepReq.result as SopStep | undefined;
    if (!existing) return;
    const projStore = tx.objectStore("projects");
    const projReq = projStore.get(existing.projectId);
    projReq.onsuccess = () => {
      const proj = projReq.result as SopProject | undefined;
      if (!proj) return;
      updatedResult = {
        ...existing,
        ...patch,
        id: existing.id,
        projectId: existing.projectId,
      };
      stepStore.put(updatedResult);

      if (newThumbBlob) {
        const blobStore = tx.objectStore("step_blobs");
        const blobReq = blobStore.get(stepId);
        blobReq.onsuccess = () => {
          const existingBlobs = blobReq.result as SopStepBlobs | undefined;
          if (existingBlobs) {
            existingBlobs.thumbBlob = newThumbBlob;
            blobStore.put(existingBlobs);
          }
        };
      }

      proj.updatedAt = Date.now();
      projStore.put(proj);
    };
  };

  await txDone(tx);
  if (!updatedResult) {
    throw new Error(`Step not found: ${stepId}`);
  }
  return updatedResult;
}

export async function rebalanceProjectStepOrders(
  projectId: string,
  orderedSteps?: SopStep[],
): Promise<SopStep[]> {
  const steps = orderedSteps ?? (await listSteps(projectId));
  steps.forEach((s, idx) => {
    s.order = (idx + 1) * ORDER_STEP;
  });

  if (!hasNativeIdb) {
    for (const s of steps) {
      memSteps.set(s.id, structuredClone(s));
    }
    const proj = memProjects.get(projectId);
    if (proj) proj.updatedAt = Date.now();
    return steps;
  }

  const db = await openSopDb();
  const tx = db.transaction(["projects", "steps"], "readwrite");
  const stepStore = tx.objectStore("steps");
  for (const s of steps) {
    stepStore.put(s);
  }
  const projStore = tx.objectStore("projects");
  const projReq = projStore.get(projectId);
  projReq.onsuccess = () => {
    const proj = projReq.result as SopProject | undefined;
    if (proj) {
      proj.updatedAt = Date.now();
      projStore.put(proj);
    }
  };
  await txDone(tx);
  return steps;
}

/**
 * Reorders `stepId` to `targetIndex` (0-based) using float-gap `order` (`1000, 2000...`).
 * Automatically rebalances orders to clean multiples of `1000` if float gap drops below `0.001`.
 */
export async function reorderStep(
  projectId: string,
  stepId: string,
  targetIndex: number,
): Promise<SopStep[]> {
  const steps = await listSteps(projectId);
  const currentIndex = steps.findIndex((s) => s.id === stepId);
  if (currentIndex === -1) return steps;

  const clampedTarget = Math.max(0, Math.min(steps.length - 1, targetIndex));
  if (clampedTarget === currentIndex) return steps;

  const [moving] = steps.splice(currentIndex, 1);
  if (!moving) return steps;
  steps.splice(clampedTarget, 0, moving);

  const prev = clampedTarget > 0 ? (steps[clampedTarget - 1]?.order ?? null) : null;
  const next =
    clampedTarget < steps.length - 1 ? (steps[clampedTarget + 1]?.order ?? null) : null;
  const { order, needsRebalance } = computeOrderBetween(prev, next);

  if (!needsRebalance) {
    moving.order = order;
    await updateStep(moving.id, { order });
    return steps;
  }

  return rebalanceProjectStepOrders(projectId, steps);
}

export async function duplicateStep(stepId: string): Promise<SopStep> {
  const original = await getStep(stepId);
  const blobs = await getStepBlobs(stepId);
  if (!original || !blobs) {
    throw new Error(`Cannot duplicate missing step: ${stepId}`);
  }
  const siblings = await listSteps(original.projectId);
  const idx = siblings.findIndex((s) => s.id === stepId);
  const nextOrder = idx >= 0 && idx < siblings.length - 1 ? (siblings[idx + 1]?.order ?? null) : null;
  const { order, needsRebalance } = computeOrderBetween(original.order, nextOrder);

  const clone: SopStep = {
    ...structuredClone(original),
    id: crypto.randomUUID(),
    order,
    createdAt: Date.now(),
    title: `${original.title} (Copy)`,
    crop: original.crop ? structuredClone(original.crop) : defaultCropViewport(),
  };

  const inserted = await addStepWithBlobs(clone, blobs.rawBlob, blobs.thumbBlob);
  if (!inserted) {
    throw new Error(`Project not found: ${original.projectId}`);
  }
  if (needsRebalance) {
    const all = await listSteps(original.projectId);
    await rebalanceProjectStepOrders(original.projectId, all);
    const updatedClone = all.find((s) => s.id === clone.id);
    if (updatedClone) clone.order = updatedClone.order;
  }
  return clone;
}

export async function deleteStepCascade(stepId: string): Promise<void> {
  if (!hasNativeIdb) {
    const existing = memSteps.get(stepId);
    if (!existing) return;
    memSteps.delete(stepId);
    memBlobs.delete(stepId);
    const proj = memProjects.get(existing.projectId);
    if (proj) {
      proj.stepCount = Array.from(memSteps.values()).filter(
        (s) => s.projectId === existing.projectId,
      ).length;
      proj.updatedAt = Date.now();
    }
    return;
  }

  const db = await openSopDb();
  const tx = db.transaction(["projects", "steps", "step_blobs"], "readwrite");
  const stepStore = tx.objectStore("steps");
  const getReq = stepStore.get(stepId);
  getReq.onsuccess = () => {
    const existing = getReq.result as SopStep | undefined;
    if (!existing) return;
    stepStore.delete(stepId);
    tx.objectStore("step_blobs").delete(stepId);

    const projStore = tx.objectStore("projects");
    const projReq = projStore.get(existing.projectId);
    projReq.onsuccess = () => {
      const proj = projReq.result as SopProject | undefined;
      if (proj) {
        proj.stepCount = Math.max(0, (proj.stepCount || 1) - 1);
        proj.updatedAt = Date.now();
        projStore.put(proj);
      }
    };
  };

  await txDone(tx);
}

export function resetMemoryDbForTests(): void {
  memProjects.clear();
  memSteps.clear();
  memBlobs.clear();
}
