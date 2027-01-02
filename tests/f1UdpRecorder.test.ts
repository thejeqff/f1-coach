import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTelemetryFile } from "../src/telemetry/registry";
import {
  F1_HEADER_BYTES,
  F1_PACKET_ID,
  F1_SRT_COLUMNS,
  F1SessionState,
  createControlHttpServer,
  createF1RecorderController,
  decodeCarDamagePacket,
  decodeCarTelemetryPacket,
  decodeMotionPacket,
  decodePacketHeader,
  remapWheelsToSrt,
} from "../tools/f1-udp-recorder.mjs";

function writeHeader(
  dv: DataView,
  packetFormat: number,
  packetId: number,
  frameId: number,
  sessionUID = 424242n,
  playerCarIndex = 0
) {
  dv.setUint16(0, packetFormat, true);
  dv.setUint8(2, packetFormat % 100);
  dv.setUint8(3, 1);
  dv.setUint8(4, 10);
  dv.setUint8(5, 1);
  dv.setUint8(6, packetId);
  dv.setBigUint64(7, sessionUID, true);
  dv.setFloat32(15, frameId / 60, true);
  dv.setUint32(19, frameId, true);
  dv.setUint32(23, frameId, true);
  dv.setUint8(27, playerCarIndex);
  dv.setUint8(28, 255);
}

function makeMotionPacket(
  packetFormat: number,
  frameId: number,
  pos: [number, number, number],
  vel: [number, number, number],
  g: [number, number, number]
): Uint8Array {
  const is26 = packetFormat >= 2026;
  const maxCars = is26 ? 24 : 22;
  const stride = is26 ? 54 : 60;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + maxCars * stride);
  const dv = new DataView(buf);
  writeHeader(dv, packetFormat, F1_PACKET_ID.MOTION, frameId);
  const b = F1_HEADER_BYTES;
  dv.setFloat32(b + 0, pos[0], true);
  dv.setFloat32(b + 4, pos[1], true);
  dv.setFloat32(b + 8, pos[2], true);
  dv.setFloat32(b + 12, vel[0], true);
  dv.setFloat32(b + 16, vel[1], true);
  dv.setFloat32(b + 20, vel[2], true);
  if (is26) {
    dv.setInt16(b + 36, Math.round(g[0] * 1000), true);
    dv.setInt16(b + 38, Math.round(g[1] * 1000), true);
    dv.setInt16(b + 40, Math.round(g[2] * 1000), true);
  } else {
    dv.setFloat32(b + 36, g[0], true);
    dv.setFloat32(b + 40, g[1], true);
    dv.setFloat32(b + 44, g[2], true);
  }
  return new Uint8Array(buf);
}

function makeSessionPacket(packetFormat: number, frameId: number, trackId = 7, trackLength = 1000): Uint8Array {
  const is26 = packetFormat >= 2026;
  const size = is26 ? 926 : 753;
  const buf = new ArrayBuffer(size);
  const dv = new DataView(buf);
  writeHeader(dv, packetFormat, F1_PACKET_ID.SESSION, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 0, 0); // Clear
  dv.setInt8(b + 1, 34); // track temp
  dv.setInt8(b + 2, 22); // air temp
  dv.setUint8(b + 3, 18); // totalLaps
  dv.setUint16(b + 4, trackLength, true);
  dv.setUint8(b + 6, 15); // Race / sessionType
  dv.setInt8(b + 7, trackId); // 7 = Silverstone
  dv.setUint8(b + 8, is26 ? 13 : 0); // formula
  dv.setUint8(b + 665, 3); // Grand Prix gameMode
  return new Uint8Array(buf);
}

function makeLapDataPacket(
  packetFormat: number,
  frameId: number,
  lapNum: number,
  lapDist: number,
  lapTimeMs: number
): Uint8Array {
  const maxCars = packetFormat >= 2026 ? 24 : 22;
  const stride = 57;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + maxCars * stride + 2);
  const dv = new DataView(buf);
  writeHeader(dv, packetFormat, F1_PACKET_ID.LAP_DATA, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint32(b + 4, lapTimeMs, true);
  dv.setFloat32(b + 20, lapDist, true);
  dv.setFloat32(b + 24, lapDist, true);
  dv.setUint8(b + 32, 3); // P3
  dv.setUint8(b + 33, lapNum); // 1-based in UDP
  dv.setUint8(b + 43, 5); // grid P5
  return new Uint8Array(buf);
}

function makeCarTelemetryPacket(
  packetFormat: number,
  frameId: number,
  opts: { speedKph: number; throttle: number; brake: number; steer: number; gear: number; rpm: number; temp?: number }
): Uint8Array {
  const is26 = packetFormat >= 2026;
  const maxCars = is26 ? 24 : 22;
  const stride = is26 ? 59 : 60;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + maxCars * stride + 3);
  const dv = new DataView(buf);
  writeHeader(dv, packetFormat, F1_PACKET_ID.CAR_TELEMETRY, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint16(b + 0, opts.speedKph, true);
  dv.setFloat32(b + 2, opts.throttle, true);
  dv.setFloat32(b + 6, opts.steer, true);
  dv.setFloat32(b + 10, opts.brake, true);
  dv.setUint8(b + 14, 0);
  dv.setInt8(b + 15, opts.gear);
  dv.setUint16(b + 16, opts.rpm, true);
  dv.setUint8(b + 18, 0);
  // UDP wheel order: RL=100, RR=102, FL=95, FR=96
  dv.setUint8(b + 30, 100);
  dv.setUint8(b + 31, 102);
  dv.setUint8(b + 32, 95);
  dv.setUint8(b + 33, 96);
  const engTemp = opts.temp ?? 112;
  if (is26) {
    dv.setUint8(b + 38, engTemp);
    dv.setFloat32(b + 39, 21.5, true);
    dv.setUint8(b + 55, 0);
  } else {
    dv.setUint16(b + 38, engTemp, true);
    dv.setFloat32(b + 40, 21.5, true);
    dv.setUint8(b + 56, 0);
  }
  return new Uint8Array(buf);
}

