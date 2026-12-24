import React, { useCallback, useEffect, useMemo, useRef } from "react";
import type { ResolvedSimUiConfig } from "../../shared/simUiConfig";
import type {
  CornerMetric,
  SessionCapabilities,
  SessionFormat,
  TracePoint,
} from "../../shared/types";
import { kphToMph } from "../../shared/units";

interface TrackMapProps {
  points: TracePoint[];
  corners: CornerMetric[];
  hoverDist: number | null;
  onHoverDist: (d: number | null) => void;
  trackCity: string;
  sessionFormat?: SessionFormat;
  capabilities?: SessionCapabilities;
  uiConfig?: ResolvedSimUiConfig;
}

function speedToColor(spd: number, minSpd: number, maxSpd: number): string {
  const ratio = Math.max(0, Math.min(1, (spd - minSpd) / Math.max(1, maxSpd - minSpd)));
  if (ratio < 0.35) return "#38bdf8";
  if (ratio < 0.7) return "#10b981";
  return "#f59e0b";
}

const TrackMapInner: React.FC<TrackMapProps> = ({
  points,
  corners,
  hoverDist,
  onHoverDist,
  trackCity,
  sessionFormat = "circuit",
  capabilities,
  uiConfig,
}) => {
  const isStage = sessionFormat === "stage";
  const isReconstructed = Boolean((uiConfig?.capabilities ?? capabilities)?.gps_reconstructed);
  const readoutMode =
    uiConfig?.trackMapReadout ??
    (capabilities?.has_ers
      ? "ers"
      : capabilities?.has_abs_tc_channels
        ? "abs_tc"
        : capabilities?.has_elevation
          ? "elevation"
          : "throttle");

  const hoverRafRef = useRef<number | null>(null);
  const pendingDistRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) {
        window.cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
    };
  }, []);

  const geom = useMemo(() => {
    const valid = points.filter(
      (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== 0 || p.y !== 0)
    );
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

    const projected = valid.map((p) => ({
      ...p,
      sx: offsetX + (p.x - minX) * scale,
      sy: height - (offsetY + (p.y - minY) * scale),
    }));

    const outlinePoints = projected
      .map((p) => `${p.sx.toFixed(1)},${p.sy.toFixed(1)}`)
      .join(" ");

    // Group consecutive same-color speed segments into batched <path> strings (~20 nodes instead of ~650 <line>s)
    const colorPaths: Array<{ color: string; d: string }> = [];
    let currentColor = "";
    let currentParts: string[] = [];
    for (let i = 1; i < projected.length; i++) {
      const prev = projected[i - 1];
      const curr = projected[i];
      const color = speedToColor(curr.spd, minSpd, maxSpd);
      if (color !== currentColor) {
        if (currentParts.length > 0) {
          colorPaths.push({ color: currentColor, d: currentParts.join(" ") });
        }
        currentColor = color;
        currentParts = [
          `M${prev.sx.toFixed(1)},${prev.sy.toFixed(1)}`,
          `L${curr.sx.toFixed(1)},${curr.sy.toFixed(1)}`,
        ];
      } else {
        currentParts.push(`L${curr.sx.toFixed(1)},${curr.sy.toFixed(1)}`);
      }
    }
    if (currentParts.length > 0) {
      colorPaths.push({ color: currentColor, d: currentParts.join(" ") });
    }

    return { projected, outlinePoints, colorPaths, width, height, minSpd, maxSpd };
  }, [points]);

  const cornerMarkers = useMemo(() => {
    if (!geom) return [];
    return corners.slice(0, 18).map((c) => {
      let best = geom.projected[0];
      let bestDiff = Math.abs(best.d - c.apex_dist_m);
      for (const p of geom.projected) {
        const diff = Math.abs(p.d - c.apex_dist_m);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = p;
        }
      }
      return { cornerIndex: c.corner_index, apexDist: c.apex_dist_m, sx: best.sx, sy: best.sy };
    });
  }, [geom, corners]);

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

  const handleSvgMouseMove = useCallback(
    (e: React.MouseEvent<SVGSVGElement>) => {
      if (!geom) return;
      const svg = e.currentTarget;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const mx = ((e.clientX - rect.left) / rect.width) * geom.width;
      const my = ((e.clientY - rect.top) / rect.height) * geom.height;

      let bestDist = geom.projected[0].d;
      let bestD2 = Infinity;
      for (const p of geom.projected) {
        const dx = p.sx - mx;
        const dy = p.sy - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestDist = p.d;
        }
      }
      pendingDistRef.current = bestD2 <= 22 * 22 ? bestDist : null;
      if (hoverRafRef.current === null) {
        hoverRafRef.current = window.requestAnimationFrame(() => {
          hoverRafRef.current = null;
          onHoverDist(pendingDistRef.current);
        });
      }
    },
    [geom, onHoverDist]
  );

  const handleSvgLeave = useCallback(() => {
    if (hoverRafRef.current !== null) {
      window.cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
    onHoverDist(null);
  }, [onHoverDist]);

  if (!geom) {
    return (
      <div className="flex h-52 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/50 text-xs text-zinc-500">
        No map coordinates in this {isStage ? "stage run" : "lap"}
      </div>
    );
  }

  const endPt = geom.projected[geom.projected.length - 1];

  return (
    <div className="relative rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="mb-1 flex items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-semibold tracking-wide text-zinc-200">
            {trackCity} {isStage ? "Stage Map" : "Circuit Map"}
          </span>
          {isReconstructed && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-300">
              Est. map
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[10px] text-zinc-400">
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-sky-400" />
            Slow
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            Mid
          </span>
          <span className="flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            Fast
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${geom.width} ${geom.height}`}
        className="h-48 w-full cursor-crosshair select-none"
        onMouseMove={handleSvgMouseMove}
        onMouseLeave={handleSvgLeave}
      >
        <polyline
          fill="none"
          stroke="#27272a"
          strokeWidth={7}
          strokeLinejoin="round"
          strokeLinecap="round"
          points={geom.outlinePoints}
        />

        {geom.colorPaths.map((seg, i) => (
          <path
            key={i}
            d={seg.d}
            fill="none"
            stroke={seg.color}
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}

        {/* Start marker */}
        <circle
          cx={geom.projected[0].sx}
          cy={geom.projected[0].sy}
          r={4.5}
          fill={isStage ? "#34d399" : "#ffffff"}
          stroke="#09090b"
          strokeWidth={1.5}
        />

        {/* Finish marker for point-to-point stages */}
        {isStage && endPt && (
          <rect
            x={endPt.sx - 4}
            y={endPt.sy - 4}
            width={8}
            height={8}
            rx={1.5}
            fill="#f43f5e"
            stroke="#09090b"
            strokeWidth={1.5}
          />
        )}

        {cornerMarkers.map((cm) => (
          <circle
            key={cm.cornerIndex}
            cx={cm.sx}
            cy={cm.sy}
            r={2.3}
            fill="#e4e4e7"
            opacity={0.85}
          />
        ))}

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
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-zinc-400">
          <span>Dist: {Math.round(activePoint.d)}m</span>
          <span className="text-emerald-400">{kphToMph(activePoint.spd)} mph</span>
          <span>G{activePoint.g}</span>
          {readoutMode === "ers" ? (
            <span>ERS {activePoint.ers}%</span>
          ) : readoutMode === "abs_tc" ? (
            <span>
              {(activePoint.abs ?? 0) > 0.01 ? "ABS " : ""}
              {(activePoint.tc ?? 0) > 0.01 ? "TC" : (activePoint.abs ?? 0) <= 0.01 ? "Clean" : ""}
            </span>
          ) : readoutMode === "elevation" && activePoint.z !== undefined ? (
            <span>Elev {Math.round(activePoint.z)}m</span>
          ) : readoutMode === "rpm" && activePoint.rpm > 0 ? (
            <span>{activePoint.rpm.toLocaleString()} rpm</span>
          ) : (
            <span>Thr {activePoint.thr}%</span>
          )}
        </div>
      )}
    </div>
  );
};

export const TrackMap = React.memo(TrackMapInner);
TrackMap.displayName = "TrackMap";
