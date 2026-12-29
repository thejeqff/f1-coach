import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { classifySession, parseSrtStream, parseSrtStreamWithFullTraces } from "../src/telemetry/srtParser";

function fileToWebStream(filePath: string): ReadableStream<Uint8Array> {
  const nodeStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
}

function stringToWebStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const SAMPLE_DIR = "E:\\SRT Telemetry";
const hasRealSamples = fs.existsSync(SAMPLE_DIR);

describe("F1SrtAdapter streaming parser", () => {
  it("retains lossless 60Hz frames with 0.1% pedals and computes overlap, brake drag, coast, trail braking, and wheel slip/kerbs", async () => {
    const cols = [
      "validBin",
      "carId",
      "trackId",
      "trackLength",
      "regulations_2026",
      "gameMode",
      "ruleSet",
      "sessionLength",
      "lap_number",
      "lap_distance",
      "lap_time",
      "lap_time_invalid",
      "velocity_X",
      "velocity_Y",
      "velocity_Z",
      "throttle",
      "brake",
      "steering",
      "gear",
      "rpm",
      "ers_store",
      "ers_deployMode",
      "activeAero_mode",
      "drs",
      "overtake",
      "gforce_X",
      "gforce_Y",
      "world_position_X",
      "world_position_Y",
      "wheel_slip_ratio_0",
      "wheel_slip_ratio_1",
      "wheel_slip_ratio_2",
      "wheel_slip_ratio_3",
      "tyre_compound_0",
      "tyres_age",
      "tyre_wear_0",
      "tyre_wear_1",
      "tyre_wear_2",
      "tyre_wear_3",
      "tyre_temp_0",
      "tyre_temp_1",
      "tyre_temp_2",
      "tyre_temp_3",
      "terrain_0",
      "terrain_1",
      "terrain_2",
      "terrain_3",
      "fuel",
      "race_position",
      "startGridPosition",
    ];

    const lines: string[] = [cols.join("\t")];
    const dt = 1 / 60;
    let d = 0;
    let t = 0;
    let validSampleCount = 0;

    // Generate 1 full 1000m lap with straight (brake drag + aero + overtake), T1 heavy braking
    // (entry overlap, trail braking, FL lockup, coasting, exit overlap, RL wheelspin, kerb), and exit straight (>95% coverage)
    const totalSamples = 860;
    for (let i = 0; i < totalSamples; i++) {
      let spdKph = 290;
      let thr = 1.0;
      let brk = 0.0;
      let str = 0.0;
      let gear = 8;
      let aero = 1;
      let ot = 0;
      let ersMode = 1;
      let slip = [0, 0, 0, 0];
      let ter = [0, 0, 0, 0];

      if (i < 150) {
        // Straight: resting foot brake drag (2.5% brake at 95% throttle), X-Mode + Overtake
        spdKph = 290;
        thr = 0.95;
        brk = i >= 60 && i < 120 ? 0.025 : 0.0;
        aero = 1;
        ot = i >= 30 && i < 90 ? 1 : 0;
        ersMode = ot ? 3 : 1;
      } else if (i < 240) {
        // Braking entry into Turn 1: active entry overlap (i=150..165), FL lockup, heavy braking + steering (trail brake)
        const p = (i - 150) / 90;
        spdKph = 290 - p * 180;
        thr = i < 165 ? 0.18 : 0.0;
        brk = i < 205 ? 0.92 : 0.4 - (i - 205) * 0.01;
        str = i >= 185 ? 0.25 : 0.02;
        gear = Math.max(3, 8 - Math.floor(p * 5));
        aero = 0;
        slip = i >= 170 && i < 185 ? [-0.26, -0.05, 0, 0] : [0, 0, 0, 0];
        ter = i >= 220 ? [1, 0, 0, 0] : [0, 0, 0, 0];
      } else if (i < 260) {
        // Mid-corner coasting near apex
        spdKph = 95 + (i - 240) * 0.2;
        thr = 0.02;
        brk = 0.01;
        str = 0.35;
        gear = 3;
        aero = 0;
        ter = [1, 0, 1, 0];
      } else if (i < 340) {
        // Corner exit: brief exit overlap (i=260..272) then RL wheelspin on power
        const p = (i - 260) / 80;
        spdKph = 99 + p * 130;
        thr = i < 272 ? 0.35 : 0.88;
        brk = i < 272 ? 0.12 : 0.0;
        str = 0.25 * (1 - p);
        gear = Math.min(6, 3 + Math.floor(p * 3));
        aero = 0;
        slip = i >= 285 && i < 305 ? [0, 0, 0.27, 0.06] : [0, 0, 0, 0];
      } else {
        // Final straight acceleration to complete >90% lap distance coverage
        spdKph = 270;
        thr = 1.0;
        brk = 0.0;
        str = 0.0;
        gear = 7;
        aero = 1;
      }

      const spdMs = spdKph / 3.6;
      const row = [
        1,
        "Haas '26",
        "zandvoort",
        1000,
        1,
        4,
        1,
        4,
        0,
        d.toFixed(3),
        t.toFixed(4),
        0,
        spdMs.toFixed(3),
        0,
        0,
        thr.toFixed(4),
        brk.toFixed(4),
        str.toFixed(4),
        gear,
        11500,
        3200000,
        ersMode,
        aero,
        0,
        ot,
        0.5,
        str > 0.1 ? 2.8 : 0.1,
        d,
        0,
        slip[0],
        slip[1],
        slip[2],
        slip[3],
        16,
        1,
        0.02,
        0.01,
        0.03,
        0.02,
        98,
        94,
        101,
        96,
        ter[0],
        ter[1],
        ter[2],
        ter[3],
        18.5,
        5,
        7,
      ];
      lines.push(row.join("\t"));
      d += spdMs * dt;
      t += dt;
      validSampleCount++;
    }

    const csv = lines.join("\n");
    const { payload, fullLaps60Hz } = await parseSrtStreamWithFullTraces(
      stringToWebStream(csv),
      "F12026-1797000000000.csv",
      csv.length
    );

    expect(payload.track_city).toBe("Zandvoort");
    expect(payload.regulation_year).toBe("2026");
    expect(payload.source_file_size).toBe(csv.length);
    expect(payload.trace_resolution).toBe("adaptive_650");
    expect(payload.constant_groups["Session & Rules"]["Start Grid Position"]).toBe("P8");

    // Verify lossless 60 Hz retention & 0.1% pedal precision
    expect(fullLaps60Hz).toHaveLength(1);
    const full = fullLaps60Hz[0];
    expect(full.sample_count).toBe(validSampleCount);
    expect(full.d).toHaveLength(validSampleCount);
    expect(full.brk[70]).toBe(2.5);
    expect(full.thr[70]).toBe(95);
    expect(full.slip[0][175]).toBe(-0.26);
    expect(full.slip[2][295]).toBe(0.27);
    expect(full.terrain[0][225]).toBe(1);
    expect(full.ers_mode[50]).toBe(3);
    expect(full.tyre_t[0][0]).toBe(98);

    // Verify lap-level 60 Hz input metrics
    const lap = payload.laps[0];
    expect(lap.input_metrics).toBeDefined();
    expect(lap.input_metrics!.pedal_overlap_ms).toBeGreaterThan(350);
    expect(lap.input_metrics!.pedal_overlap_events).toBe(2);
    expect(lap.input_metrics!.peak_overlap_pct).toBe(18);
    expect(lap.input_metrics!.brake_drag_ms).toBeGreaterThan(900);
    expect(lap.input_metrics!.brake_drag_max_pct).toBe(2.5);
    expect(lap.input_metrics!.coast_ms).toBeGreaterThan(250);
    expect(lap.input_metrics!.aero_open_pct).toBeGreaterThan(30);
    expect(lap.input_metrics!.overtake_used_ms).toBeGreaterThan(900);

    // Verify corner-level 60 Hz pedal/trail/slip/kerb metrics
    expect(lap.corner_metrics.length).toBeGreaterThanOrEqual(1);
    const c = lap.corner_metrics[0];
    expect(c.entry_overlap_ms).toBeGreaterThan(150);
    expect(c.exit_overlap_ms).toBeGreaterThan(100);
    expect(c.peak_overlap_pct).toBe(18);
    expect(c.coast_ms).toBeGreaterThan(200);
    expect(c.trail_brake_dist_m).toBeGreaterThan(10);
    expect(c.lockup_wheels).toContain("FL");
    expect(c.wheelspin_wheels).toContain("RL");
    expect(c.kerb_used).toBe(true);
  });

  it("parses 2026 regulation Haas Zandvoort file", async () => {
    const filePath = path.join(SAMPLE_DIR, "F12026-1796246724669.csv");
    if (!hasRealSamples || !fs.existsSync(filePath)) return;

    const stat = fs.statSync(filePath);
    const result = await parseSrtStream(fileToWebStream(filePath), path.basename(filePath), stat.size);

    expect(result.track_city).toBe("Zandvoort");
    expect(result.car_id).toContain("Haas");
    expect(result.regulation_year).toBe("2026");
    expect(result.total_lap_count).toBeGreaterThan(0);
    expect(Object.keys(result.setup).length).toBeGreaterThan(5);
    expect(Object.keys(result.assists).length).toBeGreaterThan(3);
    expect(result.traces.length).toBe(result.laps.length);
  });

  it("parses 75MB 2025 regulation Aston Martin Melbourne file with corners & valid laps", async () => {
    const filePath = path.join(SAMPLE_DIR, "F12026-1794288380669.csv");
    if (!hasRealSamples || !fs.existsSync(filePath)) return;

    const stat = fs.statSync(filePath);
    const result = await parseSrtStream(fileToWebStream(filePath), path.basename(filePath), stat.size);

    expect(result.track_city).toBe("Melbourne");
    expect(result.car_id).toContain("Aston Martin");
    expect(result.regulation_year).toBe("2025");
    expect(result.valid_lap_count).toBeGreaterThanOrEqual(5);
    expect(result.best_lap_s).not.toBeNull();
    expect(result.best_lap_s!).toBeGreaterThan(75);
    expect(result.best_lap_s!).toBeLessThan(95);

    const bestLap = result.laps.find((l) => l.is_best);
    expect(bestLap).toBeDefined();
    expect(bestLap!.corner_metrics.length).toBeGreaterThan(4);

    const bestTrace = result.traces.find((t) => t.lap_number === bestLap!.lap_number);
    expect(bestTrace).toBeDefined();
    expect(bestTrace!.points.length).toBeGreaterThan(100);
    expect(bestTrace!.points.length).toBeLessThanOrEqual(650);
  }, 30000);

  it("parses 2024 regulation APXGP Mexico City file", async () => {
    const filePath = path.join(SAMPLE_DIR, "F12026-1795153832603.csv");
    if (!hasRealSamples || !fs.existsSync(filePath)) return;

    const stat = fs.statSync(filePath);
    const result = await parseSrtStream(fileToWebStream(filePath), path.basename(filePath), stat.size);

    expect(result.track_city).toBe("Mexico City");
    expect(result.car_id).toContain("APXGP");
    expect(result.regulation_year).toBe("2024");
    expect(result.preamble_text).toContain("Mexico City");
  }, 30000);

  it("handles legacy 0..100 F1 CSV damage, wear, setup bias, and 0.01 binary fault flags without exploding 1% to 100%", async () => {
    const cols = [
      "validBin",
      "carId",
      "trackId",
      "trackLength",
      "regulations_2026",
      "gameMode",
      "ruleSet",
      "sessionLength",
      "lap_number",
      "lap_distance",
      "lap_time",
      "lap_time_invalid",
      "velocity_X",
      "velocity_Y",
      "velocity_Z",
      "throttle",
      "brake",
      "steering",
      "gear",
      "rpm",
      "front_brake_bias",
      "tyre_wear_0",
      "tyre_wear_1",
      "tyre_wear_2",
      "tyre_wear_3",
      "front_left_wing_damage",
      "rear_wing_damage",
      "drs_damage",
    ];
    const lines: string[] = [cols.join("\t")];
    for (let i = 0; i < 40; i++) {
      const flWing = i < 10 ? 0 : i < 20 ? 1 : 2;
      const rearWing = i >= 25 ? 100 : 0;
      const drsFault = i >= 25 ? 0.01 : 0;
      lines.push(
        [
          1,
          "McLaren '26",
          "Silverstone",
          1000,
          1,
          4,
          0,
          0,
          0,
          i * 25,
          (i * 0.4).toFixed(2),
          0,
          60,
          0,
          0,
          100,
          0,
          0,
          7,
          11000,
          56,
          14,
          12,
          10,
          11,
          flWing,
          rearWing,
          drsFault.toFixed(3),
        ].join("\t")
      );
    }

    const csv = lines.join("\n");
    const result = await parseSrtStream(stringToWebStream(csv), "F12026-1797000000099.csv", csv.length);
    expect(result.laps[0].wear_fl_pct).toBe(14);
    const msgs = result.events.map((e) => e.message);
    expect(msgs).toContain("Front Left Wing damage: 0% -> 1%");
    expect(msgs).toContain("Front Left Wing damage: 1% -> 2%");
    expect(msgs).toContain("Rear Wing damage: 0% -> 100% (destroyed)");
    expect(msgs).toContain("DRS FAULT (system unavailable)");
    expect(msgs.some((m) => m.includes("Front Left Wing damage: 0% -> 100%"))).toBe(false);
    expect(msgs.some((m) => m.includes("DRS damage: 0% -> 1%"))).toBe(false);
  });

  it("prioritizes explicit F1 UDP sessionType over ruleSet/ERS/fuel heuristics while preserving legacy SRT & F1 23 compatibility", () => {
    const base = {
      ruleSet: 0,
      gameMode: 28,
      sessionLen: 4,
      hasPitWindow: false,
      maxLapNum: 4,
      fuelSetup: 5,
      fuelMax: 5,
      hasHotlapErs: true,
      todLabel: "14:00",
      tyreLabel: "C5 (Soft)",
      filenameHint: null,
    };

    // Existing UDP CSV (has sessionType, no isSprintWeekend column)
    expect(classifySession({ ...base, sessionTypeCode: 1 }).sessionType).toBe("FP1");
    expect(classifySession({ ...base, sessionTypeCode: 2 }).sessionType).toBe("FP2");
    expect(classifySession({ ...base, sessionTypeCode: 3 }).sessionType).toBe("FP3");
    expect(classifySession({ ...base, sessionTypeCode: 10 }).sessionType).toBe("SQ1");
    expect(classifySession({ ...base, sessionTypeCode: 16, ruleSet: 1 }).sessionType).toBe("GP");

    // Existing UDP CSV with sessionType=15 (Race) and no isSprintWeekend falls back to race heuristics
    expect(
      classifySession({ ...base, sessionTypeCode: 15, ruleSet: 1, hasPitWindow: false, fuelMax: 10, sessionLen: 4 }).sessionType
    ).toBe("SPRINT");
    expect(
      classifySession({ ...base, sessionTypeCode: 15, ruleSet: 1, hasPitWindow: true, fuelMax: 25, sessionLen: 4 }).sessionType
    ).toBe("GP");

    // Legacy SRT CSV without sessionType column still uses heuristics
    expect(classifySession({ ...base, sessionTypeCode: -1 }).sessionType).toBe("Q");
    expect(classifySession({ ...base, sessionTypeCode: -1, hasHotlapErs: false, fuelSetup: 20, fuelMax: 20 }).sessionType).toBe("FP");

    // Legacy F1 23 format guard: 10 with ruleSet=1 is Race, 13 with ruleSet=2 is Time Trial (not SQ)
    expect(classifySession({ ...base, sessionTypeCode: 10, ruleSet: 1, hasPitWindow: true, filenameYear: 2023 }).sessionType).toBe("GP");
    expect(classifySession({ ...base, sessionTypeCode: 13, ruleSet: 2, gameMode: 5, filenameYear: 2023 }).sessionType).toBe("TIME TRIAL");
  });
});
