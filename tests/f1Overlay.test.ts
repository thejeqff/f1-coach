import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import {
  F1_HEADER_BYTES,
  F1_PACKET_ID,
  F1SessionState,
  buildLiveF1TelemetrySnapshot,
  createControlHttpServer,
  createF1RecorderController,
  decodeCarDamagePacket,
  decodeCarStatusPacket,
  decodePacketHeader,
  decodeSessionPacket,
  isF1UdpPacket,
} from "../tools/f1-udp-recorder.mjs";
import {
  ACC_UDP_PROTO,
  ACC_UDP_VERSION,
  AccSessionState,
  buildLiveAccTelemetrySnapshot,
  isAccUdpPacket,
} from "../tools/acc-udp-protocol.mjs";
import {
  WRC_PACKET_MIN_BYTES,
  WrcSessionState,
  buildLiveWrcTelemetrySnapshot,
  decodeWrcPacket,
  isWrcUdpPacket,
} from "../tools/wrc-udp-recorder.mjs";
import {
  DEFAULT_OVERLAY_CONFIG,
  DEFAULT_OVERLAY_HEIGHT,
  DEFAULT_OVERLAY_WIDTH,
  clampOpacity,
  clampWindowPosition,
  computeLeftCenterBounds,
  normalizeOverlayConfig,
} from "../overlay/lib/overlayLayout.mjs";
import {
  celsiusToFahrenheit,
  classifyAccDamage,
  classifyAccPressure,
  classifyAccTyreTemp,
  classifyBrakeTemp,
  classifyDamage,
  classifyF1WheelDamage,
  classifyTyreTemp,
  classifyWear,
  formatCountdownMs,
  formatDistance,
  formatFuelLaps,
  formatFuelMass,
  formatFuelVolume,
  formatSpeed,
  formatStageClock,
  formatTemp,
  getActiveAccDamageItems,
  getActiveDamageItems,
  getCompoundColor,
  getF1WearColor,
  getWearColor,
} from "../overlay/lib/telemetryFormat.mjs";

function writeHeader(
  dv: DataView,
  packetFormat: number,
  packetId: number,
  frameId: number,
  sessionUID = 77777n
) {
  dv.setUint16(0, packetFormat, true);
  dv.setUint8(2, packetFormat % 100);
  dv.setUint8(3, 1);
  dv.setUint8(4, 12);
  dv.setUint8(5, 1);
  dv.setUint8(6, packetId);
  dv.setBigUint64(7, sessionUID, true);
  dv.setFloat32(15, frameId / 60, true);
  dv.setUint32(19, frameId, true);
  dv.setUint32(23, frameId, true);
  dv.setUint8(27, 0);
  dv.setUint8(28, 255);
}

function makeF125SessionPacket(frameId: number): Uint8Array {
  const buf = new ArrayBuffer(753);
  const dv = new DataView(buf);
  writeHeader(dv, 2025, F1_PACKET_ID.SESSION, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 0, 3); // Light Rain
  dv.setInt8(b + 1, 28); // Track temp C
  dv.setInt8(b + 2, 19); // Air temp C
  dv.setUint8(b + 3, 20); // Total laps
  dv.setUint16(b + 4, 5891, true); // Silverstone length
  dv.setUint8(b + 6, 15); // Race
  dv.setInt8(b + 7, 7); // Silverstone
  dv.setUint8(b + 124, 2); // VSC
  return new Uint8Array(buf);
}

function makeF125LapPacket(frameId: number, lapNum = 5, lapDist = 2945): Uint8Array {
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * 57 + 2);
  const dv = new DataView(buf);
  writeHeader(dv, 2025, F1_PACKET_ID.LAP_DATA, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint32(b + 4, 42000, true);
  dv.setFloat32(b + 20, lapDist, true);
  dv.setUint8(b + 33, lapNum);
  dv.setUint8(b + 44, 4); // on track
  return new Uint8Array(buf);
}

function makeF125TelemetryPacket(frameId: number): Uint8Array {
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * 60 + 3);
  const dv = new DataView(buf);
  writeHeader(dv, 2025, F1_PACKET_ID.CAR_TELEMETRY, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint16(b + 0, 265, true);
  // UDP wheel order: [RL, RR, FL, FR]
  dv.setUint8(b + 30, 91); // RL surf
  dv.setUint8(b + 31, 92); // RR surf
  dv.setUint8(b + 32, 108); // FL surf
  dv.setUint8(b + 33, 101); // FR surf
  dv.setUint8(b + 34, 94); // RL carcass
  dv.setUint8(b + 35, 95); // RR carcass
  dv.setUint8(b + 36, 106); // FL carcass
  dv.setUint8(b + 37, 100); // FR carcass
  dv.setFloat32(b + 40, 20.5, true); // RL psi
  dv.setFloat32(b + 44, 20.6, true); // RR psi
  dv.setFloat32(b + 48, 22.8, true); // FL psi
  dv.setFloat32(b + 52, 22.7, true); // FR psi
  return new Uint8Array(buf);
}

function makeF125StatusPacket(frameId: number): Uint8Array {
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * 55);
  const dv = new DataView(buf);
  writeHeader(dv, 2025, F1_PACKET_ID.CAR_STATUS, frameId);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 2, 2); // Rich fuel mix
  dv.setUint8(b + 4, 1); // Pit limiter on
  dv.setFloat32(b + 5, 31.5, true); // Fuel in tank kg
  dv.setFloat32(b + 9, 110.0, true); // Capacity kg
  dv.setFloat32(b + 13, 16.4, true); // Laps remaining
  dv.setUint8(b + 25, 16); // C5
  dv.setUint8(b + 26, 16); // Visual Soft
  dv.setUint8(b + 27, 6); // Age laps
  return new Uint8Array(buf);
}

