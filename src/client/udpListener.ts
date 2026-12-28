export const DEFAULT_UDP_CONTROL_URL = "http://127.0.0.1:20778";

export interface UdpListenerStatus {
  ok: boolean;
  listening: boolean;
  recording: boolean;
  /** F1 session held open while the game is paused / in garage menus (no UDP), or paused via overlay. */
  paused?: boolean;
  /** Manually paused CSV recording from overlay while live telemetry keeps streaming. */
  manualPaused?: boolean;
  udpPort: number;
  controlPort: number | null;
  outDir: string;
  game: string;
  packetFormat: number | null;
  track: string | null;
  rows: number;
  file: string | null;
  lastPacketAt: number | null;
  savedCount: number;
  lastSavedFile: string | null;
  error: string | null;
}

async function requestControl(
  path: string,
  method: "GET" | "POST",
  baseUrl = DEFAULT_UDP_CONTROL_URL,
  timeoutMs = 1500
): Promise<UdpListenerStatus> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      signal: ctrl.signal,
    });
    const data = (await res.json()) as UdpListenerStatus;
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

export function fetchUdpListenerStatus(
  baseUrl = DEFAULT_UDP_CONTROL_URL
): Promise<UdpListenerStatus> {
  return requestControl("/status", "GET", baseUrl);
}

export function startUdpListener(
  baseUrl = DEFAULT_UDP_CONTROL_URL
): Promise<UdpListenerStatus> {
  return requestControl("/start", "POST", baseUrl, 3000);
}

export function stopUdpListener(
  baseUrl = DEFAULT_UDP_CONTROL_URL
): Promise<UdpListenerStatus> {
  return requestControl("/stop", "POST", baseUrl, 3000);
}

export function pauseUdpRecording(
  baseUrl = DEFAULT_UDP_CONTROL_URL
): Promise<UdpListenerStatus> {
  return requestControl("/pause", "POST", baseUrl, 3000);
}

export function resumeUdpRecording(
  baseUrl = DEFAULT_UDP_CONTROL_URL
): Promise<UdpListenerStatus> {
  return requestControl("/resume", "POST", baseUrl, 3000);
}
