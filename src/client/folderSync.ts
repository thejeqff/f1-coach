import type { KnownTelemetryFile } from "../shared/types";

/**
 * Local folder auto-sync & Processed/<Game>/ cleanup using the browser
 * File System Access API + IndexedDB.
 */

export type FolderPermissionState = "granted" | "prompt" | "denied";

export interface FileWritableLike {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
}

export interface FileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<FileWritableLike>;
  move?(destination: DirectoryHandleLike, newName?: string): Promise<void>;
}

export interface DirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterableIterator<FileHandleLike | DirectoryHandleLike>;
  queryPermission(desc?: { mode?: "read" | "readwrite" }): Promise<FolderPermissionState>;
  requestPermission(desc?: { mode?: "read" | "readwrite" }): Promise<FolderPermissionState>;
  getDirectoryHandle?(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  getFileHandle?(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry?(name: string): Promise<void>;
  isSameEntry?(other: DirectoryHandleLike | FileHandleLike): Promise<boolean>;
}

export interface TelemetryBundle {
  primaryFile: File;
  companionFiles: File[];
  primaryHandle: FileHandleLike;
  companionHandles: FileHandleLike[];
  parentDir: DirectoryHandleLike;
  existingKnown?: KnownTelemetryFile;
  forceReparse?: boolean;
}

export interface FolderSyncScanResult {
  toUpload: TelemetryBundle[];
  readyToArchive: TelemetryBundle[];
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
const TELEMETRY_EXT_RE = /\.(csv|tsv|ld)$/i;
const COMPANION_EXT_RE = /\.ldx$/i;
const PROCESSED_DIR_NAME = "Processed";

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

export async function pickTelemetryFolder(
  mode: "read" | "readwrite" = "readwrite"
): Promise<DirectoryHandleLike> {
  const picker = (window as WindowWithDirPicker).showDirectoryPicker;
  if (!picker) {
    throw new Error("Folder auto-sync requires a Chromium browser (Chrome, Edge, or Brave).");
  }
  const handle = await picker({
    id: "f1-coach-telemetry",
    mode,
  });
  await saveDirectoryHandle(handle);
  return handle;
}

export async function getFolderPermission(
  handle: DirectoryHandleLike,
  mode: "read" | "readwrite" = "read"
): Promise<FolderPermissionState> {
  try {
    return await handle.queryPermission({ mode });
  } catch {
    return "denied";
  }
}

export async function requestFolderPermission(
  handle: DirectoryHandleLike,
  mode: "read" | "readwrite" = "read"
): Promise<FolderPermissionState> {
  try {
    return await handle.requestPermission({ mode });
  } catch {
    return "denied";
  }
}

function getFileStem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot).toLowerCase() : name.toLowerCase();
}

function splitNameExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? { stem: name.slice(0, dot), ext: name.slice(dot) }
    : { stem: name, ext: "" };
}

export function isLegacyNonF1NeedingReparse(
  filename: string,
  existing?: KnownTelemetryFile
): boolean {
  return Boolean(
    existing &&
      existing.has_capabilities === false &&
      !/^f1\d{4}-/i.test(filename)
  );
}

export function isAccMissingSessionRules(
  filename: string,
  existing?: KnownTelemetryFile
): boolean {
  return Boolean(
    existing &&
      existing.has_session_rules === false &&
      (existing.sim === "acc" || /^acc[-_]/i.test(filename))
  );
}

export function getReparseTrackingKey(
  filename: string,
  size: number,
  lastModified: number
): string {
  return `${filename.toLowerCase()}:${size}:${lastModified}`;
}

export function needsKnownFileUpgrade(
  filename: string,
  fileSize: number,
  companionCount: number,
  existing?: KnownTelemetryFile
): { needed: boolean; priority: 0 | 1 | 2 } {
  if (!existing) {
    return { needed: true, priority: 0 };
  }
  if (existing.source_file_size > 0 && fileSize > existing.source_file_size) {
    return { needed: true, priority: 1 };
  }
  if (/\.ld$/i.test(filename) && companionCount > (existing.companion_count ?? 0)) {
    return { needed: true, priority: 1 };
  }
  if (isLegacyNonF1NeedingReparse(filename, existing)) {
    return { needed: true, priority: 1 };
  }
  if (isAccMissingSessionRules(filename, existing)) {
    return { needed: true, priority: 1 };
  }
  if (
    existing.track_length_m !== undefined &&
    existing.track_length_m <= 0 &&
    (existing.total_lap_count ?? 0) > 0
  ) {
    return { needed: true, priority: 1 };
  }
  if (existing.needs_reparse === true) {
    return { needed: true, priority: 1 };
  }
  if (existing.trace_resolution !== "60hz") {
    return { needed: true, priority: 2 };
  }
  return { needed: false, priority: 2 };
}