function makeCarStatusPacket(packetFormat: number, frameId: number): Uint8Array {
  const is26 = packetFormat >= 2026;
  const maxCars = is26 ? 24 : 22;
  const stride = is26 ? 59 : 55;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + maxCars * stride);
  const dv = new DataView(buf);
  writeHeader(dv, packetFormat, F1_PACKET_ID.CAR_STATUS, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 3, 56); // brake bias
  dv.setFloat32(b + 5, 42.5, true); // fuel
  dv.setUint8(b + 25, 16); // C5 Soft
  dv.setUint8(b + 26, 16);
  dv.setUint8(b + 27, 2); // tyre age
  dv.setFloat32(b + 37, 2_800_000, true); // ERS 70%
  dv.setUint8(b + 41, 1); // Medium
  return new Uint8Array(buf);
}

function makeCarDamagePacket(packetFormat: number, frameId: number): Uint8Array {
  const is26 = packetFormat >= 2026;
  const is25Plus = packetFormat >= 2025;
  const maxCars = is26 ? 24 : 22;
  const stride = is25Plus ? 46 : 42;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + maxCars * stride);
  const dv = new DataView(buf);
  writeHeader(dv, packetFormat, F1_PACKET_ID.CAR_DAMAGE, frameId);
  const b = F1_HEADER_BYTES;
  // UDP wheel order: RL=14%, RR=15%, FL=10%, FR=11%
  dv.setFloat32(b + 0, 14, true);
  dv.setFloat32(b + 4, 15, true);
  dv.setFloat32(b + 8, 10, true);
  dv.setFloat32(b + 12, 11, true);
  const dOff = is25Plus ? b + 28 : b + 24;
  dv.setUint8(dOff + 0, 5); // FL wing damage 5%
  return new Uint8Array(buf);
}

function makeCarTelemetry2Packet(frameId: number, activeAeroMode: number, overtakeActive: number): Uint8Array {
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 24 * 10);
  const dv = new DataView(buf);
  writeHeader(dv, 2026, F1_PACKET_ID.CAR_TELEMETRY_2, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 0, activeAeroMode);
  dv.setUint8(b + 1, 1);
  dv.setUint8(b + 4, 1);
  dv.setUint8(b + 5, overtakeActive);
  dv.setUint8(b + 8, 1); // regulations2026
  return new Uint8Array(buf);
}

