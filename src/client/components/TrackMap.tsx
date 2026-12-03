import React, { useMemo } from "react";
import type { CornerMetric, TracePoint } from "../../shared/types";
import { kphToMph } from "../../shared/units";

interface TrackMapProps {
  points: TracePoint[];
  corners: CornerMetric[];
  hoverDist: number | null;
  onHoverDist: (d: number | null) => void;
  trackCity: string;
}

function speedToColor(spd: number, minSpd: number, maxSpd: number): string {
  const ratio = Math.max(0, Math.min(1, (spd - minSpd) / Math.max(1, maxSpd - minSpd)));
  if (ratio < 0.35) return "#38bdf8"; // slow corner - sky
  if (ratio < 0.7) return "#10b981"; // medium - emerald
  return "#f59e0b"; // high speed straight - amber
}

export const TrackMap: React.FC<TrackMapProps> = ({
  points,
  corners,
  hoverDist,
  onHoverDist,
  trackCity,
}) => {
  const geom = useMemo(() => {
    const valid = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== 0 || p.y !== 0));
    if (valid.length < 10) return null;

    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity,
      minSpd = Infinity,
      maxSpd = -Infinity;

    for (const p of valid) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      if (p.spd < minSpd) minSpd = p.spd;
      if (p.spd > maxSpd) maxSpd = p.spd;
    }

    const pad = 24;
    const width = 320;
    const height = 220;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
    const offsetX = (width - spanX * scale) / 2;
    const offsetY = (height - spanY * scale) / 2;

    const project = (x: number, y: number) => ({
      sx: offsetX + (x - minX) * scale,
      sy: height - (offsetY + (y - minY) * scale),
    });

    const projected = valid.map((p) => ({ ...p, ...project(p.x, p.y) }));
    return { projected, width, height, minSpd, maxSpd };
  }, [points]);

  const activePoint = useMemo(() => {
    if (!geom || hoverDist === null) return null;
    let best = geom.projected[0];
    let bestDiff = Math.abs(best.d - hoverDist);
    for (const p of geom.projected) {
      const diff = Math.abs(p.d - hoverDist);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = p;
      }
    }
    return best;
  }, [geom, hoverDist]);

  if (!geom) {
    return (
      <div className="flex h-52 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/50 text-xs text-zinc-500">
        No GPS coordinates in this lap
      </div>
    );
  }

  return (
    <div className="relative rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className="font-semibold tracking-wide text-zinc-200">{trackCity} Circuit Map</span>
        <div className="flex items-center gap-2 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-400" />Slow</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" />Mid</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" />Fast</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${geom.width} ${geom.height}`}
        className="h-48 w-full select-none"
        onMouseLeave={() => onHoverDist(null)}
      >
        {/* Base dark track outline */}
        <polyline
          fill="none"
          stroke="#27272a"
          strokeWidth={7}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={geom.projected.map((p) => `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`).join(" ")}
        />

        {/* Speed-colored segments */}
        {geom.projected.slice(1).map((p, i) => {
          const prev = geom.projected[i];
          return (
            <line
              key={i}
              x1={prev.sx}
              y1={prev.sy}
              x2={p.sx}
              y2={p.sy}
              stroke={speedToColor(p.spd, geom.minSpd, geom.maxSpd)}
              strokeWidth={3}
              strokeLinecap="round"
              className="cursor-pointer"
              onMouseEnter={() => onHoverDist(p.d)}
            />
          );
        })}

        {/* Start/Finish marker */}
        <circle
          cx={geom.projected[0].sx}
          cy={geom.projected[0].sy}
          r={4.5}
          fill="#ffffff"
          stroke="#09090b"
          strokeWidth={1.5}
        />

        {/* Corner apex markers */}
        {corners.slice(0, 12).map((c) => {
          const pt = geom.projected.reduce((best, p) =>
            Math.abs(p.d - c.apex_dist_m) < Math.abs(best.d - c.apex_dist_m) ? p : best
          );
          return (
            <g
              key={c.corner_index}
              className="cursor-pointer"
              onMouseEnter={() => onHoverDist(c.apex_dist_m)}
            >
              <circle cx={pt.sx} cy={pt.sy} r={2.5} fill="#e4e4e7" opacity={0.85} />
            </g>
          );
        })}

        {/* Synchronized live hover dot */}
        {activePoint && (
          <g>
            <circle cx={activePoint.sx} cy={activePoint.sy} r={8} fill="#10b981" opacity={0.25} />
            <circle
              cx={activePoint.sx}
              cy={activePoint.sy}
              r={4.5}
              fill="#34d399"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          </g>
        )}
      </svg>

      {activePoint && (
        <div className="mt-1 flex items-center justify-between text-[11px] font-mono text-zinc-400">
          <span>Dist: {Math.round(activePoint.d)}m</span>
          <span className="text-emerald-400">{kphToMph(activePoint.spd)} mph</span>
          <span>G{activePoint.g}</span>
          <span>ERS {activePoint.ers}%</span>
        </div>
      )}
    </div>
  );
};
