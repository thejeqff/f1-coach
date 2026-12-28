import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Award,
  BookOpen,
  CheckCircle2,
  FolderSync,
  Gauge,
  Loader2,
  MessageSquare,
  RefreshCw,
  Upload,
  X,
} from "lucide-react";
import { getGameFolderName } from "../shared/disciplineReferenceData";
import type {
  ChatCursor,
  ChatMessage,
  DriverProfile,
  KnowledgeDoc,
  KnownTelemetryFile,
  ParsedSessionPayload,
  PendingCoachAction,
  SessionDetail,
  SessionListItem,
  SessionPatch,
  SkillMilestone,
} from "../shared/types";
import type { ParseProgress } from "../telemetry/adapter";
import type { GzippedFullLap, SrtWorkerMessage } from "../telemetry/srtWorker";
import { api, ApiError } from "./api";
import {
  clearDirectoryHandle,
  getFolderPermission,
  getReparseTrackingKey,
  isFolderSyncSupported,
  loadDirectoryHandle,
  moveBundleToProcessed,
  needsKnownFileUpgrade,
  pickTelemetryFolder,
  requestFolderPermission,
  scanFolderForSync,
  type DirectoryHandleLike,
  type FolderPermissionState,
  type TelemetryBundle,
} from "./folderSync";
import { TelemetryStudio } from "./components/TelemetryStudio";
import { CoachChat, type ChatSendError } from "./components/CoachChat";
import type { ResolveCoachActionExtra } from "./components/CoachActionModal";
import { DriverHub } from "./components/DriverHub";
import { KnowledgeLibrary } from "./components/KnowledgeLibrary";
import { UdpListenerButton } from "./components/UdpListenerButton";
import type { UdpListenerStatus } from "./udpListener";
import {
  computeMobileViewport,
  INITIAL_MOBILE_VIEWPORT_STATE,
  isEditableElement,
  type MobileViewportTrackerState,
} from "./mobileViewport";

type NavView = "studio" | "driver" | "knowledge";
type MobilePane = "telemetry" | "chat";
type UploadSource = "manual" | "auto-sync";

interface UploadBatchState {
  source: UploadSource;
  currentFileName: string;
  currentIndex: number;
  totalCount: number;
  uploadedCount: number;
  upgradedCount: number;
  skippedCount: number;
  failedCount: number;
  progress: ParseProgress | null;
}

interface UploadSummaryNotice {
  source: UploadSource;
  uploaded: number;
  upgraded: number;
  skipped: number;
  moved: number;
  failed: Array<{ name: string; error: string }>;
}

const VALID_TELEMETRY_EXT_RE = /\.(csv|tsv|txt|ld)$/i;
const COMPANION_EXT_RE = /\.ldx$/i;
const AUTO_SYNC_INTERVAL_MS = 30_000;
const CHAT_SYNC_INTERVAL_MS = 15_000;
const CHAT_PAGE_LIMIT = 30;
const FOCUS_SYNC_COOLDOWN_MS = 2_000;
const CLOCK_DRIFT_UPDATE_THRESHOLD_MS = 2_000;
const AUTO_ORGANIZE_STORAGE_KEY = "pwc-auto-organize";

function mergeIncomingMessages(
  prev: ChatMessage[],
  incoming: ChatMessage[]
): ChatMessage[] {
  if (incoming.length === 0) return prev;
  if (prev.length === 0) return incoming;
  const incomingIds = new Set(incoming.map((m) => m.id));
  const firstIncoming = incoming[0];
  const older = prev.filter((m) => {
    if (incomingIds.has(m.id)) return false;
    if (m.created_at < firstIncoming.created_at) return true;
    if (m.created_at === firstIncoming.created_at && m.id < firstIncoming.id) return true;
    return false;
  });
  return older.length > 0 ? [...older, ...incoming] : incoming;
}

function parseSrtFileInWorker(
  file: File,
  onProgress: (progress: ParseProgress) => void,
  companionFiles?: File[]
): Promise<{ payload: ParsedSessionPayload; gzippedFullLaps: GzippedFullLap[] }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../telemetry/srtWorker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (ev: MessageEvent<SrtWorkerMessage>) => {
      const msg = ev.data;
      if (msg.type === "progress") {
        onProgress(msg.progress);
      } else if (msg.type === "result") {
        worker.terminate();
        resolve({ payload: msg.payload, gzippedFullLaps: msg.gzippedFullLaps });
      } else if (msg.type === "error") {
        worker.terminate();
        reject(new Error(msg.message));
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || "Telemetry worker failed"));
    };

    worker.postMessage({ file, companionFiles });
  });
}

