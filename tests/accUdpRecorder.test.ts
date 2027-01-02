import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTelemetryFile } from "../src/telemetry/registry";
import {
  ACC_MIN_LAP_COVERAGE_PCT,
  ACC_SRT_COLUMNS,
  ACC_UDP_PROTO,
  ACC_UDP_VERSION,
  AccSessionState,
  decodeAccUdpPacket,
  filterShortAccLapsInCsvFile,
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

  it("resolves Misano 0m spline length to 4226m, dynamically calibrates unknown tracks, and avoids NaN on omitted fields", async () => {
    const state = new AccSessionState();
    const lines: string[] = [ACC_SRT_COLUMNS.join("\t")];
    const colIdx = (name: string) => ACC_SRT_COLUMNS.indexOf(name);

    // Build 1 full Misano lap with trackLen: 0 and omitted grip/penEn
    const total = 150;
    for (let i = 0; i < total; i++) {
      const frac = i / (total - 1);
      const angle = frac * Math.PI * 2;
      const isCorner = i >= 50 && i <= 80;
      const speedMs = isCorner ? 22 + Math.abs(i - 65) * 1.8 : 55;
      const pkt = makeAccPacket({
        pkt: i + 1,
        track: "misano",
        trackLen: 0,
        lap: 0,
        lapDistN: frac,
        lapMs: Math.round(frac * 102000),
        grip: undefined,
        penEn: undefined,
        rainTyres: 0,
        thr: isCorner ? 0.0 : 1.0,
        brk: isCorner ? 0.9 : 0.0,
        str: isCorner ? 0.35 : 0.0,
        spd: speedMs * 3.6,
        g: [isCorner ? 1.5 : 0.1, 0.0, isCorner ? 1.4 : -0.35],
        vel: [Math.cos(angle) * speedMs, 0, Math.sin(angle) * speedMs],
        tcLvl: i === 100 ? 2 : 4,
      });
      const res = state.ingestPacket(pkt);
      if (res.row) {
        const cols = res.row.split("\t");
        expect(cols).not.toContain("NaN");
        expect(Number(cols[colIdx("trackLength")])).toBe(4226);
        expect(Number(cols[colIdx("tyre_compound_0")])).toBe(0);
        if (i === total - 1) {
          expect(Number(cols[colIdx("lap_distance")])).toBeCloseTo(4226, 0);
        }
        lines.push(res.row);
      }
    }

    const { payload } = await parseTelemetryFile({
      file: new File([lines.join("\n") + "\n"], "ACC-1735000001000.csv", { type: "text/csv" }),
    });
    expect(payload.track_city).toBe("Misano");
    expect(payload.track_length_m).toBe(4226);
    expect(payload.laps[0].compound).toBe("Dry Slick");
    expect(payload.laps[0].corner_metrics.length).toBeGreaterThanOrEqual(1);
    expect(payload.events.some((e) => e.category === "SETUP" && e.distance_m > 0)).toBe(true);

    // Unknown track dynamic calibration from distTraveled / lapDistN
    const unkState = new AccSessionState();
    const rUnk1 = unkState.ingestPacket(
      makeAccPacket({
        pkt: 1,
        track: "custom_unknown_circuit",
        trackLen: 0,
        lap: 0,
        lapDistN: 0.25,
        distTraveled: 1000,
        lapMs: 25000,
      })
    );
    expect(rUnk1.row).not.toBeNull();
    const rUnk2 = unkState.ingestPacket(
      makeAccPacket({
        pkt: 2,
        track: "custom_unknown_circuit",
        trackLen: 0,
        lap: 0,
        lapDistN: 0.5,
        distTraveled: 2000,
        lapMs: 50000,
      })
    );
    expect(rUnk2.row).not.toBeNull();
    const unkCols = rUnk2.row!.split("\t");
    expect(Number(unkCols[colIdx("trackLength")])).toBeGreaterThan(3900);
    expect(Number(unkCols[colIdx("trackLength")])).toBeLessThan(4100);
    expect(Number(unkCols[colIdx("lap_distance")])).toBeCloseTo(2000, -1);
  });

  it("handles both S/F desync directions, lastLapMs, setupMenu/zero-car filtering, and ACC_OFF trackLen reset", () => {
    const state = new AccSessionState();
    const colIdx = (name: string) => ACC_SRT_COLUMNS.indexOf(name);

    // Start at Spa (7004m)
    const rStart = state.ingestPacket(makeAccPacket({ pkt: 1, track: "spa", trackLen: 7004, lap: 0, lapMs: 5000 }));
    expect(Number(rStart.row!.split("\t")[colIdx("trackLength")])).toBe(7004);

    // Setup menu & zero-car dump are filtered
    expect(state.ingestPacket(makeAccPacket({ pkt: 2, setupMenu: 1, lapMs: 6000 })).row).toBeNull();
    expect(
      state.ingestPacket(
        makeAccPacket({ pkt: 3, rpm: 0, gear: -1, spd: 0, vel: [0, 0, 0], thr: 0, brk: 0, tT: [0, 0, 0, 0] })
      ).row
    ).toBeNull();

    // Case 1: timer resets before lap counter flips
    state.ingestPacket(makeAccPacket({ pkt: 4, lap: 0, lapMs: 117117, lapDistN: 0.99 }));
    const earlyReset = state.ingestPacket(
      makeAccPacket({ pkt: 5, lap: 0, lapMs: 10, lapDistN: 0.001, lastLapMs: 117117 })
    );
    expect(Number(earlyReset.row!.split("\t")[colIdx("lapNum")])).toBe(1);
    expect(Number(earlyReset.row!.split("\t")[colIdx("last_lap_time")])).toBeCloseTo(117.117, 3);

    // Catch-up frame keeps lap 1
    const catchUp = state.ingestPacket(makeAccPacket({ pkt: 6, lap: 1, lapMs: 26, lapDistN: 0.002, lastLapMs: 117117 }));
    expect(Number(catchUp.row!.split("\t")[colIdx("lapNum")])).toBe(1);

    // Case 2: lap counter flips while lapMs is still stale from previous lap
    state.ingestPacket(makeAccPacket({ pkt: 7, lap: 1, lapMs: 110842, lapDistN: 0.99 }));
    const staleCounter = state.ingestPacket(makeAccPacket({ pkt: 8, lap: 2, lapMs: 110858, lapDistN: 0.999 }));
    expect(Number(staleCounter.row!.split("\t")[colIdx("lapNum")])).toBe(1);
    const lap2Start = state.ingestPacket(makeAccPacket({ pkt: 9, lap: 2, lapMs: 15, lapDistN: 0.001, lastLapMs: 110858 }));
    expect(Number(lap2Start.row!.split("\t")[colIdx("lapNum")])).toBe(2);

    // ACC_OFF emits sessionEnded and resets cached lastTrackLen so Misano doesn't inherit Spa's 7004m
    const offRes = state.ingestPacket(makeAccPacket({ pkt: 10, status: 0 }));
    expect(offRes.sessionEnded).toBe(true);
    expect(offRes.row).toBeNull();

    const misanoRes = state.ingestPacket(
      makeAccPacket({ pkt: 11, track: "misano", trackLen: 0, lap: 0, lapMs: 5000, lapDistN: 0.1 })
    );
    expect(Number(misanoRes.row!.split("\t")[colIdx("trackLength")])).toBe(4226);
  });

  it("recovers legacy broken Misano CSVs (0m distance, reset lap times, pause dump, partial coverage, invertGx)", async () => {
    const legacyCols = [
      "validBin",
      "carId",
      "trackId",
      "trackLength",
      "lapNum",
      "lap_distance",
      "lap_time",
      "lap_time_invalid",
      "velocity_X",
      "velocity_Y",
      "velocity_Z",
      "throttle",
      "brake",
      "clutch",
      "steering",
      "gear",
      "rpm",
      "gforce_X",
      "gforce_Y",
      "tyre_tempCore_0",
      "tyre_tempCore_1",
      "tyre_tempCore_2",
      "tyre_tempCore_3",
      "tc_lvl",
      "flags_status",
    ];
    const makeRow = (vals: Record<string, string | number>) =>
      legacyCols.map((c) => String(vals[c] ?? 0)).join("\t");

    const lines: string[] = [legacyCols.join("\t")];
    const base = {
      validBin: 1,
      carId: "bmw_m4_gt3",
      trackId: "misano",
      trackLength: 0,
      lap_distance: 0,
      lap_time_invalid: 0,
      velocity_X: 38,
      velocity_Y: 0,
      velocity_Z: 0,
      throttle: 1.0,
      brake: 0.0,
      clutch: 1.0,
      steering: 0.0,
      gear: 4,
      rpm: 7200,
      gforce_X: -0.3,
      gforce_Y: 0.2,
      tyre_tempCore_0: 85,
      tyre_tempCore_1: 86,
      tyre_tempCore_2: 82,
      tyre_tempCore_3: 83,
      tc_lvl: 4,
      flags_status: 7,
    };

    // Run 1 (rawLap=1): 60 frames up to t=60.0s, braking-positive gx=1.35 + TC change at frame 30
    for (let i = 1; i <= 60; i++) {
      const braking = i >= 15 && i <= 25;
      lines.push(
        makeRow({
          ...base,
          lapNum: 1,
          lap_time: (i * 1.0).toFixed(3),
          brake: braking ? 0.9 : 0.0,
          throttle: braking ? 0.0 : 1.0,
          gforce_X: braking ? 1.35 : -0.3,
          gforce_Y: braking ? 1.3 : 0.2,
          tc_lvl: i >= 30 ? 3 : 4,
        })
      );
    }
    // Pause / garage zero-car dump (must be skipped & trigger lap split, no phantom SETUP/FLAG events)
    lines.push(
      makeRow({
        ...base,
        lapNum: 1,
        lap_time: 61.0,
        velocity_X: 0,
        gear: -1,
        rpm: 0,
        throttle: 0,
        brake: 0,
        tyre_tempCore_0: 0,
        tyre_tempCore_1: 0,
        tyre_tempCore_2: 0,
        tyre_tempCore_3: 0,
        tc_lvl: 0,
        flags_status: 0,
      })
    );
    // Run 2 (same rawLap=1 after pause): restarts at 0.255s up to 117.117s, then early reset to 0.010s
    for (let i = 0; i < 40; i++) {
      const t = i === 0 ? 0.255 : Math.min(117.117, 0.255 + i * 0.2);
      lines.push(makeRow({ ...base, lapNum: 1, lap_time: t.toFixed(3), tc_lvl: 3, flags_status: 7 }));
    }
    lines.push(makeRow({ ...base, lapNum: 1, lap_time: "117.117", tc_lvl: 3, flags_status: 7 }));
    // Stray early timer reset frame before lap counter flips
    lines.push(makeRow({ ...base, lapNum: 1, lap_time: "0.010", tc_lvl: 3, flags_status: 7 }));
    // Run 3 (rawLap=2): starts at 0.026s up to 110.842s
    for (let i = 0; i < 30; i++) {
      const t = i === 29 ? 110.842 : 0.026 + i * 0.2;
      lines.push(makeRow({ ...base, lapNum: 2, lap_time: t.toFixed(3), tc_lvl: 3, flags_status: 7 }));
    }

    const { payload, fullLaps60Hz } = await parseTelemetryFile({
      file: new File([lines.join("\n") + "\n"], "ACC-1735000002000.csv", { type: "text/csv" }),
    });

    expect(payload.track_city).toBe("Misano");
    expect(payload.track_length_m).toBe(4226);
    expect(payload.laps).toHaveLength(3); // split on pause into sequential laps 1, 2, 3
    expect(payload.laps.map((l) => l.lap_number)).toEqual([1, 2, 3]);
    expect(payload.laps[0].lap_time_s).toBeCloseTo(60.0, 2);
    expect(payload.laps[1].lap_time_s).toBeCloseTo(117.117, 2);
    expect(payload.laps[2].lap_time_s).toBeCloseTo(110.842, 2);
    expect(payload.laps[0].compound).toBe("Dry Slick");
    // Reconstructed distances are non-zero and events received reconstructed distance_m
    const maxD0 = Math.max(...fullLaps60Hz[0].d);
    expect(maxD0).toBeGreaterThan(100);
    const tcEvent = payload.events.find((e) => e.message.includes("TC level changed: 4 -> 3"));
    expect(tcEvent).toBeDefined();
    expect(tcEvent!.distance_m).toBeGreaterThan(0);
    expect(tcEvent!.lap).toBe(1);
    // No phantom TC -> 0 setup event from pause dump
    expect(payload.events.some((e) => e.message.includes("-> 0"))).toBe(false);
    // invertGx auto-calibrated for braking-positive ACC CSV (becomes negative longitudinal G)
    expect(Math.min(...fullLaps60Hz[0].gx)).toBeLessThan(-1.0);

    // Verify invertGx is NOT inverted when braking G is already negative
    const negLines = [
      legacyCols.join("\t"),
      ...Array.from({ length: 20 }, (_, i) =>
        makeRow({
          ...base,
          lapNum: 0,
          lap_time: (i * 0.1).toFixed(3),
          brake: i >= 5 && i <= 14 ? 0.9 : 0,
          throttle: i >= 5 && i <= 14 ? 0 : 1,
          gforce_X: i >= 5 && i <= 14 ? -1.35 : 0.3,
        })
      ),
    ];
    const negParsed = await parseTelemetryFile({
      file: new File([negLines.join("\n") + "\n"], "ACC-1735000003000.csv", { type: "text/csv" }),
    });
    expect(Math.min(...negParsed.fullLaps60Hz[0].gx)).toBeLessThan(-1.0);

    // Verify late-lap partial coveragePct uses (maxDist - minDist) / trackLengthM
    const partialLines = [
      legacyCols.join("\t"),
      ...Array.from({ length: 25 }, (_, i) =>
        makeRow({
          ...base,
          lapNum: 0,
          lap_distance: 2500 + (i / 24) * 1726,
          lap_time: (45 + i * 0.5).toFixed(3),
        })
      ),
    ];
    const partialParsed = await parseTelemetryFile({
      file: new File([partialLines.join("\n") + "\n"], "ACC-1735000004000.csv", { type: "text/csv" }),
    });
    expect(partialParsed.payload.laps[0].coverage_pct).toBeCloseTo((1726 / 4226) * 100, 0);
    expect(partialParsed.payload.laps[0].is_partial).toBe(true);
    expect(partialParsed.payload.constant_groups?.["Session & Rules"]?.["Recorded Driving Time"]).toContain("partial");
  });

  it("handles ACC_PAUSE keepalives without splitting a race, and closes cleanly on ACC_OFF after pause", async () => {
    const state = new AccSessionState();
    const colIdx = (name: string) => ACC_SRT_COLUMNS.indexOf(name);

    const r1 = state.ingestPacket(makeAccPacket({ pkt: 1, lap: 1, lapMs: 54000, lapDistN: 0.45 }));
    expect(r1.row).not.toBeNull();
    expect(Number(r1.row!.split("\t")[colIdx("lapNum")])).toBe(1);

    // Pause keepalive packet (status=3) sets wasPausedOrMenu without ending session
    const pauseRes = state.ingestPacket({
      proto: ACC_UDP_PROTO,
      v: ACC_UDP_VERSION,
      ts: Date.now(),
      status: 3,
    });
    expect(pauseRes.row).toBeNull();
    expect(pauseRes.sessionChanged).toBe(false);
    expect(pauseRes.sessionEnded).toBe(false);
    expect(state.wasPausedOrMenu).toBe(true);

    // Resuming mid-race keeps the same lap number when lapMs has not reset
    const rResume = state.ingestPacket(makeAccPacket({ pkt: 2, lap: 1, lapMs: 54016, lapDistN: 0.451 }));
    expect(rResume.row).not.toBeNull();
    expect(rResume.sessionChanged).toBe(false);
    expect(Number(rResume.row!.split("\t")[colIdx("lapNum")])).toBe(1);

    // Exiting from Pause menu (status=3 -> status=0) emits sessionEnded
    state.ingestPacket({ proto: ACC_UDP_PROTO, v: ACC_UDP_VERSION, ts: Date.now(), status: 3 });
    const offAfterPause = state.ingestPacket({
      proto: ACC_UDP_PROTO,
      v: ACC_UDP_VERSION,
      ts: Date.now(),
      status: 0,
    });
    expect(offAfterPause.sessionEnded).toBe(true);

    // Verify controller stays open past idleMs while receiving status=3 keepalives, then closes on ACC_OFF
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-acc-pause-"));
    try {
      const ctrl = createF1RecorderController({
        out: tmpDir,
        port: 0,
        controlPort: 0,
        noControl: true,
        idleMs: 250,
      });

      for (let i = 0; i < 125; i++) {
        ctrl.handleMessage(toBuf(makeAccPacket({ pkt: i + 1, lap: 0, lapDistN: i / 125, lapMs: i * 16 })));
      }
      expect(ctrl.getStatus().recording).toBe(true);

      // Keepalive refreshes lastPacketAt across multiple idle cycles
      const kaBuf = toBuf({ proto: ACC_UDP_PROTO, v: ACC_UDP_VERSION, ts: Date.now(), status: 3 });
      await new Promise((r) => setTimeout(r, 150));
      ctrl.handleMessage(kaBuf);
      await new Promise((r) => setTimeout(r, 150));
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().rows).toBe(125);

      // ACC_OFF closes and saves immediately
      ctrl.handleMessage(toBuf({ proto: ACC_UDP_PROTO, v: ACC_UDP_VERSION, ts: Date.now(), status: 0 }));
      await new Promise((r) => setTimeout(r, 80));
      const statusAfterOff = ctrl.getStatus();
      expect(statusAfterOff.recording).toBe(false);
      expect(statusAfterOff.savedCount).toBe(1);
      expect(statusAfterOff.lastSavedFile).toMatch(/^ACC-\d+\.csv$/);
      await ctrl.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("marks end-of-race 90% partial laps as incomplete so they cannot steal is_best", async () => {
    const state = new AccSessionState();
    const lines: string[] = [ACC_SRT_COLUMNS.join("\t")];
    const total = 60;
    let pkt = 1;

    // Lap 1: full Misano lap (0 -> 1.0, 108.0s)
    for (let i = 0; i < total; i++) {
      const frac = i / (total - 1);
      const res = state.ingestPacket(
        makeAccPacket({
          pkt: pkt++,
          track: "misano",
          trackLen: 4226,
          lap: 0,
          lapDistN: frac,
          lapMs: Math.round(frac * 108000),
          valid: 1,
        })
      );
      if (res.row) lines.push(res.row);
    }

    // Lap 2: end-of-race 90% partial lap (0 -> 0.90, 95.0s — faster than Lap 1!)
    for (let i = 0; i < total; i++) {
      const frac = (i / (total - 1)) * 0.9;
      const res = state.ingestPacket(
        makeAccPacket({
          pkt: pkt++,
          track: "misano",
          trackLen: 4226,
          lap: 1,
          lapDistN: frac,
          lapMs: Math.round((i / (total - 1)) * 95000),
          valid: 1,
        })
      );
      if (res.row) lines.push(res.row);
    }

    const { payload } = await parseTelemetryFile({
      file: new File([lines.join("\n") + "\n"], "ACC-1735000005000.csv", { type: "text/csv" }),
    });

    expect(payload.laps).toHaveLength(2);
    expect(payload.laps[0].is_partial).toBe(false);
    expect(payload.laps[0].is_valid).toBe(true);
    expect(payload.laps[0].is_best).toBe(true);

    expect(payload.laps[1].coverage_pct).toBeCloseTo(90, 0);
    expect(payload.laps[1].is_partial).toBe(true);
    expect(payload.laps[1].is_valid).toBe(false);
    expect(payload.laps[1].is_best).toBe(false);
    expect(payload.best_lap_s).toBeCloseTo(108, 0);
    expect(payload.preamble_text).toContain("[INCOMPLETE]");
  });

  it("keeps ACC practice open on pit-garage keepalives, bumps lapShift after short aborted out-lap, and closes immediately on session change in garage", async () => {
    const state = new AccSessionState();
    const colIdx = (name: string) => ACC_SRT_COLUMNS.indexOf(name);

    // Drive 4s on rawLap=0, visit garage, return on rawLap=0 with lapMs reset -> bumps lapShift
    const r0 = state.ingestPacket(
      makeAccPacket({ pkt: 1, session: 0, sessionIdx: 0, lap: 0, lapMs: 4000, lapDistN: 0.05 })
    );
    expect(Number(r0.row!.split("\t")[colIdx("lapNum")])).toBe(0);
    const garageKa = state.ingestPacket({
      proto: ACC_UDP_PROTO,
      v: ACC_UDP_VERSION,
      ts: Date.now(),
      status: 2,
      setupMenu: 1,
      track: "spa",
      car: "bmw_m4_gt3",
      session: 0,
      sessionIdx: 0,
    });
    expect(garageKa.row).toBeNull();
    expect(garageKa.sessionChanged).toBe(false);
    expect(garageKa.sessionEnded).toBe(false);
    expect(state.wasPausedOrMenu).toBe(true);

    const rRetry = state.ingestPacket(
      makeAccPacket({ pkt: 2, session: 0, sessionIdx: 0, lap: 0, lapMs: 500, lapDistN: 0.01 })
    );
    expect(Number(rRetry.row!.split("\t")[colIdx("lapNum")])).toBe(1);

    // Controller test: garage keepalives hold Practice open past idleMs; changed session closes immediately
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-acc-garage-"));
    try {
      const ctrl = createF1RecorderController({
        out: tmpDir,
        port: 0,
        controlPort: 0,
        noControl: true,
        idleMs: 200,
      });

      for (let i = 0; i < 125; i++) {
        ctrl.handleMessage(
          toBuf(
            makeAccPacket({
              pkt: i + 1,
              session: 0,
              sessionIdx: 0,
              lap: 3,
              lapDistN: i / 125,
              lapMs: 12000 + i * 16,
            })
          )
        );
      }
      const practiceFile = ctrl.getStatus().file;
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().paused).toBe(false);

      // Garage keepalive keeps same file open past idleMs and marks paused=true
      const sameKa = toBuf({
        proto: ACC_UDP_PROTO,
        v: ACC_UDP_VERSION,
        ts: Date.now(),
        status: 2,
        setupMenu: 1,
        track: "spa",
        car: "bmw_m4_gt3",
        session: 0,
        sessionIdx: 0,
      });
      await new Promise((r) => setTimeout(r, 120));
      ctrl.handleMessage(sameKa);
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().paused).toBe(true);
      await new Promise((r) => setTimeout(r, 120));
      ctrl.handleMessage(sameKa);
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().file).toBe(practiceFile);

      // Resume driving on laps 4, 5, 6 in the SAME file
      ctrl.handleMessage(
        toBuf(
          makeAccPacket({ pkt: 200, session: 0, sessionIdx: 0, lap: 4, lapDistN: 0.1, lapMs: 5000 })
        )
      );
      expect(ctrl.getStatus().file).toBe(practiceFile);
      expect(ctrl.getStatus().paused).toBe(false);

      // Transition Practice (0) -> Qualifying (1) while still in garage closes Practice immediately
      ctrl.handleMessage(
        toBuf({
          proto: ACC_UDP_PROTO,
          v: ACC_UDP_VERSION,
          ts: Date.now(),
          status: 2,
          setupMenu: 1,
          track: "spa",
          car: "bmw_m4_gt3",
          session: 1,
          sessionIdx: 1,
        })
      );
      await new Promise((r) => setTimeout(r, 80));
      expect(ctrl.getStatus().recording).toBe(false);
      expect(ctrl.getStatus().savedCount).toBe(1);
      expect(ctrl.getStatus().lastSavedFile).toBe(practiceFile);
      await ctrl.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("clamps S/F distance-wrap lag, omits <12% post-race cooldown laps from saved ACC CSVs, and preserves checkered flag", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-acc-cooldown-"));
    try {
      const ctrl = createF1RecorderController({
        out: tmpDir,
        port: 0,
        controlPort: 0,
        noControl: true,
        idleMs: 15000,
      });

      const lapRows = 80;
      let pkt = 1;
      // 2 full Misano race laps (4226m each, 102.0s and 100.5s)
      for (let lap = 0; lap < 2; lap++) {
        const targetMs = lap === 0 ? 102000 : 100500;
        for (let i = 0; i < lapRows; i++) {
          const frac = i / (lapRows - 1);
          ctrl.handleMessage(
            toBuf(
              makeAccPacket({
                pkt: pkt++,
                track: "misano",
                trackLen: 4226,
                session: 2,
                lap,
                lapDistN: frac,
                lapMs: Math.round(frac * targetMs),
                lastLapMs: lap === 1 ? 102000 : 0,
                flag: lap === 1 && i === lapRows - 1 ? 4 : 7, // white flag at end of lap 2, checkered only on cooldown
                missPit: 0,
                mandPit: 1,
                valid: 1,
              })
            )
          );
        }
      }

      // Post-race cooldown lap (lap=2): starts with 2 stale S/F wrap frames (lapDistN=0.999) + 7.5% coasting for 12.5s under checkered flag
      ctrl.handleMessage(
        toBuf(
          makeAccPacket({
            pkt: pkt++,
            track: "misano",
            trackLen: 4226,
            session: 2,
            lap: 2,
            lapDistN: 0.9994,
            lapMs: 15,
            lastLapMs: 100500,
            flag: 5, // Checkered flag fires after crossing S/F!
            missPit: 0,
            mandPit: 1,
            valid: 1,
          })
        )
      );
      ctrl.handleMessage(
        toBuf(
          makeAccPacket({
            pkt: pkt++,
            track: "misano",
            trackLen: 4226,
            session: 2,
            lap: 2,
            lapDistN: 0.9998,
            lapMs: 32,
            lastLapMs: 100500,
            flag: 5,
            missPit: 0,
            mandPit: 1,
            valid: 1,
          })
        )
      );
      for (let i = 0; i < 40; i++) {
        const frac = 0.001 + (i / 39) * 0.074; // ~7.5% (< 12%)
        ctrl.handleMessage(
          toBuf(
            makeAccPacket({
              pkt: pkt++,
              track: "misano",
              trackLen: 4226,
              session: 2,
              lap: 2,
              lapDistN: frac,
              lapMs: Math.round(50 + (i / 39) * 12450), // 12.5s (> 10s!)
              lastLapMs: 100500,
              flag: 5,
              missPit: 0,
              mandPit: 1,
              valid: 1,
            })
          )
        );
      }

      // Verify AccSessionState itself clamps pre-wrap S/F lag to 0m on lap increment
      const wrapState = new AccSessionState();
      const colDist = ACC_SRT_COLUMNS.indexOf("lap_distance");
      wrapState.ingestPacket(makeAccPacket({ pkt: 1, track: "misano", trackLen: 4226, lap: 0, lapDistN: 0.998, lapMs: 100400 }));
      const wrapRow = wrapState.ingestPacket(makeAccPacket({ pkt: 2, track: "misano", trackLen: 4226, lap: 1, lapDistN: 0.9995, lapMs: 15 }));
      expect(Number(wrapRow.row!.split("\t")[colDist])).toBe(0);
      const afterWrapRow = wrapState.ingestPacket(makeAccPacket({ pkt: 3, track: "misano", trackLen: 4226, lap: 1, lapDistN: 0.002, lapMs: 32 }));
      expect(Number(afterWrapRow.row!.split("\t")[colDist])).toBeCloseTo(8.45, 1);

      // ACC_OFF finalizes and runs filterShortAccLapsInCsvFile
      ctrl.handleMessage(toBuf({ proto: ACC_UDP_PROTO, v: ACC_UDP_VERSION, ts: Date.now(), status: 0 }));
      await new Promise((r) => setTimeout(r, 120));

      const status = ctrl.getStatus();
      expect(status.recording).toBe(false);
      expect(status.savedCount).toBe(1);
      expect(status.lastSavedFile).toMatch(/^ACC-\d+\.csv$/);

      const savedPath = path.join(tmpDir, status.lastSavedFile!);
      const savedCsv = fs.readFileSync(savedPath, "utf8");
      const savedLines = savedCsv.trim().split("\n");
      const header = savedLines[0].split("\t");
      const idxLap = header.indexOf("lapNum");
      const idxFlags = header.indexOf("flags_status");
      const lapNumsInCsv = new Set(savedLines.slice(1).map((l) => Number(l.split("\t")[idxLap])));

      // Post-race lap 2 (< 12%) was completely omitted from the saved CSV
      expect(lapNumsInCsv).toEqual(new Set([0, 1]));
      expect(savedLines.length - 1).toBe(lapRows * 2);
      // Checkered flag (5) was preserved on the final kept row
      expect(Number(savedLines[savedLines.length - 1].split("\t")[idxFlags])).toBe(5);

      // Parse saved CSV end-to-end
      const { payload } = await parseTelemetryFile({
        file: new File([savedCsv], status.lastSavedFile!, { type: "text/csv" }),
      });
      expect(payload.laps).toHaveLength(2);
      expect(payload.best_lap_s).toBeCloseTo(100.5, 0);
      expect(payload.laps[1].is_best).toBe(true);
      expect(payload.constant_groups["Session & Rules"]?.["Checkered Flag"]).toBe("Observed");
      expect(payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Race Finished");

      await ctrl.shutdown();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("prevents S/F wrap lag, pit teleports, and impossible lap times from turning partial ACC laps into BEST in MultiSrtAdapter", async () => {
    const colIdx = (name: string) => ACC_SRT_COLUMNS.indexOf(name);
    const makeCsvRow = (overrides: Record<string, string | number>) => {
      const base: Record<string, string | number> = {
        validBin: 1,
        carId: "bmw_m4_gt3",
        trackId: "misano",
        trackLength: 4226,
        gameMode: 2,
        lapNum: 0,
        lap_distance: 0,
        lap_time: 0,
        last_lap_time: 0,
        lap_time_invalid: 0,
        lapFlag: 0,
        race_position: 3,
        flags_status: 7,
        pit_status: 0,
        velocity_X: 45,
        velocity_Y: 0,
        velocity_Z: 0,
        throttle: 1,
        brake: 0,
        clutch: 1,
        gear: 4,
        rpm: 7200,
        tyre_tempCore_0: 85,
        tyre_tempCore_1: 85,
        tyre_tempCore_2: 83,
        tyre_tempCore_3: 83,
        fuel: 40,
      };
      const merged = { ...base, ...overrides };
      return ACC_SRT_COLUMNS.map((c) => String(merged[c] ?? 0)).join("\t");
    };

    const lines: string[] = [ACC_SRT_COLUMNS.join("\t")];
    // Lap 1 (full 104.0s)
    for (let i = 0; i < 60; i++) {
      const frac = i / 59;
      lines.push(makeCsvRow({ lapNum: 0, lap_distance: (frac * 4226).toFixed(2), lap_time: (frac * 104).toFixed(4) }));
    }
    // Lap 2 (20% partial retirement with a pit-teleport spike to 4150m at the end -> must stay ~20% INCOMPLETE, NOT 98% BEST!)
    for (let i = 0; i < 25; i++) {
      const frac = (i / 24) * 0.2;
      lines.push(
        makeCsvRow({
          lapNum: 1,
          lap_distance: (frac * 4226).toFixed(2),
          lap_time: (0.1 + (i / 24) * 22).toFixed(4),
          last_lap_time: "104.0000",
        })
      );
    }
    lines.push(makeCsvRow({ lapNum: 1, lap_distance: "4150.00", lap_time: "22.5000", pit_status: 2 }));
    lines.push(makeCsvRow({ lapNum: 1, lap_distance: "4152.00", lap_time: "22.6000", pit_status: 2 }));

    // Lap 3 (7% post-race cooldown lap with stale 4224m S/F wrap frame + 12.5s duration + checkered flag -> must be omitted!)
    lines.push(makeCsvRow({ lapNum: 2, lap_distance: "4224.00", lap_time: "0.0150", flags_status: 5 }));
    for (let i = 0; i < 20; i++) {
      const frac = 0.001 + (i / 19) * 0.07;
      lines.push(
        makeCsvRow({
          lapNum: 2,
          lap_distance: (frac * 4226).toFixed(2),
          lap_time: (0.032 + (i / 19) * 12.5).toFixed(4),
          flags_status: 5,
        })
      );
    }

    // Verify raw CSV parser directly (e.g., when re-parsing an older unfiltered CSV)
    const { payload } = await parseTelemetryFile({
      file: new File([lines.join("\n") + "\n"], "ACC-1735000006000.csv", { type: "text/csv" }),
    });
    expect(payload.laps).toHaveLength(2); // Lap 3 (7% < 12%) omitted; Lap 2 (20% >= 12%) kept as INCOMPLETE
    expect(payload.laps[0].is_best).toBe(true);
    expect(payload.laps[0].lap_time_s).toBeCloseTo(104.0, 2);
    expect(payload.laps[1].coverage_pct).toBeLessThan(25);
    expect(payload.laps[1].is_partial).toBe(true);
    expect(payload.laps[1].is_valid).toBe(false);
    expect(payload.laps[1].is_best).toBe(false);
    expect(payload.best_lap_s).toBeCloseTo(104.0, 2);
    expect(payload.constant_groups["Session & Rules"]?.["Checkered Flag"]).toBe("Observed");

    // Verify filterShortAccLapsInCsvFile on disk keeps Lap 1 & Lap 2 (>= 12%) and omits Lap 3 (< 12%)
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-acc-filter-"));
    try {
      const src = path.join(tmpDir, "raw.csv");
      const dst = path.join(tmpDir, "clean.csv");
      fs.writeFileSync(src, lines.join("\n") + "\n", "utf8");
      const res = filterShortAccLapsInCsvFile(src, dst, { minCoveragePct: ACC_MIN_LAP_COVERAGE_PCT });
      expect(res.keptLaps).toBe(2);
      expect(res.droppedLaps).toBe(1);
      expect(res.preservedCheckered).toBe(true);
      const outLines = fs.readFileSync(dst, "utf8").trim().split("\n");
      const outLaps = new Set(outLines.slice(1).map((l) => Number(l.split("\t")[colIdx("lapNum")])));
      expect(outLaps).toEqual(new Set([0, 1]));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Verify impossible-speed guard catches a corrupted 15-second 100%-distance lap on 4226m Misano
    const speedLines: string[] = [ACC_SRT_COLUMNS.join("\t")];
    for (let i = 0; i < 60; i++) {
      const frac = i / 59;
      speedLines.push(makeCsvRow({ lapNum: 0, lap_distance: (frac * 4226).toFixed(2), lap_time: (frac * 104).toFixed(4) }));
    }
    for (let i = 0; i < 60; i++) {
      const frac = i / 59;
      speedLines.push(makeCsvRow({ lapNum: 1, lap_distance: (frac * 4226).toFixed(2), lap_time: (frac * 15).toFixed(4) }));
    }
    const speedParsed = await parseTelemetryFile({
      file: new File([speedLines.join("\n") + "\n"], "ACC-1735000007000.csv", { type: "text/csv" }),
    });
    expect(speedParsed.payload.laps[0].is_best).toBe(true);
    expect(speedParsed.payload.laps[1].is_partial).toBe(true);
    expect(speedParsed.payload.laps[1].is_valid).toBe(false);
    expect(speedParsed.payload.laps[1].is_best).toBe(false);
    expect(speedParsed.payload.best_lap_s).toBeCloseTo(104.0, 2);
  });

  it("prevents S/F lapShift double-increments when normalizedCarPosition wraps early or late, and recovers alternating odd/even ACC CSVs", async () => {
    const state = new AccSessionState();
    const colIdx = (name: string) => ACC_SRT_COLUMNS.indexOf(name);
    const lines: string[] = [ACC_SRT_COLUMNS.join("\t")];
    let pkt = 1;

    const pushPkt = (overrides: Record<string, unknown>) => {
      const res = state.ingestPacket(
        makeAccPacket({
          pkt: pkt++,
          track: "misano",
          trackLen: 4226,
          valid: 1,
          mandPit: 1,
          missPit: 0,
          ...overrides,
        })
      );
      if (res.row) lines.push(res.row);
      return res;
    };

    // Short rolling start (<12% of track, 15s duration, completedLaps stays 0)
    for (let i = 0; i < 20; i++) {
      pushPkt({
        lap: 0,
        lapDistN: 0.9 + (i / 19) * 0.095,
        lapMs: 1000 + Math.round((i / 19) * 14000),
      });
    }

    // Cross S/F on Green Flag into Race Lap 1 (completedLaps stays 0; lapDistN wraps 1 frame LATE)
    const rGreen = pushPkt({ lap: 0, lapDistN: 0.998, lapMs: 15 });
    expect(Number(rGreen.row!.split("\t")[colIdx("lapNum")])).toBe(1);
    for (let i = 1; i < 60; i++) {
      const frac = i / 59;
      pushPkt({ lap: 0, lapDistN: frac, lapMs: Math.round(frac * 105000) });
    }

    // End of Race Lap 1 -> Lap 2: normalizedCarPosition wraps 1 frame EARLY (0.998 -> 0.001 before iCurrentTime resets)
    pushPkt({ lap: 0, lapDistN: 0.001, lapMs: 105016 }); // prevLapDistN becomes 0.001!
    const rLap2Early = pushPkt({ lap: 0, lapDistN: 0.002, lapMs: 15, lastLapMs: 105016 }); // timer resets before completedLaps
    const rLap2Catch = pushPkt({ lap: 1, lapDistN: 0.004, lapMs: 31, lastLapMs: 105016 }); // completedLaps catches up
    expect(Number(rLap2Early.row!.split("\t")[colIdx("lapNum")])).toBe(2);
    expect(Number(rLap2Catch.row!.split("\t")[colIdx("lapNum")])).toBe(2);
    for (let i = 2; i < 60; i++) {
      const frac = i / 59;
      pushPkt({ lap: 1, lapDistN: frac, lapMs: Math.round(frac * 103000), lastLapMs: 105016 });
    }

    // End of Race Lap 2 -> Lap 3: normalizedCarPosition wraps 1 frame LATE (stays 0.999 when iCurrentTime resets)
    const rLap3Late = pushPkt({ lap: 1, lapDistN: 0.999, lapMs: 15, lastLapMs: 103000 });
    const rLap3Catch = pushPkt({ lap: 2, lapDistN: 0.003, lapMs: 31, lastLapMs: 103000 });
    expect(Number(rLap3Late.row!.split("\t")[colIdx("lapNum")])).toBe(3);
    expect(Number(rLap3Catch.row!.split("\t")[colIdx("lapNum")])).toBe(3);
    for (let i = 2; i < 60; i++) {
      const frac = i / 59;
      pushPkt({ lap: 2, lapDistN: frac, lapMs: Math.round(frac * 102000), lastLapMs: 103000 });
    }

    // End of Race Lap 3 -> Lap 4: normal synced crossing
    for (let i = 0; i < 60; i++) {
      const frac = i / 59;
      pushPkt({ lap: 3, lapDistN: frac, lapMs: Math.round(frac * 101500), lastLapMs: 102000 });
    }

    // Filter saved CSV: drops <12% rolling start and renumbers kept laps contiguously 0..3
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-acc-seq-"));
    try {
      const src = path.join(tmpDir, "raw.csv");
      const dst = path.join(tmpDir, "clean.csv");
      fs.writeFileSync(src, lines.join("\n") + "\n", "utf8");
      const filtered = filterShortAccLapsInCsvFile(src, dst, { minCoveragePct: ACC_MIN_LAP_COVERAGE_PCT });
      expect(filtered.droppedLaps).toBe(1);
      expect(filtered.keptLaps).toBe(4);
      const savedCsv = fs.readFileSync(dst, "utf8");
      const savedLaps = [...new Set(savedCsv.trim().split("\n").slice(1).map((l) => Number(l.split("\t")[colIdx("lapNum")])))];
      expect(savedLaps).toEqual([0, 1, 2, 3]);

      const { payload } = await parseTelemetryFile({
        file: new File([savedCsv], "ACC-1735000008000.csv", { type: "text/csv" }),
      });
      expect(payload.laps.map((l) => l.lap_number)).toEqual([1, 2, 3, 4]);
      expect(payload.best_lap_s).toBeCloseTo(101.5, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Legacy broken ACC CSV already on disk: rolling start lapNum=0 (<12%) + alternating 1, 3, 5, 7, 9
    const makeCsvRow = (overrides: Record<string, string | number>) => {
      const base: Record<string, string | number> = {
        validBin: 1,
        carId: "bmw_m4_gt3",
        trackId: "misano",
        trackLength: 4226,
        gameMode: 2,
        lapNum: 0,
        lap_distance: 0,
        lap_time: 0,
        last_lap_time: 0,
        lap_time_invalid: 0,
        lapFlag: 0,
        race_position: 3,
        flags_status: 0,
        pit_status: 0,
        mandatory_pit: 1,
        missing_pits: 0,
        velocity_X: 40,
        throttle: 0.9,
        brake: 0,
        clutch: 1,
        gear: 4,
        rpm: 7000,
        tyre_tempCore_0: 85,
        tyre_tempCore_1: 85,
        tyre_tempCore_2: 83,
        tyre_tempCore_3: 83,
        fuel: 40,
      };
      Object.assign(base, overrides);
      return ACC_SRT_COLUMNS.map((c) => String(base[c] ?? 0)).join("\t");
    };

    const brokenOddCsv: string[] = [ACC_SRT_COLUMNS.join("\t")];
    // <12% rolling start at lapNum=0
    for (let i = 0; i < 20; i++) {
      brokenOddCsv.push(makeCsvRow({ lapNum: 0, lap_distance: (3850 + i * 18).toFixed(2), lap_time: (i * 0.7).toFixed(3) }));
    }
    for (const [idx, brokenRawLap] of [1, 3, 5, 7, 9].entries()) {
      for (let i = 0; i < 40; i++) {
        const frac = i / 39;
        brokenOddCsv.push(
          makeCsvRow({
            lapNum: brokenRawLap,
            lap_distance: (frac * 4226).toFixed(2),
            lap_time: (frac * (104 - idx * 0.5)).toFixed(3),
          })
        );
      }
    }
    const recoveredOdd = await parseTelemetryFile({
      file: new File([brokenOddCsv.join("\n") + "\n"], "ACC-1735000009000.csv", { type: "text/csv" }),
    });
    expect(recoveredOdd.payload.laps.map((l) => l.lap_number)).toEqual([1, 2, 3, 4, 5]);
    expect(recoveredOdd.payload.best_lap_s).toBeCloseTo(102.0, 1);

    // Genuine mid-race recording starting at lap 5 with contiguous rawLap [5, 6, 7] preserves [5, 6, 7]
    const midRaceCsv: string[] = [ACC_SRT_COLUMNS.join("\t")];
    for (const rawLap of [5, 6, 7]) {
      for (let i = 0; i < 40; i++) {
        const frac = i / 39;
        midRaceCsv.push(makeCsvRow({ lapNum: rawLap, lap_distance: (frac * 4226).toFixed(2), lap_time: (frac * 103).toFixed(3) }));
      }
    }
    const midRaceParsed = await parseTelemetryFile({
      file: new File([midRaceCsv.join("\n") + "\n"], "ACC-1735000010000.csv", { type: "text/csv" }),
    });
    expect(midRaceParsed.payload.laps.map((l) => l.lap_number)).toEqual([5, 6, 7]);
  });

  it("promotes globalCheq=1 to flags_status=5 when ACC g.flag is not 5", () => {
    const state = new AccSessionState();
    const res = state.ingestPacket(makeAccPacket({ pkt: 99, flag: 7, globalCheq: 1 }));
    expect(res.row).not.toBeNull();
    const cols = res.row!.split("\t");
    expect(cols[ACC_SRT_COLUMNS.indexOf("flags_status")]).toBe("5");
  });
});
