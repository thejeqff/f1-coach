import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { F1SrtAdapter, parseTelemetryFile } from "../src/telemetry/registry";
import { isF1SrtHeader } from "../src/telemetry/srtParser";
import {
  computeDownshiftBlipMask,
  computeLapInputMetricsFrom60Hz,
  createEmptyFullLap60Hz,
  detectLapCorners60Hz,
} from "../src/telemetry/analysisCore";
import {
  isAccMissingSessionRules,
  moveBundleToProcessed,
  scanFolderForSync,
  type DirectoryHandleLike,
  type FileHandleLike,
} from "../src/client/folderSync";
import { getDisciplineMechanicsGuide } from "../src/shared/disciplineReferenceData";
import { inferSessionCapabilities, type KnownTelemetryFile, type ParsedSessionPayload } from "../src/shared/types";
import { buildPbKey, telemetryRoutes } from "../src/worker/routes/telemetry";
import { buildChannelManifest, selectRelevantSessions } from "../src/worker/routes/chat";
import { formatTraceCsvForCapabilities } from "../src/worker/services/telemetryTools";

function createInMemoryDir(name: string): DirectoryHandleLike & { files: Map<string, { content: string; lastModified: number }>; dirs: Map<string, ReturnType<typeof createInMemoryDir>> } {
  const files = new Map<string, { content: string; lastModified: number }>();
  const dirs = new Map<string, ReturnType<typeof createInMemoryDir>>();

  const makeFileHandle = (fn: string): FileHandleLike => ({
    kind: "file",
    name: fn,
    async getFile() {
      const entry = files.get(fn);
      if (!entry) throw new Error(`File not found: ${fn}`);
      return new File([entry.content], fn, { lastModified: entry.lastModified });
    },
    async createWritable() {
      const chunks: Uint8Array[] = [];
      return {
        async write(data) {
          if (typeof data === "string") chunks.push(new TextEncoder().encode(data));
          else if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
          else if (data instanceof ArrayBuffer) chunks.push(new Uint8Array(data));
          else chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        },
        async close() {
          const total = chunks.reduce((s, c) => s + c.length, 0);
          const merged = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) { merged.set(c, off); off += c.length; }
          files.set(fn, { content: new TextDecoder().decode(merged), lastModified: Date.now() - 10_000 });
        },
      };
    },
  });

  const dirObj: ReturnType<typeof createInMemoryDir> = {
    kind: "directory",
    name,
    files,
    dirs,
    async *values() {
      for (const fn of files.keys()) yield makeFileHandle(fn);
      for (const d of dirs.values()) yield d;
    },
    async queryPermission() { return "granted"; },
    async requestPermission() { return "granted"; },
    async getDirectoryHandle(subName, opts) {
      let sub = dirs.get(subName);
      if (!sub && opts?.create) {
        sub = createInMemoryDir(subName);
        dirs.set(subName, sub);
      }
      if (!sub) throw new Error(`Dir not found: ${subName}`);
      return sub;
    },
    async getFileHandle(fn, opts) {
      if (!files.has(fn)) {
        if (!opts?.create) throw new Error(`File not found: ${fn}`);
        files.set(fn, { content: "", lastModified: Date.now() - 10_000 });
      }
      return makeFileHandle(fn);
    },
    async removeEntry(fn) {
      files.delete(fn);
    },
    async isSameEntry(other) {
      return other === dirObj;
    },
  };
  return dirObj;
}

