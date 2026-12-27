import { describe, expect, it } from "vitest";
import {
  deleteAllSessionTraces,
  fullLapTraceKey,
  getFullLapTrace60Hz,
  getTraceBundle,
  putRawGzippedFullLapTrace,
  putTraceBundle,
} from "../src/worker/services/traceStorage";
import { telemetryRoutes } from "../src/worker/routes/telemetry";
import {
  scanFolderForNewTelemetry,
  scanFolderForSync,
  type DirectoryHandleLike,
  type FileHandleLike,
} from "../src/client/folderSync";
import type {
  FullLapTrace60Hz,
  KnownTelemetryFile,
  LapTraceBundle,
  ParsedSessionPayload,
} from "../src/shared/types";

function createMockBucket() {
  const store = new Map<
    string,
    { body: ArrayBuffer; httpMetadata?: { contentType?: string; contentEncoding?: string } }
  >();
  return {
    store,
    bucket: {
      async put(
        key: string,
        value: ArrayBuffer | string,
        opts?: { httpMetadata?: { contentType?: string; contentEncoding?: string } }
      ) {
        const body =
          typeof value === "string"
            ? new TextEncoder().encode(value).buffer
            : value;
        store.set(key, { body, httpMetadata: opts?.httpMetadata });
      },
      async get(key: string) {
        const entry = store.get(key);
        if (!entry) return null;
        return {
          httpMetadata: entry.httpMetadata,
          async arrayBuffer() {
            return entry.body;
          },
        };
      },
      async delete(keys: string | string[]) {
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          store.delete(k);
        }
      },
      async list(opts?: { prefix?: string; cursor?: string }) {
        const prefix = opts?.prefix ?? "";
        const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
        const start = opts?.cursor ? Number(opts.cursor) : 0;
        const page = all.slice(start, start + 2);
        const nextCursor = start + 2 < all.length ? String(start + 2) : undefined;
        return {
          objects: page.map((key) => ({ key })),
          truncated: Boolean(nextCursor),
          cursor: nextCursor,
        };
      },
    } as unknown as R2Bucket,
  };
}

