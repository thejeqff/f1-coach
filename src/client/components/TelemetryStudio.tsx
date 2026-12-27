import React, { useCallback, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  CornerDownRight,
  Flag,
  FolderSync,
  Gauge,
  ListFilter,
  MessageSquarePlus,
  Pencil,
  Sliders,
  Trash2,
  Upload,
} from "lucide-react";
import {
  getStatGridClass,
  getVisibleStatCardIds,
  resolveSimUiConfig,
  type ResolvedSimUiConfig,
  type StatCardId,
} from "../../shared/simUiConfig";
import type {
  CornerMetric,
  RacingDiscipline,
  RegulationYear,
  SessionCapabilities,
  SessionDetail,
  SessionFormat,
  SessionListItem,
  SessionPatch,
  TracePoint,
} from "../../shared/types";
import { cToF, kgToLbs, kphToMph } from "../../shared/units";
import { formatLapTime } from "../api";
import { SessionBrowser } from "./SessionBrowser";
import { SessionEditModal } from "./SessionEditModal";
import { TrackMap } from "./TrackMap";
import { TelemetryCharts } from "./TelemetryCharts";

interface TelemetryStudioProps {
  sessions: SessionListItem[];
  activeSession: SessionDetail | null;
  loadingSession: boolean;
  primaryLapNum: number | null;
  compareLapNum: number | null;
  onSelectSession: (id: string) => void;
  onUpdateSession: (id: string, patch: SessionPatch) => Promise<void>;
  onDeleteSession: (id: string) => void;
  onSelectPrimaryLap: (lapNum: number) => void;
  onSelectCompareLap: (lapNum: number | null) => void;
  onUploadClick: () => void;
  onConnectFolder?: () => void;
  onAskCoach: (prompt: string) => void;
}

type StudioTab = "traces" | "corners" | "setup" | "events";

interface TracesAndMapPanelProps {
  primaryTrace: TracePoint[];
  compareTrace?: TracePoint[];
  corners: CornerMetric[];
  primaryLabel: string;
  compareLabel?: string;
  trackCity: string;
  trackLengthM: number;
  regulationYear: RegulationYear;
  sim?: string;
  discipline?: RacingDiscipline;
  sessionFormat?: SessionFormat;
  capabilities?: SessionCapabilities;
  uiConfig: ResolvedSimUiConfig;
}

const TracesAndMapPanel: React.FC<TracesAndMapPanelProps> = React.memo(
  ({
    primaryTrace,
    compareTrace,
    corners,
    primaryLabel,
    compareLabel,
    trackCity,
    trackLengthM,
    regulationYear,
    sim,
    discipline,
    sessionFormat,
    capabilities,
    uiConfig,
  }) => {
    const [hoverDist, setHoverDist] = useState<number | null>(null);
    return (
      <div className="space-y-3">
        <TrackMap
          points={primaryTrace}
          corners={corners}
          hoverDist={hoverDist}
          onHoverDist={setHoverDist}
          trackCity={trackCity}
          sessionFormat={sessionFormat}
          capabilities={capabilities}
          uiConfig={uiConfig}
        />
        <TelemetryCharts
          primaryPoints={primaryTrace}
          comparePoints={compareTrace}
          primaryLabel={primaryLabel}
          compareLabel={compareLabel}
          trackLengthM={trackLengthM}
          regulationYear={regulationYear}
          sim={sim}
          discipline={discipline}
          capabilities={capabilities}
          uiConfig={uiConfig}
          hoverDist={hoverDist}
          onHoverDist={setHoverDist}
        />
      </div>
    );
  }
);

TracesAndMapPanel.displayName = "TracesAndMapPanel";