function makeF125DamagePacket(frameId: number): Uint8Array {
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * 46);
  const dv = new DataView(buf);
  writeHeader(dv, 2025, F1_PACKET_ID.CAR_DAMAGE, frameId);
  const b = F1_HEADER_BYTES;
  // UDP wheel order: [RL, RR, FL, FR]
  dv.setFloat32(b + 0, 24.5, true); // RL wear
  dv.setFloat32(b + 4, 22.0, true); // RR wear
  dv.setFloat32(b + 8, 41.2, true); // FL wear
  dv.setFloat32(b + 12, 33.8, true); // FR wear
  // tyresDamage [RL, RR, FL, FR]
  dv.setUint8(b + 16, 2);
  dv.setUint8(b + 17, 0);
  dv.setUint8(b + 18, 12);
  dv.setUint8(b + 19, 4);
  // brakesDamage [RL, RR, FL, FR]
  dv.setUint8(b + 20, 0);
  dv.setUint8(b + 21, 0);
  dv.setUint8(b + 22, 18);
  dv.setUint8(b + 23, 5);
  // tyreBlisters [RL, RR, FL, FR] (F1 25+)
  dv.setUint8(b + 24, 0);
  dv.setUint8(b + 25, 0);
  dv.setUint8(b + 26, 9);
  dv.setUint8(b + 27, 0);
  const dOff = b + 28;
  dv.setUint8(dOff + 0, 35); // FL wing
  dv.setUint8(dOff + 1, 10); // FR wing
  dv.setUint8(dOff + 2, 5); // Rear wing
  dv.setUint8(dOff + 3, 28); // Floor
  dv.setUint8(dOff + 4, 8); // Diffuser
  dv.setUint8(dOff + 5, 65); // Sidepod
  dv.setUint8(dOff + 6, 1); // DRS fault
  dv.setUint8(dOff + 7, 0); // ERS fault
  dv.setUint8(dOff + 8, 14); // Gearbox
  dv.setUint8(dOff + 9, 19); // Engine
  dv.setUint8(dOff + 16, 0); // engineBlown
  dv.setUint8(dOff + 17, 1); // engineSeized
  return new Uint8Array(buf);
}

describe("F1 25 Live Overlay Telemetry Decoding", () => {
  it("decodes CarStatus fuelCapacity, fuelRemainingLaps, fuelMix, and pitLimiterStatus", () => {
    const pkt = makeF125StatusPacket(1);
    const decoded = decodeCarStatusPacket(pkt, decodePacketHeader(pkt));
    expect(decoded?.fuelMix).toBe(2);
    expect(decoded?.pitLimiterStatus).toBe(1);
    expect(decoded?.fuelInTank).toBeCloseTo(31.5, 2);
    expect(decoded?.fuelCapacity).toBeCloseTo(110.0, 2);
    expect(decoded?.fuelRemainingLaps).toBeCloseTo(16.4, 2);
  });

  it("decodes F1 25 CarDamage tyresDamage, brakesDamage, tyreBlisters, and engineSeized", () => {
    const pkt = makeF125DamagePacket(1);
    const decoded = decodeCarDamagePacket(pkt, decodePacketHeader(pkt));
    expect(decoded?.tyresDamage).toEqual([2, 0, 12, 4]);
    expect(decoded?.brakesDamage).toEqual([0, 0, 18, 5]);
    expect(decoded?.tyreBlisters).toEqual([0, 0, 9, 0]);
    expect(decoded?.sidepodDamage).toBe(65);
    expect(decoded?.drsFault).toBe(1);
    expect(decoded?.engineBlown).toBe(0);
    expect(decoded?.engineSeized).toBe(1);
  });

  it("builds normalized live snapshot with wheels remapped to [FL, FR, RL, RR]", () => {
    const state = new F1SessionState();
    state.ingestPacket(makeF125SessionPacket(1));
    state.ingestPacket(makeF125LapPacket(1, 5, 2945));
    state.ingestPacket(makeF125StatusPacket(1));
    state.ingestPacket(makeF125DamagePacket(1));
    state.ingestPacket(makeF125TelemetryPacket(1));

    const snap = buildLiveF1TelemetrySnapshot(state, { connected: true, now: 12345 });
    expect(snap).not.toBeNull();
    expect(snap?.connected).toBe(true);
    expect(snap?.session.trackName).toBe("Silverstone");
    expect(snap?.session.safetyCarLabel).toBe("VSC");
    expect(snap?.track.weatherLabel).toBe("Light Rain");
    expect(snap?.track.trackTempC).toBe(28);
    expect(snap?.track.airTempC).toBe(19);
    // [FL, FR, RL, RR]
    expect(snap?.tires.wearPct).toEqual([41.2, 33.8, 24.5, 22]);
    expect(snap?.tires.surfaceTempC).toEqual([108, 101, 91, 92]);
    expect(snap?.tires.carcassTempC).toEqual([106, 100, 94, 95]);
    expect(snap?.tires.blisterPct).toEqual([9, 0, 0, 0]);
    expect(snap?.fuel.inTankKg).toBeCloseTo(31.5, 1);
    expect(snap?.fuel.remainingLaps).toBeCloseTo(16.4, 1);
    expect(snap?.fuel.raceDeltaLaps).toBeCloseTo(0.9, 2); // 16.4 vs (20 - 5 + 0.5 = 15.5)
    expect(snap?.damage.flWing).toBe(35);
    expect(snap?.damage.sidepod).toBe(65);
    expect(snap?.damage.drsFault).toBe(true);
    expect(snap?.damage.engineSeized).toBe(true);
  });
});