/**
 * Rich multi-format folder scan pairing sibling `.ld` + `.ldx` files, skipping
 * `Processed/` subfolders, and separating files to upload vs already-uploaded
 * files ready to archive into `Processed/<Game>/`.
 */
export async function scanFolderForSync(
  handle: DirectoryHandleLike,
  knownFiles: Set<string> | Map<string, KnownTelemetryFile>,
  options?: {
    maxDepth?: number;
    minAgeMs?: number;
    bypassAgeFor?: string[];
    reparseTopLevelKnown?: boolean;
    skipReparseKeys?: Set<string>;
  }
): Promise<FolderSyncScanResult> {
  const maxDepth = options?.maxDepth ?? 3;
  const minAgeMs = options?.minAgeMs ?? 5000;
  const bypassSet = new Set((options?.bypassAgeFor ?? []).map((n) => n.toLowerCase()));
  const now = Date.now();
  const discovered: Array<{ bundle: TelemetryBundle; priority: number }> = [];
  const readyToArchive: TelemetryBundle[] = [];

  async function walk(dir: DirectoryHandleLike, depth: number) {
    const isTopLevel = depth === 0;
    const primaryEntries: Array<{ handle: FileHandleLike; lower: string; stem: string }> = [];
    const companionByStem = new Map<string, FileHandleLike[]>();
    const subDirs: DirectoryHandleLike[] = [];

    for await (const entry of dir.values()) {
      if (entry.kind === "file") {
        if (TELEMETRY_EXT_RE.test(entry.name)) {
          primaryEntries.push({
            handle: entry,
            lower: entry.name.toLowerCase(),
            stem: getFileStem(entry.name),
          });
        } else if (COMPANION_EXT_RE.test(entry.name)) {
          const stem = getFileStem(entry.name);
          const list = companionByStem.get(stem) ?? [];
          list.push(entry);
          companionByStem.set(stem, list);
        }
      } else if (entry.kind === "directory" && depth < maxDepth) {
        if (entry.name.toLowerCase() === PROCESSED_DIR_NAME.toLowerCase()) continue;
        subDirs.push(entry);
      }
    }

    for (const p of primaryEntries) {
      const file = await p.handle.getFile();
      if (file.size === 0) continue;
      if (!bypassSet.has(p.lower) && now - file.lastModified < minAgeMs) continue;

      const isLd = /\.ld$/i.test(p.handle.name);
      const compHandles = isLd ? companionByStem.get(p.stem) ?? [] : [];
      const compFiles: File[] = [];
      for (const ch of compHandles) {
        const cf = await ch.getFile();
        if (cf.size > 0) compFiles.push(cf);
      }
      const reparseKey = getReparseTrackingKey(p.handle.name, file.size, file.lastModified);

      if (knownFiles instanceof Set) {
        const bundle: TelemetryBundle = {
          primaryFile: file,
          companionFiles: compFiles,
          primaryHandle: p.handle,
          companionHandles: compHandles,
          parentDir: dir,
        };
        if (!knownFiles.has(p.lower)) {
          discovered.push({ bundle, priority: 0 });
        } else if (
          options?.reparseTopLevelKnown &&
          isTopLevel &&
          !options?.skipReparseKeys?.has(reparseKey)
        ) {
          bundle.forceReparse = true;
          discovered.push({ bundle, priority: 1 });
        } else {
          readyToArchive.push(bundle);
        }
        continue;
      }

      const existing = knownFiles.get(p.lower);
      const bundle: TelemetryBundle = {
        primaryFile: file,
        companionFiles: compFiles,
        primaryHandle: p.handle,
        companionHandles: compHandles,
        parentDir: dir,
        existingKnown: existing,
      };

      const decision = needsKnownFileUpgrade(
        p.handle.name,
        file.size,
        compFiles.length,
        existing
      );
      if (decision.needed) {
        if (existing?.needs_reparse) {
          bundle.forceReparse = true;
        }
        discovered.push({ bundle, priority: decision.priority });
      } else if (
        options?.reparseTopLevelKnown &&
        isTopLevel &&
        !options?.skipReparseKeys?.has(reparseKey)
      ) {
        bundle.forceReparse = true;
        discovered.push({ bundle, priority: 1 });
      } else {
        readyToArchive.push(bundle);
      }
    }

    for (const sub of subDirs) {
      await walk(sub, depth + 1);
    }
  }

  await walk(handle, 0);

  discovered.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.priority === 2) return b.bundle.primaryFile.lastModified - a.bundle.primaryFile.lastModified;
    return a.bundle.primaryFile.lastModified - b.bundle.primaryFile.lastModified;
  });

  return {
    toUpload: discovered.map((d) => d.bundle),
    readyToArchive,
  };
}