describe("Multi-discipline telemetry & future-proofing", () => {
  it("parses synthetic ACC SRT CSV with inverted clutch, negated gforce_X, Pa->PSI, m->mm, ABS/TC, and extra channels", async () => {
    const header = [
      "validBin", "carId", "trackId", "trackLength", "lapNum", "lap_distance", "lap_time",
      "velocity_X", "velocity_Y", "velocity_Z", "throttle", "brake", "clutch", "steering",
      "gear", "rpm", "gforce_X", "gforce_Y", "world_position_X", "world_position_Y", "world_position_Z",
      "tyre_press_0", "tyre_press_1", "tyre_press_2", "tyre_press_3",
      "tyre_tempCore_0", "tyre_tempCore_1", "tyre_tempCore_2", "tyre_tempCore_3",
      "brake_temp_0", "brake_temp_1", "brake_temp_2", "brake_temp_3",
      "susp_pos_0", "susp_pos_1", "susp_pos_2", "susp_pos_3",
      "slipRatio_0", "slipRatio_1", "slipRatio_2", "slipRatio_3",
      "slipAngle_0", "slipAngle_1", "slipAngle_2", "slipAngle_3",
      "abs", "traction_ctrl", "tc_lvl", "abs_lvl", "front_brake_bias",
      "auto_shifter", "fuel", "rain_status", "track_grip_status", "turbo", "water_temp",
    ];
    const rows = [header.join("\t")];
    for (let i = 0; i < 40; i++) {
      const braking = i >= 15 && i <= 22;
      rows.push([
        "1", "bmw_m4_gt3", "Imola", "4959", "0", String(i * 120), (i * 2.75).toFixed(3),
        braking ? "35" : "60", "0", "0", braking ? "0" : "1", braking ? "0.9" : "0",
        "1", braking ? "0.18" : "0", braking ? "3" : "5", "6500",
        braking ? "1.4" : "-0.5", braking ? "1.5" : "0",
        String(i * 10), String(Math.sin(i / 5) * 40), String(-60 + i * 0.8),
        "184000", "184000", "184000", "184000",
        "82", "82", "80", "80",
        "420", "420", "350", "350",
        "0.045", "0.045", "0.05", "0.05",
        "0.02", "0.02", "0.03", "0.03",
        "0.08", "0.08", "0.06", "0.06",
        braking ? "1" : "0", !braking && i === 25 ? "1" : "0", "6", "6", "0.739",
        "1", (60 - i * 0.1).toFixed(2), "0", "1", (0.2 + i * 0.03).toFixed(2), (80 + i * 0.2).toFixed(1),
      ].join("\t"));
    }

    const file = new File([rows.join("\n")], "ACC-1746605532257.csv");
    const { payload, fullLaps60Hz } = await parseTelemetryFile({ file });

    expect(payload.sim).toBe("acc");
    expect(payload.discipline).toBe("gt");
    expect(payload.regulation_year).toBe("");
    expect(payload.car_id).toBe("BMW M4 GT3");
    expect(payload.car_class).toBe("GT3");
    expect(payload.track_city).toBe("Imola");
    expect(payload.capabilities?.has_abs_tc_channels).toBe(true);
    expect(payload.capabilities?.has_tyre_pressures).toBe(true);
    expect(payload.capabilities?.fuel_unit).toBe("L");
    expect(payload.capabilities?.extra_channels?.some((e) => e.key === "turbo")).toBe(true);
    expect(payload.setup["TC Level"]).toBe("6");
    expect(payload.setup["Brake Bias"]).toBe("73.9%");
    expect(payload.assists["Gearbox"]).toBe("Auto");

    const f = fullLaps60Hz[0];
    expect(f.clt?.[0]).toBe(0); // inverted from 1 -> 0% pressed
    expect(f.gx[16]).toBeCloseTo(-1.4, 1); // negated braking g-force
    expect(f.tyre_p?.[0][0]).toBeCloseTo(26.7, 0); // Pa -> PSI
    expect(f.susp?.[0][0]).toBeCloseTo(45, 0); // m -> mm
  });

  const realAccPath = "/tmp/ACC-1746605532257.csv";
  if (fs.existsSync(realAccPath)) {
    it("parses the real ACC SRT export cleanly end-to-end", async () => {
      const buf = fs.readFileSync(realAccPath);
      const file = new File([buf], "ACC-1746605532257.csv");
      const { payload, fullLaps60Hz } = await parseTelemetryFile({ file });
      expect(payload.sim).toBe("acc");
      expect(payload.car_id).toBe("BMW M4 GT3");
      expect(payload.track_city).toBe("Imola");
      expect(payload.laps.length).toBeGreaterThanOrEqual(6);
      expect(payload.best_lap_s).toBeCloseTo(109.415, 2);
      expect(payload.capabilities?.extra_channels?.map((e) => e.key)).toContain("turbo");
      expect(fullLaps60Hz.length).toBeGreaterThanOrEqual(6);
      expect(fullLaps60Hz[0].tyre_p?.[0][100]).toBeGreaterThan(20);
      expect(fullLaps60Hz[0].tyre_p?.[0][100]).toBeLessThan(35);

      const lap6 = payload.laps.find((l) => l.lap_number === 6);
      expect(lap6).toBeDefined();
      expect(lap6!.input_metrics?.downshift_blips ?? 0).toBeGreaterThanOrEqual(20);
      expect(lap6!.input_metrics?.pedal_overlap_ms ?? 9999).toBeLessThan(1500);
      const tamburello = lap6!.corner_metrics.find((c) => c.name.includes("Tamburello"));
      expect(tamburello).toBeDefined();
      expect(tamburello!.entry_overlap_ms ?? 999).toBeLessThan(150);
    }, 30_000);
  }

  it("supports future F1 2027 SRT files with dynamic year and unseen extra_channels", async () => {
    const header = [
      "validBin", "carId", "trackId", "trackLength", "lap_number", "lap_distance", "lap_time",
      "velocity_X", "velocity_Y", "velocity_Z", "throttle", "brake", "steering",
      "gear", "rpm", "ers_store_energy", "activeAero_mode", "overtake", "gforce_X", "gforce_Y",
      "world_position_X", "world_position_Y", "mystery_boost_2027",
    ];
    const rows = [header.join("\t")];
    for (let i = 0; i < 35; i++) {
      rows.push([
        "1", "Ferrari '27", "monza", "5793", "1", String(i * 150), (i * 2.2).toFixed(3),
        "80", "0", "0", "1", "0", "0", "8", "12000", "3200000", "1", "0", "0.5", "0",
        String(i * 20), "0", (10 + i * 1.5).toFixed(1),
      ].join("\t"));
    }
    const file = new File([rows.join("\n")], "F12027-1800000000000.csv");
    const { payload } = await parseTelemetryFile({ file });
    expect(payload.sim).toBe("ea_f1");
    expect(payload.regulation_year).toBe("2027");
    expect(payload.constant_groups["Session & Rules"] || payload.capabilities).toBeTruthy();
    expect(payload.capabilities?.extra_channels?.some((e) => e.key === "mystery_boost_2027")).toBe(true);
  });

  it("parses MoTeC i2 CSV exports with metadata headers via GenericCsvAdapter", async () => {
    const csv = [
      `"Format","MoTeC CSV File"`,
      `"Venue","Watkins Glen"`,
      `"Vehicle","Porsche 992 GT3 R"`,
      ``,
      `"Time","Speed","Throttle","Brake","Steer","CustomSensor"`,
      `"s","m/s","%","%","deg","units"`,
      ``,
      ...Array.from({ length: 30 }, (_, i) =>
        `${(i * 0.5).toFixed(2)},${(45 + (i % 5) * 3).toFixed(1)},80,0,5,${(i * 2.1).toFixed(1)}`
      ),
    ].join("\n");
    const file = new File([csv], "watkins-export.csv");
    const { payload } = await parseTelemetryFile({ file });
    expect(payload.track_city).toBe("Watkins Glen");
    expect(payload.car_id).toBe("Porsche 992 GT3 R");
    expect(payload.laps).toHaveLength(1);
    expect(payload.laps[0].max_speed_kph).toBeGreaterThan(150); // m/s -> km/h inferred
    expect(payload.capabilities?.extra_channels?.some((e) => e.key === "CustomSensor")).toBe(true);
  });

  it("pairs .ld/.ldx, skips Processed/, archives into Processed/<Game>/ with collision suffix", async () => {
    const root = createInMemoryDir("SyncRoot");
    const oldTime = Date.now() - 60_000;
    root.files.set("imola.ld", { content: "ld-bytes", lastModified: oldTime });
    root.files.set("imola.ldx", { content: "ldx-xml", lastModified: oldTime });
    root.files.set("ACC-done.csv", { content: "acc-csv", lastModified: oldTime });
    const processed = await root.getDirectoryHandle!("Processed", { create: true });
    const accDir = await processed.getDirectoryHandle!("ACC", { create: true });
    (accDir as ReturnType<typeof createInMemoryDir>).files.set("ACC-done.csv", { content: "old", lastModified: oldTime });

    const known = new Map([
      ["acc-done.csv", { id: "1", filename: "ACC-done.csv", sim: "acc", game_display_name: "ACC", trace_resolution: "60hz" as const, source_file_size: 7, total_lap_count: 5 }],
    ]);

    const scan = await scanFolderForSync(root, known, { minAgeMs: 5000 });
    expect(scan.toUpload).toHaveLength(1);
    expect(scan.toUpload[0].primaryFile.name).toBe("imola.ld");
    expect(scan.toUpload[0].companionFiles.map((f) => f.name)).toEqual(["imola.ldx"]);
    expect(scan.readyToArchive).toHaveLength(1);
    expect(scan.readyToArchive[0].primaryFile.name).toBe("ACC-done.csv");

    // Archive duplicate with collision rename
    const movedDup = await moveBundleToProcessed(root, scan.readyToArchive[0], "ACC");
    expect(movedDup.movedFiles).toEqual(["ACC-done (2).csv"]);
    expect(root.files.has("ACC-done.csv")).toBe(false);

    // Archive .ld + .ldx pair together
    const movedPair = await moveBundleToProcessed(root, scan.toUpload[0], "ACC");
    expect(movedPair.movedFiles).toEqual(["imola.ld", "imola.ldx"]);
    expect(root.files.has("imola.ld")).toBe(false);
    expect(root.files.has("imola.ldx")).toBe(false);
  });

  it("isolates PB keys across sims/classes and filters tool CSVs & coach manifests by capability", () => {
    expect(buildPbKey({ sim: "ea_f1", track_city: "Imola", regulation_year: "2026" })).toBe("Imola (2026)");
    expect(buildPbKey({ sim: "acc", track_city: "Imola", regulation_year: "2025", car_class: "GT3" })).toBe("ACC · Imola (GT3)");

    const wrcCaps = inferSessionCapabilities({ sim: "ea_wrc", discipline: "rally" });
    const manifest = buildChannelManifest(wrcCaps);
    expect(manifest).toContain("Handbrake %");
    expect(manifest).toContain("Unavailable channels (DO NOT fabricate values): ERS %");
    expect(manifest).toContain("Tyre Temps");

    const csv = formatTraceCsvForCapabilities(
      [{ d: 0, t: 0, spd: 100, thr: 80, brk: 0, str: 0.1, g: 3, rpm: 6000, ers: 0, ers_mode: 0, aero: 0, ot: 0, gx: 0.2, gy: 0.5, slip: [0, 0, 0, 0], tyre_t: [0, 0, 0, 0], terrain: [0, 0, 0, 0], hb: 50, yaw: 12 }],
      true,
      wrcCaps
    );
    expect(csv.split("\n")[0]).toContain("hb_pct");
    expect(csv.split("\n")[0]).not.toContain("ers_pct");
    expect(csv.split("\n")[0]).not.toContain("tempF_FL");

    const sessions = [
      { id: "1", sim: "ea_f1", discipline: "formula", track_city: "Monza", session_type: "GP", car_id: "Ferrari", recorded_at: "2026-12-01" },
      { id: "2", sim: "acc", discipline: "gt", car_class: "GT3", track_city: "Imola", session_type: "PRACTICE", car_id: "BMW M4 GT3", recorded_at: "2026-12-10" },
      { id: "3", sim: "ea_wrc", discipline: "rally", surface_type: "gravel", track_city: "Laukaa", session_type: "STAGE", car_id: "Yaris Rally1", recorded_at: "2026-12-12" },
    ];
    const picked = selectRelevantSessions(sessions, null, "How was my gravel rally handbrake stage?", 1);
    expect(picked[0].id).toBe("3");
  });

  it("excludes ECU downshift blips (neutral & direct step) from lap and corner overlap while preserving real overlaps", () => {
    const full = createEmptyFullLap60Hz(1, { version: 2, sampleRateHz: 50 });
    const dt = 0.02; // 50 Hz
    let d = 0;

    // 120 samples (2.4s) covering:
    // - 0..9: full throttle straight (g=6)
    // - 10..14: REAL brake-initiation transition overlap (thr falling 80->10, brk 20->80, g=6) -> 100ms
    // - 15..20: clean heavy braking (thr=0, brk=95, g=6)
    // - 21..25: DOWNSHIFT BLIP #1 with neutral g=0 (thr=40, brk=95, duration=80ms, 6->0->5)
    // - 26..34: clean heavy braking (thr=0, brk=90, g=5)
    // - 35..38: DOWNSHIFT BLIP #2 direct step 5->4 (thr=35, brk=88, duration=60ms, ends thr=0)
    // - 39..55: clean braking + apex (spd drops from 240 -> 95 kph)
    // - 56..60: REAL corner-exit overlap (thr=30, brk=15, g=2) -> 100ms
    // - 61..119: clean acceleration straight
    for (let i = 0; i < 120; i++) {
      let spd = 240;
      let thr = 100;
      let brk = 0;
      let g = 6;
      let gy = 0.1;
      let str = 0;

      if (i >= 10 && i <= 14) {
        spd = 235 - (i - 10) * 5;
        thr = 80 - (i - 10) * 17;
        brk = 20 + (i - 10) * 15;
        g = 6;
      } else if (i >= 15 && i <= 20) {
        spd = 210 - (i - 15) * 8;
        thr = 0;
        brk = 95;
        g = 6;
      } else if (i >= 21 && i <= 25) {
        spd = 165 - (i - 21) * 4;
        thr = 40;
        brk = 95;
        g = i >= 22 && i <= 24 ? 0 : i === 21 ? 6 : 5;
      } else if (i >= 26 && i <= 34) {
        spd = 148 - (i - 26) * 4;
        thr = 0;
        brk = 90;
        g = 5;
      } else if (i >= 35 && i <= 38) {
        spd = 114 - (i - 35) * 2;
        thr = 35;
        brk = 88;
        g = i <= 36 ? 5 : 4;
      } else if (i >= 39 && i <= 55) {
        spd = i <= 48 ? 105 - (i - 39) * 1.2 : 95 + (i - 48) * 1.5;
        thr = 0;
        brk = i <= 46 ? 40 : 0;
        g = i <= 45 ? 4 : 2;
        str = 0.35;
        gy = 1.6;
      } else if (i >= 56 && i <= 60) {
        spd = 108 + (i - 56) * 4;
        thr = 30;
        brk = 15;
        g = 2;
        str = 0.25;
        gy = 1.2;
      } else if (i > 60) {
        spd = Math.min(240, 128 + (i - 60) * 3);
        thr = 100;
        brk = 0;
        g = Math.min(6, 2 + Math.floor((i - 60) / 10));
      }

      full.d.push(d);
      full.t.push(i * dt);
      full.spd.push(spd);
      full.thr.push(thr);
      full.brk.push(brk);
      full.str.push(str);
      full.g.push(g);
      full.rpm.push(6500);
      full.ers.push(0);
      full.ers_mode.push(0);
      full.aero.push(0);
      full.ot.push(0);
      full.gx.push(brk > 10 ? -1.4 : 0.4);
      full.gy.push(gy);
      full.x.push(d);
      full.y.push(0);
      for (let w = 0; w < 4; w++) {
        full.slip[w].push(0);
        full.tyre_t[w].push(82);
        full.terrain[w].push(0);
      }
      d += (spd / 3.6) * dt;
    }
    full.sample_count = full.d.length;

    const { blipCount, mask } = computeDownshiftBlipMask(full);
    expect(blipCount).toBe(2);
    expect(mask[12]).toBe(0); // real brake-entry transition NOT masked
    expect(mask[23]).toBe(1); // neutral downshift blip masked
    expect(mask[36]).toBe(1); // direct 5->4 downshift blip masked
    expect(mask[58]).toBe(0); // real exit overlap NOT masked

    const im = computeLapInputMetricsFrom60Hz(full);
    expect(im.downshift_blips).toBe(2);
    expect(im.pedal_overlap_events).toBe(2); // entry + exit only
    expect(im.pedal_overlap_ms).toBe(200); // 100ms entry + 100ms exit (both blips excluded)

    const corners = detectLapCorners60Hz(full, Math.round(d), "UnknownGT", {
      discipline: "gt",
    });
    expect(corners.length).toBeGreaterThanOrEqual(1);
    expect(corners[0].entry_overlap_ms).toBe(100);
    expect(corners[0].exit_overlap_ms).toBe(100);
  });

  it("upgrades legacy non-F1 sessions lacking capabilities_json in place and queues them ahead of Processed/ archiving", async () => {
    const sessions = new Map<string, Record<string, unknown>>([
      [
        "legacy-acc-id",
        {
          id: "legacy-acc-id",
          sim: "ea_f1",
          game_display_name: "EA Sports F1 25 (SRT)",
          filename: "ACC-1746605532257.csv",
          car_id: "bmw_m4_gt3",
          track_raw: "Imola",
          track_city: "Imola",
          track_length_m: 4959,
          regulation_year: "2025",
          discipline: "formula",
          car_class: null,
          session_format: "circuit",
          surface_type: "tarmac",
          sample_rate_hz: 60,
          capabilities_json: null,
          session_type: "PRACTICE",
          session_confidence: "medium",
          session_reason: "legacy F1 parser",
          game_mode_label: "Practice",
          recorded_at: "2025-05-07T08:12:12.257Z",
          weather: "Dry",
          track_temp_c: 20,
          air_temp_c: 18,
          best_lap_s: 109.415,
          valid_lap_count: 6,
          total_lap_count: 6,
          user_notes: "My first ACC test",
          r2_trace_key: "traces/legacy-acc-id.json",
          trace_resolution: "60hz",
          source_file_size: 27000,
          created_at: "2026-12-20T00:00:00.000Z",
        },
      ],
      [
        "legacy-f1-id",
        {
          id: "legacy-f1-id",
          sim: "ea_f1",
          game_display_name: "EA Sports F1 25 (SRT)",
          filename: "F12026-1000000000000.csv",
          car_id: "Haas '26",
          track_raw: "zandvoort",
          track_city: "Zandvoort",
          track_length_m: 4259,
          regulation_year: "2026",
          capabilities_json: null,
          trace_resolution: "60hz",
          source_file_size: 12000,
          total_lap_count: 5,
          session_reason: "ok",
        },
      ],
    ]);
    const laps: Array<Record<string, unknown>> = [];
    let profile = { latest_assists_json: "{}", assists_by_sim_json: "{}", track_pbs_json: "{}" };

    const db = {
      prepare(sql: string) {
        let params: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) { params = args; return stmt; },
          async first() {
            if (sql.includes("FROM sessions") && sql.includes("LOWER(filename) = LOWER(?)")) {
              const [fn, rec, city] = params as [string, string, string];
              for (const s of sessions.values()) {
                if (String(s.filename).toLowerCase() === fn.toLowerCase() && (s.recorded_at === rec || s.track_city === city)) {
                  return { ...s };
                }
              }
              return null;
            }
            if (sql.includes("FROM driver_profile")) return { ...profile };
            return null;
          },
          async all() {
            if (sql.includes("FROM sessions")) return { results: [...sessions.values()] };
            return { results: [] };
          },
          async run() {
            if (sql.startsWith("UPDATE sessions") && sql.includes("SET sim = ?, game_display_name = ?")) {
              const [
                sim, game_display_name, car_id, track_raw, track_city, track_length_m,
                regulation_year, discipline, car_class, session_format, surface_type,
                sample_rate_hz, capabilities_json, session_type, session_confidence,
                session_reason, game_mode_label, weather, track_temp_c, air_temp_c,
                best_lap_s, valid_lap_count, total_lap_count, constant_groups_json,
                assists_json, setup_json, events_json, preamble_text, r2_trace_key,
                source_file_size, id,
              ] = params;
              const s = sessions.get(String(id));
              if (s) {
                Object.assign(s, {
                  sim, game_display_name, car_id, track_raw, track_city, track_length_m,
                  regulation_year, discipline, car_class, session_format, surface_type,
                  sample_rate_hz, capabilities_json, session_type, session_confidence,
                  session_reason, game_mode_label, weather, track_temp_c, air_temp_c,
                  best_lap_s, valid_lap_count, total_lap_count, constant_groups_json,
                  assists_json, setup_json, events_json, preamble_text, r2_trace_key,
                  trace_resolution: "adaptive_650", source_file_size,
                });
              }
            } else if (sql.includes("SET trace_resolution = '60hz'")) {
              const s = sessions.get(String(params[0]));
              if (s) s.trace_resolution = "60hz";
            } else if (sql.startsWith("DELETE FROM laps")) {
              laps.length = 0;
            } else if (sql.startsWith("INSERT INTO laps")) {
              laps.push({ session_id: params[1] });
            } else if (sql.startsWith("UPDATE driver_profile")) {
              profile = {
                latest_assists_json: String(params[0]),
                assists_by_sim_json: String(params[1]),
                track_pbs_json: String(params[2]),
              };
            }
            return { success: true };
          },
        };
        return stmt;
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) await s.run();
      },
    } as unknown as D1Database;

    const bucket = {
      async put() {},
      async get() { return null; },
    } as unknown as R2Bucket;

    const env = { DB: db, TELEMETRY_BUCKET: bucket } as unknown as Env;

    // 1. GET /filenames exposes has_capabilities: false
    const fnRes = await telemetryRoutes.request("/filenames", { method: "GET" }, env);
    const fnBody = (await fnRes.json()) as { files: KnownTelemetryFile[] };
    const accEntry = fnBody.files.find((f) => f.filename === "ACC-1746605532257.csv")!;
    const f1Entry = fnBody.files.find((f) => f.filename === "F12026-1000000000000.csv")!;
    expect(accEntry.has_capabilities).toBe(false);
    expect(f1Entry.has_capabilities).toBe(false);

    // 2. scanFolderForSync queues legacy ACC for re-parse (not readyToArchive) while archiving legacy F1
    const root = createInMemoryDir("SyncRoot");
    const oldTime = Date.now() - 60_000;
    root.files.set("ACC-1746605532257.csv", { content: "x".repeat(27000), lastModified: oldTime });
    root.files.set("F12026-1000000000000.csv", { content: "y".repeat(12000), lastModified: oldTime });
    const knownMap = new Map(fnBody.files.map((f) => [f.filename.toLowerCase(), f]));
    const scan = await scanFolderForSync(root, knownMap, { minAgeMs: 5000 });
    expect(scan.toUpload.map((b) => b.primaryFile.name)).toEqual(["ACC-1746605532257.csv"]);
    expect(scan.readyToArchive.map((b) => b.primaryFile.name)).toEqual(["F12026-1000000000000.csv"]);

    // 3. POST / upgrades the legacy ACC row in place, updating sim/display/discipline & preserving id/notes
    const accPayload: ParsedSessionPayload = {
      sim: "acc",
      game_display_name: "Assetto Corsa Competizione (SRT)",
      filename: "ACC-1746605532257.csv",
      car_id: "BMW M4 GT3",
      track_raw: "Imola",
      track_city: "Imola",
      track_length_m: 4959,
      regulation_year: "2025",
      discipline: "gt",
      car_class: "GT3",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 52.6,
      capabilities: inferSessionCapabilities({ sim: "acc", discipline: "gt" }),
      session_type: "PRACTICE",
      session_confidence: "high",
      session_reason: "Assetto Corsa Competizione (SRT) · 30296/34713 valid rows @ 52.6 Hz",
      game_mode_label: "Practice",
      recorded_at: "2025-05-07T08:12:12.257Z",
      weather: "Dry",
      track_temp_c: 26,
      air_temp_c: 21,
      best_lap_s: 109.415,
      valid_lap_count: 6,
      total_lap_count: 6,
      constant_groups: {},
      assists: { Gearbox: "Auto" },
      setup: { "TC Level": "6" },
      events: [],
      preamble_text: "",
      laps: [],
      traces: [],
      source_file_size: 27000,
    };

    const upRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(accPayload) },
      env
    );
    expect(upRes.status).toBe(200);
    const upBody = (await upRes.json()) as { id: string; status: string; upgraded: boolean };
    expect(upBody).toMatchObject({ id: "legacy-acc-id", status: "upgraded", upgraded: true });

    const saved = sessions.get("legacy-acc-id")!;
    expect(saved.sim).toBe("acc");
    expect(saved.game_display_name).toBe("Assetto Corsa Competizione (SRT)");
    expect(saved.discipline).toBe("gt");
    expect(saved.user_notes).toBe("My first ACC test");
    expect(String(saved.capabilities_json)).toContain("has_abs_tc_channels");

    // 4. Mark 60hz committed, then re-posting identical payload skips as duplicate
    saved.trace_resolution = "60hz";
    const dupRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(accPayload) },
      env
    );
    expect(await dupRes.json()).toEqual({ id: "legacy-acc-id", status: "duplicate", skipped: true });
  });

  it("unifies F1 SRT header detection to recognize real F1 24/25/26/27 exports and reject ACC headers", () => {
    const adapter = new F1SrtAdapter();
    const probe = (filename: string, cols: string[]) => {
      const headerText = cols.join("\t") + "\n";
      return {
        filename,
        ext: ".csv",
        headerText,
        magicBytes: new TextEncoder().encode(headerText),
      };
    };

    expect(isF1SrtHeader(new Set(["ers_store", "ers_deployMode", "gear", "throttle"]))).toBe(true);
    expect(isF1SrtHeader(new Set(["regulations_2026", "throttle", "brake"]))).toBe(true);
    expect(isF1SrtHeader(new Set(["ruleSet", "throttle", "brake"]))).toBe(true);
    expect(isF1SrtHeader(new Set(["drs", "ers_deployMode"]))).toBe(true);
    expect(isF1SrtHeader(new Set(["ers_store", "tc_lvl", "abs_lvl"]))).toBe(false);
    expect(isF1SrtHeader(new Set(["drs", "tyre_tempCore_0", "track_grip_status"]))).toBe(false);

    expect(adapter.canHandle(probe("F12025-1746605532257.csv", ["lap_number", "ers_store", "drs"]))).toBe(true);
    expect(adapter.canHandle(probe("F12026-1746605532257.csv", ["lap_number", "activeAero_mode", "regulations_2026"]))).toBe(true);
    expect(adapter.canHandle(probe("F12027-1800000000000.csv", ["lap_number", "ers_store_energy"]))).toBe(true);
    expect(adapter.canHandle(probe("ACC-1746605532257.csv", ["lapNum", "tc_lvl", "abs_lvl", "ers_store"]))).toBe(false);
  });

  function buildAccCsvFile(
    filename: string,
    lapsSpec: Array<{
      lapNum: number;
      lapFlag?: number;
      startSpdMs?: number;
      cruiseSpdMs?: number;
      fuelStart?: number;
      fuelEnd?: number;
      pos?: number | ((i: number) => number);
      flags?: number | ((i: number) => number);
      penaltyType?: number;
      penalties?: number;
      pitStatus?: number | ((i: number) => number);
      mandatoryPit?: number | ((i: number) => number);
      missingPits?: number | ((i: number) => number);
      pitWinStart?: number;
      pitWinEnd?: number;
      ai?: number | ((i: number) => number);
      networkGame?: number;
      tyreSet?: number;
      rows?: number;
    }>
  ): File {
    const header = [
      "validBin", "carId", "trackId", "trackLength", "lapNum", "lapFlag", "lap_distance", "lap_time",
      "velocity_X", "velocity_Y", "velocity_Z", "throttle", "brake", "clutch", "steering",
      "gear", "rpm", "gforce_X", "gforce_Y", "world_position_X", "world_position_Y",
      "tyre_press_0", "tyre_press_1", "tyre_press_2", "tyre_press_3",
      "tyre_tempCore_0", "tyre_tempCore_1", "tyre_tempCore_2", "tyre_tempCore_3",
      "abs", "traction_ctrl", "tc_lvl", "abs_lvl", "fuel", "race_position",
      "flags_status", "penalty_type", "penalties", "pit_status", "mandatory_pit", "missing_pits",
      "pit_win_start", "pit_win_end", "ai", "networkGame", "tyre_set",
    ];
    const lines = [header.join("\t")];
    for (const lp of lapsSpec) {
      const n = lp.rows ?? 30;
      const startSpd = lp.startSpdMs ?? 55;
      const cruiseSpd = lp.cruiseSpdMs ?? 55;
      const fStart = lp.fuelStart ?? 40;
      const fEnd = lp.fuelEnd ?? fStart - 2.5;
      for (let i = 0; i < n; i++) {
        const frac = i / Math.max(1, n - 1);
        const spd = i < 3 ? startSpd : cruiseSpd;
        const pos = typeof lp.pos === "function" ? lp.pos(i) : lp.pos ?? 1;
        const flags = typeof lp.flags === "function" ? lp.flags(i) : lp.flags ?? 0;
        const pitStatus = typeof lp.pitStatus === "function" ? lp.pitStatus(i) : lp.pitStatus ?? 0;
        const mandatoryPit = typeof lp.mandatoryPit === "function" ? lp.mandatoryPit(i) : lp.mandatoryPit ?? 0;
        const missingPits = typeof lp.missingPits === "function" ? lp.missingPits(i) : lp.missingPits ?? -1;
        const ai = typeof lp.ai === "function" ? lp.ai(i) : lp.ai ?? 0;
        lines.push([
          "1", "bmw_m4_gt3", "Monza", "5793", String(lp.lapNum), String(lp.lapFlag ?? 0),
          String(Math.round(frac * 5700)), (frac * 108).toFixed(3),
          spd.toFixed(1), "0", "0", "1", "0", "1", "0",
          "5", "6800", "0.2", "0.1", String(i * 15), String(Math.sin(i / 4) * 30),
          "184000", "184000", "184000", "184000",
          "82", "82", "81", "81",
          "0", "0", "5", "5", (fStart + (fEnd - fStart) * frac).toFixed(2), String(pos),
          String(flags), String(lp.penaltyType ?? 0), String(lp.penalties ?? 0), String(pitStatus),
          String(mandatoryPit), String(missingPits),
          String(lp.pitWinStart ?? -1), String(lp.pitWinEnd ?? -1), String(ai),
          String(lp.networkGame ?? 0), String(lp.tyreSet ?? 1),
        ].join("\t"));
      }
    }
    return new File([lines.join("\n")], filename);
  }

  it("classifies ACC Sprint (finished), Race (incomplete), Race (DSQ), Pit-Window Practice trap, Qualifying, and filename hints", async () => {
    // 1. ACC Sprint finished (lapFlag=1 rolling start, active pit window, mandatory pit completed, checkered flag)
    const sprintFile = buildAccCsvFile("ACC-1746605532258.csv", [
      { lapNum: 0, lapFlag: 1, startSpdMs: 19, cruiseSpdMs: 55, pos: 8, flags: (i) => (i < 2 ? 7 : 0), missingPits: 1, mandatoryPit: 0, pitWinStart: 120000, pitWinEnd: 480000, ai: (i) => (i < 2 ? 1 : 0), tyreSet: 1 },
      { lapNum: 1, lapFlag: 0, startSpdMs: 55, cruiseSpdMs: 55, pos: 7, pitStatus: (i) => (i >= 10 && i <= 14 ? 1 : 0), missingPits: (i) => (i >= 14 ? 0 : 1), mandatoryPit: (i) => (i >= 14 ? 1 : 0), pitWinStart: 120000, pitWinEnd: 480000, tyreSet: 2 },
      { lapNum: 2, lapFlag: 0, startSpdMs: 55, cruiseSpdMs: 55, pos: 6, flags: (i) => (i >= 27 ? 5 : 0), missingPits: 0, mandatoryPit: 1, pitWinStart: 120000, pitWinEnd: 480000, tyreSet: 2 },
    ]);
    const sprintRes = await parseTelemetryFile({ file: sprintFile });
    expect(sprintRes.payload.session_type).toBe("SPRINT");
    expect(sprintRes.payload.session_confidence).toBe("high");
    expect(sprintRes.payload.laps.every((l) => l.is_valid)).toBe(true); // lapFlag=1 NOT treated as invalid
    expect(sprintRes.payload.laps).toHaveLength(3);
    expect(sprintRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toBe("Race Finished (Checkered Flag Observed)");
    expect(sprintRes.payload.constant_groups["Session & Rules"]?.["Mandatory Pit Stop"]).toBe("Completed");
    expect(sprintRes.payload.constant_groups["Session & Rules"]?.["Pit Window"]).toContain("6m 00s");
    expect(sprintRes.payload.events.some((e) => e.category === "PIT" && e.message.includes("Mandatory pit stop completed"))).toBe(true);
    expect(sprintRes.payload.events.some((e) => e.category === "FLAG" && e.message.includes("Checkered flag"))).toBe(true);
    expect(sprintRes.payload.preamble_text).toContain("[SESSION & RULES]");

    // 2. ACC Race incomplete (rolling start, mid-lap overtakes, unserved mandatory pit, NO checkered flag)
    const incompleteRaceFile = buildAccCsvFile("ACC-1746605532259.csv", [
      { lapNum: 0, startSpdMs: 19, cruiseSpdMs: 55, pos: (i) => (i >= 8 && i <= 20 ? 9 : 10), missingPits: 1, mandatoryPit: 0, pitWinStart: -1, pitWinEnd: -1 },
      { lapNum: 1, startSpdMs: 55, cruiseSpdMs: 55, pos: (i) => (i >= 10 && i <= 22 ? 8 : 9), missingPits: 1, mandatoryPit: 0, pitWinStart: -1, pitWinEnd: -1 },
    ]);
    const incRes = await parseTelemetryFile({ file: incompleteRaceFile });
    expect(incRes.payload.session_type).toBe("RACE");
    expect(incRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Incomplete / Did Not Finish");
    expect(incRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("1 Mandatory Pit Stop(s) Unserved");
    expect(incRes.payload.constant_groups["Session & Rules"]?.["Position Context"]).toContain("NOT confirmed finish");

    // 3. ACC Race DSQ (penalty_type=13 + black flag)
    const dsqRaceFile = buildAccCsvFile("ACC-1746605532260.csv", [
      { lapNum: 0, startSpdMs: 19, cruiseSpdMs: 55, pos: 5, penaltyType: 13, flags: 3, missingPits: 1, mandatoryPit: 0 },
      { lapNum: 1, startSpdMs: 55, cruiseSpdMs: 55, pos: 5, penaltyType: 13, flags: 3, missingPits: 1, mandatoryPit: 0 },
    ]);
    const dsqRes = await parseTelemetryFile({ file: dsqRaceFile });
    expect(dsqRes.payload.session_type).toBe("RACE");
    expect(dsqRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Disqualified (DSQ");
    expect(dsqRes.payload.events.some((e) => e.category === "PENALTY" && e.message.includes("Ignored Mandatory Pit Stop"))).toBe(true);
    expect(dsqRes.payload.events.some((e) => e.category === "FLAG" && e.message.includes("Black flag"))).toBe(true);

    // 4. ACC Sprint weekend Practice pit-window trap (pit_win_* populated in static memory during solo flying-start Practice!)
    const trapPracticeFile = buildAccCsvFile("ACC-1746605532261.csv", [
      { lapNum: 0, startSpdMs: 55, cruiseSpdMs: 55, fuelStart: 62, fuelEnd: 59, pos: 1, pitWinStart: 120000, pitWinEnd: 480000, missingPits: -1 },
      { lapNum: 1, startSpdMs: 55, cruiseSpdMs: 55, fuelStart: 59, fuelEnd: 56, pos: 1, pitWinStart: 120000, pitWinEnd: 480000, missingPits: -1 },
    ]);
    const trapRes = await parseTelemetryFile({ file: trapPracticeFile });
    expect(trapRes.payload.session_type).toBe("PRACTICE");
    expect(trapRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Non-Race Session");
    expect(trapRes.payload.constant_groups["Session & Rules"]?.["Pit Window"]).toBeUndefined();

    // 5. ACC Qualifying (multi-car short low-fuel run, checkered flag at session timer end)
    const qualiFile = buildAccCsvFile("ACC-1746605532262.csv", [
      { lapNum: 0, startSpdMs: 55, cruiseSpdMs: 55, fuelStart: 22, fuelEnd: 19.5, pos: 4 },
      { lapNum: 1, startSpdMs: 55, cruiseSpdMs: 55, fuelStart: 19.5, fuelEnd: 17, pos: 3 },
      { lapNum: 2, startSpdMs: 55, cruiseSpdMs: 55, fuelStart: 17, fuelEnd: 14.5, pos: 2, flags: (i) => (i >= 27 ? 5 : 0) },
    ]);
    const qualiRes = await parseTelemetryFile({ file: qualiFile });
    expect(qualiRes.payload.session_type).toBe("QUALIFYING");
    expect(qualiRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Non-Race Session (Qualifying)");
    expect(qualiRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("NOT a race finish");
    expect(qualiRes.payload.preamble_text).toContain("Timing P2");

    // 6. ACC filename hints
    const fnSprint = await parseTelemetryFile({ file: buildAccCsvFile("ACC-Monza-Sprint.csv", [{ lapNum: 0 }]) });
    expect(fnSprint.payload.session_type).toBe("SPRINT");
    expect(fnSprint.payload.session_confidence).toBe("high");
    const fnQuali = await parseTelemetryFile({ file: buildAccCsvFile("ACC-BrandsHatch-Quali.csv", [{ lapNum: 0 }]) });
    expect(fnQuali.payload.session_type).toBe("QUALIFYING");
    expect(fnQuali.payload.session_confidence).toBe("high");
  });

  it("upgrades non-manual 60Hz ACC sessions in place on re-upload while preserving manual edits and notes", async () => {
    const sessions = new Map<string, Record<string, unknown>>([
      [
        "old-acc-auto",
        {
          id: "old-acc-auto",
          sim: "acc",
          game_display_name: "Assetto Corsa Competizione (SRT)",
          filename: "ACC-1746605599999.csv",
          car_id: "BMW M4 GT3",
          track_raw: "Monza",
          track_city: "Monza",
          track_length_m: 5793,
          regulation_year: "",
          discipline: "gt",
          car_class: "GT3",
          session_format: "circuit",
          surface_type: "tarmac",
          sample_rate_hz: 60,
          capabilities_json: JSON.stringify(inferSessionCapabilities({ sim: "acc", discipline: "gt" })),
          constant_groups_json: "{}",
          session_type: "PRACTICE",
          session_confidence: "medium",
          session_reason: "old parser",
          game_mode_label: "Practice",
          recorded_at: "2026-12-01T12:00:00.000Z",
          weather: "Dry",
          track_temp_c: 25,
          air_temp_c: 20,
          best_lap_s: 108.5,
          valid_lap_count: 3,
          total_lap_count: 3,
          user_notes: "My Monza sprint",
          r2_trace_key: "traces/old-acc-auto.json",
          trace_resolution: "60hz",
          source_file_size: 15000,
          created_at: "2026-12-01T12:00:00.000Z",
        },
      ],
      [
        "old-acc-manual",
        {
          id: "old-acc-manual",
          sim: "acc",
          game_display_name: "Assetto Corsa Competizione (SRT)",
          filename: "ACC-1746605588888.csv",
          car_id: "BMW M4 GT3",
          track_raw: "Imola",
          track_city: "Imola",
          track_length_m: 4959,
          regulation_year: "",
          discipline: "gt",
          car_class: "GT3",
          session_format: "circuit",
          surface_type: "tarmac",
          sample_rate_hz: 60,
          capabilities_json: JSON.stringify(inferSessionCapabilities({ sim: "acc", discipline: "gt" })),
          constant_groups_json: "{}",
          session_type: "QUALIFYING",
          session_confidence: "manual",
          session_reason: "Manually edited by user",
          game_mode_label: "Qualifying",
          recorded_at: "2026-12-02T12:00:00.000Z",
          weather: "Dry",
          track_temp_c: 25,
          air_temp_c: 20,
          best_lap_s: 109.1,
          valid_lap_count: 2,
          total_lap_count: 2,
          user_notes: "Keep manual Quali",
          r2_trace_key: "traces/old-acc-manual.json",
          trace_resolution: "60hz",
          source_file_size: 14000,
          created_at: "2026-12-02T12:00:00.000Z",
        },
      ],
    ]);

    const db = {
      prepare(sql: string) {
        let params: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) { params = args; return stmt; },
          async first() {
            if (sql.includes("FROM sessions") && sql.includes("LOWER(filename) = LOWER(?)")) {
              const [fn, rec, city] = params as [string, string, string];
              for (const s of sessions.values()) {
                if (String(s.filename).toLowerCase() === fn.toLowerCase() && (s.recorded_at === rec || s.track_city === city)) {
                  return { ...s };
                }
              }
              return null;
            }
            if (sql.includes("FROM driver_profile")) return { latest_assists_json: "{}", assists_by_sim_json: "{}", track_pbs_json: "{}" };
            return null;
          },
          async all() {
            if (sql.includes("FROM sessions")) return { results: [...sessions.values()] };
            return { results: [] };
          },
          async run() {
            if (sql.startsWith("UPDATE sessions") && sql.includes("SET sim = ?, game_display_name = ?")) {
              const [
                sim, game_display_name, car_id, track_raw, track_city, track_length_m,
                regulation_year, discipline, car_class, session_format, surface_type,
                sample_rate_hz, capabilities_json, session_type, session_confidence,
                session_reason, game_mode_label, weather, track_temp_c, air_temp_c,
                best_lap_s, valid_lap_count, total_lap_count, constant_groups_json,
                assists_json, setup_json, events_json, preamble_text, r2_trace_key,
                source_file_size, id,
              ] = params;
              const s = sessions.get(String(id));
              if (s) {
                Object.assign(s, {
                  sim, game_display_name, car_id, track_raw, track_city, track_length_m,
                  regulation_year, discipline, car_class, session_format, surface_type,
                  sample_rate_hz, capabilities_json, session_type, session_confidence,
                  session_reason, game_mode_label, weather, track_temp_c, air_temp_c,
                  best_lap_s, valid_lap_count, total_lap_count, constant_groups_json,
                  assists_json, setup_json, events_json, preamble_text, r2_trace_key,
                  trace_resolution: "adaptive_650", source_file_size,
                });
              }
            }
            return { success: true };
          },
        };
        return stmt;
      },
      async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
        for (const s of stmts) await s.run();
      },
    } as unknown as D1Database;
    const env = { DB: db, TELEMETRY_BUCKET: { async put() {}, async get() { return null; } } } as unknown as Env;

    const fnRes = await telemetryRoutes.request("/filenames", { method: "GET" }, env);
    const fnBody = (await fnRes.json()) as { files: KnownTelemetryFile[] };
    const autoKnown = fnBody.files.find((f) => f.filename === "ACC-1746605599999.csv")!;
    expect(autoKnown.has_session_rules).toBe(false);
    expect(isAccMissingSessionRules(autoKnown.filename, autoKnown)).toBe(true);

    const upgradedPayload: ParsedSessionPayload = {
      sim: "acc",
      game_display_name: "Assetto Corsa Competizione (SRT)",
      filename: "ACC-1746605599999.csv",
      car_id: "BMW M4 GT3",
      track_raw: "Monza",
      track_city: "Monza",
      track_length_m: 5793,
      regulation_year: "",
      discipline: "gt",
      car_class: "GT3",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 60,
      capabilities: inferSessionCapabilities({ sim: "acc", discipline: "gt" }),
      session_type: "SPRINT",
      session_confidence: "high",
      session_reason: "Inferred Sprint",
      game_mode_label: "Sprint",
      recorded_at: "2026-12-01T12:00:00.000Z",
      weather: "Dry",
      track_temp_c: 25,
      air_temp_c: 20,
      best_lap_s: 108.5,
      valid_lap_count: 3,
      total_lap_count: 3,
      constant_groups: {
        "Session & Rules": {
          "Session Type": "SPRINT (Sprint)",
          "Completion Status": "Race Finished (Checkered Flag Observed)",
          "Checkered Flag": "Observed",
        },
      },
      assists: {},
      setup: {},
      events: [],
      preamble_text: "",
      laps: [],
      traces: [],
      source_file_size: 15000,
    };

    const upRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(upgradedPayload) },
      env
    );
    expect(await upRes.json()).toMatchObject({ id: "old-acc-auto", status: "upgraded", upgraded: true });
    const savedAuto = sessions.get("old-acc-auto")!;
    expect(savedAuto.session_type).toBe("SPRINT");
    expect(savedAuto.user_notes).toBe("My Monza sprint");
    expect(String(savedAuto.constant_groups_json)).toContain("Race Finished (Checkered Flag Observed)");

    // Second upload skips as duplicate once 60hz committed
    savedAuto.trace_resolution = "60hz";
    const dupRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(upgradedPayload) },
      env
    );
    expect(await dupRes.json()).toEqual({ id: "old-acc-auto", status: "duplicate", skipped: true });

    // Manual edit preserved on re-upload while Session & Rules backfill cleanly
    const manualPayload: ParsedSessionPayload = {
      ...upgradedPayload,
      filename: "ACC-1746605588888.csv",
      track_city: "Imola",
      recorded_at: "2026-12-02T12:00:00.000Z",
      session_type: "RACE",
    };
    const manRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(manualPayload) },
      env
    );
    expect(await manRes.json()).toMatchObject({ id: "old-acc-manual", status: "upgraded", upgraded: true });
    const savedManual = sessions.get("old-acc-manual")!;
    expect(savedManual.session_type).toBe("QUALIFYING");
    expect(savedManual.session_confidence).toBe("manual");
    expect(savedManual.user_notes).toBe("Keep manual Quali");
    expect(String(savedManual.constant_groups_json)).toContain("Non-Race Session (QUALIFYING)");
  });

  it("matches ACC session types in selectRelevantSessions and includes GT3/ACC race rules in coach guide", () => {
    const sessions = [
      { id: "p", sim: "acc", discipline: "gt", track_city: "Monza", session_type: "PRACTICE", car_id: "BMW M4 GT3", recorded_at: "2026-12-01" },
      { id: "q", sim: "acc", discipline: "gt", track_city: "Monza", session_type: "QUALIFYING", car_id: "BMW M4 GT3", recorded_at: "2026-12-02" },
      { id: "s", sim: "acc", discipline: "gt", track_city: "Monza", session_type: "SPRINT", car_id: "BMW M4 GT3", recorded_at: "2026-12-03" },
      { id: "r", sim: "acc", discipline: "gt", track_city: "Spa", session_type: "RACE", car_id: "BMW M4 GT3", recorded_at: "2026-12-04" },
    ];
    expect(selectRelevantSessions(sessions, null, "How was my sprint?", 1)[0].id).toBe("s");
    expect(selectRelevantSessions(sessions, null, "Review my endurance race", 1)[0].id).toBe("r");
    expect(selectRelevantSessions(sessions, null, "Check my quali lap", 1)[0].id).toBe("q");
    expect(selectRelevantSessions(sessions, null, "Look at my practice stint", 1)[0].id).toBe("p");

    const guide = getDisciplineMechanicsGuide({ discipline: "gt", sim: "acc", gameDisplayName: "ACC" });
    expect(guide).toContain("countdown clock");
    expect(guide).toContain("Pit Window");
    expect(guide).toContain("NO refueling");
    expect(guide).toContain("driver stint timers");
    expect(guide).toContain("discards out-laps and incomplete laps");
  });

  it("scales multiSrtParser pedals and tyre wear at session level and labels ACC damage in damage pts", async () => {
    const cols = [
      "validBin",
      "carId",
      "trackId",
      "trackLength",
      "gameMode",
      "lapNum",
      "lap_distance",
      "lap_time",
      "velocity_X",
      "velocity_Y",
      "velocity_Z",
      "throttle",
      "brake",
      "steering",
      "gear",
      "rpm",
      "tyre_wear_0",
      "tyre_wear_1",
      "tyre_wear_2",
      "tyre_wear_3",
      "tyre_tempCore_0",
      "tyre_tempCore_1",
      "tyre_tempCore_2",
      "tyre_tempCore_3",
      "front_damage",
      "tc_lvl",
      "abs_lvl",
    ];
    const lines = [cols.join("\t")];
    for (let i = 0; i < 30; i++) {
      lines.push(
        [
          1,
          "bmw_m4_gt3",
          "monza",
          5793,
          0,
          0,
          i * 180,
          (i * 2.5).toFixed(2),
          55,
          0,
          0,
          100,
          i === 10 ? 0.5 : i === 20 ? 85 : 0,
          0,
          5,
          6500,
          0.15,
          0.12,
          0.18,
          0.14,
          85,
          85,
          84,
          84,
          i >= 15 ? 4.2 : 0,
          3,
          3,
        ].join("\t")
      );
    }

    const file = new File([lines.join("\n") + "\n"], "ACC-1746605599999.csv", { type: "text/csv" });
    const { payload, fullLaps60Hz } = await parseTelemetryFile({ file });
    // 0.5% brake drag stays 0.5% (not 50%)
    expect(fullLaps60Hz[0].brk[10]).toBe(0.5);
    // 0..1 tyre wear scales to 15%
    expect(payload.laps[0].wear_fl_pct).toBe(15);
    // ACC damage event uses "damage pts", never "%"
    const dmgEv = payload.events.find((e) => e.category === "DAMAGE");
    expect(dmgEv).toBeDefined();
    expect(dmgEv!.message).toContain("damage pts");
    expect(dmgEv!.message).not.toContain("%");
  });
});