describe("F1 Overlay Control API (pause/resume, /live, /stream SSE)", () => {
  it("pauses CSV recording while keeping live HUD telemetry updating", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-overlay-test-"));
    const controller = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: false,
      standby: true,
      idleMs: 15000,
      pauseGraceMs: 600000,
    });
    const server = createControlHttpServer(controller);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Ingest frames while recording normally
      controller.handleMessage(makeF125SessionPacket(1));
      controller.handleMessage(makeF125LapPacket(1, 5, 1000));
      controller.handleMessage(makeF125StatusPacket(1));
      controller.handleMessage(makeF125DamagePacket(1));
      controller.handleMessage(makeF125TelemetryPacket(1));
      const rowsBeforePause = controller.getStatus().rows;
      expect(rowsBeforePause).toBe(1);

      // Pause recording via HTTP POST /pause
      const pauseRes = await fetch(`${baseUrl}/pause`, { method: "POST" });
      expect(pauseRes.status).toBe(200);
      const pausedStatus = await pauseRes.json();
      expect(pausedStatus.manualPaused).toBe(true);
      expect(pausedStatus.paused).toBe(true);

      // Send new telemetry frame while paused: CSV rows stay frozen, /live updates!
      controller.handleMessage(makeF125LapPacket(2, 6, 1200));
      controller.handleMessage(makeF125TelemetryPacket(2));
      expect(controller.getStatus().rows).toBe(rowsBeforePause);

      const liveRes = await fetch(`${baseUrl}/live`, {
        headers: { Origin: "null" },
      });
      expect(liveRes.status).toBe(200);
      expect(liveRes.headers.get("access-control-allow-origin")).toBe("null");
      const livePayload = await liveRes.json();
      expect(livePayload.telemetry.session.currentLap).toBe(6);

      // Verify SSE /stream returns initial snapshot event
      const sseAbort = new AbortController();
      const sseRes = await fetch(`${baseUrl}/stream`, { signal: sseAbort.signal });
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      const reader = sseRes.body!.getReader();
      const chunk = await reader.read();
      const text = new TextDecoder().decode(chunk.value);
      expect(text).toContain("event: snapshot");
      expect(text).toContain("Silverstone");
      sseAbort.abort();

      // Resume recording and confirm CSV rows advance again
      const resumeRes = await fetch(`${baseUrl}/resume`, { method: "POST" });
      const resumedStatus = await resumeRes.json();
      expect(resumedStatus.manualPaused).toBe(false);
      expect(resumedStatus.paused).toBe(false);
      controller.handleMessage(makeF125LapPacket(3, 6, 1400));
      controller.handleMessage(makeF125TelemetryPacket(3));
      expect(controller.getStatus().rows).toBe(rowsBeforePause + 1);
    } finally {
      await controller.shutdown();
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("manages ACC bridge and overlay child processes over HTTP control endpoints", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-proc-test-"));
    const spawned: Array<{ cmd: string; args: string[]; killed: boolean }> = [];
    const mockSpawn = (cmd: string, args: string[]) => {
      const record = { cmd, args, killed: false };
      spawned.push(record);
      return {
        pid: 1000 + spawned.length,
        exitCode: null as number | null,
        killed: false,
        stderr: { on: () => {} },
        on: () => {},
        kill() {
          this.killed = true;
          this.exitCode = 0;
          record.killed = true;
        },
      };
    };

    const controller = createF1RecorderController({
      out: tmpDir,
      port: 20777,
      controlPort: 0,
      noControl: false,
      standby: true,
      idleMs: 15000,
      spawnProcess: mockSpawn,
      pythonCommand: { cmd: "python", args: [] },
      overlayLaunchSpec: { cmd: "electron", args: ["."], cwd: tmpDir },
    });
    const server = createControlHttpServer(controller);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const initStatus = await (await fetch(`${baseUrl}/status`)).json();
      expect(initStatus.processes.accBridge.running).toBe(false);
      expect(initStatus.processes.overlay.running).toBe(false);

      const startAcc = await (await fetch(`${baseUrl}/acc-bridge/start`, { method: "POST" })).json();
      expect(startAcc.processes.accBridge.running).toBe(true);
      expect(startAcc.processes.accBridge.pid).toBe(1001);
      expect(spawned[0].cmd).toBe("python");
      expect(spawned[0].args.some((a) => a.includes("acc-shm-bridge.py"))).toBe(true);

      const startOverlay = await (await fetch(`${baseUrl}/overlay/start`, { method: "POST" })).json();
      expect(startOverlay.processes.overlay.running).toBe(true);
      expect(startOverlay.processes.overlay.pid).toBe(1002);

      const stopAcc = await (await fetch(`${baseUrl}/acc-bridge/stop`, { method: "POST" })).json();
      expect(stopAcc.processes.accBridge.running).toBe(false);
      expect(spawned[0].killed).toBe(true);

      const stopOverlay = await (await fetch(`${baseUrl}/overlay/stop`, { method: "POST" })).json();
      expect(stopOverlay.processes.overlay.running).toBe(false);
      expect(spawned[1].killed).toBe(true);
    } finally {
      await controller.shutdown();
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Overlay Layout & Telemetry Format Helpers", () => {
  it("defaults to 2x HUD size, 70% opacity, Imperial units, and full left-center positioning", () => {
    expect(DEFAULT_OVERLAY_WIDTH).toBe(560);
    expect(DEFAULT_OVERLAY_HEIGHT).toBe(940);
    expect(DEFAULT_OVERLAY_CONFIG.opacity).toBe(0.7);
    expect(DEFAULT_OVERLAY_CONFIG.units).toBe("imperial");
    expect(clampOpacity(0.05)).toBe(0.2);
    expect(clampOpacity(1.4)).toBe(1.0);
    expect(clampOpacity(0.62)).toBe(0.62);

    const bounds = computeLeftCenterBounds(
      { x: 0, y: 0, width: 1920, height: 1080 },
      { width: 560, height: 940 },
      16
    );
    expect(bounds).toEqual({ x: 16, y: 70, width: 560, height: 940 });

    expect(
      clampWindowPosition({ x: -50, y: 900 }, { x: 0, y: 0, width: 1920, height: 1080 }, { width: 560, height: 940 })
    ).toEqual({ x: 0, y: 140 });

    expect(normalizeOverlayConfig({ opacity: 0.75, units: "metric" }).units).toBe("metric");
    expect(normalizeOverlayConfig({ opacity: "bad" }).opacity).toBe(0.7);
  });

  it("formats Imperial (°F / lbs) and Metric (°C / kg) values, smooth wear gradient, and body-only damage", () => {
    expect(celsiusToFahrenheit(100)).toBe(212);
    expect(formatTemp(28, "imperial")).toBe("82°F");
    expect(formatTemp(28, "metric")).toBe("28°C");
    expect(formatFuelMass(10, "imperial")).toBe("22.0 lbs");
    expect(formatFuelMass(10, "metric")).toBe("10.0 kg");

    expect(formatFuelLaps(16.4, 0.9)).toEqual({
      primary: "16.4",
      deltaLabel: "+0.90",
      deltaLevel: "good",
    });
    expect(formatFuelLaps(4.1, -0.5).deltaLevel).toBe("crit");

    expect(classifyTyreTemp(75, { kind: "surface" })).toBe("cold");
    expect(classifyTyreTemp(98, { kind: "carcass" })).toBe("optimal");
    expect(classifyTyreTemp(110, { kind: "carcass" })).toBe("warm");
    expect(classifyTyreTemp(118, { kind: "surface" })).toBe("hot");

    // Smooth wear gradient: green (0-20%) -> yellow (45%) -> orange (58%) -> red (70%+)
    expect(getWearColor(0)).toBe("#22c55e");
    expect(getWearColor(20)).toBe("#22c55e");
    expect(getWearColor(32.5)).not.toBe("#22c55e");
    expect(getWearColor(32.5)).not.toBe("#eab308");
    expect(getWearColor(45)).toBe("#eab308");
    expect(getWearColor(58)).toBe("#f97316");
    expect(getWearColor(70)).toBe("#ef4444");
    expect(getWearColor(90)).toBe("#ef4444");

    // F1 25 stepped wear/wheel scale: 0-10 green, 11-12 green-yellow, 13-20 yellow,
    // 21-22 yellow-orange, 23-30 orange, 31-32 orange-red, >32 red
    expect(getWearColor(0, { sim: "f1" })).toBe("#22c55e");
    expect(getWearColor(3, { sim: "f1" })).toBe("#22c55e");
    expect(getWearColor(10, { sim: "f1" })).toBe("#22c55e");
    expect(getF1WearColor(11)).toBe("#86bc33");
    expect(getF1WearColor(12)).toBe("#86bc33");
    expect(getF1WearColor(13)).toBe("#eab308");
    expect(getF1WearColor(20)).toBe("#eab308");
    expect(getF1WearColor(21)).toBe("#f2930f");
    expect(getF1WearColor(22)).toBe("#f2930f");
    expect(getF1WearColor(23)).toBe("#f97316");
    expect(getF1WearColor(30)).toBe("#f97316");
    expect(getF1WearColor(31)).toBe("#f45c2d");
    expect(getF1WearColor(32)).toBe("#f45c2d");
    expect(getF1WearColor(32.1)).toBe("#ef4444");
    expect(getF1WearColor(33)).toBe("#ef4444");

    expect(classifyWear(3, { sim: "f1" })).toBe("good");
    expect(classifyWear(10, { sim: "f1" })).toBe("good");
    expect(classifyWear(15, { sim: "f1" })).toBe("warn");
    expect(classifyWear(33, { sim: "f1" })).toBe("crit");

    expect(classifyF1WheelDamage(3)).toBe("ok");
    expect(classifyF1WheelDamage(10)).toBe("ok");
    expect(classifyF1WheelDamage(18)).toBe("minor");
    expect(classifyF1WheelDamage(25)).toBe("moderate");
    expect(classifyF1WheelDamage(33)).toBe("severe");

    expect(classifyWear(15)).toBe("good");
    expect(classifyWear(45)).toBe("warn");
    expect(classifyWear(70)).toBe("crit");

    expect(classifyDamage(0)).toBe("ok");
    expect(classifyDamage(15)).toBe("minor");
    expect(classifyDamage(40)).toBe("moderate");
    expect(classifyDamage(70)).toBe("severe");
    expect(classifyDamage(0, true)).toBe("severe");

    const chips = getActiveDamageItems({
      flWing: 34,
      frWing: 0,
      rearWing: 0,
      floor: 18,
      diffuser: 0,
      sidepod: 64,
      gearbox: 50,
      engine: 80,
      drsFault: true,
      ersFault: true,
      engineBlown: true,
      engineSeized: true,
      tyres: [12, 3, 0, 0],
      brakes: [18, 0, 0, 0],
    });
    expect(chips[0].label).toBe("SIDEPOD");
    expect(chips[1].label).toBe("DRS");
    expect(chips.some((c) => c.label === "FLOOR")).toBe(true);
    expect(chips.some((c) => c.label === "FL WHEEL" && c.valueText === "18%")).toBe(true);
    expect(chips.some((c) => c.label === "FR WHEEL")).toBe(false);
    // Engine / PU / Gearbox / ERS statuses must be excluded
    expect(chips.some((c) => c.label === "ENGINE")).toBe(false);
    expect(chips.some((c) => c.label === "GEARBOX")).toBe(false);
    expect(chips.some((c) => c.label === "ERS")).toBe(false);
    expect(chips.some((c) => c.label === "PU")).toBe(false);
    expect(getCompoundColor("S")).toBe("#ef4444");
    expect(getCompoundColor("M")).toBe("#eab308");
    expect(getCompoundColor("D")).toBe("#e4e4e7");
  });
});

