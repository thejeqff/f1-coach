import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTelemetryFile } from "../src/telemetry/registry";
import {
  ACC_SRT_COLUMNS,
  ACC_UDP_PROTO,
  ACC_UDP_VERSION,
  AccSessionState,
  decodeAccUdpPacket,
  isAccUdpPacket,
} from "../tools/acc-udp-protocol.mjs";
import { createF1RecorderController } from "../tools/f1-udp-recorder.mjs";

function makeAccPacket(overrides: Record<string, unknown> = {}) {
  return {
    proto: ACC_UDP_PROTO,
    v: ACC_UDP_VERSION,
    ts: 1735000000000,
    pkt: 1,
    status: 2, // ACC_LIVE
    session: 2, // Race
    sessionIdx: 0,
    car: "bmw_m4_gt3",
    track: "spa",
    trackLen: 7004,
    online: 0,
    penEn: 1,
    pitWinS: 20,
    pitWinE: 35,
    aidStab: 0,
    aidClt: 0,
    aidBlip: 0,
    lap: 0,
    lapDistN: 0.1,
    lapMs: 10000,
    valid: 1,
    pos: 5,
    flag: 7, // Green
    pen: 0,
    penType: 0,
    pit: 0,
    pitLim: 0,
    mandPit: 0,
    missPit: 1,
    ai: 0,
    tTemp: 32.5,
    aTemp: 21.0,
    rain: 0,
    grip: 2, // Optimum
    thr: 1.0,
    brk: 0.0,
    clt: 1.0, // ACC released clutch = 1.0
    str: -0.12,
    gear: 4,
    rpm: 7600,
    spd: 212.5,
    vel: [40, 0, 44],
    g: [0.8, 0.05, -0.4], // accG: [lat, vert, long]
    wpos: [120.5, 14.2, -310.8],
    abs: 0.0,
    tc: 0.0,
    tcLvl: 4,
    tcCut: 3,
    absLvl: 3,
    engMap: 1,
    bb: 0.54,
    fPad: 0,
    rPad: 0,
    tSet: 1,
    fuel: 45.2,
    kerb: 0.0,
    autoSh: 0,
    tP: [26.8, 26.7, 26.5, 26.6],
    tT: [88.5, 89.0, 84.2, 85.1],
    tW: [98.2, 98.0, 98.5, 98.4],
    bT: [390.0, 395.0, 310.0, 312.0],
    susp: [0.042, 0.041, 0.051, 0.05],
    slip: [0.02, 0.021, 0.018, 0.019],
    slipA: [0.03, 0.028, 0.022, 0.021],
    dmg: [0, 0, 0, 0, 0],
    ...overrides,
  };
}

function toBuf(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj));
}

