import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  resolveSimUiConfig,
  type ResolvedSimUiConfig,
} from "../../shared/simUiConfig";
import type {
  RacingDiscipline,
  RegulationYear,
  SessionCapabilities,
  TracePoint,
} from "../../shared/types";
import { cToF, kphToMph } from "../../shared/units";

interface TelemetryChartsProps {
  primaryPoints: TracePoint[];
  comparePoints?: TracePoint[];
  primaryLabel: string;
  compareLabel?: string;
  trackLengthM: number;
  regulationYear: RegulationYear;
  sim?: string;
  discipline?: RacingDiscipline;
  capabilities?: SessionCapabilities;
  uiConfig?: ResolvedSimUiConfig;
  hoverDist: number | null;
  onHoverDist: (d: number | null) => void;
}

interface MergedSpan {
  x: number;
  w: number;
}

function findNearest(points: TracePoint[], dist: number): TracePoint | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].d < dist) lo = mid + 1;
    else hi = mid;
  }
  return points[lo];
}

function buildPath(
  points: TracePoint[],
  maxDist: number,
  w: number,
  h: number,
  getY: (p: TracePoint) => number,
  minY: number,
  maxY: number
): string {
  if (points.length === 0) return "";
  const spanY = Math.max(0.001, maxY - minY);
  return points
    .map((p, idx) => {
      const x = (p.d / maxDist) * w;
      const y = h - ((getY(p) - minY) / spanY) * h;
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${Math.max(0, Math.min(h, y)).toFixed(1)}`;
    })
    .join(" ");
}

/**
 * Collapses contiguous active trace samples into merged SVG rect intervals (~50x fewer DOM nodes).
 */
function buildMergedSpans(
  points: TracePoint[],
  maxDist: number,
  w: number,
  isActive: (p: TracePoint) => boolean,
  minWidth = 1.6
): MergedSpan[] {
  const spans: MergedSpan[] = [];
  let startX: number | null = null;
  let endX = 0;

  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (isActive(p)) {
      const x = (p.d / maxDist) * w;
      const nextD = points[i + 1]?.d ?? p.d + 10;
      const xEnd = Math.max(x + minWidth, (nextD / maxDist) * w);
      if (startX === null) {
        startX = x;
        endX = xEnd;
      } else {
        endX = Math.max(endX, xEnd);
      }
    } else if (startX !== null) {
      spans.push({ x: startX, w: endX - startX });
      startX = null;
    }
  }
  if (startX !== null) {
    spans.push({ x: startX, w: endX - startX });
  }
  return spans;
}

const W = 720;

const TelemetryChartsInner: React.FC<TelemetryChartsProps> = ({
  primaryPoints,
  comparePoints,
  primaryLabel,
  compareLabel,
  trackLengthM,
  regulationYear,
  sim,
  discipline = "formula",
  capabilities,
  uiConfig,
  hoverDist,
  onHoverDist,
}) => {
  const ui = useMemo(
    () =>
      uiConfig ??
      resolveSimUiConfig(
        {
          sim,
          discipline,
          regulation_year: regulationYear,
          capabilities,
        },
        primaryPoints,
        comparePoints
      ),
    [uiConfig, sim, discipline, regulationYear, capabilities, primaryPoints, comparePoints]
  );

  const caps = ui.capabilities;
  const { charts } = ui;
  const p4 = charts.panel4;

  const [activeExtras, setActiveExtras] = useState<Record<string, boolean>>({});
  const toggleExtra = useCallback(
    (id: string) => setActiveExtras((prev) => ({ ...prev, [id]: !prev[id] })),
    []
  );

  const hoverRafRef = useRef<number | null>(null);
  const pendingHoverDistRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) {
        window.cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
    };
  }, []);

  const maxDist = useMemo(() => {
    const pMax = primaryPoints[primaryPoints.length - 1]?.d ?? 0;
    const cMax = comparePoints?.[comparePoints.length - 1]?.d ?? 0;
    return Math.max(trackLengthM || 1, pMax, cMax, 100);
  }, [primaryPoints, comparePoints, trackLengthM]);

  const speedCeilingMph = useMemo(() => {
    let mx = 0;
    for (const p of primaryPoints) if (p.spd > mx) mx = p.spd;
    if (comparePoints) for (const p of comparePoints) if (p.spd > mx) mx = p.spd;
    const mphMax = kphToMph(mx);
    return Math.max(100, Math.ceil((mphMax + 12) / 25) * 25);
  }, [primaryPoints, comparePoints]);

  const rpmCeiling = useMemo(() => {
    let mx = 0;
    for (const p of primaryPoints) if (p.rpm > mx) mx = p.rpm;
    if (comparePoints) for (const p of comparePoints) if (p.rpm > mx) mx = p.rpm;
    return Math.max(8000, Math.ceil((mx + 500) / 1000) * 1000);
  }, [primaryPoints, comparePoints]);

  const speedTicks = useMemo(() => {
    const step = speedCeilingMph <= 150 ? 25 : 50;
    const out: number[] = [];
    for (let v = step; v < speedCeilingMph; v += step) out.push(v);
    return out;
  }, [speedCeilingMph]);

  const elevRange = useMemo(() => {
    if (!p4.showElevation) return { min: 0, max: 100 };
    let mn = Infinity;
    let mx = -Infinity;
    for (const p of primaryPoints) {
      if (p.z !== undefined) {
        if (p.z < mn) mn = p.z;
        if (p.z > mx) mx = p.z;
      }
    }
    if (!Number.isFinite(mn)) return { min: 0, max: 100 };
    return { min: mn - 2, max: Math.max(mn + 5, mx + 2) };
  }, [p4.showElevation, primaryPoints]);

  const deltaSeries = useMemo(() => {
    if (!comparePoints || comparePoints.length < 10) return [];
    return primaryPoints.map((p) => {
      const cp = findNearest(comparePoints, p.d);
      return { d: p.d, delta: cp ? p.t - cp.t : 0 };
    });
  }, [primaryPoints, comparePoints]);

  const maxAbsDelta = useMemo(() => {
    if (deltaSeries.length === 0) return 1;
    return Math.max(0.5, ...deltaSeries.map((x) => Math.abs(x.delta)));
  }, [deltaSeries]);

  // Memoize all SVG paths independent of hoverDist so hovering only moves the crosshair line
  const speedPaths = useMemo(
    () => ({
      primary: buildPath(
        primaryPoints,
        maxDist,
        W,
        110,
        (p) => kphToMph(p.spd),
        0,
        speedCeilingMph
      ),
      compare: comparePoints
        ? buildPath(
            comparePoints,
            maxDist,
            W,
            110,
            (p) => kphToMph(p.spd),
            0,
            speedCeilingMph
          )
        : "",
    }),
    [primaryPoints, comparePoints, maxDist, speedCeilingMph]
  );

  const deltaPath = useMemo(() => {
    if (deltaSeries.length === 0) return "";
    return deltaSeries
      .map((pt, i) => {
        const x = (pt.d / maxDist) * W;
        const y = 36 - (pt.delta / maxAbsDelta) * 30;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${Math.max(4, Math.min(68, y)).toFixed(1)}`;
      })
      .join(" ");
  }, [deltaSeries, maxDist, maxAbsDelta]);

  const pedalPaths = useMemo(
    () => ({
      primaryThr: buildPath(primaryPoints, maxDist, W, 84, (p) => p.thr, 0, 100),
      primaryBrk: buildPath(primaryPoints, maxDist, W, 84, (p) => p.brk, 0, 100),
      compareThr: comparePoints
        ? buildPath(comparePoints, maxDist, W, 84, (p) => p.thr, 0, 100)
        : "",
      compareBrk: comparePoints
        ? buildPath(comparePoints, maxDist, W, 84, (p) => p.brk, 0, 100)
        : "",
      clutch: charts.showClutch
        ? buildPath(primaryPoints, maxDist, W, 84, (p) => p.clt ?? 0, 0, 100)
        : "",
      handbrake: charts.showHandbrake
        ? buildPath(primaryPoints, maxDist, W, 84, (p) => p.hb ?? 0, 0, 100)
        : "",
    }),
    [primaryPoints, comparePoints, maxDist, charts.showClutch, charts.showHandbrake]
  );

  const panel4Geometry = useMemo(
    () => ({
      aeroSpans: p4.showAero
        ? buildMergedSpans(primaryPoints, maxDist, W, (p) => p.aero > 0, 1.5)
        : [],
      overtakeSpans: p4.showOvertake
        ? buildMergedSpans(primaryPoints, maxDist, W, (p) => p.ot > 0, 1.5)
        : [],
      absSpans: p4.showAbsTc
        ? buildMergedSpans(primaryPoints, maxDist, W, (p) => (p.abs ?? 0) > 0.01, 1.8)
        : [],
      tcSpans: p4.showAbsTc
        ? buildMergedSpans(primaryPoints, maxDist, W, (p) => (p.tc ?? 0) > 0.01, 1.8)
        : [],
      ersPath: p4.showErs
        ? buildPath(primaryPoints, maxDist, W, 76, (p) => p.ers, 0, 100)
        : "",
      elevPath: p4.showElevation
        ? buildPath(
            primaryPoints,
            maxDist,
            W,
            76,
            (p) => p.z ?? elevRange.min,
            elevRange.min,
            elevRange.max
          )
        : "",
      steerFallbackPath: p4.showSteeringFallback
        ? buildPath(primaryPoints, maxDist, W, 76, (p) => p.str, -1, 1)
        : "",
      rpmFallbackPath: p4.showRpmFallback
        ? buildPath(primaryPoints, maxDist, W, 76, (p) => p.rpm, 0, rpmCeiling)
        : "",
      gearPath: buildPath(primaryPoints, maxDist, W, 76, (p) => p.g, 0, p4.maxGear),
    }),
    [primaryPoints, maxDist, p4, elevRange, rpmCeiling]
  );

  const extraOptions = charts.extraChannelOptions;

  const extraChartsData = useMemo(() => {
    return extraOptions
      .filter((o) => activeExtras[o.id])
      .map((opt) => {
        let getter: (p: TracePoint) => number = () => 0;
        let minY = -1;
        let maxY = 1;
        if (opt.id === "steer") {
          getter = (p) => p.str;
          minY = -1;
          maxY = 1;
        } else if (opt.id === "rpm") {
          getter = (p) => p.rpm;
          minY = 0;
          maxY = rpmCeiling;
        } else if (opt.id === "gforce") {
          getter = (p) => p.gx;
          minY = -4;
          maxY = 4;
        } else if (opt.id === "psi") {
          getter = (p) => p.tp ?? 0;
          minY = 18;
          maxY = 34;
        } else if (opt.id === "brktemp") {
          getter = (p) => (p.bt ? cToF(p.bt) : 0);
          minY = 100;
          maxY = 1400;
        } else if (opt.id === "yaw") {
          getter = (p) => p.yaw ?? 0;
          minY = -45;
          maxY = 45;
        } else if (opt.id.startsWith("ext:")) {
          const key = opt.id.slice(4);
          const meta = caps.extra_channels?.find((e) => e.key === key);
          getter = (p) => p.extra?.[key] ?? 0;
          minY = meta ? meta.min : 0;
          maxY = meta ? Math.max(meta.min + 1, meta.max) : 100;
        }
        return {
          opt,
          minY,
          maxY,
          pathD: buildPath(primaryPoints, maxDist, W, 68, getter, minY, maxY),
          latGPathD:
            opt.id === "gforce"
              ? buildPath(primaryPoints, maxDist, W, 68, (p) => p.gy, minY, maxY)
              : "",
        };
      });
  }, [extraOptions, activeExtras, primaryPoints, maxDist, rpmCeiling, caps.extra_channels]);

  const hoveredPrimary = hoverDist !== null ? findNearest(primaryPoints, hoverDist) : null;
  const hoveredCompare =
    hoverDist !== null && comparePoints ? findNearest(comparePoints, hoverDist) : null;

  const handlePointer = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      pendingHoverDistRef.current = ratio * maxDist;
      if (hoverRafRef.current === null) {
        hoverRafRef.current = window.requestAnimationFrame(() => {
          hoverRafRef.current = null;
          onHoverDist(pendingHoverDistRef.current);
        });
      }
    },
    [maxDist, onHoverDist]
  );

  const handlePointerLeave = useCallback(() => {
    if (hoverRafRef.current !== null) {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    onHoverDist(null);
  }, [onHoverDist]);

  const hoverX = hoverDist !== null ? (hoverDist / maxDist) * W : null;

  return (
    <div className="space-y-2.5">
      {/* Live Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 font-mono text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-zinc-400">
            Dist:{" "}
            <strong className="text-zinc-100">
              {hoverDist !== null ? `${Math.round(hoverDist)}m` : "Hover chart"}
            </strong>
          </span>
          {hoveredPrimary && (
            <span className="text-emerald-400">
              {primaryLabel}: {kphToMph(hoveredPrimary.spd)} mph · Thr {hoveredPrimary.thr}% · Brk{" "}
              {hoveredPrimary.brk}% · G{hoveredPrimary.g}
              {charts.hasRpmData && hoveredPrimary.rpm > 0
                ? ` · ${hoveredPrimary.rpm.toLocaleString()} rpm`
                : ""}
              {p4.showAero && hoveredPrimary.aero > 0 ? ` · ${p4.aeroShortLabel}` : ""}
              {p4.showOvertake && hoveredPrimary.ot > 0 ? " · OT" : ""}
              {caps.has_abs_tc_channels && (hoveredPrimary.abs ?? 0) > 0.01 ? " · ABS" : ""}
              {caps.has_abs_tc_channels && (hoveredPrimary.tc ?? 0) > 0.01 ? " · TC" : ""}
              {charts.showHandbrake && (hoveredPrimary.hb ?? 0) >= 10
                ? ` · HB ${hoveredPrimary.hb}%`
                : ""}
              {caps.has_yaw && hoveredPrimary.yaw !== undefined ? ` · Slip ${hoveredPrimary.yaw}°` : ""}
              {charts.hasTpData && hoveredPrimary.tp !== undefined && hoveredPrimary.tp > 0
                ? ` · ${hoveredPrimary.tp} PSI`
                : ""}
              {charts.hasBtData && hoveredPrimary.bt !== undefined && hoveredPrimary.bt > 0
                ? ` · Brk ${cToF(hoveredPrimary.bt)}°F`
                : ""}
            </span>
          )}
        </div>
        {hoveredCompare && (
          <span className="text-amber-400">
            {compareLabel}: {kphToMph(hoveredCompare.spd)} mph · Δ{" "}
            {hoveredPrimary
              ? `${hoveredPrimary.t - hoveredCompare.t >= 0 ? "+" : ""}${(
                  hoveredPrimary.t - hoveredCompare.t
                ).toFixed(3)}s`
              : "--"}
          </span>
        )}
      </div>

      {/* 1. Speed Trace */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-zinc-200">Speed (mph)</span>
          <div className="flex items-center gap-3 text-[10px]">
            <span className="flex items-center gap-1 text-emerald-400">
              <span className="h-1.5 w-3 rounded bg-emerald-400" /> {primaryLabel}
            </span>
            {comparePoints && (
              <span className="flex items-center gap-1 text-amber-400">
                <span className="h-1.5 w-3 rounded bg-amber-400" /> {compareLabel}
              </span>
            )}
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} 110`}
          className="h-28 w-full cursor-crosshair select-none"
          onMouseMove={handlePointer}
          onMouseLeave={handlePointerLeave}
        >
          {speedTicks.map((v) => {
            const y = 110 - (v / speedCeilingMph) * 110;
            return (
              <g key={v}>
                <line x1={0} y1={y} x2={W} y2={y} stroke="#27272a" strokeDasharray="3 3" />
                <text x={4} y={y - 2} fill="#71717a" fontSize={9}>
                  {v}
                </text>
              </g>
            );
          })}
          {speedPaths.compare && (
            <path
              d={speedPaths.compare}
              fill="none"
              stroke="#f59e0b"
              strokeWidth={1.6}
              opacity={0.85}
            />
          )}
          <path d={speedPaths.primary} fill="none" stroke="#10b981" strokeWidth={2} />
          {hoverX !== null && (
            <line x1={hoverX} y1={0} x2={hoverX} y2={110} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />
          )}
        </svg>
      </div>

      {/* 2. Time Delta */}
      {deltaPath && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-zinc-200">
              Time Delta ({primaryLabel} vs {compareLabel})
            </span>
            <span className="text-[10px] text-zinc-400">Below 0 = {primaryLabel} faster</span>
          </div>
          <svg
            viewBox={`0 0 ${W} 72`}
            className="h-18 w-full cursor-crosshair select-none"
            onMouseMove={handlePointer}
            onMouseLeave={handlePointerLeave}
          >
            <line x1={0} y1={36} x2={W} y2={36} stroke="#3f3f46" strokeDasharray="4 3" />
            <path d={deltaPath} fill="none" stroke="#38bdf8" strokeWidth={1.8} />
            {hoverX !== null && (
              <line x1={hoverX} y1={0} x2={hoverX} y2={72} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />
            )}
          </svg>
        </div>
      )}

      {/* 3. Pedals */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-zinc-200">
            Pedals{charts.showHandbrake ? ", Handbrake" : ""}
            {charts.showClutch ? " & Clutch" : ""} (%)
          </span>
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-emerald-400">Throttle</span>
            <span className="text-rose-400">Brake</span>
            {charts.showClutch && <span className="text-sky-300">Clutch</span>}
            {charts.showHandbrake && <span className="text-amber-300">Handbrake</span>}
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} 84`}
          className="h-20 w-full cursor-crosshair select-none"
          onMouseMove={handlePointer}
          onMouseLeave={handlePointerLeave}
        >
          <line x1={0} y1={42} x2={W} y2={42} stroke="#27272a" strokeDasharray="3 3" />
          {pedalPaths.compareThr && (
            <>
              <path
                d={pedalPaths.compareThr}
                fill="none"
                stroke="#10b981"
                strokeWidth={1.1}
                strokeDasharray="3 3"
                opacity={0.45}
              />
              <path
                d={pedalPaths.compareBrk}
                fill="none"
                stroke="#fb7185"
                strokeWidth={1.1}
                strokeDasharray="3 3"
                opacity={0.45}
              />
            </>
          )}
          {pedalPaths.clutch && (
            <path d={pedalPaths.clutch} fill="none" stroke="#7dd3fc" strokeWidth={1.2} opacity={0.8} />
          )}
          {pedalPaths.handbrake && (
            <path
              d={pedalPaths.handbrake}
              fill="none"
              stroke="#fbbf24"
              strokeWidth={1.5}
              opacity={0.9}
            />
          )}
          <path d={pedalPaths.primaryThr} fill="none" stroke="#10b981" strokeWidth={1.8} />
          <path d={pedalPaths.primaryBrk} fill="none" stroke="#f43f5e" strokeWidth={1.8} />
          {hoverX !== null && (
            <line x1={hoverX} y1={0} x2={hoverX} y2={84} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />
          )}
        </svg>
      </div>

      {/* 4. Capability-Adaptive Panel 4 (merged spans) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
          <span className="truncate font-semibold text-zinc-200">{p4.title}</span>
          <div className="flex shrink-0 flex-wrap items-center gap-3 text-[10px]">
            {p4.legendItems.map((item) => (
              <span key={item.label} className={item.colorClass}>
                {item.label === "Elevation"
                  ? `Elev (${Math.round(elevRange.min)}–${Math.round(elevRange.max)}m)`
                  : item.label}
              </span>
            ))}
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} 76`}
          className="h-20 w-full cursor-crosshair select-none"
          onMouseMove={handlePointer}
          onMouseLeave={handlePointerLeave}
        >
          {panel4Geometry.aeroSpans.map((sp, i) => (
            <rect key={`a-${i}`} x={sp.x} y={0} width={sp.w} height={76} fill="#f59e0b" opacity={0.14} />
          ))}
          {panel4Geometry.overtakeSpans.map((sp, i) => (
            <rect key={`ot-${i}`} x={sp.x} y={0} width={sp.w} height={76} fill="#22d3ee" opacity={0.14} />
          ))}
          {panel4Geometry.absSpans.map((sp, i) => (
            <rect key={`abs-${i}`} x={sp.x} y={0} width={sp.w} height={38} fill="#f43f5e" opacity={0.28} />
          ))}
          {panel4Geometry.tcSpans.map((sp, i) => (
            <rect key={`tc-${i}`} x={sp.x} y={38} width={sp.w} height={38} fill="#f59e0b" opacity={0.28} />
          ))}
          {panel4Geometry.ersPath && (
            <path d={panel4Geometry.ersPath} fill="none" stroke="#a78bfa" strokeWidth={1.5} />
          )}
          {panel4Geometry.elevPath && (
            <path d={panel4Geometry.elevPath} fill="none" stroke="#6ee7b7" strokeWidth={1.5} />
          )}
          {panel4Geometry.steerFallbackPath && (
            <path
              d={panel4Geometry.steerFallbackPath}
              fill="none"
              stroke="#a78bfa"
              strokeWidth={1.3}
            />
          )}
          {panel4Geometry.rpmFallbackPath && (
            <path
              d={panel4Geometry.rpmFallbackPath}
              fill="none"
              stroke="#f59e0b"
              strokeWidth={1.3}
              opacity={0.85}
            />
          )}
          <path d={panel4Geometry.gearPath} fill="none" stroke="#38bdf8" strokeWidth={1.8} />
          {hoverX !== null && (
            <line x1={hoverX} y1={0} x2={hoverX} y2={76} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />
          )}
        </svg>
      </div>

      {/* Toggleable Extra Channel Pills */}
      {extraOptions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Channels:
          </span>
          {extraOptions.map((opt) => {
            const on = Boolean(activeExtras[opt.id]);
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => toggleExtra(opt.id)}
                className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium transition ${
                  on
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                    : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Rendered Toggleable Extra Charts */}
      {extraChartsData.map(({ opt, minY, maxY, pathD, latGPathD }) => (
        <div key={opt.id} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
          <div className="mb-1 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-zinc-200">{opt.label}</span>
            {opt.id === "gforce" && (
              <span className="text-[10px] text-zinc-400">
                <span className="text-orange-400">Long G</span> ·{" "}
                <span className="text-sky-400">Lat G</span>
              </span>
            )}
          </div>
          <svg
            viewBox={`0 0 ${W} 68`}
            className="h-16 w-full cursor-crosshair select-none"
            onMouseMove={handlePointer}
            onMouseLeave={handlePointerLeave}
          >
            {minY < 0 && maxY > 0 && (
              <line
                x1={0}
                y1={68 - ((0 - minY) / (maxY - minY)) * 68}
                x2={W}
                y2={68 - ((0 - minY) / (maxY - minY)) * 68}
                stroke="#3f3f46"
                strokeDasharray="3 3"
              />
            )}
            <path d={pathD} fill="none" stroke={opt.color} strokeWidth={1.6} />
            {latGPathD && <path d={latGPathD} fill="none" stroke="#38bdf8" strokeWidth={1.3} />}
            {hoverX !== null && (
              <line x1={hoverX} y1={0} x2={hoverX} y2={68} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />
            )}
          </svg>
        </div>
      ))}
    </div>
  );
};

export const TelemetryCharts = React.memo(TelemetryChartsInner);
TelemetryCharts.displayName = "TelemetryCharts";
