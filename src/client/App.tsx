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
import type {
  ChatMessage,
  DriverProfile,
  KnowledgeDoc,
  KnownTelemetryFile,
  ParsedSessionPayload,
  SessionDetail,
  SessionListItem,
  SkillMilestone,
} from "../shared/types";
import type { ParseProgress } from "../telemetry/adapter";
import type { GzippedFullLap, SrtWorkerMessage } from "../telemetry/srtWorker";
import { api, ApiError } from "./api";
import {
  clearDirectoryHandle,
  getFolderPermission,
  isFolderSyncSupported,
  loadDirectoryHandle,
  pickTelemetryFolder,
  requestFolderPermission,
  scanFolderForNewTelemetry,
  type DirectoryHandleLike,
  type FolderPermissionState,
} from "./folderSync";
import { TelemetryStudio } from "./components/TelemetryStudio";
import { CoachChat, type ChatSendError } from "./components/CoachChat";
import { DriverHub } from "./components/DriverHub";
import { KnowledgeLibrary } from "./components/KnowledgeLibrary";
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
  failed: Array<{ name: string; error: string }>;
}

const VALID_TELEMETRY_EXT_RE = /\.(csv|tsv|txt)$/i;
const AUTO_SYNC_INTERVAL_MS = 30_000;
const CHAT_SYNC_INTERVAL_MS = 15_000;