function makeWrcBinaryPacket(overrides: Partial<Record<string, number>> = {}): Uint8Array {
  const buf = new ArrayBuffer(WRC_PACKET_MIN_BYTES);
  const dv = new DataView(buf);
  let off = 0;
  const u64 = (v: bigint) => { dv.setBigUint64(off, v, true); off += 8; };
  const f32 = (v: number) => { dv.setFloat32(off, v, true); off += 4; };
  const f64 = (v: number) => { dv.setFloat64(off, v, true); off += 8; };
  const u8 = (v: number) => { dv.setUint8(off, v); off += 1; };

  u64(BigInt(overrides.frame ?? 1));
  f32(overrides.time ?? 24.5);
  f32(overrides.dt ?? 0.016);
  u64(BigInt(overrides.frame ?? 1));
  f32(0.82); f32(6000); f32(8500); u8(1); // shiftlights
  u8(overrides.gear ?? 4); u8(0); u8(10); u8(5);
  f32(overrides.speed ?? 32.0); // 115.2 kph
  f32(overrides.speed ?? 32.0);
  f32(10); f32(800); f32(200);
  f32(30); f32(0); f32(10);
  f32(9.80665); f32(9.80665); f32(-4.903325); // +1.0G lat, -0.5G lon
  f32(1); f32(0); f32(0);
  f32(0); f32(0); f32(1);
  f32(0); f32(1); f32(0);
  // hub pos [BL, BR, FL, FR] (m)
  f32(0.012); f32(0.014); f32(0.025); f32(0.028);
  f32(0); f32(0); f32(0); f32(0);
  // cp speed [BL, BR, FL, FR] (m/s)
  f32(20.0); f32(21.0); f32(32.0); f32(32.0); // rear lockup
  // brake temp [BL, BR, FL, FR] (°C)
  f32(240); f32(245); f32(410); f32(405);
  f32(8500); f32(1100); f32(7200);
  f32(0.85); f32(0.15); f32(0.05); f32(-0.4); f32(0.75);
  f32(overrides.stageTime ?? 68.4);
  f64(overrides.stageDist ?? 3218.688); // 2.00 miles
  f64(overrides.stageLen ?? 16895); // Col de Turini
  return new Uint8Array(buf);
}