describe("EA Sports F1 UDP recorder (F1 24 / 25 / 26)", () => {
  it("remaps UDP wheel order [RL, RR, FL, FR] to SRT order [FL, FR, RL, RR]", () => {
    expect(remapWheelsToSrt([10, 11, 20, 21])).toEqual([20, 21, 10, 11]);
  });

  it("decodes F1 25 (22-car float G) and F1 26 (24-car quantized int16 G & uint8 engine temp) accurately", () => {
    const m25 = makeMotionPacket(2025, 1, [10, 20, 30], [50, 0, 0], [2.5, -4.1, 1.0]);
    const h25 = decodePacketHeader(m25);
    const dm25 = decodeMotionPacket(m25, h25);
    expect(dm25?.gForceLateral).toBeCloseTo(2.5, 3);
    expect(dm25?.gForceLongitudinal).toBeCloseTo(-4.1, 3);

    const m26 = makeMotionPacket(2026, 1, [10, 20, 30], [50, 0, 0], [2.75, -4.25, 1.1]);
    const h26 = decodePacketHeader(m26);
    const dm26 = decodeMotionPacket(m26, h26);
    expect(dm26?.gForceLateral).toBeCloseTo(2.75, 3);
    expect(dm26?.gForceLongitudinal).toBeCloseTo(-4.25, 3);

    const t26 = makeCarTelemetryPacket(2026, 1, {
      speedKph: 312,
      throttle: 1,
      brake: 0,
      steer: 0,
      gear: 8,
      rpm: 11800,
      temp: 109,
    });
    const dt26 = decodeCarTelemetryPacket(t26, decodePacketHeader(t26));
    expect(dt26?.engineTemperature).toBe(109);
    expect(dt26?.tyresPressure[0]).toBeCloseTo(21.5, 2);

    const d24 = makeCarDamagePacket(2024, 1);
    const d25 = makeCarDamagePacket(2025, 1);
    expect(decodeCarDamagePacket(d24, decodePacketHeader(d24))?.frontLeftWingDamage).toBe(5);
    expect(decodeCarDamagePacket(d25, decodePacketHeader(d25))?.frontLeftWingDamage).toBe(5);
  });

  it("merges F1 26 UDP packets into SRT TSV parsed end-to-end by F1SrtAdapter", async () => {
    const state = new F1SessionState();
    const lines: string[] = [F1_SRT_COLUMNS.join("\t")];

    state.ingestPacket(makeSessionPacket(2026, 1, 7, 1000));
    state.ingestPacket(makeCarStatusPacket(2026, 1));
    state.ingestPacket(makeCarDamagePacket(2026, 1));

    const frames = 200;
    for (let i = 1; i <= frames; i++) {
      const progress = i / frames;
      const dist = progress * 990;
      const isCorner = i >= 80 && i <= 120;
      const speedMs = isCorner ? 35 : 80;
      state.ingestPacket(
        makeMotionPacket(
          2026,
          i,
          [dist, 0, isCorner ? 40 : 0],
          [speedMs, 0, 0],
          [isCorner ? 3.2 : 0.0, isCorner ? -3.8 : 0.5, 1.0]
        )
      );
      state.ingestPacket(makeLapDataPacket(2026, i, 1, dist, Math.round(i * 50)));
      state.ingestPacket(makeCarTelemetry2Packet(i, isCorner ? 0 : 1, i >= 20 && i <= 50 ? 1 : 0));
      const res = state.ingestPacket(
        makeCarTelemetryPacket(2026, i, {
          speedKph: Math.round(speedMs * 3.6),
          throttle: isCorner ? 0.1 : 1.0,
          brake: isCorner ? 0.8 : 0.0,
          steer: isCorner ? 0.35 : 0.0,
          gear: isCorner ? 3 : 8,
          rpm: 11200,
        })
      );
      if (res.row) lines.push(res.row);
    }

    expect(lines.length).toBeGreaterThan(150);

    const file = new File([lines.join("\n")], "F12026-1766795534000.csv", { type: "text/csv" });
    const { payload } = await parseTelemetryFile({ file });

    expect(payload.track_city).toBe("Silverstone");
    expect(payload.regulation_year).toBe("2026");
    expect(payload.laps.length).toBeGreaterThanOrEqual(1);
    expect(payload.laps[0].max_speed_kph).toBeGreaterThan(280);
  });

  it("exposes /status, /start, /stop with CORS & Private Network Access headers", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "f1-udp-ctrl-"));
    const controller = createF1RecorderController({
      out: tmpDir,
      port: 0, // ephemeral UDP port for testing
      controlPort: 0,
      noControl: false,
      standby: true,
      idleMs: 15000,
    });
    const server = createControlHttpServer(controller);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;

    try {
      const preflight = await fetch(`${baseUrl}/start`, {
        method: "OPTIONS",
        headers: {
          Origin: "https://f1-coach.jeffdesurra.com",
          "Access-Control-Request-Private-Network": "true",
        },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe(
        "https://f1-coach.jeffdesurra.com"
      );
      expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");

      const s0 = await (await fetch(`${baseUrl}/status`)).json();
      expect(s0.ok).toBe(true);
      expect(s0.listening).toBe(false);

      const s1 = await (await fetch(`${baseUrl}/start`, { method: "POST" })).json();
      expect(s1.listening).toBe(true);

      const s2 = await (await fetch(`${baseUrl}/stop`, { method: "POST" })).json();
      expect(s2.listening).toBe(false);
    } finally {
      await controller.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("emits canonical column names, swapped gforce_X/Y order, 0..1 scaling, and 0-based startGridPosition", async () => {
    const colIdx = (name: string) => F1_SRT_COLUMNS.indexOf(name);
    expect(colIdx("pit_status")).toBeGreaterThanOrEqual(0);
    expect(colIdx("pitStopTime")).toBeGreaterThanOrEqual(0);
    expect(colIdx("corner_cut_warnings")).toBeGreaterThanOrEqual(0);
    expect(colIdx("flags_status")).toBeGreaterThanOrEqual(0);
    expect(colIdx("front_brake_bias")).toBeGreaterThanOrEqual(0);
    expect(colIdx("last_lap_time")).toBeGreaterThanOrEqual(0);

    const makeSetupPacket = (frameId: number) => {
      const buf = new ArrayBuffer(F1_HEADER_BYTES + 24 * 50);
      const dv = new DataView(buf);
      writeHeader(dv, 2026, F1_PACKET_ID.CAR_SETUPS, frameId);
      const b = F1_HEADER_BYTES;
      dv.setUint8(b + 2, 65); // onThrottle 65%
      dv.setUint8(b + 3, 55); // offThrottle 55%
      dv.setUint8(b + 26, 98); // brakePressure 98%
      dv.setUint8(b + 27, 56); // brakeBias 56%
      dv.setUint8(b + 28, 70); // engineBraking 70%
      return new Uint8Array(buf);
    };

    const state = new F1SessionState();
    state.ingestPacket(makeSessionPacket(2026, 1, 7, 1000));
    state.ingestPacket(makeCarStatusPacket(2026, 1));
    state.ingestPacket(makeCarDamagePacket(2026, 1));
    state.ingestPacket(makeSetupPacket(1));
    state.ingestPacket(makeMotionPacket(2026, 1, [0, 0, 0], [50, 0, 0], [2.4, -3.6, 1.0]));
    state.ingestPacket(makeLapDataPacket(2026, 1, 1, 100, 12000));

    const emitted = state.ingestPacket(
      makeCarTelemetryPacket(2026, 1, { speedKph: 180, throttle: 0, brake: 0.9, steer: 0.2, gear: 4, rpm: 10000 })
    );
    expect(emitted.row).not.toBeNull();
    const vals = emitted.row!.split("\t");
    expect(vals).toHaveLength(F1_SRT_COLUMNS.length);

    // gforce_X is longitudinal, gforce_Y is lateral
    expect(Number(vals[colIdx("gforce_X")])).toBeCloseTo(-3.6, 2);
    expect(Number(vals[colIdx("gforce_Y")])).toBeCloseTo(2.4, 2);

    // 0..1 scaling
    expect(Number(vals[colIdx("front_brake_bias")])).toBeCloseTo(0.56, 3);
    expect(Number(vals[colIdx("front_left_wing_damage")])).toBeCloseTo(0.05, 3);
    expect(Number(vals[colIdx("diff_onThrottle_setup")])).toBeCloseTo(0.65, 3);
    expect(Number(vals[colIdx("brake_press_setup")])).toBeCloseTo(0.98, 3);
    expect(Number(vals[colIdx("brake_bias_setup")])).toBeCloseTo(0.56, 3);
    expect(Number(vals[colIdx("brake_engine_setup")])).toBeCloseTo(0.7, 3);

    // gridPosition 5 -> 4 in SRT -> P5 in srtParser
    expect(Number(vals[colIdx("startGridPosition")])).toBe(4);
    const { payload } = await parseTelemetryFile({
      file: new File([`${F1_SRT_COLUMNS.join("\t")}\n${emitted.row}\n`], "F12026-1766795534001.csv", {
        type: "text/csv",
      }),
    });
    expect(payload.constant_groups?.["Session & Rules"]?.["Start Grid Position"]).toBe("P5");
    expect(payload.setup["On-Throttle Diff"]).toBe("65%");
    expect(payload.setup["Front Brake Bias"]).toBe("56%");

    // gridPosition 0 -> -1 -> omitted
    const lap0Grid = makeLapDataPacket(2026, 2, 1, 120, 13000);
    new DataView(lap0Grid.buffer).setUint8(F1_HEADER_BYTES + 43, 0);
    state.ingestPacket(lap0Grid);
    const row0 = state.ingestPacket(
      makeCarTelemetryPacket(2026, 2, { speedKph: 185, throttle: 1, brake: 0, steer: 0, gear: 5, rpm: 10500 })
    );
    expect(Number(row0.row!.split("\t")[colIdx("startGridPosition")])).toBe(-1);
    const parsed0 = await parseTelemetryFile({
      file: new File([`${F1_SRT_COLUMNS.join("\t")}\n${row0.row}\n`], "F12026-1766795534002.csv", {
        type: "text/csv",
      }),
    });
    expect(parsed0.payload.constant_groups?.["Session & Rules"]?.["Start Grid Position"]).toBeUndefined();
  });

  it("filters paused/spectating/retired/garage frames, resets on sessionUID change, and guards S/F desync", () => {
    const colIdx = (name: string) => F1_SRT_COLUMNS.indexOf(name);
    const state = new F1SessionState();

    const pausedSess = makeSessionPacket(2026, 1, 7, 1000);
    new DataView(pausedSess.buffer).setUint8(F1_HEADER_BYTES + 14, 1); // gamePaused
    state.ingestPacket(pausedSess);
    state.ingestPacket(makeLapDataPacket(2026, 1, 1, 50, 5000));
    expect(
      state.ingestPacket(
        makeCarTelemetryPacket(2026, 1, { speedKph: 100, throttle: 0.5, brake: 0, steer: 0, gear: 3, rpm: 8000 })
      ).row
    ).toBeNull();

    // Unpause, test spectating
    const specSess = makeSessionPacket(2026, 2, 7, 1000);
    new DataView(specSess.buffer).setUint8(F1_HEADER_BYTES + 15, 1); // isSpectating
    state.ingestPacket(specSess);
    expect(
      state.ingestPacket(
        makeCarTelemetryPacket(2026, 2, { speedKph: 100, throttle: 0.5, brake: 0, steer: 0, gear: 3, rpm: 8000 })
      ).row
    ).toBeNull();

    // Live session, test retired (resultStatus = 5) and parked garage (driverStatus=0, t=0, spd=0, rpm=0)
    state.ingestPacket(makeSessionPacket(2026, 3, 7, 1000));
    const retLap = makeLapDataPacket(2026, 3, 1, 0, 0);
    new DataView(retLap.buffer).setUint8(F1_HEADER_BYTES + 45, 5);
    state.ingestPacket(retLap);
    expect(
      state.ingestPacket(
        makeCarTelemetryPacket(2026, 3, { speedKph: 0, throttle: 0, brake: 0, steer: 0, gear: 0, rpm: 0 })
      ).row
    ).toBeNull();

    const garageLap = makeLapDataPacket(2026, 4, 1, 0, 0);
    new DataView(garageLap.buffer).setUint8(F1_HEADER_BYTES + 44, 0);
    new DataView(garageLap.buffer).setUint8(F1_HEADER_BYTES + 45, 2);
    state.ingestPacket(garageLap);
    expect(
      state.ingestPacket(
        makeCarTelemetryPacket(2026, 4, { speedKph: 0, throttle: 0, brake: 0, steer: 0, gear: 0, rpm: 0 })
      ).row
    ).toBeNull();

    // Normal live lap + S/F timer reset desync (before counter flips) + lastLapTimeInMS
    const liveLap1 = makeLapDataPacket(2026, 5, 1, 950, 88500);
    new DataView(liveLap1.buffer).setUint8(F1_HEADER_BYTES + 44, 4); // on track
    new DataView(liveLap1.buffer).setUint8(F1_HEADER_BYTES + 45, 2); // active
    state.ingestPacket(liveLap1);
    const rEnd = state.ingestPacket(
      makeCarTelemetryPacket(2026, 5, { speedKph: 260, throttle: 1, brake: 0, steer: 0, gear: 7, rpm: 11500 })
    );
    expect(Number(rEnd.row!.split("\t")[colIdx("lap_number")])).toBe(0);

    const earlyResetLap = makeLapDataPacket(2026, 6, 1, 5, 12);
    new DataView(earlyResetLap.buffer).setUint32(F1_HEADER_BYTES + 0, 88512, true); // lastLapTimeInMS
    new DataView(earlyResetLap.buffer).setUint8(F1_HEADER_BYTES + 44, 4);
    new DataView(earlyResetLap.buffer).setUint8(F1_HEADER_BYTES + 45, 2);
    state.ingestPacket(earlyResetLap);
    const rReset = state.ingestPacket(
      makeCarTelemetryPacket(2026, 6, { speedKph: 265, throttle: 1, brake: 0, steer: 0, gear: 7, rpm: 11600 })
    );
    expect(Number(rReset.row!.split("\t")[colIdx("lap_number")])).toBe(1);
    expect(Number(rReset.row!.split("\t")[colIdx("last_lap_time")])).toBeCloseTo(88.512, 3);

    // sessionUID change clears cached motion/session/lap/setup/status/damage
    const newUidTel = makeCarTelemetryPacket(2026, 1, {
      speedKph: 150,
      throttle: 0.5,
      brake: 0,
      steer: 0,
      gear: 4,
      rpm: 9000,
    });
    new DataView(newUidTel.buffer).setBigUint64(7, 999999n, true);
    const afterUid = state.ingestPacket(newUidTel);
    expect(afterUid.row).toBeNull();
    expect(state.session).toBeNull();
    expect(state.lap).toBeNull();
  });

  it("keeps F1 practice sessions in one file across pauses, idling garage frames, same-UID SSTA, and programme resets, while splitting on SEND/UID change/expiry/true restart", async () => {
    const colIdx = (name: string) => F1_SRT_COLUMNS.indexOf(name);
    const makeEventPacket = (code: string, frameId: number, sessionUID = 424242n) => {
      const buf = new ArrayBuffer(F1_HEADER_BYTES + 4);
      const dv = new DataView(buf);
      writeHeader(dv, 2026, F1_PACKET_ID.EVENT, frameId, sessionUID);
      for (let i = 0; i < 4; i++) dv.setUint8(F1_HEADER_BYTES + i, code.charCodeAt(i));
      return new Uint8Array(buf);
    };
    const withSessionTime = (pkt: Uint8Array, sessionTimeS: number, sessionUID = 424242n) => {
      const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
      dv.setBigUint64(7, sessionUID, true);
      dv.setFloat32(15, sessionTimeS, true);
      return pkt;
    };
    const emitLive = (
      ctrl: ReturnType<typeof createF1RecorderController>,
      frameId: number,
      lapNum: number,
      lapDist: number,
      lapTimeMs: number,
      sessionTimeS: number,
      opts?: { driverStatus?: number; speedKph?: number; rpm?: number; sessionUID?: bigint }
    ) => {
      const uid = opts?.sessionUID ?? 424242n;
      const lapPkt = withSessionTime(makeLapDataPacket(2026, frameId, lapNum, lapDist, lapTimeMs), sessionTimeS, uid);
      new DataView(lapPkt.buffer).setUint8(F1_HEADER_BYTES + 44, opts?.driverStatus ?? 4);
      new DataView(lapPkt.buffer).setUint8(F1_HEADER_BYTES + 45, 2);
      ctrl.handleMessage(lapPkt);
      ctrl.handleMessage(
        withSessionTime(
          makeCarTelemetryPacket(2026, frameId, {
            speedKph: opts?.speedKph ?? 220,
            throttle: 0.9,
            brake: 0,
            steer: 0,
            gear: 6,
            rpm: opts?.rpm ?? 11000,
          }),
          sessionTimeS,
          uid
        )
      );
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "f1-udp-practice-"));
    const ctrl = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: true,
      idleMs: 80,
      pauseGraceMs: 400,
    });

    try {
      ctrl.handleMessage(withSessionTime(makeSessionPacket(2026, 1, 7, 1000), 1));
      ctrl.handleMessage(withSessionTime(makeCarStatusPacket(2026, 1), 1));

      // Lap 1-3 (125 rows total so file passes 120-row threshold)
      for (let i = 1; i <= 125; i++) {
        const lapNum = i <= 40 ? 1 : i <= 80 ? 2 : 3;
        const lapStart = lapNum === 1 ? 1 : lapNum === 2 ? 41 : 81;
        const lapMs = (i - lapStart) * 1000 + 500;
        emitLive(ctrl, i, lapNum, (i - lapStart) * 20, lapMs, 20 + i * 0.5);
      }
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().paused).toBe(false);
      const firstFile = ctrl.getStatus().file;

      // Silence past idleMs (80ms) but inside pauseGraceMs (400ms) -> stays open & paused
      await new Promise((r) => setTimeout(r, 150));
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().paused).toBe(true);
      expect(ctrl.getStatus().file).toBe(firstFile);

      // Idling pit garage frame (driverStatus=0, RPM=4000, speedKph=0) -> filtered & paused=true
      emitLive(ctrl, 200, 3, 0, 0, 100, { driverStatus: 0, speedKph: 0, rpm: 4000 });
      expect(ctrl.getStatus().rows).toBe(125);
      expect(ctrl.getStatus().paused).toBe(true);

      // Same-UID SSTA event -> stays in the SAME file
      ctrl.handleMessage(makeEventPacket("SSTA", 201, 424242n));
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().file).toBe(firstFile);

      // Same-lap garage return (still rawLap=3, lapMs reset to 100ms) -> resumes in same file on next sequential lap
      emitLive(ctrl, 202, 3, 20, 100, 105, { driverStatus: 4, speedKph: 200, rpm: 10500 });
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().paused).toBe(false);
      expect(ctrl.getStatus().file).toBe(firstFile);
      expect(ctrl.getStatus().rows).toBe(126);

      // Practice programme / lap counter reset back to lap 1 while sessionTime keeps advancing (120s) -> stays in same file
      emitLive(ctrl, 203, 1, 15, 200, 120, { driverStatus: 4, speedKph: 210, rpm: 10800 });
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().file).toBe(firstFile);
      expect(ctrl.getStatus().rows).toBe(127);

      // Next lap after programme reset advances sequentially (rawLap=2 -> emitted lap 5)
      emitLive(ctrl, 204, 2, 25, 20000, 140, { driverStatus: 4, speedKph: 215, rpm: 10900 });
      expect(ctrl.getStatus().file).toBe(firstFile);
      expect(ctrl.getStatus().rows).toBe(128);

      // True restart reusing sessionUID (rawLap drops 2 -> 1 AND sessionTime rewinds 140s -> 2s) -> splits into a new file
      emitLive(ctrl, 205, 1, 5, 100, 2, { driverStatus: 4, speedKph: 180, rpm: 9500 });
      await new Promise((r) => setTimeout(r, 80));
      expect(ctrl.getStatus().savedCount).toBe(1);
      expect(ctrl.getStatus().lastSavedFile).toBe(firstFile);
      expect(ctrl.getStatus().recording).toBe(true);
      const secondFile = ctrl.getStatus().file;
      expect(secondFile).not.toBe(firstFile);

      // Read finalized firstFile to verify emitted lap numbers never collided/rewound
      const savedContent = fs.readFileSync(path.join(tmpDir, firstFile!), "utf8").trim().split("\n");
      const lastThree = savedContent.slice(-3).map((l) => Number(l.split("\t")[colIdx("lap_number")]));
      expect(lastThree).toEqual([3, 4, 5]);

      // Write 125 rows to secondFile, then test sessionUID change splits
      for (let i = 1; i <= 125; i++) {
        emitLive(ctrl, 300 + i, 1, i * 5, i * 50, 10 + i * 0.2);
      }
      const newUid = 777777n;
      ctrl.handleMessage(withSessionTime(makeSessionPacket(2026, 1, 7, 1000), 1, newUid));
      await new Promise((r) => setTimeout(r, 80));
      expect(ctrl.getStatus().savedCount).toBe(2);
      expect(ctrl.getStatus().recording).toBe(false);

      // Start third session, write 125 rows, then verify SEND closes cleanly
      for (let i = 1; i <= 125; i++) {
        emitLive(ctrl, i, 1, i * 5, i * 50, 5 + i * 0.2, { sessionUID: newUid });
      }
      ctrl.handleMessage(makeEventPacket("SEND", 200, newUid));
      await new Promise((r) => setTimeout(r, 80));
      expect(ctrl.getStatus().savedCount).toBe(3);
      expect(ctrl.getStatus().recording).toBe(false);
    } finally {
      await ctrl.shutdown();
      await new Promise((r) => setTimeout(r, 80));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("closes F1 recording once silence exceeds pauseGraceMs", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "f1-udp-grace-"));
    const ctrl = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: true,
      idleMs: 80,
      pauseGraceMs: 250,
    });

    try {
      ctrl.handleMessage(makeSessionPacket(2026, 1, 7, 1000));
      for (let i = 1; i <= 125; i++) {
        const lapPkt = makeLapDataPacket(2026, i, 1, i * 5, i * 50);
        new DataView(lapPkt.buffer).setUint8(F1_HEADER_BYTES + 44, 4);
        new DataView(lapPkt.buffer).setUint8(F1_HEADER_BYTES + 45, 2);
        ctrl.handleMessage(lapPkt);
        ctrl.handleMessage(
          makeCarTelemetryPacket(2026, i, { speedKph: 200, throttle: 1, brake: 0, steer: 0, gear: 6, rpm: 11000 })
        );
      }
      expect(ctrl.getStatus().recording).toBe(true);

      // idleTimer checks every 2000ms, so wait up to ~2.4s after pauseGraceMs
      await new Promise((r) => setTimeout(r, 2400));
      expect(ctrl.getStatus().recording).toBe(false);
      expect(ctrl.getStatus().savedCount).toBe(1);
    } finally {
      await ctrl.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 5000);

  it("emits rear_wing_damage=1.000 and unscaled binary drs_damage/ers_damage faults parsed accurately end-to-end", async () => {
    const colIdx = (name: string) => F1_SRT_COLUMNS.indexOf(name);
    const state = new F1SessionState();
    const lines: string[] = [F1_SRT_COLUMNS.join("\t")];

    state.ingestPacket(makeSessionPacket(2026, 1, 7, 1000));
    state.ingestPacket(makeCarStatusPacket(2026, 1));
    state.ingestPacket(makeCarDamagePacket(2026, 1));

    for (let i = 1; i <= 60; i++) {
      if (i === 30) {
        const dmg = makeCarDamagePacket(2026, i);
        const dv = new DataView(dmg.buffer);
        const dOff = F1_HEADER_BYTES + 28;
        dv.setUint8(dOff + 2, 100); // rearWingDamage = 100%
        dv.setUint8(dOff + 6, 1); // drsFault = 1
        dv.setUint8(dOff + 7, 1); // ersFault = 1
        state.ingestPacket(dmg);
      }
      state.ingestPacket(makeMotionPacket(2026, i, [i * 10, 0, 0], [70, 0, 0], [0, 0, 1]));
      state.ingestPacket(makeLapDataPacket(2026, i, 1, i * 10, i * 100));
      const res = state.ingestPacket(
        makeCarTelemetryPacket(2026, i, { speedKph: 252, throttle: 1, brake: 0, steer: 0, gear: 7, rpm: 11200 })
      );
      if (res.row) {
        lines.push(res.row);
        if (i === 30) {
          const vals = res.row.split("\t");
          expect(vals[colIdx("rear_wing_damage")]).toBe("1.000");
          expect(vals[colIdx("drs_damage")]).toBe("1");
          expect(vals[colIdx("ers_damage")]).toBe("1");
        }
      }
    }

    const { payload } = await parseTelemetryFile({
      file: new File([lines.join("\n")], "F12026-1766795599000.csv", { type: "text/csv" }),
    });
    const msgs = payload.events.map((e) => e.message);
    expect(msgs).toContain("Rear Wing damage: 0% -> 100% (destroyed)");
    expect(msgs).toContain("DRS FAULT (system unavailable)");
    expect(msgs).toContain("ERS FAULT (system unavailable)");
    expect(msgs.some((m) => m.includes("0% -> 1%"))).toBe(false);
  });

  it("classifies FP1-FP3, Q1-Q3, SQ1-SQ3, Sprint, GP, and Time Trial accurately from F1 UDP sessionType and m_weekendStructure (even with Hotlap ERS / low fuel in Practice)", async () => {
    const makeCustomSessionPacket = (opts: {
      sessionType: number;
      ruleSet: number;
      gameMode?: number;
      weekendStructure?: number[];
      totalLaps?: number;
    }) => {
      const pkt = makeSessionPacket(2026, 1, 7, 1000);
      const dv = new DataView(pkt.buffer);
      const b = F1_HEADER_BYTES;
      dv.setUint8(b + 3, opts.totalLaps ?? 0);
      dv.setUint8(b + 6, opts.sessionType);
      dv.setUint8(b + 665, opts.gameMode ?? 28); // Driver Career
      dv.setUint8(b + 666, opts.ruleSet);
      if (opts.weekendStructure && opts.weekendStructure.length > 0) {
        dv.setUint8(b + 703, opts.weekendStructure.length);
        opts.weekendStructure.forEach((st, idx) => dv.setUint8(b + 704 + idx, st));
      }
      return pkt;
    };

    const makeHotlapLowFuelStatus = (frameId: number) => {
      const pkt = makeCarStatusPacket(2026, frameId);
      const dv = new DataView(pkt.buffer);
      const b = F1_HEADER_BYTES;
      dv.setFloat32(b + 5, 5.5, true); // low fuel (<= 8.5kg) that fooled old heuristic
      dv.setUint8(b + 41, 2); // Hotlap ERS deploy mode that fooled old heuristic
      return pkt;
    };

    const runOneSession = async (
      sessOpts: Parameters<typeof makeCustomSessionPacket>[0],
      includeLeadingUnsyncedFrames = false
    ) => {
      const state = new F1SessionState();
      const lines: string[] = [F1_SRT_COLUMNS.join("\t")];
      if (!includeLeadingUnsyncedFrames) {
        state.ingestPacket(makeCustomSessionPacket(sessOpts));
      }
      state.ingestPacket(makeHotlapLowFuelStatus(1));
      for (let i = 1; i <= 40; i++) {
        if (includeLeadingUnsyncedFrames && i === 10) {
          state.ingestPacket(makeCustomSessionPacket(sessOpts));
        }
        state.ingestPacket(makeMotionPacket(2026, i, [i * 20, 0, 0], [65, 0, 0], [0, 0, 1]));
        state.ingestPacket(makeLapDataPacket(2026, i, 1, i * 20, i * 100));
        const res = state.ingestPacket(
          makeCarTelemetryPacket(2026, i, { speedKph: 234, throttle: 1, brake: 0, steer: 0, gear: 7, rpm: 11200 })
        );
        if (res.row) lines.push(res.row);
      }
      const { payload } = await parseTelemetryFile({
        file: new File([lines.join("\n")], "F12026-1766795600000.csv", { type: "text/csv" }),
      });
      return payload;
    };

    const stdWeekend = [1, 2, 3, 5, 6, 7, 15];
    const sprintWeekend = [1, 10, 11, 12, 15, 5, 6, 7, 16];

    // Practice sessions with Hotlap ERS + 5.5kg fuel MUST NOT be misclassified as Qualifying
    const fp1 = await runOneSession({ sessionType: 1, ruleSet: 0, weekendStructure: stdWeekend });
    expect(fp1.session_type).toBe("FP1");
    expect(fp1.session_confidence).toBe("high");

    // Leading unsynced sessionType=0 rows before first Session packet still resolve cleanly
    const fp2 = await runOneSession({ sessionType: 2, ruleSet: 0, weekendStructure: stdWeekend }, true);
    expect(fp2.session_type).toBe("FP2");
    expect(fp2.session_confidence).toBe("high");

    const fp3 = await runOneSession({ sessionType: 3, ruleSet: 0, weekendStructure: stdWeekend });
    expect(fp3.session_type).toBe("FP3");

    const shortFp = await runOneSession({ sessionType: 4, ruleSet: 0, weekendStructure: stdWeekend });
    expect(shortFp.session_type).toBe("FP");

    // Qualifying sessions
    expect((await runOneSession({ sessionType: 5, ruleSet: 0, weekendStructure: stdWeekend })).session_type).toBe("Q1");
    expect((await runOneSession({ sessionType: 6, ruleSet: 0, weekendStructure: stdWeekend })).session_type).toBe("Q2");
    expect((await runOneSession({ sessionType: 7, ruleSet: 0, weekendStructure: stdWeekend })).session_type).toBe("Q3");
    expect((await runOneSession({ sessionType: 8, ruleSet: 0, weekendStructure: stdWeekend })).session_type).toBe("Q");
    expect((await runOneSession({ sessionType: 9, ruleSet: 0, weekendStructure: stdWeekend })).session_type).toBe("Q");

    // Sprint Qualifying (Sprint Shootout) sessions are distinct from Q1-Q3 in F1 24/25/26
    expect((await runOneSession({ sessionType: 10, ruleSet: 0, weekendStructure: sprintWeekend })).session_type).toBe("SQ1");
    expect((await runOneSession({ sessionType: 11, ruleSet: 0, weekendStructure: sprintWeekend })).session_type).toBe("SQ2");
    expect((await runOneSession({ sessionType: 12, ruleSet: 0, weekendStructure: sprintWeekend })).session_type).toBe("SQ3");
    expect((await runOneSession({ sessionType: 13, ruleSet: 0, weekendStructure: sprintWeekend })).session_type).toBe("SQ");
    expect((await runOneSession({ sessionType: 14, ruleSet: 0, weekendStructure: sprintWeekend })).session_type).toBe("SQ");

    // Race 1 (15) on Sprint weekend = SPRINT; Race 2 (16) on Sprint weekend = GP
    const sprintRace = await runOneSession({ sessionType: 15, ruleSet: 1, weekendStructure: sprintWeekend, totalLaps: 17 });
    expect(sprintRace.session_type).toBe("SPRINT");
    expect(sprintRace.session_confidence).toBe("high");

    const sprintWeekendGp = await runOneSession({ sessionType: 16, ruleSet: 1, weekendStructure: sprintWeekend, totalLaps: 52 });
    expect(sprintWeekendGp.session_type).toBe("GP");
    expect(sprintWeekendGp.session_confidence).toBe("high");

    // Race 1 (15) on Standard weekend = GP (even if short / no pit window)
    const stdGp = await runOneSession({ sessionType: 15, ruleSet: 1, weekendStructure: stdWeekend, totalLaps: 5 });
    expect(stdGp.session_type).toBe("GP");
    expect(stdGp.session_confidence).toBe("high");

    // Time Trial
    const tt = await runOneSession({ sessionType: 18, ruleSet: 2, gameMode: 5 });
    expect(tt.session_type).toBe("TIME TRIAL");
    expect(tt.session_confidence).toBe("high");

    // Ensure isSprintWeekend is never leaked into Auto-Discovered Parameters
    expect(sprintRace.constant_groups?.["Auto-Discovered Parameters"]?.["Is Sprint Weekend"]).toBeUndefined();
  });

  it("splits F1 recording cleanly if m_sessionType changes on the same sessionUID", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "f1-udp-sess-split-"));
    const ctrl = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: true,
      idleMs: 15000,
    });

    try {
      const sQ1 = makeSessionPacket(2026, 1, 7, 1000);
      new DataView(sQ1.buffer).setUint8(F1_HEADER_BYTES + 6, 5); // Q1
      ctrl.handleMessage(sQ1);
      for (let i = 1; i <= 125; i++) {
        const lap = makeLapDataPacket(2026, i, 1, i * 5, i * 50);
        new DataView(lap.buffer).setUint8(F1_HEADER_BYTES + 44, 4);
        new DataView(lap.buffer).setUint8(F1_HEADER_BYTES + 45, 2);
        ctrl.handleMessage(lap);
        ctrl.handleMessage(
          makeCarTelemetryPacket(2026, i, { speedKph: 220, throttle: 1, brake: 0, steer: 0, gear: 6, rpm: 11000 })
        );
      }
      const q1File = ctrl.getStatus().file;
      expect(ctrl.getStatus().recording).toBe(true);

      // Transition to Q2 (sessionType=6) reusing the same sessionUID
      const sQ2 = makeSessionPacket(2026, 200, 7, 1000);
      new DataView(sQ2.buffer).setUint8(F1_HEADER_BYTES + 6, 6); // Q2
      ctrl.handleMessage(sQ2);
      await new Promise((r) => setTimeout(r, 80));
      expect(ctrl.getStatus().savedCount).toBe(1);
      expect(ctrl.getStatus().lastSavedFile).toBe(q1File);
      expect(ctrl.getStatus().recording).toBe(false);

      const lap2 = makeLapDataPacket(2026, 201, 1, 10, 100);
      new DataView(lap2.buffer).setUint8(F1_HEADER_BYTES + 44, 4);
      new DataView(lap2.buffer).setUint8(F1_HEADER_BYTES + 45, 2);
      ctrl.handleMessage(lap2);
      ctrl.handleMessage(
        makeCarTelemetryPacket(2026, 201, { speedKph: 210, throttle: 1, brake: 0, steer: 0, gear: 6, rpm: 10800 })
      );
      expect(ctrl.getStatus().recording).toBe(true);
      expect(ctrl.getStatus().file).not.toBe(q1File);
    } finally {
      await ctrl.shutdown();
      await new Promise((r) => setTimeout(r, 80));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("records F1 CHQF / resultStatus=3 as flags_status=5 and parses Completion Status in srtParser", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-f1-chqf-"));
    const ctrl = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: true,
      idleMs: 15000,
    });

    const makeEventPacket = (frameId: number, code: string): Uint8Array => {
      const buf = new ArrayBuffer(F1_HEADER_BYTES + 4);
      const dv = new DataView(buf);
      writeHeader(dv, 2026, F1_PACKET_ID.EVENT, frameId);
      for (let i = 0; i < 4; i++) {
        dv.setUint8(F1_HEADER_BYTES + i, code.charCodeAt(i));
      }
      return new Uint8Array(buf);
    };

    try {
      ctrl.handleMessage(makeSessionPacket(2026, 1, 7, 1000));
      for (let i = 1; i <= 125; i++) {
        const lap = makeLapDataPacket(2026, i, 1, i * 8, i * 400);
        new DataView(lap.buffer).setUint8(F1_HEADER_BYTES + 44, 4);
        new DataView(lap.buffer).setUint8(F1_HEADER_BYTES + 45, 2); // active
        ctrl.handleMessage(lap);
        ctrl.handleMessage(
          makeCarTelemetryPacket(2026, i, { speedKph: 220, throttle: 1, brake: 0, steer: 0, gear: 6, rpm: 11000 })
        );
      }

      // CHQF followed immediately by SEND with no CarTelemetry packet in between
      ctrl.handleMessage(makeEventPacket(200, "CHQF"));
      const finLap = makeLapDataPacket(2026, 201, 1, 1000, 50000);
      new DataView(finLap.buffer).setUint8(F1_HEADER_BYTES + 45, 3); // finished
      ctrl.handleMessage(finLap);
      ctrl.handleMessage(makeEventPacket(202, "SEND"));

      await new Promise((r) => setTimeout(r, 80));
      const savedName = ctrl.getStatus().lastSavedFile;
      expect(savedName).toBeTruthy();
      const csvText = fs.readFileSync(path.join(tmpDir, savedName!), "utf8");
      const { payload } = await parseTelemetryFile({
        file: new File([csvText], savedName!, { type: "text/csv" }),
      });

      expect(payload.constant_groups["Session & Rules"]["Checkered Flag"]).toBe("Observed");
      expect(payload.constant_groups["Session & Rules"]["Completion Status"]).toContain("Checkered Flag Observed");
      expect(payload.preamble_text).toContain("Completion Status: Race Finished (Checkered Flag Observed)");
    } finally {
      await ctrl.shutdown();
      await new Promise((r) => setTimeout(r, 80));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