export const App: React.FC = () => {
  const [view, setView] = useState<NavView>("studio");
  const [mobilePane, setMobilePane] = useState<MobilePane>("telemetry");
  const [isMobileKeyboardOpen, setIsMobileKeyboardOpen] = useState(false);

  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [primaryLapNum, setPrimaryLapNum] = useState<number | null>(null);
  const [compareLapNum, setCompareLapNum] = useState<number | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [oldestCursor, setOldestCursor] = useState<ChatCursor | null>(null);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [memorySummaryCount, setMemorySummaryCount] = useState(0);
  const [pendingAction, setPendingAction] = useState<PendingCoachAction | null>(null);
  const [resolvingAction, setResolvingAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [sendingChat, setSendingChat] = useState(false);
  const [syncingChat, setSyncingChat] = useState(false);
  const [lastChatSyncAt, setLastChatSyncAt] = useState<Date | null>(null);
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [chatError, setChatError] = useState<ChatSendError | null>(null);
  const [draftPrompt, setDraftPrompt] = useState("");

  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [skills, setSkills] = useState<SkillMilestone[]>([]);
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);

  const [uploadBatch, setUploadBatch] = useState<UploadBatchState | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadSummaryNotice | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const knownFilesMapRef = useRef<Map<string, KnownTelemetryFile>>(new Map());
  const [knownFilesLoaded, setKnownFilesLoaded] = useState(false);
  const processingBatchRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const sessionLoadSeqRef = useRef(0);
  const sendingChatRef = useRef(false);
  const syncingChatRef = useRef(false);
  const resolvingActionRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const oldestCursorRef = useRef<ChatCursor | null>(null);
  const syncTokenRef = useRef<string>("");
  const serverClockOffsetRef = useRef(0);
  const lastChatSyncAttemptRef = useRef(0);
  const lastFolderScanAttemptRef = useRef(0);
  const folderPermRef = useRef<FolderPermissionState | null>(null);
  const folderWritePermRef = useRef<FolderPermissionState | null>(null);

  // Local folder auto-sync state (Chromium File System Access API)
  const folderSyncSupported = isFolderSyncSupported();
  const [folderHandle, setFolderHandle] = useState<DirectoryHandleLike | null>(null);
  const [folderPermission, setFolderPermission] = useState<FolderPermissionState | null>(null);
  const [folderWritePermission, setFolderWritePermission] = useState<FolderPermissionState | null>(null);
  const [autoOrganizeEnabled, setAutoOrganizeEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(AUTO_ORGANIZE_STORAGE_KEY);
      return saved === null ? true : saved !== "false";
    } catch {
      return true;
    }
  });
  const [scanningFolder, setScanningFolder] = useState(false);
  const [lastFolderScanAt, setLastFolderScanAt] = useState<Date | null>(null);
  const [udpRecording, setUdpRecording] = useState(false);
  const udpRecordingRef = useRef(false);
  const prevUdpSavedCountRef = useRef<number | null>(null);
  const pendingUdpSyncFilesRef = useRef<Set<string>>(new Set());
  const failedArchiveReparseKeysRef = useRef<Set<string>>(new Set());
  const knownFilesLoadedRef = useRef(false);

  useEffect(() => {
    knownFilesLoadedRef.current = knownFilesLoaded;
  }, [knownFilesLoaded]);

  useEffect(() => {
    activeSessionIdRef.current = activeSession?.id ?? null;
  }, [activeSession]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    oldestCursorRef.current = oldestCursor;
  }, [oldestCursor]);

  useEffect(() => {
    folderPermRef.current = folderPermission;
  }, [folderPermission]);

  useEffect(() => {
    folderWritePermRef.current = folderWritePermission;
  }, [folderWritePermission]);

  // Keep mobile root container locked to the visual viewport without rAF lag or mid-typing layout bounce
  useEffect(() => {
    const vv = window.visualViewport;
    const el = rootRef.current;
    if (!vv || !el) return;

    let trackerState: MobileViewportTrackerState = INITIAL_MOBILE_VIEWPORT_STATE;
    let lastHeight = "";
    let lastTop = "";
    let lastBottom = "";
    let lastTransform = "";
    let lastKeyboardOpen = false;
    let settleTimers: number[] = [];

    const clearSettleTimers = () => {
      for (const id of settleTimers) {
        window.clearTimeout(id);
      }
      settleTimers = [];
    };

    const applyStyles = (height: string, top: string, bottom: string, transform: string) => {
      if (height !== lastHeight) {
        el.style.height = height;
        lastHeight = height;
      }
      if (top !== lastTop) {
        el.style.top = top;
        lastTop = top;
      }
      if (bottom !== lastBottom) {
        el.style.bottom = bottom;
        lastBottom = bottom;
      }
      if (transform !== lastTransform) {
        el.style.transform = transform;
        lastTransform = transform;
      }
    };

    const syncViewport = () => {
      const result = computeMobileViewport(trackerState, {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        clientHeight: document.documentElement.clientHeight,
        visualHeight: vv.height,
        visualOffsetTop: vv.offsetTop,
        visualScale: vv.scale,
        isTextInputFocused: isEditableElement(document.activeElement as Element | null),
      });
      trackerState = result.nextState;

      if (result.isKeyboardOpen !== lastKeyboardOpen) {
        lastKeyboardOpen = result.isKeyboardOpen;
        setIsMobileKeyboardOpen(result.isKeyboardOpen);
      }

      if (!result.applyMobileLock) {
        applyStyles("", "", "", "");
        return;
      }

      const transform = result.offsetTopPx > 0 ? `translate3d(0, ${result.offsetTopPx}px, 0)` : "";
      applyStyles(`${result.heightPx}px`, "0px", "auto", transform);

      if (result.shouldResetWindowScroll && (window.scrollY !== 0 || window.scrollX !== 0)) {
        window.scrollTo(0, 0);
      }
    };

    const syncWithSettle = () => {
      clearSettleTimers();
      syncViewport();
      settleTimers = [
        window.setTimeout(syncViewport, 150),
        window.setTimeout(syncViewport, 350),
      ];
    };

    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    window.addEventListener("resize", syncViewport);
    window.addEventListener("orientationchange", syncWithSettle);
    window.addEventListener("focusin", syncWithSettle);
    window.addEventListener("focusout", syncWithSettle);

    return () => {
      clearSettleTimers();
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
      window.removeEventListener("resize", syncViewport);
      window.removeEventListener("orientationchange", syncWithSettle);
      window.removeEventListener("focusin", syncWithSettle);
      window.removeEventListener("focusout", syncWithSettle);
    };
  }, []);

  const handleDraftConsumed = useCallback(() => {
    setDraftPrompt("");
  }, []);

  const handleUploadClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleAskCoach = useCallback((prompt: string) => {
    setDraftPrompt(prompt);
    setMobilePane("chat");
  }, []);

  const loadSessionDetail = useCallback(async (id: string) => {
    const seq = ++sessionLoadSeqRef.current;
    setLoadingSession(true);
    try {
      const { session } = await api.getSession(id);
      if (seq !== sessionLoadSeqRef.current) return;
      setActiveSession(session);
      const best = session.laps.find((l) => l.is_best) ?? session.laps[0] ?? null;
      setPrimaryLapNum(best ? best.lap_number : null);
      const second = session.laps.find(
        (l) => l.is_valid && !l.is_partial && l.lap_number !== best?.lap_number
      );
      setCompareLapNum(second ? second.lap_number : null);
    } finally {
      if (seq === sessionLoadSeqRef.current) {
        setLoadingSession(false);
      }
    }
  }, []);

  const hydrateKnownFiles = useCallback((res: { filenames: string[]; files?: KnownTelemetryFile[] }) => {
    const map = new Map<string, KnownTelemetryFile>();
    if (Array.isArray(res.files) && res.files.length > 0) {
      for (const f of res.files) {
        map.set(f.filename.toLowerCase(), f);
      }
    } else {
      for (const fn of res.filenames) {
        map.set(fn.toLowerCase(), {
          id: "",
          filename: fn,
          trace_resolution: "adaptive_650",
          source_file_size: 0,
          total_lap_count: 0,
        });
      }
    }
    knownFilesMapRef.current = map;
    setKnownFilesLoaded(true);
  }, []);

  const refreshKnownFilenames = useCallback(async () => {
    const res = await api.listKnownFilenames();
    hydrateKnownFiles(res);
  }, [hydrateKnownFiles]);

  const updateServerClockOffset = useCallback((serverTime?: string, force = false) => {
    if (!serverTime) return;
    const parsed = Date.parse(serverTime);
    if (!Number.isFinite(parsed)) return;
    const next = parsed - Date.now();
    if (force || Math.abs(next - serverClockOffsetRef.current) > CLOCK_DRIFT_UPDATE_THRESHOLD_MS) {
      serverClockOffsetRef.current = next;
      setServerClockOffsetMs(next);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const [sessRes, filenamesRes, chatRes, profRes, kbRes] = await Promise.all([
      api.listSessions(),
      api.listKnownFilenames(),
      api.getChat({ limit: CHAT_PAGE_LIMIT }),
      api.getProfile(),
      api.listKnowledge(),
    ]);
    setSessions(sessRes.sessions);
    hydrateKnownFiles(filenamesRes);
    if (!chatRes.unchanged) {
      setMessages(chatRes.messages);
      setHasMoreMessages(Boolean(chatRes.has_more));
      setOldestCursor(chatRes.oldest_cursor);
      setMemorySummaryCount(chatRes.memory_summary_count);
      setPendingAction(chatRes.pending_action ?? null);
      syncTokenRef.current = chatRes.sync_token;
    }
    updateServerClockOffset(chatRes.server_time, true);
    setLastChatSyncAt(new Date());
    setProfile(profRes.profile);
    setSkills(profRes.skills);
    setDocs(kbRes.docs);

    if (sessRes.sessions.length > 0 && !activeSessionIdRef.current) {
      await loadSessionDetail(sessRes.sessions[0].id);
    }
  }, [hydrateKnownFiles, loadSessionDetail, updateServerClockOffset]);

  useEffect(() => {
    refreshAll().catch((err) => console.error("Initial load error:", err));
  }, [refreshAll]);

  // Restore saved watched folder handle from IndexedDB on load
  useEffect(() => {
    if (!folderSyncSupported) return;
    loadDirectoryHandle()
      .then(async (saved) => {
        if (!saved) return;
        const perm = await getFolderPermission(saved, "read");
        const wPerm = await getFolderPermission(saved, "readwrite");
        setFolderHandle(saved);
        setFolderPermission(perm);
        setFolderWritePermission(wPerm);
      })
      .catch(() => {});
  }, [folderSyncSupported]);

  const toggleAutoOrganize = useCallback(() => {
    setAutoOrganizeEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(AUTO_ORGANIZE_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const handleSrtFiles = useCallback(
    async (
      incoming: FileList | File[],
      source: UploadSource = "manual",
      syncBundles?: TelemetryBundle[],
      rootDirOverride?: DirectoryHandleLike | null
    ) => {
      if (processingBatchRef.current) return;

      let workBundles: Array<{
        primaryFile: File;
        companionFiles: File[];
        syncBundle?: TelemetryBundle;
        forceReparse?: boolean;
      }> = [];
      let batchInternalDupes = 0;

      if (syncBundles && syncBundles.length > 0) {
        workBundles = syncBundles.map((b) => ({
          primaryFile: b.primaryFile,
          companionFiles: b.companionFiles,
          syncBundle: b,
          forceReparse: b.forceReparse,
        }));
      } else {
        const rawList = Array.from(incoming);
        const companionMap = new Map<string, File[]>();
        for (const f of rawList) {
          if (COMPANION_EXT_RE.test(f.name)) {
            const stem = f.name.replace(/\.ldx$/i, "").toLowerCase();
            const arr = companionMap.get(stem) ?? [];
            arr.push(f);
            companionMap.set(stem, arr);
          }
        }
        const primaryFiles = rawList.filter((f) => VALID_TELEMETRY_EXT_RE.test(f.name));
        if (primaryFiles.length === 0) {
          if (source === "manual") {
            setUploadError("Please select one or more .csv, .tsv, or .ld (+ optional .ldx) telemetry files.");
          }
          return;
        }
        const seenInBatch = new Set<string>();
        for (const f of primaryFiles) {
          const key = f.name.toLowerCase();
          if (seenInBatch.has(key)) {
            batchInternalDupes++;
            continue;
          }
          seenInBatch.add(key);
          const stem = f.name.replace(/\.ld$/i, "").toLowerCase();
          const companions = /\.ld$/i.test(f.name) ? companionMap.get(stem) ?? [] : [];
          workBundles.push({ primaryFile: f, companionFiles: companions });
        }
      }

      const toProcess: typeof workBundles = [];
      const preSkippedBundles: typeof workBundles = [];
      let preSkipped = batchInternalDupes;
      for (const wb of workBundles) {
        const f = wb.primaryFile;
        const known = knownFilesMapRef.current.get(f.name.toLowerCase());
        const upgrade = needsKnownFileUpgrade(f.name, f.size, wb.companionFiles.length, known);
        if (wb.syncBundle || wb.forceReparse || upgrade.needed) {
          if (known?.needs_reparse) {
            wb.forceReparse = true;
          }
          toProcess.push(wb);
        } else {
          preSkipped++;
          preSkippedBundles.push(wb);
        }
      }

      if (source === "manual" && toProcess.length === 0 && preSkippedBundles.length > 0) {
        for (const wb of preSkippedBundles) {
          wb.forceReparse = true;
          toProcess.push(wb);
        }
        preSkipped = batchInternalDupes;
      }

      if (toProcess.length === 0) {
        if (source === "manual") {
          setUploadError(null);
          setUploadSummary({
            source,
            uploaded: 0,
            upgraded: 0,
            skipped: preSkipped,
            moved: 0,
            failed: [],
          });
        }
        return;
      }

      processingBatchRef.current = true;
      setUploadError(null);
      setUploadSummary(null);

      let uploadedCount = 0;
      let upgradedCount = 0;
      let skippedCount = preSkipped;
      let movedCount = 0;
      const failedFiles: Array<{ name: string; error: string }> = [];
      let lastNewOrHealedId: string | null = null;
      let needsActiveReload = false;

      const archiveRoot = rootDirOverride ?? folderHandle;
      const canArchive =
        source === "auto-sync" &&
        autoOrganizeEnabled &&
        Boolean(archiveRoot) &&
        (await getFolderPermission(archiveRoot!, "readwrite")) === "granted";

      try {
        for (let i = 0; i < toProcess.length; i++) {
          const wb = toProcess[i];
          const file = wb.primaryFile;
          setUploadBatch({
            source,
            currentFileName: file.name,
            currentIndex: i + 1,
            totalCount: toProcess.length,
            uploadedCount,
            upgradedCount,
            skippedCount,
            failedCount: failedFiles.length,
            progress: { bytesRead: 0, totalBytes: file.size, rowsProcessed: 0, stage: "reading" },
          });

          try {
            const { payload, gzippedFullLaps } = await parseSrtFileInWorker(
              file,
              (progress) => {
                setUploadBatch((prev) => (prev ? { ...prev, progress } : prev));
              },
              wb.companionFiles
            );
            payload.source_file_size = file.size;
            if (wb.forceReparse) {
              payload.force_reparse = true;
            }

            const res = await api.saveSession(payload);
            let finalResOk = false;
            const hasSessionRules = Boolean(
              payload.constant_groups?.["Session & Rules"]?.["Completion Status"]
            );

            if (res.skipped || res.status === "duplicate") {
              skippedCount++;
              finalResOk = true;
              knownFilesMapRef.current.set(file.name.toLowerCase(), {
                id: res.id,
                filename: file.name,
                sim: payload.sim,
                game_display_name: payload.game_display_name,
                trace_resolution: "60hz",
                source_file_size: file.size,
                total_lap_count: payload.total_lap_count,
                track_length_m: payload.track_length_m,
                companion_count: wb.companionFiles.length,
                has_capabilities: true,
                has_session_rules: hasSessionRules,
                needs_reparse: false,
              });
            } else {
              let committed60Hz = false;
              if (gzippedFullLaps.length > 0) {
                setUploadBatch((prev) =>
                  prev
                    ? {
                        ...prev,
                        progress: {
                          bytesRead: 0,
                          totalBytes: gzippedFullLaps.length,
                          rowsProcessed: gzippedFullLaps.length,
                          stage: "uploading-60hz",
                        },
                      }
                    : prev
                );
                const uploadRes = await api.uploadSession60HzTraces(
                  res.id,
                  gzippedFullLaps,
                  (doneLaps, totalLaps) => {
                    setUploadBatch((prev) =>
                      prev
                        ? {
                            ...prev,
                            progress: {
                              bytesRead: doneLaps,
                              totalBytes: totalLaps,
                              rowsProcessed: totalLaps,
                              stage: "uploading-60hz",
                            },
                          }
                        : prev
                    );
                  }
                );
                committed60Hz = uploadRes.committed;
              }
              finalResOk = gzippedFullLaps.length > 0 ? committed60Hz : true;

              knownFilesMapRef.current.set(file.name.toLowerCase(), {
                id: res.id,
                filename: file.name,
                sim: payload.sim,
                game_display_name: payload.game_display_name,
                trace_resolution: committed60Hz ? "60hz" : "adaptive_650",
                source_file_size: file.size,
                total_lap_count: payload.total_lap_count,
                track_length_m: payload.track_length_m,
                companion_count: wb.companionFiles.length,
                has_capabilities: true,
                has_session_rules: hasSessionRules,
                needs_reparse: false,
              });

              if (res.upgraded) {
                upgradedCount++;
                if (res.gained_laps || wb.forceReparse) {
                  lastNewOrHealedId = res.id;
                } else if (res.id === activeSessionIdRef.current) {
                  needsActiveReload = true;
                }
              } else {
                uploadedCount++;
                lastNewOrHealedId = res.id;
              }

              const [sessRes, profRes] = await Promise.all([api.listSessions(), api.getProfile()]);
              setSessions(sessRes.sessions);
              setProfile(profRes.profile);
            }

            const reparseKey = getReparseTrackingKey(file.name, file.size, file.lastModified);
            if (canArchive && finalResOk && wb.syncBundle && archiveRoot) {
              try {
                const gameFolder = getGameFolderName(payload.sim, payload.game_display_name);
                const moved = await moveBundleToProcessed(archiveRoot, wb.syncBundle, gameFolder);
                if (moved.movedFiles.length > 0) {
                  movedCount += 1;
                  failedArchiveReparseKeysRef.current.delete(reparseKey);
                } else if (wb.forceReparse) {
                  failedArchiveReparseKeysRef.current.add(reparseKey);
                }
              } catch (moveErr) {
                if (wb.forceReparse) {
                  failedArchiveReparseKeysRef.current.add(reparseKey);
                }
                console.warn("Could not archive file to Processed/:", moveErr);
              }
            } else if (finalResOk && wb.forceReparse && wb.syncBundle) {
              failedArchiveReparseKeysRef.current.add(reparseKey);
            }
          } catch (err) {
            failedFiles.push({
              name: file.name,
              error: err instanceof Error ? err.message : "Failed to parse or save file",
            });
          }
        }

        if (lastNewOrHealedId) {
          await loadSessionDetail(lastNewOrHealedId);
          if (source === "manual") setView("studio");
        } else if (needsActiveReload && activeSessionIdRef.current) {
          await loadSessionDetail(activeSessionIdRef.current);
        }

        setUploadSummary({
          source,
          uploaded: uploadedCount,
          upgraded: upgradedCount,
          skipped: skippedCount,
          moved: movedCount,
          failed: failedFiles,
        });
      } finally {
        setUploadBatch(null);
        processingBatchRef.current = false;
      }
    },
    [autoOrganizeEnabled, folderHandle, loadSessionDetail]
  );

  const scanWatchedFolder = useCallback(
    async (
      handleOverride?: DirectoryHandleLike,
      manual = false,
      options?: { bypassAgeFor?: string[]; bypassCooldown?: boolean }
    ) => {
      const target = handleOverride ?? folderHandle;
      if (!target || processingBatchRef.current || udpRecordingRef.current) return;
      if (
        !manual &&
        !options?.bypassCooldown &&
        Date.now() - lastFolderScanAttemptRef.current < FOCUS_SYNC_COOLDOWN_MS
      ) {
        return;
      }
      lastFolderScanAttemptRef.current = Date.now();

      if (manual) setScanningFolder(true);
      try {
        const perm = await getFolderPermission(target, "read");
        const wPerm = await getFolderPermission(target, "readwrite");
        if (perm !== folderPermRef.current) {
          folderPermRef.current = perm;
          setFolderPermission(perm);
        }
        if (wPerm !== folderWritePermRef.current) {
          folderWritePermRef.current = wPerm;
          setFolderWritePermission(wPerm);
        }
        if (perm !== "granted") return;

        if (manual) {
          await refreshKnownFilenames().catch(() => {});
        }

        const canAutoArchive = autoOrganizeEnabled && wPerm === "granted";
        const { toUpload, readyToArchive } = await scanFolderForSync(target, knownFilesMapRef.current, {
          bypassAgeFor: options?.bypassAgeFor,
          reparseTopLevelKnown: canAutoArchive,
          skipReparseKeys: manual ? undefined : failedArchiveReparseKeysRef.current,
        });

        const seenKeys = new Set<string>();
        for (const bundle of [...toUpload, ...readyToArchive]) {
          seenKeys.add(
            getReparseTrackingKey(
              bundle.primaryFile.name,
              bundle.primaryFile.size,
              bundle.primaryFile.lastModified
            )
          );
        }
        for (const key of failedArchiveReparseKeysRef.current) {
          if (!seenKeys.has(key)) {
            failedArchiveReparseKeysRef.current.delete(key);
          }
        }

        const hasWork = toUpload.length > 0 || readyToArchive.length > 0;
        if (manual || hasWork) {
          setLastFolderScanAt(new Date());
          if (!manual && hasWork) setScanningFolder(true);
        }

        if (toUpload.length > 0) {
          await handleSrtFiles([], "auto-sync", toUpload, target);
        }

        if (canAutoArchive && readyToArchive.length > 0) {
          let archivedCount = 0;
          for (const bundle of readyToArchive) {
            try {
              const sim = bundle.existingKnown?.sim || "other";
              const display = bundle.existingKnown?.game_display_name;
              const folderName = getGameFolderName(sim, display);
              const moved = await moveBundleToProcessed(target, bundle, folderName);
              if (moved.movedFiles.length > 0) {
                archivedCount++;
                failedArchiveReparseKeysRef.current.delete(
                  getReparseTrackingKey(
                    bundle.primaryFile.name,
                    bundle.primaryFile.size,
                    bundle.primaryFile.lastModified
                  )
                );
              }
            } catch (moveErr) {
              console.warn("Could not archive existing file:", moveErr);
            }
          }
          if (archivedCount > 0 && toUpload.length === 0) {
            setUploadSummary({
              source: "auto-sync",
              uploaded: 0,
              upgraded: 0,
              skipped: 0,
              moved: archivedCount,
              failed: [],
            });
          } else if (archivedCount > 0) {
            setUploadSummary((prev) => (prev ? { ...prev, moved: prev.moved + archivedCount } : prev));
          }
        }
      } catch (err) {
        console.error("Folder auto-sync scan failed:", err);
      } finally {
        setScanningFolder((prev) => (prev ? false : prev));
      }
    },
    [autoOrganizeEnabled, folderHandle, handleSrtFiles, refreshKnownFilenames]
  );

  const handleUdpStatusChange = useCallback(
    (next: UdpListenerStatus | null) => {
      const wasRecording = udpRecordingRef.current;
      const isRecording = Boolean(next?.recording);
      udpRecordingRef.current = isRecording;
      setUdpRecording((prev) => (prev === isRecording ? prev : isRecording));

      let savedIncreased = false;
      if (next) {
        const prevSaved = prevUdpSavedCountRef.current;
        if (prevSaved === null || next.savedCount < prevSaved) {
          prevUdpSavedCountRef.current = next.savedCount;
        } else if (next.savedCount > prevSaved) {
          prevUdpSavedCountRef.current = next.savedCount;
          if (next.lastSavedFile) {
            pendingUdpSyncFilesRef.current.add(next.lastSavedFile);
          }
          savedIncreased = true;
        }
      }

      if (
        !isRecording &&
        (savedIncreased || (wasRecording && pendingUdpSyncFilesRef.current.size > 0)) &&
        folderHandle &&
        folderPermRef.current === "granted" &&
        knownFilesLoadedRef.current
      ) {
        const bypassAgeFor = [...pendingUdpSyncFilesRef.current];
        pendingUdpSyncFilesRef.current.clear();
        void scanWatchedFolder(undefined, false, { bypassAgeFor, bypassCooldown: true });
      }
    },
    [folderHandle, scanWatchedFolder]
  );

  const handleConnectFolder = useCallback(async () => {
    setUploadError(null);
    try {
      const handle = await pickTelemetryFolder("readwrite");
      const wPerm = await getFolderPermission(handle, "readwrite");
      setFolderHandle(handle);
      setFolderPermission("granted");
      setFolderWritePermission(wPerm);
      await scanWatchedFolder(handle, true);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setUploadError(err instanceof Error ? err.message : "Could not access export folder");
    }
  }, [scanWatchedFolder]);

  const handleResumeFolderSync = useCallback(async () => {
    if (!folderHandle) return;
    const perm = await requestFolderPermission(folderHandle, "readwrite");
    const readPerm = perm === "granted" ? "granted" : await requestFolderPermission(folderHandle, "read");
    setFolderPermission(readPerm);
    setFolderWritePermission(perm);
    if (readPerm === "granted") {
      await scanWatchedFolder(folderHandle, true);
    }
  }, [folderHandle, scanWatchedFolder]);

  const handleEnableCleanup = useCallback(async () => {
    if (!folderHandle) return;
    const wPerm = await requestFolderPermission(folderHandle, "readwrite");
    setFolderWritePermission(wPerm);
    if (wPerm === "granted") {
      await scanWatchedFolder(folderHandle, true);
    }
  }, [folderHandle, scanWatchedFolder]);

  const handleDisconnectFolder = useCallback(async () => {
    await clearDirectoryHandle();
    setFolderHandle(null);
    setFolderPermission(null);
    setFolderWritePermission(null);
    setLastFolderScanAt(null);
  }, []);

  // Automatically check watched folder on interval + whenever the user tabs back into the app
  useEffect(() => {
    if (!folderHandle || folderPermission !== "granted" || !knownFilesLoaded) return;

    void scanWatchedFolder(undefined, false);

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void scanWatchedFolder(undefined, false);
      }
    }, AUTO_SYNC_INTERVAL_MS);

    const onFocus = () => void scanWatchedFolder(undefined, false);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void scanWatchedFolder(undefined, false);
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [folderHandle, folderPermission, knownFilesLoaded, scanWatchedFolder]);

  const syncChat = useCallback(
    async (manual = false) => {
      if (sendingChatRef.current || syncingChatRef.current || resolvingActionRef.current) return;
      if (!manual && Date.now() - lastChatSyncAttemptRef.current < FOCUS_SYNC_COOLDOWN_MS) {
        return;
      }
      lastChatSyncAttemptRef.current = Date.now();
      syncingChatRef.current = true;
      if (manual) setSyncingChat(true);

      try {
        const chatRes = await api.getChat({
          limit: CHAT_PAGE_LIMIT,
          sync_token: manual ? undefined : syncTokenRef.current || undefined,
        });
        if (sendingChatRef.current || resolvingActionRef.current) return;

        if (chatRes.unchanged) {
          syncTokenRef.current = chatRes.sync_token;
          updateServerClockOffset(chatRes.server_time, false);
          if (manual) setLastChatSyncAt(new Date());
          return;
        }

        syncTokenRef.current = chatRes.sync_token;
        updateServerClockOffset(chatRes.server_time, manual);

        const prevMsgs = messagesRef.current;
        const merged = mergeIncomingMessages(prevMsgs, chatRes.messages);
        setMessages(merged);
        if (prevMsgs.length === 0 || merged.length === chatRes.messages.length) {
          setHasMoreMessages(Boolean(chatRes.has_more));
          setOldestCursor(chatRes.oldest_cursor);
        }
        setMemorySummaryCount(chatRes.memory_summary_count);
        setPendingAction(chatRes.pending_action ?? null);
        setLastChatSyncAt(new Date());

        Promise.all([api.listSessions(), api.getProfile(), api.listKnowledge()])
          .then(([sessRes, profRes, kbRes]) => {
            setSessions(sessRes.sessions);
            setProfile(profRes.profile);
            setDocs(kbRes.docs);
          })
          .catch(() => {});
      } catch (err) {
        console.error("Chat sync failed:", err);
      } finally {
        syncingChatRef.current = false;
        if (manual) setSyncingChat(false);
      }
    },
    [updateServerClockOffset]
  );

  const handleManualChatSync = useCallback(() => {
    void syncChat(true);
  }, [syncChat]);

  const handleLoadEarlierMessages = useCallback(async () => {
    const cursor = oldestCursorRef.current;
    if (!cursor || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlderMessages(true);
    try {
      const res = await api.getChat({
        limit: CHAT_PAGE_LIMIT,
        before_created_at: cursor.created_at,
        before_id: cursor.id,
      });
      if (!res.unchanged) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = res.messages.filter((m) => !existingIds.has(m.id));
          return uniqueOlder.length > 0 ? [...uniqueOlder, ...prev] : prev;
        });
        setHasMoreMessages(Boolean(res.has_more));
        setOldestCursor(res.oldest_cursor);
      }
    } catch (err) {
      console.error("Failed to load earlier messages:", err);
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlderMessages(false);
    }
  }, []);

  // Periodically sync chat when visible + immediately on tab focus/visibility return (quiet when unchanged)
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void syncChat(false);
      }
    }, CHAT_SYNC_INTERVAL_MS);

    const onFocus = () => void syncChat(false);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void syncChat(false);
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [syncChat]);

  const handleSendChat = useCallback(
    async (
      text: string,
      attachContext: boolean,
      allowWebSearch = false,
      contextOverride?: { sessionId: string | null; lapNumbers: number[] }
    ) => {
      const sessionId = contextOverride
        ? contextOverride.sessionId
        : attachContext
          ? activeSession?.id ?? null
          : null;
      const lapNums: number[] = contextOverride ? [...contextOverride.lapNumbers] : [];
      if (!contextOverride && attachContext && activeSession) {
        if (primaryLapNum !== null) lapNums.push(primaryLapNum);
        if (compareLapNum !== null) lapNums.push(compareLapNum);
      }

      setChatError(null);
      setActionError(null);
      setPendingAction(null);

      const tempId = `temp-${Date.now()}`;
      const optimisticUser: ChatMessage = {
        id: tempId,
        role: "user",
        content: text,
        attached_session_id: sessionId,
        attached_lap_numbers: lapNums,
        grounding_sources: [],
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);
      sendingChatRef.current = true;
      setSendingChat(true);

      try {
        const res = await api.sendChat({
          message: text,
          session_id: sessionId,
          lap_numbers: lapNums,
          allow_web_search: allowWebSearch,
        });
        if (res.sync_token) {
          syncTokenRef.current = res.sync_token;
        }
        if (res.user_message) {
          setMessages((prev) => prev.map((m) => (m.id === tempId ? res.user_message! : m)));
        }
        if (res.pending_action) {
          setPendingAction(res.pending_action);
        } else if (res.message) {
          setMessages((prev) => {
            const exists = prev.some((m) => m.id === res.message!.id);
            return exists ? prev : [...prev, res.message!];
          });
          setPendingAction(null);
          setLastChatSyncAt(new Date());
          api.getProfile().then((p) => setProfile(p.profile)).catch(() => {});
        }
      } catch (err) {
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
        const message =
          err instanceof ApiError
            ? err.message
            : err instanceof Error && err.message
              ? err.message
              : "Could not reach coach right now. Please try again.";
        const code = err instanceof ApiError ? err.code : undefined;
        const retryable = err instanceof ApiError ? err.retryable : true;
        setChatError({
          message,
          code,
          retryable,
          failedText: text,
          attachContext,
          allowWebSearch,
          sessionId,
          lapNumbers: lapNums,
        });
      } finally {
        sendingChatRef.current = false;
        setSendingChat(false);
      }
    },
    [activeSession, primaryLapNum, compareLapNum]
  );

  const handleResolveCoachAction = useCallback(
    async (
      actionId: string,
      decision: "approve" | "decline",
      extra?: ResolveCoachActionExtra
    ) => {
      if (resolvingActionRef.current) return;
      resolvingActionRef.current = true;
      setResolvingAction(true);
      setActionError(null);
      try {
        const res = await api.resolveChatAction(actionId, {
          decision,
          ...extra,
        });
        if (res.sync_token) {
          syncTokenRef.current = res.sync_token;
        }
        if (res.knowledge_changed) {
          api.listKnowledge().then(({ docs: next }) => setDocs(next)).catch(() => {});
        }
        if (res.pending_action) {
          setPendingAction(res.pending_action);
        } else {
          setPendingAction(null);
          if (res.message) {
            setMessages((prev) => {
              const exists = prev.some((m) => m.id === res.message!.id);
              return exists ? prev : [...prev, res.message!];
            });
          }
          setLastChatSyncAt(new Date());
          api.getProfile().then((p) => setProfile(p.profile)).catch(() => {});
        }
      } catch (err) {
        setActionError(
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Could not complete that action. Please try again."
        );
      } finally {
        resolvingActionRef.current = false;
        setResolvingAction(false);
      }
    },
    []
  );

  const handleRetryChatError = useCallback(() => {
    if (!chatError || sendingChatRef.current) return;
    const err = chatError;
    setChatError(null);
    void handleSendChat(err.failedText, err.attachContext, Boolean(err.allowWebSearch), {
      sessionId: err.sessionId,
      lapNumbers: err.lapNumbers,
    });
  }, [chatError, handleSendChat]);

  const handleEditChatError = useCallback(() => {
    if (!chatError) return;
    setDraftPrompt(chatError.failedText);
    setChatError(null);
  }, [chatError]);

  const handleDismissChatError = useCallback(() => {
    setChatError(null);
  }, []);

  const handleRetryStalledMessage = useCallback(
    async (msg: ChatMessage) => {
      if (sendingChatRef.current) return;
      await api.deleteUnansweredMessage(msg.id).catch(() => {});
      setMessages((prev) => prev.filter((m) => m.id !== msg.id));
      await handleSendChat(msg.content, Boolean(msg.attached_session_id), false, {
        sessionId: msg.attached_session_id,
        lapNumbers: msg.attached_lap_numbers,
      });
    },
    [handleSendChat]
  );

  const handleDismissStalledMessage = useCallback(
    async (msgId: string) => {
      try {
        const res = await api.deleteUnansweredMessage(msgId);
        if (res.deleted) {
          setMessages((prev) => prev.filter((m) => m.id !== msgId));
          setPendingAction(null);
        } else {
          await syncChat(true);
        }
      } catch (err) {
        console.error("Failed to dismiss stalled message:", err);
      }
    },
    [syncChat]
  );

  const handleUpdateSession = useCallback(
    async (id: string, patch: SessionPatch) => {
      await api.updateSession(id, patch);
      const { sessions: next } = await api.listSessions();
      setSessions(next);
      if (activeSessionIdRef.current === id) {
        await loadSessionDetail(id);
      }
    },
    [loadSessionDetail]
  );

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await api.deleteSession(id);
      const [{ sessions: next }] = await Promise.all([
        api.listSessions(),
        refreshKnownFilenames(),
      ]);
      setSessions(next);
      if (next.length > 0) await loadSessionDetail(next[0].id);
      else setActiveSession(null);
    },
    [loadSessionDetail, refreshKnownFilenames]
  );

  const handleSetDriverName = useCallback(async (name: string) => {
    await api.updateProfile({ display_name: name });
    const { profile: updated } = await api.getProfile();
    setProfile(updated);
  }, []);

  const handleSaveProfile = useCallback(async (patch: Partial<DriverProfile>) => {
    await api.updateProfile(patch);
    const { profile: updated } = await api.getProfile();
    setProfile(updated);
  }, []);

  const handleUpdateSkill = useCallback(
    async (id: string, patch: { status?: SkillMilestone["status"]; coach_notes?: string }) => {
      await api.updateSkill(id, patch);
      const { skills: updated } = await api.getProfile();
      setSkills(updated);
    },
    []
  );

  const handleAddKnowledgeDoc = useCallback(
    async (doc: {
      title: string;
      category: string;
      source_filename?: string;
      content: string;
    }) => {
      await api.addKnowledge(doc);
      const { docs: next } = await api.listKnowledge();
      setDocs(next);
    },
    []
  );

  const handleUpdateKnowledgeDoc = useCallback(
    async (id: string, patch: { title: string; category: string; content: string }) => {
      await api.updateKnowledgeDoc(id, patch);
      const { docs: next } = await api.listKnowledge();
      setDocs(next);
    },
    []
  );

  const handleDeleteKnowledgeDoc = useCallback(async (id: string) => {
    await api.deleteKnowledge(id);
    const { docs: next } = await api.listKnowledge();
    setDocs(next);
  }, []);

  const pct =
    uploadBatch?.progress && uploadBatch.progress.totalBytes > 0
      ? Math.min(
          100,
          Math.round((uploadBatch.progress.bytesRead / uploadBatch.progress.totalBytes) * 100)
        )
      : 0;

  const isMobileChatKeyboardOpen =
    view === "studio" && mobilePane === "chat" && isMobileKeyboardOpen;

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 flex h-dvh w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          void handleSrtFiles(e.dataTransfer.files, "manual");
        }
      }}
    >
      {/* Top Navbar */}
      <header
        className={`${
          isMobileChatKeyboardOpen ? "hidden lg:flex" : "flex"
        } shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-zinc-800 bg-zinc-950/90 pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(0.625rem,env(safe-area-inset-right))] pb-2 pl-[max(0.625rem,env(safe-area-inset-left))] backdrop-blur sm:gap-2 sm:pt-[max(0.625rem,env(safe-area-inset-top))] sm:pr-[max(1rem,env(safe-area-inset-right))] sm:pb-2.5 sm:pl-[max(1rem,env(safe-area-inset-left))]`}
      >
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500 text-zinc-950">
            <Gauge className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-zinc-100">Pit Wall Coach</h1>
            <p className="hidden text-[10px] text-zinc-500 sm:block">
              Multi-Discipline Telemetry Studio &amp; Race Engineer
            </p>
          </div>
        </div>

        <nav className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/70 p-1 text-xs">
          {(
            [
              ["studio", "Studio + Coach", Activity],
              ["driver", "Profile & Skills", Award],
              ["knowledge", "Knowledge Library", BookOpen],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setView(id)}
              className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 font-medium transition sm:px-3 ${
                view === id ? "bg-zinc-800 text-emerald-400" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <UdpListenerButton onStatusChange={handleUdpStatusChange} />
          {folderSyncSupported && !folderHandle && (
            <button
              onClick={handleConnectFolder}
              title="Watch your telemetry folder across all games, auto-upload new sessions, and organize into Processed/<Game>/"
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 sm:px-3"
            >
              <FolderSync className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Auto-Sync Folder</span>
            </button>
          )}

          {folderSyncSupported && folderHandle && folderPermission !== "granted" && (
            <div className="inline-flex items-center overflow-hidden rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-300">
              <button
                onClick={handleResumeFolderSync}
                title={`Click to resume auto-syncing "${folderHandle.name}"`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium transition hover:bg-amber-500/20"
              >
                <FolderSync className="h-3.5 w-3.5" />
                <span>Resume Sync ({folderHandle.name})</span>
              </button>
              <button
                onClick={handleDisconnectFolder}
                title="Disconnect watched folder"
                className="border-l border-amber-500/30 px-2 py-1.5 hover:bg-amber-500/20"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {folderSyncSupported && folderHandle && folderPermission === "granted" && (
            <div
              title={
                udpRecording
                  ? "Sync paused while recording live telemetry"
                  : lastFolderScanAt
                    ? `Watching "${folderHandle.name}" · Last checked ${lastFolderScanAt.toLocaleTimeString()}`
                    : `Watching "${folderHandle.name}" for new telemetry files`
              }
              className="inline-flex items-center overflow-hidden rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-300"
            >
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 font-medium">
                <span className={`h-2 w-2 rounded-full ${udpRecording ? "bg-amber-400" : "bg-emerald-400"}`} />
                <span className="hidden max-w-[120px] truncate md:inline">
                  Sync: {folderHandle.name}
                </span>
              </span>
              {folderWritePermission !== "granted" ? (
                <button
                  onClick={handleEnableCleanup}
                  title="Grant write permission so processed files move cleanly into Processed/<Game>/"
                  className="border-l border-emerald-500/25 px-2 py-1.5 text-[11px] font-medium text-amber-300 transition hover:bg-amber-500/15"
                >
                  Enable Cleanup
                </button>
              ) : (
                <button
                  onClick={toggleAutoOrganize}
                  title="Toggle automatic archiving into Processed/<Game>/ subfolders"
                  className={`border-l border-emerald-500/25 px-2 py-1.5 text-[10px] font-medium transition hover:bg-emerald-500/20 ${
                    autoOrganizeEnabled ? "text-emerald-200" : "text-zinc-400"
                  }`}
                >
                  {autoOrganizeEnabled ? "Auto-Clean" : "Clean Off"}
                </button>
              )}
              <button
                disabled={scanningFolder || Boolean(uploadBatch) || udpRecording}
                onClick={() => void scanWatchedFolder(undefined, true)}
                title={udpRecording ? "Sync paused while recording live telemetry" : "Check folder for new files now"}
                className="border-l border-emerald-500/25 px-2 py-1.5 transition hover:bg-emerald-500/20 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningFolder ? "animate-spin" : ""}`} />
              </button>
              <button
                onClick={handleDisconnectFolder}
                title="Stop watching folder"
                className="border-l border-emerald-500/25 px-2 py-1.5 transition hover:bg-emerald-500/20"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".csv,.tsv,.txt,.ld,.ldx"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void handleSrtFiles(e.target.files, "manual");
              }
              e.target.value = "";
            }}
          />
          <button
            disabled={Boolean(uploadBatch)}
            onClick={handleUploadClick}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50 sm:px-3.5"
          >
            {uploadBatch ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Upload Telemetry</span>
            <span className="sm:hidden">Upload</span>
          </button>
        </div>
      </header>

      {/* Streaming Batch Parse Progress Bar */}
      {uploadBatch && (
        <div className="border-b border-emerald-500/30 bg-emerald-950/40 px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-300">
            <span className="truncate">
              {uploadBatch.source === "auto-sync" ? "Auto-syncing " : ""}
              {uploadBatch.totalCount > 1
                ? `File ${uploadBatch.currentIndex} of ${uploadBatch.totalCount} · `
                : ""}
              <span className="font-mono text-emerald-200">{uploadBatch.currentFileName}</span>
              {" — "}
              {uploadBatch.progress?.stage === "reading"
                ? `Reading locally (${uploadBatch.progress.rowsProcessed.toLocaleString()} rows/ch)`
                : uploadBatch.progress?.stage === "compressing"
                  ? "Compressing native-rate telemetry traces locally..."
                  : uploadBatch.progress?.stage === "uploading-60hz"
                    ? `Uploading native-rate laps/runs (${uploadBatch.progress.bytesRead}/${uploadBatch.progress.totalBytes})...`
                    : "Analyzing corners, channels & setup..."}
            </span>
            <span className="flex items-center gap-3 font-mono">
              {uploadBatch.skippedCount > 0 && (
                <span className="text-zinc-400">{uploadBatch.skippedCount} skipped</span>
              )}
              <span>{pct}%</span>
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
            <div
              className="h-full bg-emerald-400 transition-all duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Batch Upload / Auto-Sync Summary Banner */}
      {uploadSummary && !uploadBatch && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs ${
            uploadSummary.failed.length > 0
              ? "border-amber-500/30 bg-amber-950/30 text-amber-200"
              : "border-emerald-500/25 bg-emerald-950/30 text-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span>
              {uploadSummary.source === "auto-sync" ? "Folder auto-sync: " : ""}
              {uploadSummary.uploaded > 0
                ? `Uploaded ${uploadSummary.uploaded} new session${uploadSummary.uploaded === 1 ? "" : "s"}`
                : uploadSummary.upgraded > 0
                  ? `Updated ${uploadSummary.upgraded} session${uploadSummary.upgraded === 1 ? "" : "s"}`
                  : uploadSummary.moved > 0
                    ? `Organized ${uploadSummary.moved} file${uploadSummary.moved === 1 ? "" : "s"} into Processed/`
                    : "No new sessions uploaded"}
              {uploadSummary.uploaded > 0 && uploadSummary.upgraded > 0
                ? ` · Updated ${uploadSummary.upgraded}`
                : ""}
              {(uploadSummary.uploaded > 0 || uploadSummary.upgraded > 0) && uploadSummary.moved > 0
                ? ` · Moved ${uploadSummary.moved} to Processed/`
                : ""}
              {uploadSummary.skipped > 0
                ? ` · Skipped ${uploadSummary.skipped} up-to-date duplicate${uploadSummary.skipped === 1 ? "" : "s"}`
                : ""}
              {uploadSummary.failed.length > 0
                ? ` · ${uploadSummary.failed.length} failed (${uploadSummary.failed
                    .map((f) => `${f.name}: ${f.error}`)
                    .join("; ")})`
                : ""}
            </span>
          </div>
          <button
            onClick={() => setUploadSummary(null)}
            className="text-zinc-400 underline hover:text-zinc-200"
          >
            Dismiss
          </button>
        </div>
      )}

      {uploadError && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-950/40 px-4 py-2 text-xs text-rose-300">
          <span>Upload error: {uploadError}</span>
          <button onClick={() => setUploadError(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Content */}
      <main
        className={`min-h-0 flex-1 overflow-hidden pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] ${
          isMobileChatKeyboardOpen ? "pt-[env(safe-area-inset-top)] lg:pt-0" : ""
        }`}
      >
        {view === "studio" && (
          <div className="flex h-full flex-col lg:grid lg:grid-cols-[minmax(0,54fr)_minmax(0,46fr)] lg:gap-4 lg:p-4">
            {/* Mobile Pane Switcher */}
            <div
              className={`${
                isMobileChatKeyboardOpen ? "hidden" : "flex"
              } shrink-0 border-b border-zinc-800 bg-zinc-900/60 p-1.5 text-xs lg:hidden`}
            >
              <button
                onClick={() => setMobilePane("telemetry")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium ${
                  mobilePane === "telemetry" ? "bg-zinc-800 text-emerald-400" : "text-zinc-400"
                }`}
              >
                <Activity className="h-3.5 w-3.5" /> Telemetry Studio
              </button>
              <button
                onClick={() => setMobilePane("chat")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium ${
                  mobilePane === "chat" ? "bg-zinc-800 text-emerald-400" : "text-zinc-400"
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" /> Coach Chat
              </button>
            </div>

            <div
              className={`min-h-0 min-w-0 flex-1 overflow-hidden p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:block lg:h-full lg:p-0 ${
                mobilePane === "telemetry" ? "block" : "hidden"
              }`}
            >
              <TelemetryStudio
                sessions={sessions}
                activeSession={activeSession}
                loadingSession={loadingSession}
                primaryLapNum={primaryLapNum}
                compareLapNum={compareLapNum}
                onSelectSession={loadSessionDetail}
                onUpdateSession={handleUpdateSession}
                onDeleteSession={handleDeleteSession}
                onSelectPrimaryLap={setPrimaryLapNum}
                onSelectCompareLap={setCompareLapNum}
                onUploadClick={handleUploadClick}
                onConnectFolder={folderSyncSupported ? handleConnectFolder : undefined}
                onAskCoach={handleAskCoach}
              />
            </div>

            <div
              className={`min-h-0 min-w-0 flex-1 overflow-hidden p-0 lg:block lg:h-full lg:p-0 ${
                mobilePane === "chat" ? "block" : "hidden"
              }`}
            >
              <CoachChat
                messages={messages}
                hasMoreMessages={hasMoreMessages}
                loadingOlderMessages={loadingOlderMessages}
                onLoadEarlier={handleLoadEarlierMessages}
                memorySummaryCount={memorySummaryCount}
                sending={sendingChat}
                syncing={syncingChat}
                lastSyncedAt={lastChatSyncAt}
                onSync={handleManualChatSync}
                serverClockOffsetMs={serverClockOffsetMs}
                pendingAction={pendingAction}
                resolvingAction={resolvingAction}
                actionError={actionError}
                onResolveAction={handleResolveCoachAction}
                chatError={chatError}
                onRetryError={handleRetryChatError}
                onEditError={handleEditChatError}
                onDismissError={handleDismissChatError}
                onRetryStalled={handleRetryStalledMessage}
                onDismissStalled={handleDismissStalledMessage}
                driverName={profile?.display_name ?? "Driver"}
                onSetDriverName={handleSetDriverName}
                activeSession={activeSession}
                primaryLapNum={primaryLapNum}
                compareLapNum={compareLapNum}
                draftPrompt={draftPrompt}
                onDraftConsumed={handleDraftConsumed}
                onSend={handleSendChat}
                isVisible={mobilePane === "chat"}
                isMobileKeyboardOpen={isMobileChatKeyboardOpen}
              />
            </div>
          </div>
        )}

        {view === "driver" && (
          <div className="h-full overflow-y-auto pb-[env(safe-area-inset-bottom)]">
            <DriverHub
              profile={profile}
              skills={skills}
              onSaveProfile={handleSaveProfile}
              onUpdateSkill={handleUpdateSkill}
            />
          </div>
        )}

        {view === "knowledge" && (
          <div className="h-full overflow-y-auto pb-[env(safe-area-inset-bottom)]">
            <KnowledgeLibrary
              docs={docs}
              onAddDoc={handleAddKnowledgeDoc}
              onUpdateDoc={handleUpdateKnowledgeDoc}
              onDeleteDoc={handleDeleteKnowledgeDoc}
            />
          </div>
        )}
      </main>
    </div>
  );
};