/**
 * Backward-compatible flat scan returning only files needing upload/upgrade.
 */
export async function scanFolderForNewTelemetry(
  handle: DirectoryHandleLike,
  knownFiles: Set<string> | Map<string, KnownTelemetryFile>,
  options?: { maxDepth?: number; minAgeMs?: number }
): Promise<File[]> {
  const { toUpload } = await scanFolderForSync(handle, knownFiles, options);
  return toUpload.map((b) => b.primaryFile);
}

async function fileExistsInDir(dir: DirectoryHandleLike, name: string): Promise<boolean> {
  if (!dir.getFileHandle) return false;
  try {
    await dir.getFileHandle(name, { create: false });
    return true;
  } catch {
    return false;
  }
}

async function pickCollisionFreeStem(
  destDir: DirectoryHandleLike,
  filenames: string[]
): Promise<string> {
  const { stem } = splitNameExt(filenames[0]);
  const exts = filenames.map((n) => splitNameExt(n).ext);
  let candidateStem = stem;
  let suffix = 2;
  while (suffix < 100) {
    let anyCollision = false;
    for (const ext of exts) {
      if (await fileExistsInDir(destDir, `${candidateStem}${ext}`)) {
        anyCollision = true;
        break;
      }
    }
    if (!anyCollision) return candidateStem;
    candidateStem = `${stem} (${suffix})`;
    suffix++;
  }
  return `${stem}-${Date.now()}`;
}

async function moveSingleFile(
  fileHandle: FileHandleLike,
  sourceFile: File,
  sourceDir: DirectoryHandleLike,
  destDir: DirectoryHandleLike,
  destName: string
): Promise<void> {
  if (typeof fileHandle.move === "function") {
    try {
      await fileHandle.move(destDir, destName);
      return;
    } catch {
      // Fall back to verified copy + delete below
    }
  }

  if (!destDir.getFileHandle || !sourceDir.removeEntry) {
    throw new Error("Browser does not support moving files in this folder.");
  }

  const destHandle = await destDir.getFileHandle(destName, { create: true });
  if (!destHandle.createWritable) {
    throw new Error("Write access is unavailable for destination Processed folder.");
  }

  const writable = await destHandle.createWritable();
  const data = await sourceFile.arrayBuffer();
  await writable.write(data);
  await writable.close();

  // Verify written size matches source before deleting original
  const writtenFile = await destHandle.getFile();
  if (writtenFile.size !== sourceFile.size) {
    throw new Error(
      `Copy verification failed for ${sourceFile.name} (expected ${sourceFile.size} bytes, got ${writtenFile.size})`
    );
  }

  await sourceDir.removeEntry(fileHandle.name);
}

/**
 * Moves a processed telemetry bundle (primary + companion `.ldx`) into
 * `<rootDir>/Processed/<gameFolderName>/`, keeping paired filenames aligned.
 */
export async function moveBundleToProcessed(
  rootDir: DirectoryHandleLike,
  bundle: TelemetryBundle,
  gameFolderName: string
): Promise<{ movedFiles: string[]; targetFolder: string }> {
  if (!rootDir.getDirectoryHandle) {
    throw new Error("Folder cleanup requires readwrite DirectoryHandle support.");
  }

  const safeGameFolder = gameFolderName.replace(/[<>:"/\\|?*]+/g, " ").trim() || "Other";
  const processedRoot = await rootDir.getDirectoryHandle(PROCESSED_DIR_NAME, { create: true });
  if (!processedRoot.getDirectoryHandle) {
    throw new Error("Folder cleanup requires readwrite DirectoryHandle support inside Processed/.");
  }
  const gameDir = await processedRoot.getDirectoryHandle(safeGameFolder, { create: true });

  if (typeof bundle.parentDir.isSameEntry === "function") {
    const same = await bundle.parentDir.isSameEntry(gameDir);
    if (same) {
      return { movedFiles: [], targetFolder: `${PROCESSED_DIR_NAME}/${safeGameFolder}` };
    }
  }

  const allItems = [
    { handle: bundle.primaryHandle, file: bundle.primaryFile },
    ...bundle.companionHandles.map((h, i) => ({
      handle: h,
      file: bundle.companionFiles[i],
    })),
  ].filter((item) => item.file);

  const chosenStem = await pickCollisionFreeStem(
    gameDir,
    allItems.map((i) => i.file.name)
  );

  const movedFiles: string[] = [];
  for (const item of allItems) {
    const { ext } = splitNameExt(item.file.name);
    const destName = `${chosenStem}${ext}`;
    await moveSingleFile(item.handle, item.file, bundle.parentDir, gameDir, destName);
    movedFiles.push(destName);
  }

  return {
    movedFiles,
    targetFolder: `${PROCESSED_DIR_NAME}/${safeGameFolder}`,
  };
}
