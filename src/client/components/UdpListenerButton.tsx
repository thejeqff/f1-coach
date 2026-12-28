import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Layers,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Square,
  Zap,
} from "lucide-react";
import {
  DEFAULT_UDP_CONTROL_URL,
  fetchUdpListenerStatus,
  startAccBridge,
  startOverlay,
  startUdpListener,
  stopAccBridge,
  stopOverlay,
  stopUdpListener,
  type UdpListenerStatus,
} from "../udpListener";

const POLL_ACTIVE_MS = 3000;
const POLL_STANDBY_MS = 6000;
const POLL_OFFLINE_MS = 12000;
const HELPER_START_CMD = "node tools/f1-udp-recorder.mjs --out <folder> --standby";

type ToolActionKey = "udp" | "accBridge" | "overlay";

interface UdpListenerButtonProps {
  onStatusChange?: (status: UdpListenerStatus | null) => void;
}

export function UdpListenerButton({ onStatusChange }: UdpListenerButtonProps = {}) {
  const [status, setStatus] = useState<UdpListenerStatus | null>(null);
  const [busy, setBusy] = useState<ToolActionKey | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const onStatusChangeRef = useRef(onStatusChange);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const applyStatus = useCallback((next: UdpListenerStatus | null) => {
    setStatus(next);
    onStatusChangeRef.current?.(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchUdpListenerStatus(DEFAULT_UDP_CONTROL_URL);
      applyStatus(next);
    } catch {
      applyStatus(null);
    }
  }, [applyStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const intervalMs = !status
      ? POLL_OFFLINE_MS
      : status.listening || status.processes?.accBridge.running || status.processes?.overlay.running
        ? POLL_ACTIVE_MS
        : POLL_STANDBY_MS;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh();
    }, intervalMs);
    return () => clearInterval(id);
  }, [status, refresh]);

  useEffect(() => {
    const onFocus = () => void refresh();
    const onVisibilityChange = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const handleToggleUdp = async () => {
    setBusy("udp");
    setActionError(null);
    try {
      if (!status) {
        const next = await fetchUdpListenerStatus(DEFAULT_UDP_CONTROL_URL);
        applyStatus(next);
      } else if (status.listening) {
        const next = await stopUdpListener(DEFAULT_UDP_CONTROL_URL);
        applyStatus(next);
      } else {
        const next = await startUdpListener(DEFAULT_UDP_CONTROL_URL);
        applyStatus(next);
      }
    } catch (err) {
      if (status) {
        setActionError(err instanceof Error ? err.message : "Failed to toggle UDP listener");
      } else {
        applyStatus(null);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleToggleAccBridge = async () => {
    if (!status) return;
    setBusy("accBridge");
    setActionError(null);
    try {
      const next = status.processes?.accBridge.running
        ? await stopAccBridge(DEFAULT_UDP_CONTROL_URL)
        : await startAccBridge(DEFAULT_UDP_CONTROL_URL);
      applyStatus(next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to toggle ACC bridge");
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const handleToggleOverlay = async () => {
    if (!status) return;
    setBusy("overlay");
    setActionError(null);
    try {
      const next = status.processes?.overlay.running
        ? await stopOverlay(DEFAULT_UDP_CONTROL_URL)
        : await startOverlay(DEFAULT_UDP_CONTROL_URL);
      applyStatus(next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to toggle overlay");
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(HELPER_START_CMD);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const isManuallyPaused = Boolean(status?.manualPaused);
  const accRunning = Boolean(status?.processes?.accBridge.running);
  const overlayRunning = Boolean(status?.processes?.overlay.running);
  const hasProcessesApi = Boolean(status?.processes);

  const label = !status
    ? "UDP Offline"
    : !status.listening
      ? "Start UDP"
      : status.recording
        ? `${isManuallyPaused ? "Rec Paused · " : status.paused ? "Paused · " : ""}${status.track || "Recording"} · ${status.rows.toLocaleString()}`
        : isManuallyPaused
          ? `Rec Paused :${status.udpPort}`
          : `UDP :${status.udpPort}`;

  const tooltip = !status
    ? `Local UDP helper not detected on 127.0.0.1:20778. Run: ${HELPER_START_CMD} (click to retry)`
    : !status.listening
      ? `Helper ready (saves to ${status.outDir}). Click to start listening on UDP port ${status.udpPort}.`
      : status.recording
        ? isManuallyPaused
          ? `CSV recording manually paused (${status.rows.toLocaleString()} rows buffered in ${status.file || "session"}). Live overlay telemetry is still updating. Click to stop & save now.`
          : status.paused
            ? `Game paused / in garage — holding ${status.file || "session"} open (${status.rows.toLocaleString()} rows). Recording resumes in the same file when you rejoin the session. Click to stop & save now.`
            : `Recording ${status.game || "session"} · ${status.file || "session"} (${status.rows.toLocaleString()} rows) to ${status.outDir}. Click to stop & save.`
        : isManuallyPaused
          ? `Listening on UDP port ${status.udpPort} for live overlay telemetry (CSV recording is paused). Click to stop.`
          : `Listening on UDP port ${status.udpPort} for F1 24/25/26, ACC bridge, & EA Sports WRC packets. Click to stop.`;

  const primaryButtonClass = !status
    ? "border-zinc-800 bg-zinc-900/70 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
    : !status.listening
      ? "border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-emerald-500/50 hover:text-emerald-300"
      : isManuallyPaused || (status.recording && status.paused)
        ? "border-sky-500/50 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
        : status.recording
          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
          : "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20";

  const extraActiveCount = (accRunning ? 1 : 0) + (overlayRunning ? 1 : 0);

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => void handleToggleUdp()}
        disabled={busy !== null}
        title={tooltip}
        className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-60 sm:px-3 ${primaryButtonClass}`}
      >
        {busy === "udp" ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : status?.listening ? (
          <span
            className={`h-2 w-2 rounded-full ${
              isManuallyPaused || (status.recording && status.paused)
                ? "bg-sky-400"
                : status.recording
                  ? "animate-pulse bg-emerald-400"
                  : "bg-amber-400"
            }`}
          />
        ) : (
          <Radio className="h-3.5 w-3.5" />
        )}
        <span className="hidden max-w-[150px] truncate md:inline">{label}</span>
        {status?.listening && <Square className="h-3 w-3 opacity-80" />}
      </button>

      {/* Desktop-only Local Rig Launcher Menu (hidden on mobile PWA) */}
      <button
        type="button"
        onClick={() => {
          setMenuOpen((prev) => !prev);
          setActionError(null);
          void refresh();
        }}
        title="Local Pit Wall tools (UDP Listener, ACC Bridge, Live Overlay)"
        aria-label="Open local rig tools menu"
        aria-expanded={menuOpen}
        className={`hidden items-center gap-1 rounded-xl border px-2 py-1.5 text-xs font-medium transition lg:inline-flex ${
          menuOpen || extraActiveCount > 0
            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
            : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
        }`}
      >
        {extraActiveCount > 0 && (
          <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-500/20 px-1 text-[10px] font-semibold text-emerald-300">
            {extraActiveCount}
          </span>
        )}
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${menuOpen ? "rotate-180" : ""}`} />
      </button>

      {menuOpen && (
        <div
          role="dialog"
          aria-label="Local Pit Wall Tools"
          className="absolute right-0 top-full z-50 mt-2 hidden w-80 rounded-2xl border border-zinc-800 bg-zinc-950/95 p-3 text-xs shadow-2xl shadow-black/60 backdrop-blur lg:block"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <div>
              <div className="font-semibold text-zinc-100">Local Pit Wall Tools</div>
              <div className="text-[11px] text-zinc-500">
                {status ? "Helper connected on 127.0.0.1:20778" : "Helper offline (127.0.0.1:20778)"}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              title="Refresh status"
              className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>

          {!status && (
            <div className="mb-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5 text-[11px] text-zinc-300">
              <p className="mb-1.5 text-amber-300">
                Start the local helper once (e.g. minimized or on Windows startup) so the browser can launch tools:
              </p>
              <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/90 px-2 py-1.5">
                <code className="flex-1 truncate text-[10px] text-zinc-300">{HELPER_START_CMD}</code>
                <button
                  type="button"
                  onClick={() => void handleCopyCommand()}
                  title="Copy command"
                  className="shrink-0 rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                >
                  {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                </button>
              </div>
            </div>
          )}

          {status && !hasProcessesApi && (
            <div className="mb-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 p-2 text-[11px] text-amber-200">
              Restart your running helper (`tools/f1-udp-recorder.mjs`) to enable ACC bridge &amp; overlay launching.
            </div>
          )}

          <div className="space-y-1.5">
            {/* UDP Listener Row */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Radio className={`h-4 w-4 shrink-0 ${status?.listening ? "text-emerald-400" : "text-zinc-500"}`} />
                <div className="min-w-0">
                  <div className="truncate font-medium text-zinc-200">UDP Listener</div>
                  <div className="truncate text-[10px] text-zinc-500">
                    {!status
                      ? "Helper offline"
                      : status.listening
                        ? status.recording
                          ? `Recording :${status.udpPort} · ${status.rows.toLocaleString()} rows`
                          : `Listening on :${status.udpPort}`
                        : `Standby (:${status.udpPort})`}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={!status || busy !== null}
                onClick={() => void handleToggleUdp()}
                className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                  status?.listening
                    ? "border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                }`}
              >
                {busy === "udp" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : status?.listening ? (
                  <Square className="h-2.5 w-2.5" />
                ) : (
                  <Play className="h-2.5 w-2.5" />
                )}
                {status?.listening ? "Stop" : "Start"}
              </button>
            </div>

            {/* ACC Bridge Row */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Zap className={`h-4 w-4 shrink-0 ${accRunning ? "text-emerald-400" : "text-zinc-500"}`} />
                <div className="min-w-0">
                  <div className="truncate font-medium text-zinc-200">ACC Bridge</div>
                  <div
                    className={`truncate text-[10px] ${
                      status?.processes?.accBridge.error ? "text-red-400" : "text-zinc-500"
                    }`}
                    title={status?.processes?.accBridge.error || "acc-shm-bridge.py (60Hz)"}
                  >
                    {status?.processes?.accBridge.error
                      ? status.processes.accBridge.error
                      : accRunning
                        ? `Running${status?.processes?.accBridge.pid ? ` · PID ${status.processes.accBridge.pid}` : ""}`
                        : "acc-shm-bridge.py (60Hz)"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={!status || !hasProcessesApi || busy !== null}
                onClick={() => void handleToggleAccBridge()}
                className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                  accRunning
                    ? "border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                }`}
              >
                {busy === "accBridge" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : accRunning ? (
                  <Square className="h-2.5 w-2.5" />
                ) : (
                  <Play className="h-2.5 w-2.5" />
                )}
                {accRunning ? "Stop" : "Start"}
              </button>
            </div>

            {/* Live Overlay Row */}
            <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 px-2.5 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <Layers className={`h-4 w-4 shrink-0 ${overlayRunning ? "text-emerald-400" : "text-zinc-500"}`} />
                <div className="min-w-0">
                  <div className="truncate font-medium text-zinc-200">Live Overlay</div>
                  <div
                    className={`truncate text-[10px] ${
                      status?.processes?.overlay.error ? "text-red-400" : "text-zinc-500"
                    }`}
                    title={status?.processes?.overlay.error || "Electron HUD (overlay/)"}
                  >
                    {status?.processes?.overlay.error
                      ? status.processes.overlay.error
                      : overlayRunning
                        ? `Running${status?.processes?.overlay.pid ? ` · PID ${status.processes.overlay.pid}` : ""}`
                        : "Electron HUD (overlay/)"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={!status || !hasProcessesApi || busy !== null}
                onClick={() => void handleToggleOverlay()}
                className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                  overlayRunning
                    ? "border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                }`}
              >
                {busy === "overlay" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : overlayRunning ? (
                  <Square className="h-2.5 w-2.5" />
                ) : (
                  <Play className="h-2.5 w-2.5" />
                )}
                {overlayRunning ? "Stop" : "Start"}
              </button>
            </div>
          </div>

          {actionError && (
            <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300">
              {actionError}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
