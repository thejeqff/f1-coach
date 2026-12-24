import React, { useEffect, useMemo, useState } from "react";
import { ArrowUpDown, Calendar, Pencil, Search, Trash2, X } from "lucide-react";
import {
  formatSessionTypeLabel,
  getAvailableBrowserTypeFilters,
  matchesBrowserTypeFilter,
  resolveSimUiConfig,
  type BrowserTypeFilter,
} from "../../shared/simUiConfig";
import type { SessionListItem } from "../../shared/types";
import { formatLapTime } from "../api";

interface SessionBrowserProps {
  sessions: SessionListItem[];
  activeSessionId: string | null;
  onSelect: (id: string) => void;
  onEdit: (session: SessionListItem) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

type SortKey = "date" | "best_lap" | "track";

export const SessionBrowser: React.FC<SessionBrowserProps> = ({
  sessions,
  activeSessionId,
  onSelect,
  onEdit,
  onDelete,
  onClose,
}) => {
  const [query, setQuery] = useState("");
  const [simFilter, setSimFilter] = useState<string>("ALL");
  const [discFilter, setDiscFilter] = useState<string>("ALL");
  const [regFilter, setRegFilter] = useState<string>("ALL");
  const [typeFilter, setTypeFilter] = useState<BrowserTypeFilter>("ALL");
  const [trackFilter, setTrackFilter] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<SortKey>("date");

  const enriched = useMemo(
    () => sessions.map((s) => ({ session: s, ui: resolveSimUiConfig(s) })),
    [sessions]
  );

  const uniqueSims = useMemo(
    () =>
      [...new Map(enriched.map(({ ui }) => [ui.effectiveSim, ui.simShort])).entries()].sort(
        (a, b) => a[1].localeCompare(b[1])
      ),
    [enriched]
  );

  const scopedBySim = useMemo(
    () =>
      simFilter === "ALL"
        ? enriched
        : enriched.filter(({ ui }) => ui.effectiveSim === simFilter),
    [enriched, simFilter]
  );

  const uniqueDisciplines = useMemo<string[]>(
    () =>
      [...new Set(scopedBySim.map(({ session }) => String(session.discipline || "formula")))].sort(),
    [scopedBySim]
  );

  const uniqueTracks = useMemo(
    () => [...new Set(scopedBySim.map(({ session }) => session.track_city).filter(Boolean))].sort(),
    [scopedBySim]
  );

  const uniqueRegYears = useMemo(
    () =>
      [
        ...new Set(
          scopedBySim
            .filter(({ session, ui }) => ui.hasRegulationYear && Boolean(session.regulation_year?.trim()))
            .map(({ session }) => session.regulation_year.trim())
        ),
      ].sort((a, b) => b.localeCompare(a)),
    [scopedBySim]
  );

  const availableTypeFilters = useMemo(
    () => getAvailableBrowserTypeFilters(scopedBySim.map(({ session }) => session)),
    [scopedBySim]
  );

  useEffect(() => {
    if (simFilter !== "ALL" && !uniqueSims.some(([id]) => id === simFilter)) {
      setSimFilter("ALL");
    }
    if (discFilter !== "ALL" && !uniqueDisciplines.includes(discFilter)) {
      setDiscFilter("ALL");
    }
    if (trackFilter !== "ALL" && !uniqueTracks.includes(trackFilter)) {
      setTrackFilter("ALL");
    }
    if (regFilter !== "ALL" && !uniqueRegYears.includes(regFilter)) {
      setRegFilter("ALL");
    }
    if (typeFilter !== "ALL" && !availableTypeFilters.some((f) => f.id === typeFilter)) {
      setTypeFilter("ALL");
    }
  }, [
    simFilter,
    discFilter,
    trackFilter,
    regFilter,
    typeFilter,
    uniqueSims,
    uniqueDisciplines,
    uniqueTracks,
    uniqueRegYears,
    availableTypeFilters,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = scopedBySim.filter(({ session: s, ui }) => {
      if (discFilter !== "ALL" && (s.discipline || "formula") !== discFilter) return false;
      if (regFilter !== "ALL" && (!ui.hasRegulationYear || s.regulation_year !== regFilter)) return false;
      if (!matchesBrowserTypeFilter(s.session_type, typeFilter)) return false;
      if (trackFilter !== "ALL" && s.track_city !== trackFilter) return false;
      if (!q) return true;
      const haystack = [
        s.sim,
        ui.effectiveSim,
        ui.simShort,
        s.game_display_name,
        s.discipline ?? "",
        s.car_class ?? "",
        s.surface_type ?? "",
        s.track_city,
        s.track_raw,
        s.car_id,
        formatSessionTypeLabel(s.session_type),
        ui.hasRegulationYear ? s.regulation_year : "",
        s.weather,
        s.filename,
        s.user_notes ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) => {
      if (sortBy === "best_lap") {
        const la = a.session.best_lap_s ?? Number.POSITIVE_INFINITY;
        const lb = b.session.best_lap_s ?? Number.POSITIVE_INFINITY;
        return la - lb;
      }
      if (sortBy === "track") {
        return (
          a.session.track_city.localeCompare(b.session.track_city) ||
          b.session.recorded_at.localeCompare(a.session.recorded_at)
        );
      }
      return (
        b.session.recorded_at.localeCompare(a.session.recorded_at) ||
        b.session.created_at.localeCompare(a.session.created_at)
      );
    });
  }, [scopedBySim, query, discFilter, regFilter, typeFilter, trackFilter, sortBy]);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-3 shadow-lg">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search track, stage, game, car, class..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-1.5 pl-8 pr-7 text-xs text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {uniqueSims.length > 1 && (
          <select
            value={simFilter}
            onChange={(e) => setSimFilter(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="ALL">All Games</option>
            {uniqueSims.map(([sim, label]) => (
              <option key={sim} value={sim}>{label}</option>
            ))}
          </select>
        )}

        {uniqueDisciplines.length > 1 && (
          <select
            value={discFilter}
            onChange={(e) => setDiscFilter(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="ALL">All Disciplines</option>
            {uniqueDisciplines.map((d) => (
              <option key={d} value={d} className="capitalize">{d}</option>
            ))}
          </select>
        )}

        {uniqueRegYears.length > 1 && (
          <select
            value={regFilter}
            onChange={(e) => setRegFilter(e.target.value)}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-emerald-500 focus:outline-none"
          >
            <option value="ALL">All Regs</option>
            {uniqueRegYears.map((yr) => (
              <option key={yr} value={yr}>{yr} Regs</option>
            ))}
          </select>
        )}

        <select
          value={trackFilter}
          onChange={(e) => setTrackFilter(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-emerald-500 focus:outline-none"
        >
          <option value="ALL">All Tracks ({uniqueTracks.length})</option>
          {uniqueTracks.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>

        <button
          type="button"
          onClick={() =>
            setSortBy((prev) => (prev === "date" ? "best_lap" : prev === "best_lap" ? "track" : "date"))
          }
          title="Cycle sort order"
          className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700"
        >
          <ArrowUpDown className="h-3 w-3 text-emerald-400" />
          <span>{sortBy === "date" ? "Newest" : sortBy === "best_lap" ? "Best" : "Track"}</span>
        </button>

        <button
          type="button"
          onClick={onClose}
          title="Collapse session browser"
          className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          {availableTypeFilters.map((tf) => (
            <button
              key={tf.id}
              type="button"
              onClick={() => setTypeFilter(tf.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                typeFilter === tf.id
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                  : "bg-zinc-900 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-zinc-500">
          {filtered.length} of {sessions.length} session{sessions.length === 1 ? "" : "s"}
        </span>
      </div>

      <div className="mt-2.5 max-h-64 space-y-1.5 overflow-y-auto pr-1">
        {filtered.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 py-6 text-center text-xs text-zinc-500">
            No telemetry sessions match your filters.
          </div>
        ) : (
          filtered.map(({ session: s, ui }) => {
            const isActive = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                onClick={() => {
                  onSelect(s.id);
                  onClose();
                }}
                className={`group flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 transition ${
                  isActive
                    ? "border-emerald-500/50 bg-emerald-500/10"
                    : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700 hover:bg-zinc-900"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-zinc-100">{s.track_city}</span>
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                      {ui.simShort}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-200">
                      {formatSessionTypeLabel(s.session_type)}
                    </span>
                    {ui.regYearBadgeText && (
                      <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300">
                        {ui.regYearBadgeText}
                      </span>
                    )}
                    {s.car_class && (
                      <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-violet-300">
                        {s.car_class}
                      </span>
                    )}
                    {s.trace_resolution === "60hz" && (
                      <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                        {s.sample_rate_hz ? `${Math.round(s.sample_rate_hz)} Hz` : "60 Hz"}
                      </span>
                    )}
                    {s.user_notes && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        {s.user_notes}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-400">
                    <span className="truncate">{s.car_id}</span>
                    <span className="font-mono text-zinc-200">
                      Best {formatLapTime(s.best_lap_s)}
                    </span>
                    <span>
                      {s.valid_lap_count}/{s.total_lap_count} valid
                    </span>
                    <span className="inline-flex items-center gap-1 text-zinc-500">
                      <Calendar className="h-3 w-3" />
                      {s.recorded_at.slice(0, 10)}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    title="Edit session metadata"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEdit(s);
                    }}
                    className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete session"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(s.id);
                    }}
                    className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/10 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
