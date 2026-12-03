/**
 * Local folder auto-sync using the browser File System Access API + IndexedDB.
 * Allows Chrome/Edge users to pick their SRT export folder once and automatically
 * detect & upload newly exported telemetry CSVs whenever the app is open.
 */

export type FolderPermissionState = "granted" | "prompt" | "denied";

export interface DirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterableIterator<FileHandleLike | DirectoryHandleLike>;
  queryPermission(desc?: { mode?: "read" | "readwrite" }): Promise<FolderPermissionState>;
  requestPermission(desc?: { mode?: "read" | "readwrite" }): Promise<FolderPermissionState>;
}

export interface FileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
}

interface WindowWithDirPicker extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: "read" | "readwrite";
    startIn?: string;
  }) => Promise<DirectoryHandleLike>;
}

const DB_NAME = "f1-coach-folder-sync";
const STORE_NAME = "handles";
const HANDLE_KEY = "telemetry-dir";
const TELEMETRY_EXT_RE = /\.csv$/i;

export function isFolderSyncSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as WindowWithDirPicker).showDirectoryPicker === "function"
  );
}

function openSyncDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveDirectoryHandle(handle: DirectoryHandleLike): Promise<void> {
  const db = await openSyncDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function loadDirectoryHandle(): Promise<DirectoryHandleLike | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openSyncDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as DirectoryHandleLike | undefined) ?? null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  } catch {
    return null;
  }
}

export async function clearDirectoryHandle(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function pickTelemetryFolder(): Promise<DirectoryHandleLike> {
  const picker = (window as WindowWithDirPicker).showDirectoryPicker;
  if (!picker) {
    throw new Error("Folder auto-sync requires a Chromium browser (Chrome, Edge, or Brave).");
  }
  const handle = await picker({
    id: "f1-coach-telemetry",
    mode: "read",
  });
  await saveDirectoryHandle(handle);
  return handle;
}

export async function getFolderPermission(
  handle: DirectoryHandleLike
): Promise<FolderPermissionState> {
  try {
    return await handle.queryPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

export async function requestFolderPermission(
  handle: DirectoryHandleLike
): Promise<FolderPermissionState> {
  try {
    return await handle.requestPermission({ mode: "read" });
  } catch {
    return "denied";
  }
}

/**
 * Scans the watched folder (and up to `maxDepth` nested subfolders) for `.csv`
 * files whose names are not yet in `knownFilenames`.
 * Skips empty files and files modified within `minAgeMs` to avoid reading a
 * telemetry export while SRT is still writing it to disk.
 */
export async function scanFolderForNewTelemetry(
  handle: DirectoryHandleLike,
  knownFilenames: Set<string>,
  options?: { maxDepth?: number; minAgeMs?: number }
): Promise<File[]> {
  const maxDepth = options?.maxDepth ?? 3;
  const minAgeMs = options?.minAgeMs ?? 5000;
  const now = Date.now();
  const discovered: File[] = [];

  async function walk(dir: DirectoryHandleLike, depth: number) {
    for await (const entry of dir.values()) {
      if (entry.kind === "file") {
        if (!TELEMETRY_EXT_RE.test(entry.name)) continue;
        if (knownFilenames.has(entry.name.toLowerCase())) continue;

        const file = await entry.getFile();
        if (file.size === 0) continue;
        // Skip files still being actively written to disk
        if (now - file.lastModified < minAgeMs) continue;

        discovered.push(file);
      } else if (entry.kind === "directory" && depth < maxDepth) {
        await walk(entry, depth + 1);
      }
    }
  }

  await walk(handle, 0);
  // Process oldest-first so the newest session ends up active at the end
  discovered.sort((a, b) => a.lastModified - b.lastModified);
  return discovered;
}