function createMockTelemetryD1() {
  const sessions = new Map<string, Record<string, unknown>>();
  const laps: Array<Record<string, unknown>> = [];
  let profile = {
    latest_assists_json: "{}",
    assists_by_sim_json: "{}",
    track_pbs_json: "{}",
  };

  const db = {
    sessions,
    laps,
    prepare(sql: string) {
      let params: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          params = args;
          return stmt;
        },
        async first<T = Record<string, unknown>>() {
          if (sql.includes("FROM sessions") && sql.includes("LOWER(filename) = LOWER(?)")) {
            const [filename, recordedAt, trackCity] = params as [string, string, string];
            for (const s of sessions.values()) {
              if (
                String(s.filename).toLowerCase() === filename.toLowerCase() &&
                (s.recorded_at === recordedAt ||
                  s.track_city === trackCity ||
                  s.capabilities_json === "{}" ||
                  s.capabilities_json == null)
              ) {
                return { ...s } as T;
              }
            }
            return null;
          }
          if (sql.includes("FROM sessions WHERE id = ?")) {
            const [id] = params as [string];
            const s = sessions.get(id);
            return (s ? { ...s } : null) as T | null;
          }
          if (sql.includes("FROM driver_profile")) {
            return { ...profile } as T;
          }
          return null;
        },
        async all<T = Record<string, unknown>>() {
          if (sql.includes("FROM sessions")) {
            return { results: [...sessions.values()] as T[] };
          }
          if (sql.includes("FROM laps WHERE session_id = ?")) {
            const [sid] = params as [string];
            return { results: laps.filter((l) => l.session_id === sid) as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          if (sql.startsWith("INSERT INTO sessions")) {
            const [
              id,
              sim,
              game_display_name,
              filename,
              car_id,
              track_raw,
              track_city,
              track_length_m,
              regulation_year,
              discipline,
              car_class,
              session_format,
              surface_type,
              sample_rate_hz,
              capabilities_json,
              session_type,
              session_confidence,
              session_reason,
              game_mode_label,
              recorded_at,
              weather,
              track_temp_c,
              air_temp_c,
              best_lap_s,
              valid_lap_count,
              total_lap_count,
              constant_groups_json,
              assists_json,
              setup_json,
              events_json,
              preamble_text,
              r2_trace_key,
              trace_resolution,
              source_file_size,
            ] = params;
            if (car_class === null || car_class === undefined) {
              throw new Error("NOT NULL constraint failed: sessions.car_class");
            }
            sessions.set(String(id), {
              id,
              sim,
              game_display_name,
              filename,
              car_id,
              track_raw,
              track_city,
              track_length_m,
              regulation_year,
              discipline,
              car_class,
              session_format,
              surface_type,
              sample_rate_hz,
              capabilities_json,
              session_type,
              session_confidence,
              session_reason,
              game_mode_label,
              recorded_at,
              weather,
              track_temp_c,
              air_temp_c,
              best_lap_s,
              valid_lap_count,
              total_lap_count,
              constant_groups_json,
              assists_json,
              setup_json,
              events_json,
              preamble_text,
              r2_trace_key,
              trace_resolution,
              source_file_size,
              user_notes: "",
              created_at: new Date().toISOString(),
            });
          } else if (sql.includes("UPDATE sessions") && sql.includes("SET trace_resolution = '60hz'")) {
            const [id] = params as [string];
            const s = sessions.get(id);
            if (s) s.trace_resolution = "60hz";
          } else if (
            sql.startsWith("UPDATE sessions") &&
            sql.includes("trace_resolution = 'adaptive_650'")
          ) {
            const [
              sim,
              game_display_name,
              car_id,
              track_raw,
              track_city,
              track_length_m,
              regulation_year,
              discipline,
              car_class,
              session_format,
              surface_type,
              sample_rate_hz,
              capabilities_json,
              session_type,
              session_confidence,
              session_reason,
              game_mode_label,
              weather,
              track_temp_c,
              air_temp_c,
              best_lap_s,
              valid_lap_count,
              total_lap_count,
              constant_groups_json,
              assists_json,
              setup_json,
              events_json,
              preamble_text,
              r2_trace_key,
              source_file_size,
              id,
            ] = params;
            if (car_class === null || car_class === undefined) {
              throw new Error("NOT NULL constraint failed: sessions.car_class");
            }
            const s = sessions.get(String(id));
            if (s) {
              Object.assign(s, {
                sim,
                game_display_name,
                car_id,
                track_raw,
                track_city,
                track_length_m,
                regulation_year,
                discipline,
                car_class,
                session_format,
                surface_type,
                sample_rate_hz,
                capabilities_json,
                session_type,
                session_confidence,
                session_reason,
                game_mode_label,
                weather,
                track_temp_c,
                air_temp_c,
                best_lap_s,
                valid_lap_count,
                total_lap_count,
                constant_groups_json,
                assists_json,
                setup_json,
                events_json,
                preamble_text,
                r2_trace_key,
                trace_resolution: "adaptive_650",
                source_file_size,
              });
            }
          } else if (sql.startsWith("UPDATE sessions")) {
            const id = String(params[params.length - 1]);
            const s = sessions.get(id);
            if (s) {
              const setClause = sql.slice(sql.indexOf("SET ") + 4, sql.indexOf(" WHERE"));
              const cols = setClause.split(",").map((part) => part.split("=")[0].trim());
              cols.forEach((col, i) => {
                if (col === "car_class" && (params[i] === null || params[i] === undefined)) {
                  throw new Error("NOT NULL constraint failed: sessions.car_class");
                }
                s[col] = params[i];
              });
            }
          } else if (sql.startsWith("INSERT INTO laps")) {
            const [
              id,
              session_id,
              lap_number,
              lap_time_s,
              is_valid,
              is_partial,
              is_best,
              coverage_pct,
              compound,
              tyre_age,
              fuel_start_kg,
              fuel_end_kg,
              wear_fl_pct,
              wear_fr_pct,
              wear_rl_pct,
              wear_rr_pct,
              max_speed_kph,
              avg_tyre_temp_c,
              max_tyre_temp_c,
              ers_end_pct,
              pos_end,
              lockup_events,
              wheelspin_events,
              corner_metrics_json,
              input_metrics_json,
              discipline_metrics_json,
            ] = params;
            laps.push({
              id,
              session_id,
              lap_number,
              lap_time_s,
              is_valid,
              is_partial,
              is_best,
              coverage_pct,
              compound,
              tyre_age,
              fuel_start_kg,
              fuel_end_kg,
              wear_fl_pct,
              wear_fr_pct,
              wear_rl_pct,
              wear_rr_pct,
              max_speed_kph,
              avg_tyre_temp_c,
              max_tyre_temp_c,
              ers_end_pct,
              pos_end,
              lockup_events,
              wheelspin_events,
              corner_metrics_json,
              input_metrics_json,
              discipline_metrics_json,
            });
          } else if (sql.startsWith("DELETE FROM laps WHERE session_id = ?")) {
            const [sid] = params as [string];
            for (let i = laps.length - 1; i >= 0; i--) {
              if (laps[i].session_id === sid) laps.splice(i, 1);
            }
          } else if (sql.startsWith("DELETE FROM sessions WHERE id = ?")) {
            sessions.delete(String(params[0]));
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
  };

  return db as unknown as D1Database & {
    sessions: Map<string, Record<string, unknown>>;
    laps: Array<Record<string, unknown>>;
  };
}

function makeSampleFullLap(lapNumber: number): FullLapTrace60Hz {
  return {
    version: 1,
    lap_number: lapNumber,
    sample_count: 3,
    d: [0, 5, 10],
    t: [0, 0.016, 0.033],
    spd: [250, 240, 230],
    thr: [100, 15.5, 0],
    brk: [0, 25.5, 95.2],
    str: [0, 0.05, 0.2],
    g: [7, 6, 5],
    rpm: [11500, 10800, 9900],
    ers: [80, 79.8, 80.1],
    ers_mode: [1, 1, 1],
    aero: [1, 0, 0],
    ot: [0, 0, 0],
    gx: [0.2, -1.5, -3.2],
    gy: [0, 0.3, 1.8],
    x: [0, 5, 10],
    y: [0, 0, 1],
    slip: [[0, -0.02, -0.22], [0, -0.01, -0.05], [0, 0, 0], [0, 0, 0]],
    tyre_t: [[95, 96, 99], [95, 95, 96], [98, 98, 98], [97, 97, 97]],
    terrain: [[0, 0, 1], [0, 0, 0], [0, 0, 0], [0, 0, 0]],
  };
}

async function gzipJson(obj: unknown): Promise<ArrayBuffer> {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function makeFakeFileHandle(name: string, size: number, lastModified: number): FileHandleLike {
  return {
    kind: "file",
    name,
    async getFile() {
      return {
        name,
        size,
        lastModified,
      } as unknown as File;
    },
  };
}

function makeFakeDir(
  name: string,
  entries: Array<FileHandleLike | DirectoryHandleLike>
): DirectoryHandleLike {
  return {
    kind: "directory",
    name,
    async *values() {
      for (const e of entries) yield e;
    },
    async queryPermission() {
      return "granted";
    },
    async requestPermission() {
      return "granted";
    },
  };
}

describe("traceStorage gzip compression", () => {
  it("compresses trace bundles on write and decompresses on read", async () => {
    const { bucket, store } = createMockBucket();
    const sample: LapTraceBundle[] = [
      {
        lap_number: 1,
        points: Array.from({ length: 200 }, (_, i) => ({
          d: i * 25,
          t: i * 0.4,
          spd: 280 - (i % 50),
          thr: 100,
          brk: 0,
          str: 0.05,
          g: 7,
          rpm: 11200,
          ers: 80,
          aero: 1,
          ot: 0,
          gx: 0.2,
          gy: 1.1,
          x: i * 10,
          y: i * 5,
          hi: i % 5 === 0 ? 1 : 0,
        })),
      },
    ];

    const rawSize = JSON.stringify(sample).length;
    await putTraceBundle(bucket, "traces/test.json", sample);

    const stored = store.get("traces/test.json")!;
    expect(stored.httpMetadata?.contentEncoding).toBe("gzip");
    expect(stored.body.byteLength).toBeLessThan(rawSize * 0.5);

    const decoded = await getTraceBundle(bucket, "traces/test.json");
    expect(decoded).toEqual(sample);
  });

  it("transparently reads legacy uncompressed JSON blobs", async () => {
    const { bucket } = createMockBucket();
    const legacy: LapTraceBundle[] = [{ lap_number: 3, points: [] }];
    await bucket.put("traces/legacy.json", JSON.stringify(legacy), {
      httpMetadata: { contentType: "application/json" },
    });

    const decoded = await getTraceBundle(bucket, "traces/legacy.json");
    expect(decoded).toEqual(legacy);
  });

  it("stores, reads, and paginates cleanup for per-lap 60Hz R2 objects", async () => {
    const { bucket, store } = createMockBucket();
    await putTraceBundle(bucket, "traces/s1.json", []);
    for (const ln of [1, 2, 3]) {
      const gz = await gzipJson(makeSampleFullLap(ln));
      const key = await putRawGzippedFullLapTrace(bucket, "s1", ln, gz);
      expect(key).toBe(fullLapTraceKey("s1", ln));
    }

    const lap2 = await getFullLapTrace60Hz(bucket, "s1", 2);
    expect(lap2).toEqual(makeSampleFullLap(2));
    expect(await getFullLapTrace60Hz(bucket, "s1", 99)).toBeNull();

    // Unrelated session stays untouched
    await putTraceBundle(bucket, "traces/s2.json", []);
    await deleteAllSessionTraces(bucket, "s1", "traces/s1.json");
    expect([...store.keys()]).toEqual(["traces/s2.json"]);
  });
});

describe("scanFolderForNewTelemetry", () => {
  it("skips known duplicates, non-csv files, empty files, and in-progress writes", async () => {
    const oldTime = Date.now() - 60_000;
    const justNow = Date.now() - 500;

    const dir = makeFakeDir("SRT Telemetry", [
      makeFakeFileHandle("F12026-1000000000001.csv", 1024, oldTime), // already uploaded
      makeFakeFileHandle("F12026-1000000000002.csv", 2048, oldTime + 1000), // new (newer)
      makeFakeFileHandle("notes.txt", 500, oldTime), // non-csv
      makeFakeFileHandle("F12026-1000000000003.csv", 0, oldTime), // empty
      makeFakeFileHandle("F12026-1000000000004.csv", 4096, justNow), // still writing
      makeFakeDir("sub", [
        makeFakeFileHandle("F12026-1000000000000.csv", 2048, oldTime - 1000), // new (older, in subdir)
      ]),
    ]);

    const known = new Set(["f12026-1000000000001.csv"]);
    const found = await scanFolderForNewTelemetry(dir, known, { minAgeMs: 5000 });

    expect(found.map((f) => f.name)).toEqual([
      "F12026-1000000000000.csv",
      "F12026-1000000000002.csv",
    ]);
  });

  it("queues new files, grown partial files, and legacy non-60Hz files in priority order", async () => {
    const oldTime = Date.now() - 60_000;

    const dir = makeFakeDir("SRT Telemetry", [
      makeFakeFileHandle("done60.csv", 5000, oldTime),
      makeFakeFileHandle("legacy-old.csv", 5000, oldTime - 5000),
      makeFakeFileHandle("legacy-new.csv", 5000, oldTime + 5000),
      makeFakeFileHandle("partial-grew.csv", 9000, oldTime + 2000),
      makeFakeFileHandle("brand-new.csv", 4000, oldTime + 3000),
    ]);

    const known = new Map<string, KnownTelemetryFile>([
      [
        "done60.csv",
        { id: "1", filename: "done60.csv", trace_resolution: "60hz", source_file_size: 5000, total_lap_count: 5 },
      ],
      [
        "legacy-old.csv",
        { id: "2", filename: "legacy-old.csv", trace_resolution: "adaptive_650", source_file_size: 5000, total_lap_count: 5 },
      ],
      [
        "legacy-new.csv",
        { id: "3", filename: "legacy-new.csv", trace_resolution: "adaptive_650", source_file_size: 5000, total_lap_count: 5 },
      ],
      [
        "partial-grew.csv",
        { id: "4", filename: "partial-grew.csv", trace_resolution: "60hz", source_file_size: 4000, total_lap_count: 2 },
      ],
    ]);

    const found = await scanFolderForNewTelemetry(dir, known, { minAgeMs: 5000 });
    expect(found.map((f) => f.name)).toEqual([
      "brand-new.csv", // priority 0 (new)
      "partial-grew.csv", // priority 1 (grew on disk)
      "legacy-new.csv", // priority 2 (newest legacy backfill first)
      "legacy-old.csv", // priority 2 (older legacy backfill second)
    ]);
  });

  it("bypasses minAgeMs only for explicitly finalized filenames passed in bypassAgeFor", async () => {
    const justNow = Date.now();
    const dir = makeFakeDir("Telemetry", [
      makeFakeFileHandle("ACC-1750000009999.csv", 12000, justNow),
      makeFakeFileHandle("OTHER-writing.csv", 12000, justNow),
    ]);
    const res = await scanFolderForSync(dir, new Map(), {
      minAgeMs: 5000,
      bypassAgeFor: ["acc-1750000009999.csv"],
    });
    expect(res.toUpload.map((b) => b.primaryFile.name)).toEqual(["ACC-1750000009999.csv"]);
  });
});

describe("telemetryRoutes 60Hz upgrade lifecycle", () => {
  it("upgrades partial/legacy sessions in place preserving id/notes/manual edits, commits 60Hz blobs, skips unchanged 60Hz dupes, and cleans up R2 on delete", async () => {
    const db = createMockTelemetryD1();
    const { bucket, store } = createMockBucket();
    const env = { DB: db, TELEMETRY_BUCKET: bucket } as unknown as Env;

    const basePayload: ParsedSessionPayload = {
      sim: "ea_f1",
      game_display_name: "EA Sports F1 25",
      filename: "F12026-1797000000000.csv",
      car_id: "Haas '26",
      track_raw: "zandvoort",
      track_city: "Zandvoort",
      track_length_m: 4259,
      regulation_year: "2026",
      session_type: "GP",
      session_confidence: "medium",
      session_reason: "auto",
      game_mode_label: "Career",
      recorded_at: "2026-12-19T10:00:00.000Z",
      weather: "Clear",
      track_temp_c: 32,
      air_temp_c: 22,
      best_lap_s: 74.5,
      valid_lap_count: 1,
      total_lap_count: 1,
      constant_groups: {},
      assists: {},
      setup: {},
      events: [],
      preamble_text: "",
      laps: [
        {
          lap_number: 1,
          lap_time_s: 74.5,
          is_valid: true,
          is_partial: false,
          is_best: true,
          coverage_pct: 100,
          compound: "C5 (Soft)",
          tyre_age: 1,
          fuel_start_kg: 12,
          fuel_end_kg: 10,
          wear_fl_pct: 2,
          wear_fr_pct: 1,
          wear_rl_pct: 2,
          wear_rr_pct: 1,
          max_speed_kph: 320,
          avg_tyre_temp_c: 98,
          max_tyre_temp_c: 105,
          ers_end_pct: 40,
          pos_end: 4,
          lockup_events: 0,
          wheelspin_events: 0,
          corner_metrics: [],
          input_metrics: {
            pedal_overlap_ms: 210,
            pedal_overlap_m: 12,
            pedal_overlap_events: 1,
            peak_overlap_pct: 14.5,
            brake_drag_ms: 0,
            brake_drag_max_pct: 0,
            coast_ms: 400,
            coast_m: 20,
            aero_open_pct: 38,
            overtake_used_ms: 1200,
          },
        },
      ],
      traces: [{ lap_number: 1, points: [] }],
      source_file_size: 2000,
    };

    // 1. Initial save
    const createRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(basePayload) },
      env
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; status: string };
    expect(created.status).toBe("saved");

    // 2. Manual edit on session metadata + user_notes + set/clear car_class
    const setClassRes = await telemetryRoutes.request(
      `/${created.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ car_class: "GT3" }),
      },
      env
    );
    expect(setClassRes.status).toBe(200);

    const patchRes = await telemetryRoutes.request(
      `/${created.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_type: "SPRINT", user_notes: "Had great pace", car_class: "" }),
      },
      env
    );
    expect(patchRes.status).toBe(200);

    // 3. Re-upload completed file with 2 laps and bigger source_file_size -> upgrades in place
    const upgradedPayload: ParsedSessionPayload = {
      ...basePayload,
      total_lap_count: 2,
      valid_lap_count: 2,
      source_file_size: 4500,
      laps: [
        basePayload.laps[0],
        { ...basePayload.laps[0], lap_number: 2, lap_time_s: 73.9, is_best: true },
      ],
      traces: [{ lap_number: 1, points: [] }, { lap_number: 2, points: [] }],
    };
    const upRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(upgradedPayload) },
      env
    );
    expect(upRes.status).toBe(200);
    const upBody = (await upRes.json()) as { id: string; status: string; upgraded: boolean; gained_laps: boolean };
    expect(upBody).toEqual({
      id: created.id,
      status: "upgraded",
      upgraded: true,
      gained_laps: true,
    });

    // Preserves manual session_type & user_notes; empty car_class maps to undefined
    const detailRes = await telemetryRoutes.request(`/${created.id}`, { method: "GET" }, env);
    const detail = ((await detailRes.json()) as { session: Record<string, unknown> }).session;
    expect(detail.session_type).toBe("SPRINT");
    expect(detail.user_notes).toBe("Had great pace");
    expect(detail.car_class).toBeUndefined();
    expect(detail.total_lap_count).toBe(2);
    expect(detail.trace_resolution).toBe("adaptive_650");

    // 4. Upload gzipped 60 Hz laps & commit
    const fd = new FormData();
    fd.append("lap_1", new Blob([await gzipJson(makeSampleFullLap(1))], { type: "application/gzip" }), "lap-1.json.gz");
    fd.append("lap_2", new Blob([await gzipJson(makeSampleFullLap(2))], { type: "application/gzip" }), "lap-2.json.gz");
    fd.append("commit", "true");
    const trRes = await telemetryRoutes.request(
      `/${created.id}/traces-60hz`,
      { method: "POST", body: fd },
      env
    );
    expect(trRes.status).toBe(200);
    expect(await trRes.json()).toEqual({ ok: true, stored_laps: 2, committed: true });

    // /filenames reports 60hz
    const fnRes = await telemetryRoutes.request("/filenames", { method: "GET" }, env);
    const fnBody = (await fnRes.json()) as { filenames: string[]; files: KnownTelemetryFile[] };
    expect(fnBody.files[0]).toMatchObject({
      id: created.id,
      trace_resolution: "60hz",
      source_file_size: 4500,
      total_lap_count: 2,
    });

    // 5. Re-uploading unchanged 60 Hz file skips duplicate
    const dupRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(upgradedPayload) },
      env
    );
    expect(await dupRes.json()).toEqual({ id: created.id, status: "duplicate", skipped: true });

    // 6. Delete removes chart bundle + all per-lap 60Hz R2 blobs
    const delRes = await telemetryRoutes.request(`/${created.id}`, { method: "DELETE" }, env);
    expect(await delRes.json()).toEqual({ deleted: true });
    expect(store.size).toBe(0);
  });

  it("PATCH /api/sessions/:id recomputes capabilities_json and clears regulation_year when reclassifying legacy ACC", async () => {
    const db = createMockTelemetryD1();
    const { bucket } = createMockBucket();
    const env = { DB: db, TELEMETRY_BUCKET: bucket } as unknown as Env;

    db.sessions.set("legacy-acc-patch", {
      id: "legacy-acc-patch",
      sim: "ea_f1",
      game_display_name: "EA Sports F1",
      filename: "ACC-1746605532257.csv",
      car_id: "BMW M4 GT3",
      track_raw: "imola",
      track_city: "Imola",
      track_length_m: 4959,
      regulation_year: "2026",
      discipline: "formula",
      car_class: "",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 60,
      capabilities_json: JSON.stringify({ has_ers: true, has_aero_drs: true, max_gear: 8 }),
      session_type: "PRACTICE",
      session_confidence: "medium",
      session_reason: "legacy",
      game_mode_label: "Practice",
      recorded_at: "2025-05-07T08:12:12.257Z",
      weather: "Dry",
      track_temp_c: 26,
      air_temp_c: 21,
      best_lap_s: 109.4,
      valid_lap_count: 2,
      total_lap_count: 2,
      constant_groups_json: "{}",
      assists_json: "{}",
      setup_json: "{}",
      events_json: "[]",
      preamble_text: "",
      r2_trace_key: "traces/legacy-acc-patch.json",
      trace_resolution: "60hz",
      source_file_size: 27000,
      user_notes: "",
      created_at: "2025-05-07T08:15:00.000Z",
    });

    const patchRes = await telemetryRoutes.request(
      "/legacy-acc-patch",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sim: "acc",
          game_display_name: "Assetto Corsa Competizione",
          discipline: "gt",
          regulation_year: "2026",
        }),
      },
      env
    );
    expect(patchRes.status).toBe(200);

    const updated = db.sessions.get("legacy-acc-patch")!;
    expect(updated.sim).toBe("acc");
    expect(updated.discipline).toBe("gt");
    expect(updated.regulation_year).toBe("");
    const caps = JSON.parse(String(updated.capabilities_json));
    expect(caps.has_ers).toBe(false);
    expect(caps.has_aero_drs).toBe(false);
    expect(caps.has_abs_tc_channels).toBe(true);
    expect(caps.max_gear).toBe(6);
  });

  it("upgrades legacy empty-capabilities row in place even when recorded_at and track_city differ", async () => {
    const db = createMockTelemetryD1();
    const { bucket } = createMockBucket();
    const env = { DB: db, TELEMETRY_BUCKET: bucket } as unknown as Env;

    db.sessions.set("legacy-acc-reup", {
      id: "legacy-acc-reup",
      sim: "ea_f1",
      game_display_name: "EA Sports F1",
      filename: "ACC-1746605532257.csv",
      car_id: "Unknown Car",
      track_raw: "unknown",
      track_city: "Unknown Track",
      track_length_m: 0,
      regulation_year: "2026",
      discipline: "formula",
      car_class: "",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 60,
      capabilities_json: "{}",
      session_type: "PRACTICE",
      session_confidence: "low",
      session_reason: "legacy",
      game_mode_label: "Practice",
      recorded_at: "2025-01-01T00:00:00.000Z",
      weather: "Dry",
      track_temp_c: 0,
      air_temp_c: 0,
      best_lap_s: 110.0,
      valid_lap_count: 1,
      total_lap_count: 1,
      constant_groups_json: "{}",
      assists_json: "{}",
      setup_json: "{}",
      events_json: "[]",
      preamble_text: "",
      r2_trace_key: "traces/legacy-acc-reup.json",
      trace_resolution: "60hz",
      source_file_size: 27000,
      user_notes: "Keep my note",
      created_at: "2025-01-01T00:05:00.000Z",
    });

    const accPayload: ParsedSessionPayload = {
      sim: "acc",
      game_display_name: "Assetto Corsa Competizione",
      filename: "ACC-1746605532257.csv",
      car_id: "BMW M4 GT3",
      track_raw: "imola",
      track_city: "Imola",
      track_length_m: 4959,
      regulation_year: "2025",
      discipline: "gt",
      car_class: "GT3",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 52.6,
      session_type: "PRACTICE",
      session_confidence: "high",
      session_reason: "re-parsed",
      game_mode_label: "Practice",
      recorded_at: "2025-05-07T08:12:12.257Z",
      weather: "Dry",
      track_temp_c: 26,
      air_temp_c: 21,
      best_lap_s: 109.415,
      valid_lap_count: 6,
      total_lap_count: 6,
      constant_groups: {},
      assists: {},
      setup: {},
      events: [],
      preamble_text: "",
      laps: [],
      traces: [],
      source_file_size: 27000,
    };

    const res = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(accPayload) },
      env
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: "legacy-acc-reup", status: "upgraded", upgraded: true });

    const saved = db.sessions.get("legacy-acc-reup")!;
    expect(saved.sim).toBe("acc");
    expect(saved.track_city).toBe("Imola");
    expect(saved.regulation_year).toBe("");
    expect(saved.user_notes).toBe("Keep my note");
  });

  it("upgrades broken 60hz session (0m track, 0 valid laps, null best lap) in place and triggers folderSync re-parse", async () => {
    const db = createMockTelemetryD1();
    const { bucket } = createMockBucket();
    const env = { DB: db, TELEMETRY_BUCKET: bucket } as unknown as Env;

    db.sessions.set("broken-acc-misano", {
      id: "broken-acc-misano",
      sim: "acc",
      game_display_name: "Assetto Corsa Competizione",
      filename: "ACC-1750000000000.csv",
      car_id: "BMW M4 GT3",
      track_raw: "misano",
      track_city: "Misano",
      track_length_m: 0,
      regulation_year: "",
      discipline: "gt",
      car_class: "GT3",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 60,
      capabilities_json: JSON.stringify({ has_tyre_temps: true, max_gear: 6 }),
      session_type: "PRACTICE",
      session_confidence: "medium",
      session_reason: "old parser",
      game_mode_label: "Practice",
      recorded_at: "2025-06-15T12:00:00.000Z",
      weather: "Dry",
      track_temp_c: 28,
      air_temp_c: 22,
      best_lap_s: null,
      valid_lap_count: 0,
      total_lap_count: 3,
      constant_groups_json: JSON.stringify({ "Session & Rules": { "Completion Status": "Non-Race" } }),
      assists_json: "{}",
      setup_json: "{}",
      events_json: "[]",
      preamble_text: "",
      r2_trace_key: "traces/broken-acc-misano.json",
      trace_resolution: "60hz",
      source_file_size: 50000,
      user_notes: "Misano session note",
      created_at: "2025-06-15T12:05:00.000Z",
    });

    // /filenames returns track_length_m
    const fnRes = await telemetryRoutes.request("/filenames", { method: "GET" }, env);
    const fnBody = (await fnRes.json()) as { files: KnownTelemetryFile[] };
    expect(fnBody.files[0]).toMatchObject({
      id: "broken-acc-misano",
      track_length_m: 0,
      total_lap_count: 3,
    });

    // folderSync queues broken 0m session with laps, but skips valid track_length_m > 0 even with 0 valid laps
    const oldTime = Date.now() - 60_000;
    const dir = makeFakeDir("Telemetry", [
      makeFakeFileHandle("ACC-1750000000000.csv", 50000, oldTime),
      makeFakeFileHandle("ACC-1750000000001.csv", 50000, oldTime),
    ]);
    const known = new Map<string, KnownTelemetryFile>([
      [
        "acc-1750000000000.csv",
        {
          id: "broken-acc-misano",
          filename: "ACC-1750000000000.csv",
          sim: "acc",
          trace_resolution: "60hz",
          source_file_size: 50000,
          total_lap_count: 3,
          track_length_m: 0,
          has_capabilities: true,
          has_session_rules: true,
        },
      ],
      [
        "acc-1750000000001.csv",
        {
          id: "valid-but-offtrack",
          filename: "ACC-1750000000001.csv",
          sim: "acc",
          trace_resolution: "60hz",
          source_file_size: 50000,
          total_lap_count: 3,
          track_length_m: 4226,
          has_capabilities: true,
          has_session_rules: true,
        },
      ],
    ]);
    const queued = await scanFolderForNewTelemetry(dir, known, { minAgeMs: 5000 });
    expect(queued.map((f) => f.name)).toEqual(["ACC-1750000000000.csv"]);

    // POST / upgrades broken 60hz session in place
    const fixedPayload: ParsedSessionPayload = {
      sim: "acc",
      game_display_name: "Assetto Corsa Competizione",
      filename: "ACC-1750000000000.csv",
      car_id: "BMW M4 GT3",
      track_raw: "misano",
      track_city: "Misano",
      track_length_m: 4226,
      regulation_year: "",
      discipline: "gt",
      car_class: "GT3",
      session_format: "circuit",
      surface_type: "tarmac",
      sample_rate_hz: 60,
      session_type: "PRACTICE",
      session_confidence: "medium",
      session_reason: "re-parsed",
      game_mode_label: "Practice",
      recorded_at: "2025-06-15T12:00:00.000Z",
      weather: "Dry",
      track_temp_c: 28,
      air_temp_c: 22,
      best_lap_s: 110.842,
      valid_lap_count: 2,
      total_lap_count: 3,
      constant_groups: { "Session & Rules": { "Completion Status": "Non-Race" } },
      assists: {},
      setup: {},
      events: [],
      preamble_text: "",
      laps: [],
      traces: [],
      source_file_size: 50000,
    };

    const upRes = await telemetryRoutes.request(
      "/",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fixedPayload) },
      env
    );
    expect(upRes.status).toBe(200);
    expect(await upRes.json()).toMatchObject({ id: "broken-acc-misano", status: "upgraded", upgraded: true });
    const updated = db.sessions.get("broken-acc-misano")!;
    expect(updated.track_length_m).toBe(4226);
    expect(updated.valid_lap_count).toBe(2);
    expect(updated.best_lap_s).toBe(110.842);
    expect(updated.user_notes).toBe("Misano session note");
  });
});
