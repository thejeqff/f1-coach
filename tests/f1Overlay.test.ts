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
} from "../tools/f1-udp-recorder.mjs";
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
  classifyDamage,
  classifyTyreTemp,
  classifyWear,
  formatFuelLaps,
  formatFuelMass,
  formatTemp,
  getActiveDamageItems,
  getCompoundColor,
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
});

describe("Overlay Layout & Telemetry Format Helpers", () => {
  it("defaults to 2x HUD size, 60% opacity, Imperial units, and full left-center positioning", () => {
    expect(DEFAULT_OVERLAY_WIDTH).toBe(560);
    expect(DEFAULT_OVERLAY_HEIGHT).toBe(940);
    expect(DEFAULT_OVERLAY_CONFIG.opacity).toBe(0.6);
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
    expect(normalizeOverlayConfig({ opacity: "bad" }).opacity).toBe(0.6);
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
      tyres: [12, 0, 0, 0],
      brakes: [18, 0, 0, 0],
    });
    expect(chips[0].label).toBe("SIDEPOD");
    expect(chips[1].label).toBe("DRS");
    expect(chips.some((c) => c.label === "FLOOR")).toBe(true);
    expect(chips.some((c) => c.label === "FL WHEEL" && c.valueText === "18%")).toBe(true);
    // Engine / PU / Gearbox / ERS statuses must be excluded
    expect(chips.some((c) => c.label === "ENGINE")).toBe(false);
    expect(chips.some((c) => c.label === "GEARBOX")).toBe(false);
    expect(chips.some((c) => c.label === "ERS")).toBe(false);
    expect(chips.some((c) => c.label === "PU")).toBe(false);
    expect(getCompoundColor("S")).toBe("#ef4444");
    expect(getCompoundColor("M")).toBe("#eab308");
  });
});
