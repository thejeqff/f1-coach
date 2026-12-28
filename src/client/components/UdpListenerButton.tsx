import React, { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Radio, Square } from "lucide-react";
import {
  DEFAULT_UDP_CONTROL_URL,
  fetchUdpListenerStatus,
  startUdpListener,
  stopUdpListener,
  type UdpListenerStatus,
} from "../udpListener";

const POLL_ACTIVE_MS = 3000;
const POLL_STANDBY_MS = 6000;
const POLL_OFFLINE_MS = 12000;

interface UdpListenerButtonProps {
  onStatusChange?: (status: UdpListenerStatus | null) => void;
}

export function UdpListenerButton({ onStatusChange }: UdpListenerButtonProps = {}) {
  const [status, setStatus] = useState<UdpListenerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const onStatusChangeRef = useRef(onStatusChange);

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
      : status.listening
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

  const handleClick = async () => {
    setBusy(true);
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
    } catch {
      applyStatus(null);
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={busy}
        title="Local UDP helper not detected on 127.0.0.1:20778. Run: node tools/f1-udp-recorder.mjs --out <folder> --standby (click to retry)"
        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5 text-xs font-medium text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300 disabled:opacity-60 sm:px-3"
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Radio className="h-3.5 w-3.5" />
        )}
        <span className="hidden md:inline">UDP Offline</span>
      </button>
    );
  }

  if (!status.listening) {
    return (
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={busy}
        title={`Helper ready (saves to ${status.outDir}). Click to start listening on UDP port ${status.udpPort}.`}
        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-60 sm:px-3"
      >
        {busy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Radio className="h-3.5 w-3.5" />
        )}
        <span className="hidden md:inline">Start UDP</span>
      </button>
    );
  }

  const isManuallyPaused = Boolean(status.manualPaused);
  const label = status.recording
    ? `${isManuallyPaused ? "Rec Paused · " : status.paused ? "Paused · " : ""}${status.track || "Recording"} · ${status.rows.toLocaleString()}`
    : isManuallyPaused
      ? `Rec Paused :${status.udpPort}`
      : `UDP :${status.udpPort}`;

  const tooltip = status.recording
    ? isManuallyPaused
      ? `CSV recording manually paused (${status.rows.toLocaleString()} rows buffered in ${status.file || "session"}). Live overlay telemetry is still updating. Click to stop & save now.`
      : status.paused
        ? `Game paused / in garage — holding ${status.file || "session"} open (${status.rows.toLocaleString()} rows). Recording resumes in the same file when you rejoin the session. Click to stop & save now.`
        : `Recording ${status.game || "session"} · ${status.file || "session"} (${status.rows.toLocaleString()} rows) to ${status.outDir}. Click to stop & save.`
    : isManuallyPaused
      ? `Listening on UDP port ${status.udpPort} for live overlay telemetry (CSV recording is paused). Click to stop.`
      : `Listening on UDP port ${status.udpPort} for F1 24/25/26, ACC bridge, & EA Sports WRC packets. Click to stop.`;

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={busy}
      title={tooltip}
      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-60 sm:px-3 ${
        isManuallyPaused || (status.recording && status.paused)
          ? "border-sky-500/50 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
          : status.recording
            ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
            : "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
      }`}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <span
          className={`h-2 w-2 rounded-full ${
            isManuallyPaused || (status.recording && status.paused)
              ? "bg-sky-400"
              : status.recording
                ? "animate-pulse bg-emerald-400"
                : "bg-amber-400"
          }`}
        />
      )}
      <span className="hidden max-w-[150px] truncate md:inline">{label}</span>
      <Square className="h-3 w-3 opacity-80" />
    </button>
  );
}