const TelemetryStudioInner: React.FC<TelemetryStudioProps> = ({
  sessions,
  activeSession,
  loadingSession,
  primaryLapNum,
  compareLapNum,
  onSelectSession,
  onUpdateSession,
  onDeleteSession,
  onSelectPrimaryLap,
  onSelectCompareLap,
  onUploadClick,
  onConnectFolder,
  onAskCoach,
}) => {
  const [tab, setTab] = useState<StudioTab>("traces");
  const [browserOpen, setBrowserOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<SessionListItem | SessionDetail | null>(null);
  const handleCloseBrowser = useCallback(() => setBrowserOpen(false), []);
  const handleCloseEditor = useCallback(() => setEditingSession(null), []);

  const isStage = activeSession?.session_format === "stage";

  const primaryLap = useMemo(
    () => activeSession?.laps.find((l) => l.lap_number === primaryLapNum) ?? activeSession?.laps[0] ?? null,
    [activeSession, primaryLapNum]
  );

  const compareLap = useMemo(
    () =>
      compareLapNum !== null
        ? activeSession?.laps.find((l) => l.lap_number === compareLapNum) ?? null
        : null,
    [activeSession, compareLapNum]
  );

  const primaryTrace = useMemo(
    () =>
      activeSession?.traces.find((t) => t.lap_number === primaryLap?.lap_number)?.points ?? [],
    [activeSession, primaryLap]
  );

  const compareTrace = useMemo(
    () =>
      compareLap
        ? activeSession?.traces.find((t) => t.lap_number === compareLap.lap_number)?.points ?? []
        : undefined,
    [activeSession, compareLap]
  );

  const ui = useMemo(
    () =>
      activeSession
        ? resolveSimUiConfig(activeSession, primaryTrace, compareTrace)
        : null,
    [activeSession, primaryTrace, compareTrace]
  );

  const caps = ui?.capabilities ?? null;
  const unitLabel = ui?.unitLabel ?? "Lap";

  const visibleStatIds = useMemo(
    () =>
      activeSession && primaryLap && caps
        ? getVisibleStatCardIds(activeSession, primaryLap, caps)
        : [],
    [activeSession, primaryLap, caps]
  );

  const dedupedConstantGroups = useMemo(() => {
    if (!activeSession) return [];
    const hasSetup = Object.keys(activeSession.setup).length > 0;
    const hasAssists = Object.keys(activeSession.assists).length > 0;
    return Object.entries(activeSession.constant_groups).filter(([group, kv]) => {
      if (!kv || Object.keys(kv).length === 0) return false;
      if (hasSetup && group === "Car Setup") return false;
      if (hasAssists && group === "Assists") return false;
      return true;
    });
  }, [activeSession]);

  if (!activeSession && !loadingSession) {
    return (
      <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/30 p-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-400">
          <Activity className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-semibold text-zinc-100">Drop telemetry files from any sim to start</h2>
        <p className="mt-2 max-w-md text-sm text-zinc-400">
          Pit Wall Coach reads EA Sports F1 / ACC / AC / AMS2 SRT CSVs, native MoTeC{" "}
          <code className="text-emerald-300">.ld/.ldx</code> pairs, EA Sports WRC stage logs, and
          generic telemetry CSV/TSVs locally in your browser—and organizes processed files into{" "}
          <code className="text-emerald-300">Processed/&lt;Game&gt;/</code>.
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            onClick={onUploadClick}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400"
          >
            <Upload className="h-4 w-4" />
            Upload Telemetry (.csv / .ld)
          </button>
          {onConnectFolder && (
            <button
              onClick={onConnectFolder}
              className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
            >
              <FolderSync className="h-4 w-4" />
              Auto-Sync &amp; Clean Folder
            </button>
          )}
        </div>
      </div>
    );
  }

  const dm = primaryLap?.discipline_metrics;

  const renderStatCard = (id: StatCardId) => {
    if (!activeSession || !primaryLap || !caps) return null;
    switch (id) {
      case "top_speed":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Top Speed</div>
            <div className="font-mono font-semibold text-zinc-100">
              {kphToMph(primaryLap.max_speed_kph)} mph
            </div>
          </div>
        );
      case "tyre_temp":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Tyre Temp</div>
            <div className="font-mono font-semibold text-zinc-100">
              {cToF(primaryLap.avg_tyre_temp_c)}°F{" "}
              <span className="text-zinc-500">(max {cToF(primaryLap.max_tyre_temp_c)}°)</span>
            </div>
          </div>
        );
      case "hot_psi":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Hot PSI (FL/FR/RL/RR)</div>
            <div className="font-mono font-semibold text-emerald-300">
              {dm?.avg_tyre_psi?.map((p) => p.toFixed(1)).join("/")}
            </div>
          </div>
        );
      case "tyre_wear":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Tyre Wear (F/R)</div>
            <div className="font-mono font-semibold text-zinc-100">
              {Math.max(primaryLap.wear_fl_pct, primaryLap.wear_fr_pct)}% /{" "}
              {Math.max(primaryLap.wear_rl_pct, primaryLap.wear_rr_pct)}%
            </div>
          </div>
        );
      case "abs_tc":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">ABS / TC Active</div>
            <div className="font-mono font-semibold text-amber-300">
              {dm?.abs_active_pct ?? 0}% / {dm?.tc_active_pct ?? 0}%
            </div>
          </div>
        );
      case "max_brake_temp":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Max Brake Temp</div>
            <div className="font-mono font-semibold text-rose-300">
              {cToF(dm?.max_brake_temp_c ?? 0)}°F
            </div>
          </div>
        );
      case "ers_end":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">ERS End</div>
            <div className="font-mono font-semibold text-violet-300">{primaryLap.ers_end_pct}%</div>
          </div>
        );
      case "fuel":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Fuel</div>
            <div className="font-mono font-semibold text-zinc-100">
              {caps.fuel_unit === "L"
                ? `${primaryLap.fuel_start_kg.toFixed(1)} → ${primaryLap.fuel_end_kg.toFixed(1)} L`
                : `${kgToLbs(primaryLap.fuel_start_kg)} → ${kgToLbs(primaryLap.fuel_end_kg)} lbs`}
            </div>
          </div>
        );
      case "handbrake":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Handbrake</div>
            <div className="font-mono font-semibold text-amber-300">
              {dm?.handbrake_events ?? 0}x
              {dm?.handbrake_ms ? ` (${(dm.handbrake_ms / 1000).toFixed(1)}s)` : ""}
            </div>
          </div>
        );
      case "jumps":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Jumps / Air</div>
            <div className="font-mono font-semibold text-sky-300">
              {dm?.jump_count ?? 0} ({((dm?.airtime_ms ?? 0) / 1000).toFixed(1)}s)
            </div>
          </div>
        );
      case "elevation":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Elevation Δ</div>
            <div className="font-mono font-semibold text-emerald-300">
              +{Math.round(dm?.elevation_gain_m ?? 0)} / -{Math.round(dm?.elevation_loss_m ?? 0)}m
            </div>
          </div>
        );
      case "slip_angle":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Max Slip Angle</div>
            <div className="font-mono font-semibold text-purple-300">
              {dm?.max_slip_angle_deg ?? 0}°
            </div>
          </div>
        );
      case "lockups_spin":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Lockups / Spin</div>
            <div className="font-mono font-semibold text-zinc-100">
              {primaryLap.lockup_events} / {primaryLap.wheelspin_events}
            </div>
          </div>
        );
      case "pedal_overlap": {
        const im = primaryLap.input_metrics;
        const extras: string[] = [];
        if (im?.brake_drag_ms) extras.push(`Brake drag: ${im.brake_drag_ms}ms`);
        if (im?.downshift_blips) extras.push(`Downshift blips: ${im.downshift_blips}`);
        return (
          <div
            key={id}
            title={extras.length > 0 ? extras.join(" · ") : undefined}
            className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5"
          >
            <div className="text-zinc-500">
              {activeSession.discipline === "rally" ? "LFB / Overlap" : "Pedal Overlap"}
            </div>
            {im ? (
              (() => {
                const blips = im.downshift_blips ?? 0;
                return (
                  <>
                    <div
                      className={`font-mono font-semibold ${
                        activeSession.discipline === "rally"
                          ? "text-sky-300"
                          : im.pedal_overlap_ms > 0
                            ? "text-amber-300"
                            : "text-emerald-300"
                      }`}
                    >
                      {im.pedal_overlap_ms}ms{" "}
                      <span className="text-zinc-500">(pk {im.peak_overlap_pct}%)</span>
                    </div>
                    {(im.brake_drag_ms > 0 || blips > 0) && (
                      <div className="mt-0.5 text-[10px] text-zinc-500">
                        {im.brake_drag_ms > 0 ? `Drag ${im.brake_drag_ms}ms` : ""}
                        {im.brake_drag_ms > 0 && blips > 0 ? " · " : ""}
                        {blips > 0 ? `${blips} blip${blips === 1 ? "" : "s"}` : ""}
                      </div>
                    )}
                  </>
                );
              })()
            ) : (
              <div className="font-mono text-zinc-500">—</div>
            )}
          </div>
        );
      }
      case "coast_time":
        return (
          <div key={id} className="rounded-lg bg-zinc-950/80 px-2.5 py-1.5">
            <div className="text-zinc-500">Coast Time</div>
            <div className="font-mono font-semibold text-zinc-100">
              {primaryLap.input_metrics
                ? `${(primaryLap.input_metrics.coast_ms / 1000).toFixed(2)}s`
                : "—"}
            </div>
          </div>
        );
    }
  };

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto pr-1">
      {/* Active Session Bar + Browser Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-2.5">
        <button
          type="button"
          onClick={() => setBrowserOpen((prev) => !prev)}
          className="flex min-w-[220px] flex-1 items-center justify-between gap-2 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-left text-xs transition hover:border-emerald-500/50"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ListFilter className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            {activeSession && ui ? (
              <span className="truncate font-medium text-zinc-100">
                {activeSession.track_city} · {activeSession.car_id} ({ui.sessionHeaderTag}) — Best{" "}
                {formatLapTime(activeSession.best_lap_s)}
              </span>
            ) : (
              <span className="text-zinc-400">Browse {sessions.length} telemetry sessions...</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
              {sessions.length}
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${browserOpen ? "rotate-180" : ""}`}
            />
          </div>
        </button>

        {activeSession && ui && (
          <div className="flex flex-wrap items-center gap-1.5">
            {activeSession.user_notes && (
              <span className="rounded-md bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-300">
                {activeSession.user_notes}
              </span>
            )}
            <span className="rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-300">
              {ui.simShort}
            </span>
            {activeSession.car_class && (
              <span className="rounded-md bg-violet-500/15 px-2 py-1 text-[11px] font-semibold text-violet-300">
                {activeSession.car_class}
              </span>
            )}
            {activeSession.surface_type && activeSession.surface_type !== "tarmac" && (
              <span className="rounded-md bg-amber-500/15 px-2 py-1 text-[11px] font-medium capitalize text-amber-200">
                {activeSession.surface_type.replace("_", " ")}
              </span>
            )}
            {ui.regYearBadgeText && (
              <span className="rounded-md bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-200">
                {ui.regYearBadgeText}
              </span>
            )}
            {activeSession.trace_resolution === "60hz" && (
              <span className="rounded-md bg-sky-500/15 px-2 py-1 text-[11px] font-semibold text-sky-300">
                {activeSession.sample_rate_hz ? `${Math.round(activeSession.sample_rate_hz)} Hz` : "60 Hz"}
              </span>
            )}
            {activeSession.weather && activeSession.weather !== "Unknown" && (
              <span className="rounded-md bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300">
                {activeSession.weather}
                {activeSession.track_temp_c > 0 ? ` · ${cToF(activeSession.track_temp_c)}°F` : ""}
              </span>
            )}
            <button
              type="button"
              onClick={() => setEditingSession(activeSession)}
              title="Edit session metadata"
              className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onDeleteSession(activeSession.id)}
              title="Delete session"
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-400"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {browserOpen && (
        <SessionBrowser
          sessions={sessions}
          activeSessionId={activeSession?.id ?? null}
          onSelect={onSelectSession}
          onEdit={(s) => setEditingSession(s)}
          onDelete={onDeleteSession}
          onClose={handleCloseBrowser}
        />
      )}

      {editingSession && (
        <SessionEditModal
          session={editingSession}
          onClose={handleCloseEditor}
          onSave={onUpdateSession}
        />
      )}

      {loadingSession || !activeSession || !ui ? (
        <div className="flex h-64 items-center justify-center text-sm text-zinc-400">
          Loading telemetry session...
        </div>
      ) : (
        <>
          {/* Lap/Run Picker + Capability-Driven Quick Stats */}
          <div className="grid grid-cols-1 gap-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                Primary {unitLabel}
              </label>
              <select
                value={primaryLap?.lap_number ?? ""}
                onChange={(e) => onSelectPrimaryLap(Number(e.target.value))}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
              >
                {activeSession.laps.map((l) => (
                  <option key={l.lap_number} value={l.lap_number}>
                    {unitLabel} {l.lap_number} — {formatLapTime(l.lap_time_s)}{" "}
                    {l.is_best ? "★ PB" : l.is_partial ? "(Incomplete)" : !l.is_valid ? "(Invalid)" : ""}
                    {l.compound && l.compound !== "Unknown" ? ` · ${l.compound}` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                Compare {unitLabel} (Overlay)
              </label>
              <select
                value={compareLapNum ?? ""}
                onChange={(e) => onSelectCompareLap(e.target.value ? Number(e.target.value) : null)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100"
              >
                <option value="">None (Single {unitLabel})</option>
                {activeSession.laps
                  .filter((l) => l.lap_number !== primaryLap?.lap_number)
                  .map((l) => (
                    <option key={l.lap_number} value={l.lap_number}>
                      {unitLabel} {l.lap_number} — {formatLapTime(l.lap_time_s)}{" "}
                      {l.is_best ? "★ PB" : l.is_partial ? "(Incomplete)" : !l.is_valid ? "(Invalid)" : ""}
                      {l.compound && l.compound !== "Unknown" ? ` · ${l.compound}` : ""}
                    </option>
                  ))}
              </select>
            </div>

            {primaryLap && visibleStatIds.length > 0 && (
              <div className={`col-span-full mt-1 grid gap-2 text-[11px] ${getStatGridClass(visibleStatIds.length)}`}>
                {visibleStatIds.map(renderStatCard)}
              </div>
            )}
          </div>

          {/* Sub-navigation Tabs */}
          <div className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/60 p-1 text-xs">
            {(
              [
                ["traces", "Traces & Map", Gauge],
                ["corners", `Corners (${primaryLap?.corner_metrics.length ?? 0})`, CornerDownRight],
                ["setup", "Setup & Assists", Sliders],
                ["events", `Events (${activeSession.events.length})`, Flag],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 font-medium transition ${
                  tab === id
                    ? "bg-zinc-800 text-emerald-400 shadow-sm"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          {tab === "traces" && primaryLap && (
            <TracesAndMapPanel
              primaryTrace={primaryTrace}
              compareTrace={compareTrace}
              corners={primaryLap.corner_metrics}
              primaryLabel={`${unitLabel} ${primaryLap.lap_number}`}
              compareLabel={compareLap ? `${unitLabel} ${compareLap.lap_number}` : undefined}
              trackCity={activeSession.track_city}
              trackLengthM={activeSession.track_length_m}
              regulationYear={activeSession.regulation_year}
              sim={activeSession.sim}
              discipline={activeSession.discipline}
              sessionFormat={activeSession.session_format}
              capabilities={caps ?? undefined}
              uiConfig={ui}
            />
          )}

          {tab === "corners" && primaryLap && (
            <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/50">
              {primaryLap.corner_metrics.length === 0 ? (
                <div className="p-6 text-center text-xs text-zinc-500">
                  No corners detected (this may be a partial {unitLabel.toLowerCase()}).
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-800 bg-zinc-950/60 text-[10px] uppercase text-zinc-400">
                    <tr>
                      <th className="px-3 py-2">Corner</th>
                      <th className="px-2 py-2">Brake @</th>
                      <th className="px-2 py-2">Entry (mph)</th>
                      <th className="px-2 py-2">Apex (mph)</th>
                      <th className="px-2 py-2">Exit (mph)</th>
                      <th className="px-2 py-2">Gear</th>
                      <th className="px-2 py-2">Diagnostics</th>
                      <th className="px-2 py-2 text-right">Coach</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70 font-mono">
                    {primaryLap.corner_metrics.map((c) => {
                      const cmp = compareLap?.corner_metrics.find(
                        (x) => Math.abs(x.apex_dist_m - c.apex_dist_m) < 120
                      );
                      const apexMph = kphToMph(c.min_speed_kph);
                      const apexDiff = cmp ? apexMph - kphToMph(cmp.min_speed_kph) : null;
                      const entryOv = c.entry_overlap_ms ?? 0;
                      const exitOv = c.exit_overlap_ms ?? 0;
                      const coastMs = c.coast_ms ?? 0;
                      const hasDiag =
                        entryOv > 0 ||
                        exitOv > 0 ||
                        coastMs > 0 ||
                        c.abs_triggered ||
                        c.tc_triggered ||
                        c.handbrake_used ||
                        (c.max_slip_angle_deg ?? 0) >= 6 ||
                        (c.trail_brake_dist_m ?? 0) > 0 ||
                        (c.lockup_wheels?.length ?? 0) > 0 ||
                        (c.wheelspin_wheels?.length ?? 0) > 0;
                      return (
                        <tr key={c.corner_index} className="hover:bg-zinc-800/40">
                          <td className="px-3 py-2 font-sans font-medium text-zinc-200">
                            {c.name}
                            <div className="font-mono text-[10px] text-zinc-500">{c.apex_dist_m}m</div>
                          </td>
                          <td className="px-2 py-2 text-zinc-300">
                            {c.brake_start_m !== null ? `${c.brake_start_m}m` : "—"}
                          </td>
                          <td className="px-2 py-2 text-zinc-300">{kphToMph(c.entry_speed_kph)}</td>
                          <td className="px-2 py-2">
                            <span className="text-emerald-300">{apexMph}</span>
                            {apexDiff !== null && (
                              <span
                                className={`ml-1 text-[10px] ${
                                  apexDiff >= 0 ? "text-emerald-400" : "text-rose-400"
                                }`}
                              >
                                ({apexDiff >= 0 ? "+" : ""}
                                {apexDiff.toFixed(1)})
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-zinc-300">{kphToMph(c.exit_speed_kph)}</td>
                          <td className="px-2 py-2 text-sky-400">G{c.min_gear}</td>
                          <td className="px-2 py-2 font-sans">
                            {hasDiag ? (
                              <div className="flex flex-wrap gap-1 text-[10px]">
                                {c.abs_triggered && (
                                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono font-semibold text-rose-300">
                                    ABS
                                  </span>
                                )}
                                {c.tc_triggered && (
                                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono font-semibold text-amber-300">
                                    TC
                                  </span>
                                )}
                                {c.handbrake_used && (
                                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono font-semibold text-amber-200">
                                    HB
                                  </span>
                                )}
                                {(c.max_slip_angle_deg ?? 0) >= 6 && (
                                  <span className="rounded bg-purple-500/20 px-1.5 py-0.5 font-mono text-purple-300">
                                    {c.max_slip_angle_deg}°
                                  </span>
                                )}
                                {(entryOv > 0 || exitOv > 0) && (
                                  <span
                                    title={`Peak overlap ${c.peak_overlap_pct ?? 0}%`}
                                    className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-300"
                                  >
                                    Ovlp {entryOv}/{exitOv}ms
                                  </span>
                                )}
                                {coastMs > 0 && (
                                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-zinc-300">
                                    Coast {coastMs}ms
                                  </span>
                                )}
                                {(c.trail_brake_dist_m ?? 0) > 0 && (
                                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-sky-300">
                                    Trail {c.trail_brake_dist_m}m
                                  </span>
                                )}
                                {c.lockup_wheels && c.lockup_wheels.length > 0 && (
                                  <span className="rounded bg-rose-500/20 px-1.5 py-0.5 font-mono font-semibold text-rose-300">
                                    Lock {c.lockup_wheels.join("/")}
                                  </span>
                                )}
                                {c.wheelspin_wheels && c.wheelspin_wheels.length > 0 && (
                                  <span className="rounded bg-orange-500/20 px-1.5 py-0.5 font-mono font-semibold text-orange-300">
                                    Spin {c.wheelspin_wheels.join("/")}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-[10px] text-zinc-600">Clean</span>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button
                              onClick={() =>
                                onAskCoach(
                                  `Can you pull the native-rate telemetry trace for ${c.name} (~${c.apex_dist_m}m) on ${unitLabel} ${primaryLap.lap_number} and coach me through my entry, apex, and exit?`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 font-sans text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                            >
                              <MessageSquarePlus className="h-3 w-3" /> Ask
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {tab === "setup" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {Object.keys(activeSession.setup).length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
                    Setup &amp; Electronics
                  </h3>
                  <dl className="space-y-1 text-xs">
                    {Object.entries(activeSession.setup).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2 border-b border-zinc-800/50 py-1">
                        <dt className="text-zinc-400">{k}</dt>
                        <dd className="font-mono font-medium text-zinc-100">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {Object.keys(activeSession.assists).length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-sky-400">
                    Assists
                  </h3>
                  <dl className="space-y-1 text-xs">
                    {Object.entries(activeSession.assists).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2 border-b border-zinc-800/50 py-1">
                        <dt className="text-zinc-400">{k}</dt>
                        <dd className="font-mono font-medium text-zinc-100">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
              {dedupedConstantGroups.map(([group, kv]) => (
                <div key={group} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-emerald-400">
                    {group}
                  </h3>
                  <dl className="space-y-1 text-xs">
                    {Object.entries(kv).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-2 border-b border-zinc-800/50 py-1">
                        <dt className="text-zinc-400">{k}</dt>
                        <dd className="font-mono font-medium text-zinc-100">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
              {Object.keys(activeSession.setup).length === 0 &&
                Object.keys(activeSession.assists).length === 0 &&
                dedupedConstantGroups.length === 0 && (
                  <div className="col-span-full rounded-xl border border-zinc-800 bg-zinc-900/50 p-6 text-center text-xs text-zinc-500">
                    No static setup or assist channels were emitted by this game/format.
                  </div>
                )}
            </div>
          )}

          {tab === "events" && (
            <div className="space-y-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3">
              {activeSession.events.length === 0 ? (
                <div className="py-6 text-center text-xs text-zinc-500">
                  Clean session — no pit stops, off-track excursions, setup changes, or damage recorded.
                </div>
              ) : (
                activeSession.events.map((ev, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-2.5 rounded-lg bg-zinc-950/70 px-3 py-2 text-xs"
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                    <div className="min-w-0 flex-1">
                      <span className="mr-2 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {isStage ? "R" : "L"}{ev.lap} · {ev.distance_m}m
                      </span>
                      <span className="mr-2 font-semibold text-emerald-400">[{ev.category}]</span>
                      <span className="text-zinc-200">{ev.message}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export const TelemetryStudio = React.memo(TelemetryStudioInner);
TelemetryStudio.displayName = "TelemetryStudio";
