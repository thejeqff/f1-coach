import React, { useMemo, useState } from "react";
import type {
  RacingDiscipline,
  RegulationYear,
  SessionCapabilities,
  TracePoint,
} from "../../shared/types";
import { inferSessionCapabilities } from "../../shared/types";
import { cToF, kphToMph } from "../../shared/units";

interface TelemetryChartsProps {
  primaryPoints: TracePoint[];
  comparePoints?: TracePoint[];
  primaryLabel: string;
  compareLabel?: string;
  trackLengthM: number;
  regulationYear: RegulationYear;
  discipline?: RacingDiscipline;
  capabilities?: SessionCapabilities;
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
  discipline = "formula",
  capabilities,
  hoverDist,
  onHoverDist,
}) => {
  const caps = useMemo(
    () => capabilities ?? inferSessionCapabilities({ discipline, regulation_year: regulationYear }),
    [capabilities, discipline, regulationYear]
  );

  const [activeExtras, setActiveExtras] = useState<Record<string, boolean>>({});
  const toggleExtra = (id: string) =>
    setActiveExtras((prev) => ({ ...prev, [id]: !prev[id] }));

  const maxDist = useMemo(() => {
    const pMax = primaryPoints[primaryPoints.length - 1]?.d ?? 0;
    const cMax = comparePoints?.[comparePoints.length - 1]?.d ?? 0;
    return Math.max(trackLengthM || 1, pMax, cMax, 100);
  }, [primaryPoints, comparePoints, trackLengthM]);

  // Auto-scale Speed Y-axis to fit Formula (225+), GT3 (190), Rally (130), etc.
  const speedCeilingMph = useMemo(() => {
    let mx = 0;
    for (const p of primaryPoints) if (p.spd > mx) mx = p.spd;
    if (comparePoints) for (const p of comparePoints) if (p.spd > mx) mx = p.spd;
    const mphMax = kphToMph(mx);
    return Math.max(100, Math.ceil((mphMax + 12) / 25) * 25);
  }, [primaryPoints, comparePoints]);

  const speedTicks = useMemo(() => {
    const step = speedCeilingMph <= 150 ? 25 : 50;
    const out: number[] = [];
    for (let v = step; v < speedCeilingMph; v += step) out.push(v);
    return out;
  }, [speedCeilingMph]);

  const maxGear = Math.max(5, caps.max_gear || 6);
  const regNum = Number.parseInt(String(regulationYear || "2026"), 10);
  const isActiveAero = Number.isFinite(regNum) && regNum >= 2026 && caps.has_aero_drs;
  const W = 720;

  const elevRange = useMemo(() => {
    if (!caps.has_elevation) return { min: 0, max: 100 };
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
  }, [caps.has_elevation, primaryPoints]);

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

  const hoveredPrimary = hoverDist !== null ? findNearest(primaryPoints, hoverDist) : null;
  const hoveredCompare =
    hoverDist !== null && comparePoints ? findNearest(comparePoints, hoverDist) : null;

  const handlePointer = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onHoverDist(ratio * maxDist);
  };

  const hoverX = hoverDist !== null ? (hoverDist / maxDist) * W : null;

  const extraOptions = useMemo(() => {
    const opts: Array<{ id: string; label: string; color: string }> = [
      { id: "steer", label: "Steering", color: "#38bdf8" },
      { id: "gforce", label: "G-Forces", color: "#f97316" },
    ];
    if (caps.has_tyre_pressures) opts.push({ id: "psi", label: "Tyre PSI", color: "#34d399" });
    if (caps.has_brake_temps) opts.push({ id: "brktemp", label: "Brake Temp (°F)", color: "#fb7185" });
    if (caps.has_yaw) opts.push({ id: "yaw", label: "Slip Angle (°)", color: "#c084fc" });
    if (caps.extra_channels) {
      for (const ec of caps.extra_channels) {
        opts.push({ id: `ext:${ec.key}`, label: ec.unit ? `${ec.label} (${ec.unit})` : ec.label, color: "#facc15" });
      }
    }
    return opts;
  }, [caps]);

  const renderPanel4Header = () => {
    if (caps.has_ers) {
      return {
        title: `Gear, ERS Battery & ${isActiveAero ? "Active Aero (X-Mode)" : "DRS"}`,
        legend: (
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-sky-400">Gear (1-{maxGear})</span>
            <span className="text-violet-400">ERS %</span>
            <span className="text-amber-300">{isActiveAero ? "X-Mode" : "DRS"}</span>
          </div>
        ),
      };
    }
    if (caps.has_abs_tc_channels) {
      return {
        title: `Gear (1-${maxGear}) & Electronics (ABS / TC Intervention)`,
        legend: (
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-sky-400">Gear (1-{maxGear})</span>
            <span className="text-rose-400">ABS Active</span>
            <span className="text-amber-400">TC Active</span>
          </div>
        ),
      };
    }
    if (discipline === "rally" && caps.has_elevation) {
      return {
        title: `Gear (1-${maxGear}) & Stage Elevation Profile`,
        legend: (
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-sky-400">Gear (1-{maxGear})</span>
            <span className="text-emerald-300">
              Elev ({Math.round(elevRange.min)}–{Math.round(elevRange.max)}m)
            </span>
          </div>
        ),
      };
    }
    return {
      title: `Gear (1-${maxGear}) & Steering Input`,
      legend: (
        <div className="flex items-center gap-3 text-[10px]">
          <span className="text-sky-400">Gear (1-{maxGear})</span>
          <span className="text-violet-400">Steering</span>
        </div>
      ),
    };
  };

  const p4 = renderPanel4Header();

  return (
    <div className="space-y-2.5">
      {/* Live Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-[11px] font-mono">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-zinc-400">
            Dist: <strong className="text-zinc-100">{hoverDist !== null ? `${Math.round(hoverDist)}m` : "Hover chart"}</strong>
          </span>
          {hoveredPrimary && (
            <span className="text-emerald-400">
              {primaryLabel}: {kphToMph(hoveredPrimary.spd)} mph · Thr {hoveredPrimary.thr}% · Brk {hoveredPrimary.brk}% · G{hoveredPrimary.g}
              {caps.has_abs_tc_channels && (hoveredPrimary.abs ?? 0) > 0.01 ? " · ABS" : ""}
              {caps.has_abs_tc_channels && (hoveredPrimary.tc ?? 0) > 0.01 ? " · TC" : ""}
              {caps.has_handbrake && (hoveredPrimary.hb ?? 0) >= 10 ? ` · HB ${hoveredPrimary.hb}%` : ""}
              {caps.has_yaw && hoveredPrimary.yaw !== undefined ? ` · Slip ${hoveredPrimary.yaw}°` : ""}
              {caps.has_tyre_pressures && hoveredPrimary.tp !== undefined ? ` · ${hoveredPrimary.tp} PSI` : ""}
              {caps.has_brake_temps && hoveredPrimary.bt !== undefined && hoveredPrimary.bt > 0 ? ` · Brk ${cToF(hoveredPrimary.bt)}°F` : ""}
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
          {speedTicks.map((v) => {
            const y = 110 - (v / speedCeilingMph) * 110;
            return (
              <g key={v}>
                <line x1={0} y1={y} x2={W} y2={y} stroke="#27272a" strokeDasharray="3 3" />
                <text x={4} y={y - 2} fill="#71717a" fontSize={9}>{v}</text>
              </g>
            );
          })}
          {comparePoints && (
            <path
              d={buildPath(comparePoints, maxDist, W, 110, (p) => kphToMph(p.spd), 0, speedCeilingMph)}
              fill="none"
              stroke="#f59e0b"
              strokeWidth={1.6}
              opacity={0.85}
            />
          )}
          <path
            d={buildPath(primaryPoints, maxDist, W, 110, (p) => kphToMph(p.spd), 0, speedCeilingMph)}
            fill="none"
            stroke="#10b981"
            strokeWidth={2}
          />
          {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={110} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
        </svg>
      </div>

      {/* 2. Time Delta */}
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

      {/* 3. Pedals (Throttle, Brake + optional Clutch / Handbrake) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-zinc-200">
            Pedals{caps.has_handbrake ? ", Handbrake" : ""}{caps.has_clutch ? " & Clutch" : ""} (%)
          </span>
          <div className="flex items-center gap-3 text-[10px]">
            <span className="text-emerald-400">Throttle</span>
            <span className="text-rose-400">Brake</span>
            {caps.has_clutch && <span className="text-sky-300">Clutch</span>}
            {caps.has_handbrake && <span className="text-amber-300">Handbrake</span>}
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
                opacity={0.45}
              />
              <path
                d={buildPath(comparePoints, maxDist, W, 84, (p) => p.brk, 0, 100)}
                fill="none"
                stroke="#fb7185"
                strokeWidth={1.1}
                strokeDasharray="3 3"
                opacity={0.45}
              />
            </>
          )}
          {caps.has_clutch && (
            <path
              d={buildPath(primaryPoints, maxDist, W, 84, (p) => p.clt ?? 0, 0, 100)}
              fill="none"
              stroke="#7dd3fc"
              strokeWidth={1.2}
              opacity={0.8}
            />
          )}
          {caps.has_handbrake && (
            <path
              d={buildPath(primaryPoints, maxDist, W, 84, (p) => p.hb ?? 0, 0, 100)}
              fill="none"
              stroke="#fbbf24"
              strokeWidth={1.5}
              opacity={0.9}
            />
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

      {/* 4. Discipline-Adaptive Panel 4 */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
        <div className="mb-1 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-zinc-200">{p4.title}</span>
          {p4.legend}
        </div>
        <svg
          viewBox={`0 0 ${W} 76`}
          className="h-20 w-full cursor-crosshair select-none"
          onMouseMove={handlePointer}
          onMouseLeave={() => onHoverDist(null)}
        >
          {caps.has_aero_drs &&
            primaryPoints.map((p, i) => {
              if (p.aero <= 0) return null;
              const x = (p.d / maxDist) * W;
              const nextD = primaryPoints[i + 1]?.d ?? p.d + 10;
              const bw = Math.max(1.5, ((nextD - p.d) / maxDist) * W);
              return <rect key={`a-${i}`} x={x} y={0} width={bw} height={76} fill="#f59e0b" opacity={0.14} />;
            })}

          {caps.has_abs_tc_channels &&
            primaryPoints.map((p, i) => {
              const x = (p.d / maxDist) * W;
              const nextD = primaryPoints[i + 1]?.d ?? p.d + 10;
              const bw = Math.max(1.8, ((nextD - p.d) / maxDist) * W);
              const absOn = (p.abs ?? 0) > 0.01;
              const tcOn = (p.tc ?? 0) > 0.01;
              if (!absOn && !tcOn) return null;
              return (
                <g key={`el-${i}`}>
                  {absOn && <rect x={x} y={0} width={bw} height={38} fill="#f43f5e" opacity={0.28} />}
                  {tcOn && <rect x={x} y={38} width={bw} height={38} fill="#f59e0b" opacity={0.28} />}
                </g>
              );
            })}

          {caps.has_ers && (
            <path
              d={buildPath(primaryPoints, maxDist, W, 76, (p) => p.ers, 0, 100)}
              fill="none"
              stroke="#a78bfa"
              strokeWidth={1.5}
            />
          )}

          {!caps.has_ers && !caps.has_abs_tc_channels && discipline === "rally" && caps.has_elevation && (
            <path
              d={buildPath(primaryPoints, maxDist, W, 76, (p) => p.z ?? elevRange.min, elevRange.min, elevRange.max)}
              fill="none"
              stroke="#6ee7b7"
              strokeWidth={1.5}
            />
          )}

          {!caps.has_ers && !caps.has_abs_tc_channels && !(discipline === "rally" && caps.has_elevation) && (
            <path
              d={buildPath(primaryPoints, maxDist, W, 76, (p) => p.str, -1, 1)}
              fill="none"
              stroke="#a78bfa"
              strokeWidth={1.3}
            />
          )}

          <path
            d={buildPath(primaryPoints, maxDist, W, 76, (p) => p.g, 0, maxGear)}
            fill="none"
            stroke="#38bdf8"
            strokeWidth={1.8}
          />
          {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={76} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
        </svg>
      </div>

      {/* Toggleable Extra & Auto-Discovered Channel Pills */}
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mr-1">Channels:</span>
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

      {/* Rendered Toggleable Extra Charts */}
      {extraOptions
        .filter((o) => activeExtras[o.id])
        .map((opt) => {
          let getter: (p: TracePoint) => number = () => 0;
          let minY = -1;
          let maxY = 1;
          if (opt.id === "steer") {
            getter = (p) => p.str;
            minY = -1;
            maxY = 1;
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

          return (
            <div key={opt.id} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-2.5">
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <span className="font-semibold text-zinc-200">{opt.label}</span>
                {opt.id === "gforce" && (
                  <span className="text-[10px] text-zinc-400">
                    <span className="text-orange-400">Long G</span> · <span className="text-sky-400">Lat G</span>
                  </span>
                )}
              </div>
              <svg
                viewBox={`0 0 ${W} 68`}
                className="h-16 w-full cursor-crosshair select-none"
                onMouseMove={handlePointer}
                onMouseLeave={() => onHoverDist(null)}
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
                <path
                  d={buildPath(primaryPoints, maxDist, W, 68, getter, minY, maxY)}
                  fill="none"
                  stroke={opt.color}
                  strokeWidth={1.6}
                />
                {opt.id === "gforce" && (
                  <path
                    d={buildPath(primaryPoints, maxDist, W, 68, (p) => p.gy, minY, maxY)}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth={1.3}
                  />
                )}
                {hoverX !== null && <line x1={hoverX} y1={0} x2={hoverX} y2={68} stroke="#e4e4e7" strokeWidth={1} opacity={0.5} />}
              </svg>
            </div>
          );
        })}
    </div>
  );
};
