export const DEFAULT_OVERLAY_WIDTH = 560;
export const DEFAULT_OVERLAY_HEIGHT = 940;
export const DEFAULT_MARGIN_X = 16;

export const DEFAULT_OVERLAY_CONFIG = {
  opacity: 0.6,
  units: "imperial", // "imperial" (°F / lbs) | "metric" (°C / kg)
  x: null,
  y: null,
  locked: false,
  controlUrl: "http://127.0.0.1:20778",
};

/**
 * Clamp overlay opacity into a safe readable range [0.20, 1.00].
 */
export function clampOpacity(value, fallback = DEFAULT_OVERLAY_CONFIG.opacity) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.max(0.2, Math.min(1.0, num)) * 100) / 100;
}

/**
 * Compute full left-center coordinates inside the given display workArea.
 */
export function computeLeftCenterBounds(
  workArea,
  windowSize = { width: DEFAULT_OVERLAY_WIDTH, height: DEFAULT_OVERLAY_HEIGHT },
  marginX = DEFAULT_MARGIN_X
) {
  const areaX = Number(workArea?.x ?? 0);
  const areaY = Number(workArea?.y ?? 0);
  const areaW = Math.max(0, Number(workArea?.width ?? 1920));
  const areaH = Math.max(0, Number(workArea?.height ?? 1080));
  const w = Math.max(100, Number(windowSize?.width ?? DEFAULT_OVERLAY_WIDTH));
  const h = Math.max(100, Number(windowSize?.height ?? DEFAULT_OVERLAY_HEIGHT));

  const x = Math.round(areaX + Math.min(marginX, Math.max(0, areaW - w)));
  const y = Math.round(areaY + Math.max(0, (areaH - h) / 2));
  return { x, y, width: w, height: h };
}

/**
 * Clamp a saved window position so it always remains visible on screen.
 */
export function clampWindowPosition(
  pos,
  workArea,
  windowSize = { width: DEFAULT_OVERLAY_WIDTH, height: DEFAULT_OVERLAY_HEIGHT }
) {
  const areaX = Number(workArea?.x ?? 0);
  const areaY = Number(workArea?.y ?? 0);
  const areaW = Math.max(0, Number(workArea?.width ?? 1920));
  const areaH = Math.max(0, Number(workArea?.height ?? 1080));
  const w = Math.max(100, Number(windowSize?.width ?? DEFAULT_OVERLAY_WIDTH));
  const h = Math.max(100, Number(windowSize?.height ?? DEFAULT_OVERLAY_HEIGHT));

  const maxX = areaX + Math.max(0, areaW - w);
  const maxY = areaY + Math.max(0, areaH - h);

  const x = Math.round(Math.max(areaX, Math.min(maxX, Number(pos?.x ?? areaX))));
  const y = Math.round(Math.max(areaY, Math.min(maxY, Number(pos?.y ?? areaY))));
  return { x, y };
}

/**
 * Sanitize persisted user config with defaults.
 */
export function normalizeOverlayConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    opacity: clampOpacity(src.opacity, DEFAULT_OVERLAY_CONFIG.opacity),
    units: src.units === "metric" ? "metric" : "imperial",
    x: typeof src.x === "number" && Number.isFinite(src.x) ? Math.round(src.x) : null,
    y: typeof src.y === "number" && Number.isFinite(src.y) ? Math.round(src.y) : null,
    locked: Boolean(src.locked),
    controlUrl:
      typeof src.controlUrl === "string" && /^https?:\/\//i.test(src.controlUrl)
        ? src.controlUrl.replace(/\/+$/, "")
        : DEFAULT_OVERLAY_CONFIG.controlUrl,
  };
}