function parseSrtFileInWorker(
  file: File,
  onProgress: (progress: ParseProgress) => void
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

    worker.postMessage({ file });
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
  const [memorySummaryCount, setMemorySummaryCount] = useState(0);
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

  // Known uploaded files metadata (lowercase filename -> KnownTelemetryFile) for instant skip / backfill / partial-heal checks
  const knownFilesMapRef = useRef<Map<string, KnownTelemetryFile>>(new Map());
  const [knownFilesLoaded, setKnownFilesLoaded] = useState(false);
  const processingBatchRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const sendingChatRef = useRef(false);
  const syncingChatRef = useRef(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const memorySummaryCountRef = useRef(0);

  // Local folder auto-sync state (Chromium File System Access API)
  const folderSyncSupported = isFolderSyncSupported();
  const [folderHandle, setFolderHandle] = useState<DirectoryHandleLike | null>(null);
  const [folderPermission, setFolderPermission] = useState<FolderPermissionState | null>(null);
  const [scanningFolder, setScanningFolder] = useState(false);
  const [lastFolderScanAt, setLastFolderScanAt] = useState<Date | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSession?.id ?? null;
  }, [activeSession]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    memorySummaryCountRef.current = memorySummaryCount;
  }, [memorySummaryCount]);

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

  const loadSessionDetail = useCallback(async (id: string) => {
    setLoadingSession(true);
    try {
      const { session } = await api.getSession(id);
      setActiveSession(session);
      const best = session.laps.find((l) => l.is_best) ?? session.laps[0] ?? null;
      setPrimaryLapNum(best ? best.lap_number : null);
      const second = session.laps.find(
        (l) => l.is_valid && !l.is_partial && l.lap_number !== best?.lap_number
      );
      setCompareLapNum(second ? second.lap_number : null);
    } finally {
      setLoadingSession(false);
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

  const updateServerClockOffset = useCallback((serverTime?: string) => {
    if (!serverTime) return;
    const parsed = Date.parse(serverTime);
    if (Number.isFinite(parsed)) {
      setServerClockOffsetMs(parsed - Date.now());
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const [sessRes, filenamesRes, chatRes, profRes, kbRes] = await Promise.all([
      api.listSessions(),
      api.listKnownFilenames(),
      api.getChat(),
      api.getProfile(),
      api.listKnowledge(),
    ]);
    setSessions(sessRes.sessions);
    hydrateKnownFiles(filenamesRes);
    setMessages(chatRes.messages);
    setMemorySummaryCount(chatRes.memory_summary_count);
    updateServerClockOffset(chatRes.server_time);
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
        const perm = await getFolderPermission(saved);
        setFolderHandle(saved);
        setFolderPermission(perm);
      })
      .catch(() => {});
  }, [folderSyncSupported]);

  const handleSrtFiles = useCallback(
    async (incoming: FileList | File[], source: UploadSource = "manual") => {
      if (processingBatchRef.current) return;

      const allFiles = Array.from(incoming).filter((f) => VALID_TELEMETRY_EXT_RE.test(f.name));
      if (allFiles.length === 0) {
        if (source === "manual") {
          setUploadError("Please select one or more .csv telemetry files.");
        }
        return;
      }

      // Deduplicate within the incoming selection itself
      const seenInBatch = new Set<string>();
      const uniqueFiles: File[] = [];
      let batchInternalDupes = 0;
      for (const f of allFiles) {
        const key = f.name.toLowerCase();
        if (seenInBatch.has(key)) {
          batchInternalDupes++;
          continue;
        }
        seenInBatch.add(key);
        uniqueFiles.push(f);
      }

      // Fast client-side check: skip only already-upgraded 60 Hz sessions whose file size hasn't grown
      const toProcess: File[] = [];
      let preSkipped = batchInternalDupes;
      for (const f of uniqueFiles) {
        const known = knownFilesMapRef.current.get(f.name.toLowerCase());
        const fileGrew = Boolean(known && known.source_file_size > 0 && f.size > known.source_file_size);
        const needs60Hz = !known || known.trace_resolution !== "60hz";
        if (!known || fileGrew || needs60Hz) {
          toProcess.push(f);
        } else {
          preSkipped++;
        }
      }

      if (toProcess.length === 0) {
        if (source === "manual") {
          setUploadError(null);
          setUploadSummary({
            source,
            uploaded: 0,
            upgraded: 0,
            skipped: preSkipped,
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
      const failedFiles: Array<{ name: string; error: string }> = [];
      let lastNewOrHealedId: string | null = null;
      let needsActiveReload = false;

      try {
        for (let i = 0; i < toProcess.length; i++) {
          const file = toProcess[i];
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
            const { payload, gzippedFullLaps } = await parseSrtFileInWorker(file, (progress) => {
              setUploadBatch((prev) => (prev ? { ...prev, progress } : prev));
            });
            payload.source_file_size = file.size;

            const res = await api.saveSession(payload);

            if (res.skipped || res.status === "duplicate") {
              skippedCount++;
              knownFilesMapRef.current.set(file.name.toLowerCase(), {
                id: res.id,
                filename: file.name,
                trace_resolution: "60hz",
                source_file_size: file.size,
                total_lap_count: payload.total_lap_count,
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

              knownFilesMapRef.current.set(file.name.toLowerCase(), {
                id: res.id,
                filename: file.name,
                trace_resolution: committed60Hz ? "60hz" : "adaptive_650",
                source_file_size: file.size,
                total_lap_count: payload.total_lap_count,
              });

              if (res.upgraded) {
                upgradedCount++;
                if (res.gained_laps) {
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
          } catch (err) {
            failedFiles.push({
              name: file.name,
              error: err instanceof Error ? err.message : "Failed to parse or save file",
            });
          }
        }

        // Auto-switch Studio to newly uploaded or partial-healed sessions for BOTH manual and auto-sync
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
          failed: failedFiles,
        });
      } finally {
        setUploadBatch(null);
        processingBatchRef.current = false;
      }
    },
    [loadSessionDetail]
  );

  const scanWatchedFolder = useCallback(
    async (handleOverride?: DirectoryHandleLike) => {
      const target = handleOverride ?? folderHandle;
      if (!target || processingBatchRef.current) return;

      setScanningFolder(true);
      try {
        const perm = await getFolderPermission(target);
        setFolderPermission(perm);
        if (perm !== "granted") return;

        const newFiles = await scanFolderForNewTelemetry(target, knownFilesMapRef.current);
        setLastFolderScanAt(new Date());
        if (newFiles.length > 0) {
          await handleSrtFiles(newFiles, "auto-sync");
        }
      } catch (err) {
        console.error("Folder auto-sync scan failed:", err);
      } finally {
        setScanningFolder(false);
      }
    },
    [folderHandle, handleSrtFiles]
  );

  const handleConnectFolder = useCallback(async () => {
    setUploadError(null);
    try {
      const handle = await pickTelemetryFolder();
      setFolderHandle(handle);
      setFolderPermission("granted");
      await scanWatchedFolder(handle);
    } catch (err) {
      // User cancelled the directory picker — ignore AbortError
      if (err instanceof DOMException && err.name === "AbortError") return;
      setUploadError(err instanceof Error ? err.message : "Could not access export folder");
    }
  }, [scanWatchedFolder]);

  const handleResumeFolderSync = useCallback(async () => {
    if (!folderHandle) return;
    const perm = await requestFolderPermission(folderHandle);
    setFolderPermission(perm);
    if (perm === "granted") {
      await scanWatchedFolder(folderHandle);
    }
  }, [folderHandle, scanWatchedFolder]);

  const handleDisconnectFolder = useCallback(async () => {
    await clearDirectoryHandle();
    setFolderHandle(null);
    setFolderPermission(null);
    setLastFolderScanAt(null);
  }, []);

  // Automatically check watched folder on interval + whenever the user tabs back into the app
  useEffect(() => {
    if (!folderHandle || folderPermission !== "granted" || !knownFilesLoaded) return;

    scanWatchedFolder();

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        scanWatchedFolder();
      }
    }, AUTO_SYNC_INTERVAL_MS);

    const onFocus = () => scanWatchedFolder();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") scanWatchedFolder();
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [folderHandle, folderPermission, knownFilesLoaded, scanWatchedFolder]);

  const syncChat = useCallback(async () => {
    if (sendingChatRef.current || syncingChatRef.current) return;
    syncingChatRef.current = true;
    setSyncingChat(true);
    try {
      const chatRes = await api.getChat();
      if (sendingChatRef.current) return;

      updateServerClockOffset(chatRes.server_time);
      const prevMsgs = messagesRef.current;
      const nextMsgs = chatRes.messages;
      const prevLastId = prevMsgs[prevMsgs.length - 1]?.id ?? null;
      const nextLastId = nextMsgs[nextMsgs.length - 1]?.id ?? null;
      const hasChanges =
        prevMsgs.length !== nextMsgs.length ||
        prevLastId !== nextLastId ||
        memorySummaryCountRef.current !== chatRes.memory_summary_count;

      if (hasChanges) {
        setMessages(nextMsgs);
        setMemorySummaryCount(chatRes.memory_summary_count);
        Promise.all([api.listSessions(), api.getProfile()])
          .then(([sessRes, profRes]) => {
            setSessions(sessRes.sessions);
            setProfile(profRes.profile);
          })
          .catch(() => {});
      }
      setLastChatSyncAt(new Date());
    } catch (err) {
      console.error("Chat sync failed:", err);
    } finally {
      syncingChatRef.current = false;
      setSyncingChat(false);
    }
  }, [updateServerClockOffset]);

  // Periodically sync chat when visible + immediately on tab focus/visibility return
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        syncChat();
      }
    }, CHAT_SYNC_INTERVAL_MS);

    const onFocus = () => syncChat();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") syncChat();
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
        const { user_message, message } = await api.sendChat({
          message: text,
          session_id: sessionId,
          lap_numbers: lapNums,
        });
        setMessages((prev) => {
          const replaced = user_message
            ? prev.map((m) => (m.id === tempId ? user_message : m))
            : prev;
          return [...replaced, message];
        });
        setLastChatSyncAt(new Date());
        // Refresh profile in case the coach auto-saved the driver's name
        api.getProfile().then((res) => setProfile(res.profile)).catch(() => {});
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

  const handleRetryChatError = useCallback(() => {
    if (!chatError || sendingChatRef.current) return;
    const err = chatError;
    setChatError(null);
    void handleSendChat(err.failedText, err.attachContext, {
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
      await handleSendChat(msg.content, Boolean(msg.attached_session_id), {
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
        } else {
          await syncChat();
        }
      } catch (err) {
        console.error("Failed to dismiss stalled message:", err);
      }
    },
    [syncChat]
  );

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
          handleSrtFiles(e.dataTransfer.files, "manual");
        }
      }}
    >
      {/* Top Navbar */}
      <header
        className={`${
          isMobileChatKeyboardOpen ? "hidden lg:flex" : "flex"
        } shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-zinc-800 bg-zinc-950/90 px-2.5 py-2 backdrop-blur sm:gap-2 sm:px-4 sm:py-2.5`}
      >
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500 text-zinc-950">
            <Gauge className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-zinc-100">F1 Coach</h1>
            <p className="hidden text-[10px] text-zinc-500 sm:block">
              Telemetry Studio & Personal Race Engineer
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
          {/* Local Export Folder Auto-Sync Control */}
          {folderSyncSupported && !folderHandle && (
            <button
              onClick={handleConnectFolder}
              title="Watch your local SRT export folder and auto-upload new telemetry files"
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
                lastFolderScanAt
                  ? `Watching "${folderHandle.name}" · Last checked ${lastFolderScanAt.toLocaleTimeString()}`
                  : `Watching "${folderHandle.name}" for new SRT exports`
              }
              className="inline-flex items-center overflow-hidden rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-300"
            >
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 font-medium">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span className="hidden max-w-[120px] truncate md:inline">
                  Sync: {folderHandle.name}
                </span>
              </span>
              <button
                disabled={scanningFolder || Boolean(uploadBatch)}
                onClick={() => scanWatchedFolder()}
                title="Check folder for new files now"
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
            accept=".csv,.tsv,.txt"
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                handleSrtFiles(e.target.files, "manual");
              }
              e.target.value = "";
            }}
          />
          <button
            disabled={Boolean(uploadBatch)}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-2.5 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50 sm:px-3.5"
          >
            {uploadBatch ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Upload SRT</span>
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
                ? `Streaming locally (${uploadBatch.progress.rowsProcessed.toLocaleString()} rows)`
                : uploadBatch.progress?.stage === "compressing"
                  ? "Compressing full 60 Hz lap traces locally..."
                  : uploadBatch.progress?.stage === "uploading-60hz"
                    ? `Uploading 60 Hz laps (${uploadBatch.progress.bytesRead}/${uploadBatch.progress.totalBytes})...`
                    : "Analyzing corners, pedal overlap & setup..."}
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
                  ? `Upgraded ${uploadSummary.upgraded} session${uploadSummary.upgraded === 1 ? "" : "s"} to 60 Hz`
                  : "No new sessions uploaded"}
              {uploadSummary.uploaded > 0 && uploadSummary.upgraded > 0
                ? ` · Upgraded ${uploadSummary.upgraded} to 60 Hz`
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
      <main className="min-h-0 flex-1 overflow-hidden">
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
              className={`min-h-0 min-w-0 flex-1 overflow-hidden p-3 lg:block lg:h-full lg:p-0 ${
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
                onUpdateSession={async (id, patch) => {
                  await api.updateSession(id, patch);
                  const { sessions: next } = await api.listSessions();
                  setSessions(next);
                  if (activeSession?.id === id) {
                    await loadSessionDetail(id);
                  }
                }}
                onDeleteSession={async (id) => {
                  await api.deleteSession(id);
                  const [{ sessions: next }] = await Promise.all([
                    api.listSessions(),
                    refreshKnownFilenames(),
                  ]);
                  setSessions(next);
                  if (next.length > 0) await loadSessionDetail(next[0].id);
                  else setActiveSession(null);
                }}
                onSelectPrimaryLap={setPrimaryLapNum}
                onSelectCompareLap={setCompareLapNum}
                onUploadClick={() => fileInputRef.current?.click()}
                onConnectFolder={folderSyncSupported ? handleConnectFolder : undefined}
                onAskCoach={(prompt) => {
                  setDraftPrompt(prompt);
                  setMobilePane("chat");
                }}
              />
            </div>

            <div
              className={`min-h-0 min-w-0 flex-1 overflow-hidden p-0 lg:block lg:h-full lg:p-0 ${
                mobilePane === "chat" ? "block" : "hidden"
              }`}
            >
              <CoachChat
                messages={messages}
                memorySummaryCount={memorySummaryCount}
                sending={sendingChat}
                syncing={syncingChat}
                lastSyncedAt={lastChatSyncAt}
                onSync={syncChat}
                serverClockOffsetMs={serverClockOffsetMs}
                chatError={chatError}
                onRetryError={handleRetryChatError}
                onEditError={handleEditChatError}
                onDismissError={handleDismissChatError}
                onRetryStalled={handleRetryStalledMessage}
                onDismissStalled={handleDismissStalledMessage}
                driverName={profile?.display_name ?? "Driver"}
                onSetDriverName={async (name) => {
                  await api.updateProfile({ display_name: name });
                  const { profile: updated } = await api.getProfile();
                  setProfile(updated);
                }}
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
          <div className="h-full overflow-y-auto">
            <DriverHub
              profile={profile}
              skills={skills}
              onSaveProfile={async (patch) => {
                await api.updateProfile(patch);
                const { profile: updated } = await api.getProfile();
                setProfile(updated);
              }}
              onUpdateSkill={async (id, patch) => {
                await api.updateSkill(id, patch);
                const { skills: updated } = await api.getProfile();
                setSkills(updated);
              }}
            />
          </div>
        )}

        {view === "knowledge" && (
          <div className="h-full overflow-y-auto">
            <KnowledgeLibrary
              docs={docs}
              onAddDoc={async (doc) => {
                await api.addKnowledge(doc);
                const { docs: next } = await api.listKnowledge();
                setDocs(next);
              }}
              onDeleteDoc={async (id) => {
                await api.deleteKnowledge(id);
                const { docs: next } = await api.listKnowledge();
                setDocs(next);
              }}
            />
          </div>
        )}
      </main>
    </div>
  );
};