describe("ACC UDP protocol & recorder", () => {
  it("detects and validates pwc-acc-shm JSON packets while rejecting F1 binary and bad JSON", () => {
    const valid = toBuf(makeAccPacket());
    expect(isAccUdpPacket(valid)).toBe(true);
    expect(decodeAccUdpPacket(valid)?.car).toBe("bmw_m4_gt3");

    // Binary F1 header (packetFormat = 2026 -> 0xEA, 0x07)
    const f1Header = new Uint8Array([0xea, 0x07, 26, 1, 0, 1, 6]);
    expect(isAccUdpPacket(f1Header)).toBe(false);
    expect(decodeAccUdpPacket(f1Header)).toBeNull();

    // Wrong proto/version
    expect(decodeAccUdpPacket(toBuf({ proto: "other", v: 1 }))).toBeNull();
    expect(decodeAccUdpPacket(toBuf({ proto: ACC_UDP_PROTO, v: 99 }))).toBeNull();

    // Truncated / malformed JSON
    expect(decodeAccUdpPacket(new TextEncoder().encode("{bad"))).toBeNull();
  });

  it("deduplicates identical pkt IDs, ignores non-LIVE status, and flags session changes", () => {
    const state = new AccSessionState();

    // Non-LIVE (menu/pause) ignored
    expect(state.ingestPacket(makeAccPacket({ status: 3, pkt: 1 })).row).toBeNull();

    // First LIVE packet emits a row matching ACC_SRT_COLUMNS length
    const r1 = state.ingestPacket(makeAccPacket({ pkt: 10 }));
    expect(r1.row).not.toBeNull();
    expect(r1.sessionChanged).toBe(false);
    expect(r1.row!.split("\t")).toHaveLength(ACC_SRT_COLUMNS.length);

    // Same pkt ID deduplicated
    expect(state.ingestPacket(makeAccPacket({ pkt: 10 })).row).toBeNull();

    // Track change triggers sessionChanged
    const r2 = state.ingestPacket(makeAccPacket({ pkt: 11, track: "monza" }));
    expect(r2.sessionChanged).toBe(true);
    expect(r2.row).not.toBeNull();
  });

  it("round-trips emitted ACC-<epoch>.csv through MultiSrtAdapter with full capabilities", async () => {
    const state = new AccSessionState();
    const lines: string[] = [ACC_SRT_COLUMNS.join("\t")];

    // Generate 1 full lap (150 samples at ~60Hz over 7004m Spa)
    const totalSamples = 150;
    for (let i = 0; i < totalSamples; i++) {
      const frac = i / (totalSamples - 1);
      const angle = frac * Math.PI * 2;
      const isBraking = i >= 60 && i <= 85;
      const pkt = makeAccPacket({
        pkt: i + 1,
        lap: 0,
        lapDistN: frac,
        lapMs: Math.round(frac * 138000),
        thr: isBraking ? 0.0 : 1.0,
        brk: isBraking ? 0.92 : 0.0,
        clt: 1.0, // released
        g: [Math.sin(angle) * 1.4, 0.02, isBraking ? 1.35 : -0.35],
        vel: [Math.cos(angle) * 45, 0, Math.sin(angle) * 45],
        wpos: [Math.cos(angle) * 600, Math.sin(angle) * 12, Math.sin(angle) * 450],
        abs: isBraking ? 0.5 : 0.0,
        tc: i > 95 && i < 110 ? 0.4 : 0.0,
        tcLvl: i >= 100 ? 3 : 4, // verify setup change event
        tP: [26.8, 26.9, 26.4, 26.5],
        tT: [89.0, 90.5, 84.5, 85.0],
        bT: [isBraking ? 520 : 380, isBraking ? 525 : 385, 310, 315],
        susp: [0.045, 0.043, 0.052, 0.05],
      });
      const res = state.ingestPacket(pkt);
      if (res.row) lines.push(res.row);
    }

    const csv = lines.join("\n") + "\n";
    const file = new File([csv], "ACC-1735000000000.csv", { type: "text/csv" });
    const { payload } = await parseTelemetryFile({ file });

    expect(payload.sim).toBe("acc");
    expect(payload.discipline).toBe("gt");
    expect(payload.track_city.toLowerCase()).toContain("spa");
    expect(payload.car_id.toLowerCase()).toContain("bmw");
    expect(payload.session_type).toBe("SPRINT");
    expect(payload.laps.length).toBeGreaterThanOrEqual(1);
    expect(payload.capabilities?.has_tyre_temps).toBe(true);
    expect(payload.capabilities?.has_tyre_pressures).toBe(true);
    expect(payload.capabilities?.has_brake_temps).toBe(true);
    expect(payload.capabilities?.has_abs_tc_channels).toBe(true);
    expect(payload.events.some((e) => e.category === "SETUP" && e.message.includes("TC level"))).toBe(true);
  });

  it("records ACC packets in the unified controller and saves ACC-<epoch>.csv on stop", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-acc-udp-"));
    try {
      const ctrl = createF1RecorderController({
        out: tmpDir,
        port: 0,
        controlPort: 0,
        noControl: true,
        idleMs: 15000,
      });

      for (let i = 0; i < 125; i++) {
        ctrl.handleMessage(toBuf(makeAccPacket({ pkt: i + 1, lapDistN: i / 125, lapMs: i * 16 })));
      }

      const midStatus = ctrl.getStatus();
      expect(midStatus.recording).toBe(true);
      expect(midStatus.game).toBe("Assetto Corsa Competizione");
      expect(midStatus.track).toBe("spa");
      expect(midStatus.rows).toBe(125);
      expect(midStatus.file).toMatch(/^ACC-\d+\.csv$/);

      await ctrl.stopListening("test complete");
      await new Promise((r) => setTimeout(r, 80));

      const files = fs.readdirSync(tmpDir);
      expect(files.some((f) => /^ACC-\d+\.csv$/.test(f))).toBe(true);
      await ctrl.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
