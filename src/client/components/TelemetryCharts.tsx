import React, { useMemo } from "react";
import type { RegulationYear, TracePoint } from "../../shared/types";
import { kphToMph } from "../../shared/units";

interface TelemetryChartsProps {
  primaryPoints: TracePoint[];
  comparePoints?: TracePoint[];
  primaryLabel: string;
  compareLabel?: string;
  trackLengthM: number;
  regulationYear: RegulationYear;
  hoverDist: number | null;
  onHoverDist: (d: number | null) => void;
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

export const TelemetryCharts: React.FC<TelemetryChartsProps> = ({
  primaryPoints,
  comparePoints,
  primaryLabel,
  compareLabel,
  trackLengthM,
  regulationYear,
  hoverDist,
  onHoverDist,
}) => {
  const maxDist = useMemo(() => {
    const pMax = primaryPoints[primaryPoints.length - 1]?.d ?? 0;
    const cMax = comparePoints?.[comparePoints.length - 1]?.d ?? 0;
    return Math.max(trackLengthM || 1, pMax, cMax, 100);
  }, [primaryPoints, comparePoints, trackLengthM]);

  const W = 720;

  const deltaSeries = useMemo(() => {
    if (!comparePoints || comparePoints.length < 10) return [];
    return primaryPoints.map((p) => {
      const cp = findNearest(comparePoints, p.d);
      return {
        d: p.d,
        delta: cp ? p.t - cp.t : 0,
      };
    });
  }, [primaryPoints, comparePoints]);

  const maxAbsDelta = useMemo(() => {
    if (deltaSeries.length === 0) return 1;
    return Math.max(0.5, ...deltaSeries.map((x) => Math.abs(x.delta)));
  }, [deltaSeries]);

  const hoveredPrimary = hoverDist !== null ? findNearest(primaryPoints, hoverDist) : null;
  const hoveredCompare =
    hoverDist !== null && comparePoints ? findNearest(comparePoints, hoverDist) : null;

  const handlePointer = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onHoverDist(ratio * maxDist);
  };

  const hoverX = hoverDist !== null ? (hoverDist / maxDist) * W : null;

  return (
    <div className="space-y-2.5">
      {/* Live Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-[11px] font-mono">
        <div className="flex items-center gap-3">
          <span className="text-zinc-400">
            Dist: <strong className="text-zinc-100">{hoverDist !== null ? `${Math.round(hoverDist)}m` : "Hover chart"}</strong>
          </span>
          {hoveredPrimary && (
            <span className="text-emerald-400">
              {primaryLabel}: {kphToMph(hoveredPrimary.spd)} mph · Thr {hoveredPrimary.thr}% · Brk {hoveredPrimary.brk}% · G{hoveredPrimary.g}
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
          onMouseLeave={() => onHoverDist(null)}
        >
          {[60, 120, 180].map((v) => {
            const y = 110 - (v / 225) * 110;
            return (
              <g key={v}>
                <line x1={0} y1={y} x2={W} y2={y} stroke="#27272a" strokeDasharray="3 3" />
                <text x={4} y={y - 2} fill="#71717a" fontSize={9}>{v}</text>
              </g>
            );
          })}
          {comparePoints && (
            <path
              d={buildPath(comparePoints, maxDist, W, 110, (p) => kphToMph(p.spd), 0, 225)}
              fill="none"
              stroke="#f59e0b"
              strokeWidth={1.6}
              opacity={0.85}
            />
          )}
          <path
            d={buildPath(primaryPoints, maxDist, W, 110, (p) => kphToMph(p.spd), 0, 225)}
            fill="none"
            stroke="#10b981"
            strokeWidth={2}
          />
          {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={110} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
        </svg>
      </div>

      {/* 2. Time Delta (only when comparing 2 laps) */}
      {deltaSeries.length > 0 && (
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
            onMouseLeave={() => onHoverDist(null)}
          >
            <line x1={0} y1={36} x2={W} y2={36} stroke="#3f3f46" strokeDasharray="4 3" />
            <path
              d={deltaSeries
                .map((pt, i) => {
                  const x = (pt.d / maxDist) * W;
                  const y = 36 - (pt.delta / maxAbsDelta) * 30;
                  return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${Math.max(4, Math.min(68, y)).toFixed(1)}`;
                })
                .join(" ")}
              fill="none"
              stroke="#38bdf8"
              strokeWidth={1.8}
            />
            {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={72} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
          </svg>
        </div>
      )}

      {/* 3. Throttle & Brake */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-zinc-200">Throttle & Brake (%)</span>
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-emerald-400">Throttle</span>
            <span className="text-rose-400">Brake</span>
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} 84`}
          className="h-20 w-full cursor-crosshair select-none"
          onMouseMove={handlePointer}
          onMouseLeave={() => onHoverDist(null)}
        >
          <line x1={0} y1={42} x2={W} y2={42} stroke="#27272a" strokeDasharray="3 3" />
          {comparePoints && (
            <>
              <path
                d={buildPath(comparePoints, maxDist, W, 84, (p) => p.thr, 0, 100)}
                fill="none"
                stroke="#10b981"
                strokeWidth={1.1}
                strokeDasharray="3 3"
                opacity={0.5}
              />
              <path
                d={buildPath(comparePoints, maxDist, W, 84, (p) => p.brk, 0, 100)}
                fill="none"
                stroke="#fb7185"
                strokeWidth={1.1}
                strokeDasharray="3 3"
                opacity={0.5}
              />
            </>
          )}
          <path
            d={buildPath(primaryPoints, maxDist, W, 84, (p) => p.thr, 0, 100)}
            fill="none"
            stroke="#10b981"
            strokeWidth={1.8}
          />
          <path
            d={buildPath(primaryPoints, maxDist, W, 84, (p) => p.brk, 0, 100)}
            fill="none"
            stroke="#f43f5e"
            strokeWidth={1.8}
          />
          {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={84} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
        </svg>
      </div>

      {/* 4. Gear, ERS & Active Aero / DRS */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-zinc-200">
            Gear, ERS Battery & {regulationYear === "2026" ? "Active Aero (X-Mode)" : "DRS"}
          </span>
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-sky-400">Gear (1-8)</span>
            <span className="text-violet-400">ERS %</span>
            <span className="text-amber-300">{regulationYear === "2026" ? "X-Mode" : "DRS"}</span>
          </div>
        </div>
        <svg
          viewBox={`0 0 ${W} 76`}
          className="h-20 w-full cursor-crosshair select-none"
          onMouseMove={handlePointer}
          onMouseLeave={() => onHoverDist(null)}
        >
          {/* Active Aero / DRS shaded bars */}
          {primaryPoints.map((p, i) => {
            if (p.aero <= 0) return null;
            const x = (p.d / maxDist) * W;
            const nextD = primaryPoints[i + 1]?.d ?? p.d + 10;
            const bw = Math.max(1.5, ((nextD - p.d) / maxDist) * W);
            return <rect key={i} x={x} y={0} width={bw} height={76} fill="#f59e0b" opacity={0.14} />;
          })}
          <path
            d={buildPath(primaryPoints, maxDist, W, 76, (p) => p.ers, 0, 100)}
            fill="none"
            stroke="#a78bfa"
            strokeWidth={1.5}
          />
          <path
            d={buildPath(primaryPoints, maxDist, W, 76, (p) => p.g, 0, 8)}
            fill="none"
            stroke="#38bdf8"
            strokeWidth={1.8}
          />
          {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={76} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
        </svg>
      </div>
    </div>
  );
};
