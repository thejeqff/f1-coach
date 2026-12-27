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
});