describe("Phase 2 Multi-Sim Live Overlay (ACC + EA Sports WRC)", () => {
  it("builds normalized ACC GT3 live snapshot with PSI, core/brake temps, fuel volume, electronics, and 5-zone damage", () => {
    const accState = new AccSessionState();
    accState.ingestPacket({
      proto: ACC_UDP_PROTO,
      v: ACC_UDP_VERSION,
      ts: 1735000000000,
      pkt: 10,
      status: 2,
      setupMenu: 0,
      session: 2,
      sessionIdx: 0,
      car: "bmw_m4_gt3",
      track: "spa",
      trackLen: 7004,
      lap: 3,
      numLaps: 0,
      timeLeft: 912000,
      lapDistN: 0.45,
      lapMs: 62000,
      flag: 2,
      tTemp: 31.4,
      aTemp: 20.8,
      rain: 2,
      rain10: 3,
      rainTyres: 0,
      grip: 4,
      thr: 0.9,
      brk: 0,
      clt: 1,
      str: 0.05,
      gear: 4,
      rpm: 7100,
      spd: 215,
      vel: [59, 0, 0],
      g: [1.1, 0, -0.3],
      wpos: [10, 1, 20],
      tcLvl: 4,
      tcCut: 3,
      absLvl: 2,
      engMap: 1,
      bb: 0.562,
      tSet: 2,
      fuel: 54.0,
      maxFuel: 120.0,
      fuelEstLaps: 18.6,
      fuelXLap: 2.9,
      tP: [26.8, 26.5, 26.1, 26.2],
      tT: [88, 86, 82, 83],
      tSurf: [92, 89, 84, 85],
      tW: [94.0, 95.5, 96.0, 96.5],
      bT: [510, 505, 340, 345],
      susp: [0.04, 0.04, 0.05, 0.05],
      suspDmg: [14, 0, 0, 0],
      dmg: [24, 0, 42, 0, 12],
    });

    const snap = buildLiveAccTelemetrySnapshot(accState, { connected: true, now: 55555 });
    expect(snap).not.toBeNull();
    expect(snap?.sim).toBe("acc");
    expect(snap?.session.trackName).toBe("Spa");
    expect(snap?.session.carName).toBe("BMW M4 GT3");
    expect(snap?.session.currentLap).toBe(4);
    expect(snap?.session.flagLabel).toBe("YELLOW");
    expect(snap?.track.weatherLabel).toBe("Light Rain");
    expect(snap?.track.gripLabel).toBe("Damp");
    expect(snap?.track.rainIn10Label).toBe("Medium Rain");
    expect(snap?.tires.pressurePsi).toEqual([26.8, 26.5, 26.1, 26.2]);
    expect(snap?.tires.carcassTempC).toEqual([88, 86, 82, 83]);
    expect(snap?.tires.brakeTempC).toEqual([510, 505, 340, 345]);
    expect(snap?.tires.wearAvailable).toBe(true);
    expect(snap?.tires.wearPct).toEqual([6, 4.5, 4, 3.5]);
    expect(snap?.fuel.unit).toBe("volume");
    expect(snap?.fuel.inTankLiters).toBe(54);
    expect(snap?.fuel.remainingLaps).toBe(18.6);
    expect(snap?.electronics).toEqual({
      tc: 4,
      tcCut: 3,
      abs: 2,
      brakeBiasPct: 56.2,
      engineMap: 1,
    });
    expect(snap?.damage.layout).toBe("gt5");
    expect(snap?.damage.left).toBe(42);
    expect(snap?.damage.suspension).toEqual([14, 0, 0, 0]);
  });

  it("detects EA Sports WRC packets without colliding with F1/ACC and builds honest WRC live snapshot", () => {
    const wrcBuf = makeWrcBinaryPacket();
    const f1Buf = makeF125SessionPacket(1);
    const accBuf = new TextEncoder().encode(JSON.stringify({ proto: ACC_UDP_PROTO, v: ACC_UDP_VERSION }));

    expect(isWrcUdpPacket(wrcBuf)).toBe(true);
    expect(isWrcUdpPacket(f1Buf)).toBe(false);
    expect(isWrcUdpPacket(accBuf)).toBe(false);

    const wrcState = new WrcSessionState();
    const res = wrcState.ingestPacket(decodeWrcPacket(wrcBuf));
    expect(res.row).not.toBeNull();
    expect(res.stageLabel).toBe("Col de Turini");

    const snap = buildLiveWrcTelemetrySnapshot(wrcState, { connected: true, now: 77777 });
    expect(snap).not.toBeNull();
    expect(snap?.sim).toBe("ea_wrc");
    expect(snap?.session.trackName).toBe("Col de Turini");
    expect(snap?.track.available).toBe(false);
    expect(snap?.tires.available).toBe(false);
    expect(snap?.fuel.available).toBe(false);
    expect(snap?.damage.available).toBe(false);
    // WRC [BL, BR, FL, FR] remapped to display [FL, FR, RL, RR]
    expect(snap?.wrc.brakeTempC).toEqual([410, 405, 240, 245]);
    expect(snap?.wrc.hubPosMm).toEqual([25, 28, 12, 14]);
    expect(snap?.wrc.gear).toBe("4");
    expect(snap?.wrc.handbrakePct).toBe(75);
    expect(snap?.wrc.gLat).toBeCloseTo(1.0, 1);
    expect(snap?.wrc.gLon).toBeCloseTo(-0.5, 1);
  });

  it("streams live ACC and WRC snapshots over /live & /stream and records WRC CSV in the unified hub", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-phase2-hub-"));
    const controller = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: false,
      standby: true,
      idleMs: 15000,
    });
    const server = createControlHttpServer(controller);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1) Stream ACC while paused -> /live updates with sim="acc", no CSV rows written
      await fetch(`${baseUrl}/pause`, { method: "POST" });
      const accPkt = new TextEncoder().encode(
        JSON.stringify({
          proto: ACC_UDP_PROTO,
          v: ACC_UDP_VERSION,
          ts: Date.now(),
          pkt: 1,
          status: 2,
          setupMenu: 0,
          session: 2,
          sessionIdx: 0,
          car: "bmw_m4_gt3",
          track: "monza",
          trackLen: 5793,
          lap: 1,
          lapDistN: 0.25,
          lapMs: 25000,
          tTemp: 30,
          aTemp: 22,
          rain: 0,
          grip: 2,
          spd: 240,
          rpm: 7500,
          gear: 5,
          thr: 1,
          brk: 0,
          fuel: 40,
          maxFuel: 120,
          fuelEstLaps: 14.5,
          tP: [26.7, 26.8, 26.5, 26.6],
          tT: [87, 88, 84, 85],
          bT: [390, 395, 310, 315],
          dmg: [18, 0, 0, 0, 0],
        })
      );
      controller.handleMessage(accPkt);
      expect(controller.getStatus().rows).toBe(0);

      const accLiveRes = await fetch(`${baseUrl}/live`);
      const accLive = await accLiveRes.json();
      expect(accLive.telemetry.sim).toBe("acc");
      expect(accLive.telemetry.session.trackName).toBe("Monza");

      // 2) Resume and switch to EA Sports WRC -> /live switches to sim="ea_wrc" and saves WRC-*.csv
      await fetch(`${baseUrl}/resume`, { method: "POST" });
      for (let i = 1; i <= 35; i++) {
        controller.handleMessage(
          makeWrcBinaryPacket({ frame: i, time: i * 0.05, stageTime: i * 0.05, stageDist: i * 15 })
        );
      }
      expect(controller.getStatus().game).toBe("EA Sports WRC");
      expect(controller.getStatus().file).toMatch(/^WRC-Col_de_Turini-\d+\.csv$/);

      const wrcLiveRes = await fetch(`${baseUrl}/live`);
      const wrcLive = await wrcLiveRes.json();
      expect(wrcLive.telemetry.sim).toBe("ea_wrc");
      expect(wrcLive.telemetry.tires.available).toBe(false);

      await controller.stopListening("phase2 test complete");
      await new Promise((r) => setTimeout(r, 80));
      const files = fs.readdirSync(tmpDir);
      expect(files.some((f) => /^WRC-Col_de_Turini-\d+\.csv$/.test(f))).toBe(true);
    } finally {
      await controller.shutdown();
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("formats and classifies Phase 2 ACC & WRC telemetry values accurately", () => {
    expect(formatFuelVolume(37.854, "imperial")).toBe("10.0 gal");
    expect(formatFuelVolume(37.854, "metric")).toBe("37.9 L");
    expect(formatSpeed(100, "imperial")).toEqual({ value: "62", unit: "MPH" });
    expect(formatSpeed(100, "metric")).toEqual({ value: "100", unit: "KM/H" });
    expect(formatDistance(1609.344, "imperial")).toBe("1.00 mi");
    expect(formatDistance(2500, "metric")).toBe("2.50 km");
    expect(formatStageClock(125.4)).toBe("02:05.4");
    expect(formatCountdownMs(912000)).toBe("15:12");

    expect(classifyAccPressure(24.9)).toBe("cold");
    expect(classifyAccPressure(26.6)).toBe("optimal");
    expect(classifyAccPressure(27.8)).toBe("warm");
    expect(classifyAccPressure(28.6)).toBe("hot");
    expect(classifyAccPressure(30.1, { isWet: true })).toBe("optimal");

    expect(classifyAccTyreTemp(65)).toBe("cold");
    expect(classifyAccTyreTemp(85)).toBe("optimal");
    expect(classifyAccTyreTemp(100)).toBe("warm");
    expect(classifyAccTyreTemp(110)).toBe("hot");

    expect(classifyBrakeTemp(400, { sim: "acc" })).toBe("optimal");
    expect(classifyBrakeTemp(780, { sim: "acc" })).toBe("hot");
    expect(classifyBrakeTemp(300, { sim: "ea_wrc" })).toBe("optimal");
    expect(classifyBrakeTemp(650, { sim: "ea_wrc" })).toBe("hot");

    expect(classifyAccDamage(0)).toBe("ok");
    expect(classifyAccDamage(10)).toBe("minor");
    expect(classifyAccDamage(22)).toBe("moderate");
    expect(classifyAccDamage(40)).toBe("severe");

    const accChips = getActiveAccDamageItems({
      front: 22,
      rear: 0,
      left: 41,
      right: 0,
      center: 8,
      suspension: [16, 0, 0, 0],
    });
    expect(accChips[0]).toEqual({ label: "LEFT", valueText: "41 pts", level: "severe" });
    expect(accChips.some((c) => c.label === "FRONT" && c.level === "moderate")).toBe(true);
    expect(accChips.some((c) => c.label === "FL SUSP" && c.level === "moderate")).toBe(true);
    expect(accChips.some((c) => c.label === "AERO/CTR" && c.level === "minor")).toBe(true);
  });

  it("never misclassifies F1 25 (2026 Season Pack, packetId=16 CarTelemetry2, legacy format) or zeroed packets as EA Sports WRC", async () => {
    const makeF1HeaderBuf = (
      packetFormat: number,
      gameYear: number,
      packetId: number,
      size: number,
      frameId = 10
    ) => {
      const buf = new ArrayBuffer(size);
      const dv = new DataView(buf);
      dv.setUint16(0, packetFormat, true);
      dv.setUint8(2, gameYear);
      dv.setUint8(3, 1);
      dv.setUint8(4, 15);
      dv.setUint8(5, 1);
      dv.setUint8(6, packetId);
      dv.setBigUint64(7, 424242n, true);
      dv.setFloat32(15, frameId / 60, true);
      dv.setUint32(19, frameId, true);
      dv.setUint32(23, frameId, true);
      dv.setUint8(27, 0);
      dv.setUint8(28, 255);
      return new Uint8Array(buf);
    };

    // F1 25: 2026 Season Pack sends packetFormat=2026 with gameYear=25 and packetId=16 (CarTelemetry2, 269 bytes)
    const f125PackTelemetry2 = makeF1HeaderBuf(2026, 25, F1_PACKET_ID.CAR_TELEMETRY_2, F1_HEADER_BYTES + 24 * 10);
    const f126Telemetry2 = makeF1HeaderBuf(2026, 26, F1_PACKET_ID.CAR_TELEMETRY_2, F1_HEADER_BYTES + 24 * 10);
    const f125PackSession = makeF1HeaderBuf(2026, 25, F1_PACKET_ID.SESSION, 926);
    const f125Legacy2024 = makeF1HeaderBuf(2024, 25, F1_PACKET_ID.SESSION, 753);
    const allZeros = new Uint8Array(WRC_PACKET_MIN_BYTES);

    for (const pkt of [f125PackTelemetry2, f126Telemetry2, f125PackSession, f125Legacy2024]) {
      expect(isF1UdpPacket(pkt)).toBe(true);
      expect(isWrcUdpPacket(pkt)).toBe(false);
    }
    expect(isF1UdpPacket(allZeros)).toBe(false);
    expect(isWrcUdpPacket(allZeros)).toBe(false);

    // WRC packet whose packet_uid happens to equal 2025 or 2026 must still be classified as WRC, not F1
    const wrcAtFrame2025 = makeWrcBinaryPacket({ frame: 2025 });
    const wrcAtFrame2026 = makeWrcBinaryPacket({ frame: 2026 });
    expect(isF1UdpPacket(wrcAtFrame2025)).toBe(false);
    expect(isWrcUdpPacket(wrcAtFrame2025)).toBe(true);
    expect(isF1UdpPacket(wrcAtFrame2026)).toBe(false);
    expect(isWrcUdpPacket(wrcAtFrame2026)).toBe(true);

    // End-to-end controller check: streaming F1 25 (2026 Season Pack) with CarTelemetry2 never flickers to ea_wrc
    // and never prematurely closes the active F1 recording session
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-f1-wrc-flicker-"));
    const controller = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: true,
      standby: true,
      idleMs: 15000,
    });
    const emittedSims: string[] = [];
    const unsubscribe = controller.subscribeLive((event, payload) => {
      if (event === "telemetry" && payload?.sim) {
        emittedSims.push(payload.sim);
      }
    });

    try {
      const patchTo2026Pack = (pkt: Uint8Array) => {
        const dv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);
        dv.setUint16(0, 2026, true);
        dv.setUint8(2, 25); // F1 25 gameYear with 2026 packetFormat
        dv.setBigUint64(7, 424242n, true); // keep same sessionUID
        return pkt;
      };

      const sess26 = makeF1HeaderBuf(2026, 25, F1_PACKET_ID.SESSION, 926, 1);
      const sessDv = new DataView(sess26.buffer);
      sessDv.setInt8(F1_HEADER_BYTES + 7, 7); // Silverstone
      sessDv.setUint16(F1_HEADER_BYTES + 4, 5891, true);
      controller.handleMessage(sess26);

      const lap26 = makeF1HeaderBuf(2026, 25, F1_PACKET_ID.LAP_DATA, F1_HEADER_BYTES + 24 * 57 + 2, 1);
      const lapDv = new DataView(lap26.buffer);
      lapDv.setUint8(F1_HEADER_BYTES + 33, 1);
      lapDv.setUint8(F1_HEADER_BYTES + 44, 4); // on track
      lapDv.setUint8(F1_HEADER_BYTES + 45, 2); // active
      controller.handleMessage(lap26);

      const tel26 = makeF1HeaderBuf(2026, 25, F1_PACKET_ID.CAR_TELEMETRY, F1_HEADER_BYTES + 24 * 59 + 3, 1);
      new DataView(tel26.buffer).setUint16(F1_HEADER_BYTES, 250, true);
      controller.handleMessage(tel26);

      const activeFile = controller.getStatus().file;
      expect(controller.getStatus().recording).toBe(true);
      expect(controller.getLiveTelemetry()?.sim).toBe("f1");

      // Interleave CarTelemetry2 (packetId=16), mismatched-year F1 packets, and zeroed noise
      for (let f = 2; f <= 8; f++) {
        controller.handleMessage(makeF1HeaderBuf(2026, 25, F1_PACKET_ID.CAR_TELEMETRY_2, F1_HEADER_BYTES + 24 * 10, f));
        controller.handleMessage(allZeros);
        controller.handleMessage(patchTo2026Pack(makeF125SessionPacket(f)));
        const nextTel = makeF1HeaderBuf(2026, 25, F1_PACKET_ID.CAR_TELEMETRY, F1_HEADER_BYTES + 24 * 59 + 3, f);
        new DataView(nextTel.buffer).setUint16(F1_HEADER_BYTES, 250 + f, true);
        controller.handleMessage(nextTel);
        expect(controller.getLiveTelemetry()?.sim).toBe("f1");
      }

      expect(controller.getStatus().recording).toBe(true);
      expect(controller.getStatus().file).toBe(activeFile);
      expect(emittedSims.every((s) => s === "f1")).toBe(true);
      expect(emittedSims).not.toContain("ea_wrc");
    } finally {
      unsubscribe();
      await controller.shutdown();
      await new Promise((r) => setTimeout(r, 80));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("enforces clean F1 25 (2026 DLC) / EA Sports WRC / ACC boundaries (0x7b WRC frames, ACC_OFF isolation, Madrid track ID 42, sim-switch track sync)", async () => {
    // 1) WRC packets whose packet_uid low byte is 0x7b ('{', i.e. 123, 379, ...) must NOT collide with ACC JSON
    const wrc123 = makeWrcBinaryPacket({ frame: 123, time: 2.05, stageTime: 2.05, stageDist: 120 });
    const wrc379 = makeWrcBinaryPacket({ frame: 379, time: 6.31, stageTime: 6.31, stageDist: 380 });
    expect(wrc123[0]).toBe(0x7b);
    expect(wrc379[0]).toBe(0x7b);
    expect(isAccUdpPacket(wrc123)).toBe(false);
    expect(isAccUdpPacket(wrc379)).toBe(false);
    expect(isF1UdpPacket(wrc123)).toBe(false);
    expect(isWrcUdpPacket(wrc123)).toBe(true);
    expect(isWrcUdpPacket(wrc379)).toBe(true);

    // 2) Official F1 25 / 2026 Season Pack track IDs (39..42 including Madrid = 42)
    const makeTrackSession = (trackId: number) => {
      const pkt = makeF125SessionPacket(1);
      const dv = new DataView(pkt.buffer);
      dv.setUint16(0, 2026, true);
      dv.setUint8(2, 25);
      dv.setInt8(F1_HEADER_BYTES + 7, trackId);
      return pkt;
    };
    expect(decodeSessionPacket(makeTrackSession(39), decodePacketHeader(makeTrackSession(39)))?.trackName).toBe("Silverstone");
    expect(decodeSessionPacket(makeTrackSession(40), decodePacketHeader(makeTrackSession(40)))?.trackName).toBe("Spielberg");
    expect(decodeSessionPacket(makeTrackSession(41), decodePacketHeader(makeTrackSession(41)))?.trackName).toBe("Zandvoort");
    expect(decodeSessionPacket(makeTrackSession(42), decodePacketHeader(makeTrackSession(42)))?.trackName).toBe("Madrid");

    // 3) ACC_OFF and background ACC pause/garage keepalives must NOT interrupt active F1 or WRC sessions,
    // and switching ACC -> F1 immediately updates status.track without leaking the old ACC track
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwc-cross-sim-"));
    const controller = createF1RecorderController({
      out: tmpDir,
      port: 0,
      controlPort: 0,
      noControl: true,
      standby: true,
      idleMs: 15000,
    });
    const emittedEvents: Array<{ event: string; sim?: string; track?: string | null }> = [];
    const unsubscribe = controller.subscribeLive((event, payload) => {
      emittedEvents.push({
        event,
        sim: payload?.sim,
        track: payload?.track ?? payload?.session?.trackName,
      });
    });

    try {
      // Start an ACC live session at Spa, then switch directly to F1 25 (2026 DLC) at Madrid (trackId 42)
      const accLive = new TextEncoder().encode(
        JSON.stringify({
          proto: ACC_UDP_PROTO,
          v: ACC_UDP_VERSION,
          ts: Date.now(),
          pkt: 10,
          status: 2,
          setupMenu: 0,
          session: 0,
          sessionIdx: 0,
          car: "bmw_m4_gt3",
          track: "spa",
          trackLen: 7004,
          lap: 0,
          lapDistN: 0.1,
          lapMs: 10000,
          spd: 180,
          rpm: 6500,
          gear: 4,
          thr: 0.9,
          brk: 0,
          fuel: 40,
          maxFuel: 120,
          tP: [26.5, 26.5, 26.4, 26.4],
          tT: [85, 85, 82, 82],
          bT: [350, 350, 300, 300],
          dmg: [0, 0, 0, 0, 0],
        })
      );
      controller.handleMessage(accLive);
      expect(controller.getLiveTelemetry()?.sim).toBe("acc");
      expect(controller.getStatus().track).toBe("spa");

      // Switch to F1 25 2026 DLC at Madrid (session packet before first CSV row opens)
      controller.handleMessage(makeTrackSession(42));
      expect(controller.getLiveTelemetry()?.sim).toBe("f1");
      expect(controller.getStatus().track).toBe("Madrid");

      // Open F1 recording
      const lapBuf = makeF125LapPacket(2, 1, 500);
      const lapDv = new DataView(lapBuf.buffer);
      lapDv.setUint16(0, 2026, true);
      lapDv.setUint8(2, 25);
      lapDv.setUint8(F1_HEADER_BYTES + 44, 4);
      lapDv.setUint8(F1_HEADER_BYTES + 45, 2);
      controller.handleMessage(lapBuf);
      const telBuf = makeF125TelemetryPacket(2);
      const telDv = new DataView(telBuf.buffer);
      telDv.setUint16(0, 2026, true);
      telDv.setUint8(2, 25);
      controller.handleMessage(telBuf);
      const f1File = controller.getStatus().file;
      expect(controller.getStatus().recording).toBe(true);

      // Stray ACC_OFF and ACC pause/garage keepalive packets must be ignored while F1 is active
      const accOff = new TextEncoder().encode(
        JSON.stringify({ proto: ACC_UDP_PROTO, v: ACC_UDP_VERSION, ts: Date.now(), status: 0 })
      );
      const accPauseKa = new TextEncoder().encode(
        JSON.stringify({
          proto: ACC_UDP_PROTO,
          v: ACC_UDP_VERSION,
          ts: Date.now(),
          status: 3,
          setupMenu: 1,
          track: "spa",
          car: "bmw_m4_gt3",
          session: 0,
          sessionIdx: 0,
        })
      );
      controller.handleMessage(accOff);
      controller.handleMessage(accPauseKa);
      expect(controller.getStatus().recording).toBe(true);
      expect(controller.getStatus().file).toBe(f1File);
      expect(controller.getLiveTelemetry()?.sim).toBe("f1");

      // Switch to EA Sports WRC and verify frame 123 (0x7b) is recorded, not dropped
      controller.handleMessage(wrc123);
      expect(controller.getLiveTelemetry()?.sim).toBe("ea_wrc");
      expect(controller.getStatus().rows).toBe(1);
      controller.handleMessage(wrc379);
      expect(controller.getStatus().rows).toBe(2);

      // Stray ACC_OFF must not interrupt active WRC recording either
      controller.handleMessage(accOff);
      expect(controller.getLiveTelemetry()?.sim).toBe("ea_wrc");
      expect(controller.getStatus().recording).toBe(true);
      expect(emittedEvents.some((e) => e.event === "telemetry" && e.sim === "f1")).toBe(true);
      expect(emittedEvents.some((e) => e.event === "telemetry" && e.sim === "ea_wrc")).toBe(true);
    } finally {
      unsubscribe();
      await controller.shutdown();
      await new Promise((r) => setTimeout(r, 80));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
