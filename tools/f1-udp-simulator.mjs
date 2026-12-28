#!/usr/bin/env node
/**
 * Zero-dependency EA Sports F1 25 UDP Telemetry Simulator.
 * Emits valid F1 25 (packetFormat = 2025, 22-car stride) binary UDP packets
 * to localhost:20777 so Pit Wall Coach and the live overlay can be tested
 * without launching F1 25.
 *
 * Usage:
 *   node tools/f1-udp-simulator.mjs --port 20777 --hz 20
 *   node tools/f1-udp-simulator.mjs --port 20777 --damage
 */

import dgram from "node:dgram";
import { F1_HEADER_BYTES, F1_PACKET_ID } from "./f1-udp-recorder.mjs";

function parseArgs(argv) {
  const opts = {
    host: "127.0.0.1",
    port: 20777,
    hz: 20,
    trackId: 7, // Silverstone
    forceDamage: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--host") opts.host = argv[++i];
    else if (a === "--port") opts.port = Number(argv[++i]) || 20777;
    else if (a === "--hz") opts.hz = Math.max(1, Math.min(60, Number(argv[++i]) || 20));
    else if (a === "--track-id") opts.trackId = Number(argv[++i]) || 7;
    else if (a === "--damage") opts.forceDamage = true;
  }
  return opts;
}

function writeHeader(dv, packetId, frameId, sessionUID, sessionTime) {
  dv.setUint16(0, 2025, true); // packetFormat = F1 25
  dv.setUint8(2, 25); // gameYear
  dv.setUint8(3, 1);
  dv.setUint8(4, 12);
  dv.setUint8(5, 1);
  dv.setUint8(6, packetId);
  dv.setBigUint64(7, sessionUID, true);
  dv.setFloat32(15, sessionTime, true);
  dv.setUint32(19, frameId, true);
  dv.setUint32(23, frameId, true);
  dv.setUint8(27, 0); // playerCarIndex
  dv.setUint8(28, 255);
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function buildSessionPacket(frameId, sessionUID, sessionTime, state) {
  const buf = new ArrayBuffer(753);
  const dv = new DataView(buf);
  writeHeader(dv, F1_PACKET_ID.SESSION, frameId, sessionUID, sessionTime);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 0, state.weather); // 0 Clear, 1 Light Cloud, 2 Overcast, 3 Light Rain
  dv.setInt8(b + 1, Math.round(state.trackTempC));
  dv.setInt8(b + 2, Math.round(state.airTempC));
  dv.setUint8(b + 3, state.totalLaps);
  dv.setUint16(b + 4, 5891, true); // Silverstone track length (m)
  dv.setUint8(b + 6, 15); // Race
  dv.setInt8(b + 7, state.trackId);
  dv.setUint8(b + 8, 0); // F1 Modern
  dv.setUint8(b + 14, 0); // gamePaused
  dv.setUint8(b + 15, 0); // isSpectating
  dv.setUint8(b + 124, state.safetyCarStatus);
  dv.setUint8(b + 665, 3); // Grand Prix
  return Buffer.from(buf);
}

function buildLapPacket(frameId, sessionUID, sessionTime, state) {
  const stride = 57;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * stride + 2);
  const dv = new DataView(buf);
  writeHeader(dv, F1_PACKET_ID.LAP_DATA, frameId, sessionUID, sessionTime);
  const b = F1_HEADER_BYTES;
  dv.setUint32(b + 0, 88420, true);
  dv.setUint32(b + 4, Math.round(state.lapTimeMs), true);
  dv.setFloat32(b + 20, state.lapDistance, true);
  dv.setFloat32(b + 24, (state.currentLap - 1) * 5891 + state.lapDistance, true);
  dv.setUint8(b + 32, 4); // P4
  dv.setUint8(b + 33, state.currentLap);
  dv.setUint8(b + 43, 6); // grid P6
  dv.setUint8(b + 44, 4); // driverStatus: on track
  dv.setUint8(b + 45, 2); // resultStatus: active
  return Buffer.from(buf);
}

function buildTelemetryPacket(frameId, sessionUID, sessionTime, state) {
  const stride = 60;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * stride + 3);
  const dv = new DataView(buf);
  writeHeader(dv, F1_PACKET_ID.CAR_TELEMETRY, frameId, sessionUID, sessionTime);
  const b = F1_HEADER_BYTES;
  const phase = sessionTime * 0.65;
  const speedKph = Math.round(180 + Math.sin(phase) * 115);
  const throttle = clamp(0.6 + Math.sin(phase + 0.3) * 0.5, 0, 1);
  const brake = throttle < 0.25 ? clamp((0.25 - throttle) * 3.5, 0, 1) : 0;

  dv.setUint16(b + 0, speedKph, true);
  dv.setFloat32(b + 2, throttle, true);
  dv.setFloat32(b + 6, Math.sin(phase * 1.4) * 0.22, true);
  dv.setFloat32(b + 10, brake, true);
  dv.setUint8(b + 14, 0);
  dv.setInt8(b + 15, clamp(Math.round(speedKph / 40), 1, 8));
  dv.setUint16(b + 16, Math.round(9200 + throttle * 3200), true);
  dv.setUint8(b + 18, speedKph > 290 ? 1 : 0);

  // UDP order: [RL, RR, FL, FR]
  for (let i = 0; i < 4; i++) {
    dv.setUint8(b + 30 + i, Math.round(state.surfTemp[i]));
    dv.setUint8(b + 34 + i, Math.round(state.carcTemp[i]));
    dv.setFloat32(b + 40 + i * 4, state.pressurePsi[i], true);
    dv.setUint8(b + 56 + i, 0);
  }
  dv.setUint16(b + 38, 108, true); // engine temp C
  return Buffer.from(buf);
}

function buildStatusPacket(frameId, sessionUID, sessionTime, state) {
  const stride = 55;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * stride);
  const dv = new DataView(buf);
  writeHeader(dv, F1_PACKET_ID.CAR_STATUS, frameId, sessionUID, sessionTime);
  const b = F1_HEADER_BYTES;
  dv.setUint8(b + 0, 0); // TC off
  dv.setUint8(b + 1, 0); // ABS off
  dv.setUint8(b + 2, 1); // Standard fuel mix
  dv.setUint8(b + 3, 55); // Brake bias 55%
  dv.setUint8(b + 4, 0); // Pit limiter off
  dv.setFloat32(b + 5, state.fuelInTankKg, true);
  dv.setFloat32(b + 9, 110.0, true); // fuel capacity
  dv.setFloat32(b + 13, state.fuelRemainingLaps, true);
  dv.setUint8(b + 22, 1); // DRS allowed
  dv.setUint8(b + 25, 16); // C5 Soft
  dv.setUint8(b + 26, 16); // Visual Soft
  dv.setUint8(b + 27, state.tyreAgeLaps);
  dv.setFloat32(b + 37, 2_900_000, true); // ERS
  dv.setUint8(b + 41, 1); // Medium deploy
  return Buffer.from(buf);
}

function buildDamagePacket(frameId, sessionUID, sessionTime, state) {
  const stride = 46;
  const buf = new ArrayBuffer(F1_HEADER_BYTES + 22 * stride);
  const dv = new DataView(buf);
  writeHeader(dv, F1_PACKET_ID.CAR_DAMAGE, frameId, sessionUID, sessionTime);
  const b = F1_HEADER_BYTES;

  // UDP order: [RL, RR, FL, FR]
  for (let i = 0; i < 4; i++) {
    dv.setFloat32(b + i * 4, state.wear[i], true);
    dv.setUint8(b + 16 + i, Math.round(state.tyreDamage[i]));
    dv.setUint8(b + 20 + i, Math.round(state.brakeDamage[i]));
    dv.setUint8(b + 24 + i, Math.round(state.blisters[i]));
  }
  const dOff = b + 28;
  dv.setUint8(dOff + 0, Math.round(state.flWing));
  dv.setUint8(dOff + 1, Math.round(state.frWing));
  dv.setUint8(dOff + 2, Math.round(state.rearWing));
  dv.setUint8(dOff + 3, Math.round(state.floor));
  dv.setUint8(dOff + 4, Math.round(state.diffuser));
  dv.setUint8(dOff + 5, Math.round(state.sidepod));
  dv.setUint8(dOff + 6, state.drsFault ? 1 : 0);
  dv.setUint8(dOff + 7, state.ersFault ? 1 : 0);
  dv.setUint8(dOff + 8, Math.round(state.gearbox));
  dv.setUint8(dOff + 9, Math.round(state.engine));
  dv.setUint8(dOff + 16, 0); // engineBlown
  dv.setUint8(dOff + 17, 0); // engineSeized
  return Buffer.from(buf);
}

const opts = parseArgs(process.argv.slice(2));
const socket = dgram.createSocket("udp4");
const sessionUID = BigInt(Date.now());
let frameId = 1;
const startTime = Date.now();
const intervalMs = Math.round(1000 / opts.hz);

console.log(
  `[f1-sim] Sending F1 25 UDP telemetry to ${opts.host}:${opts.port} at ${opts.hz} Hz (damage preset: ${opts.forceDamage})`
);

const timer = setInterval(() => {
  const t = (Date.now() - startTime) / 1000;
  const lapDuration = 90;
  const lapProgress = (t % lapDuration) / lapDuration;
  const currentLap = Math.min(18, 4 + Math.floor(t / lapDuration));
  const fuelBurnPerSec = 0.022;
  const fuelInTankKg = Math.max(2.4, 29.8 - t * fuelBurnPerSec);
  const fuelPerLap = 1.9;
  const fuelRemainingLaps = fuelInTankKg / fuelPerLap;

  // Cycle damage showcase every 30s or keep active with --damage
  const dmgActive = opts.forceDamage || (t % 30) >= 6;
  const weather = t % 60 < 25 ? 0 : t % 60 < 45 ? 1 : 3;

  // UDP order: [RL, RR, FL, FR]
  const state = {
    trackId: opts.trackId,
    weather,
    trackTempC: weather === 3 ? 26 : 36 + Math.sin(t * 0.1) * 2,
    airTempC: weather === 3 ? 19 : 23 + Math.sin(t * 0.05) * 1,
    totalLaps: 18,
    currentLap,
    lapDistance: lapProgress * 5891,
    lapTimeMs: lapProgress * lapDuration * 1000,
    safetyCarStatus: t % 60 >= 50 ? 2 : 0,
    fuelInTankKg,
    fuelRemainingLaps,
    tyreAgeLaps: currentLap + 1,
    wear: [
      clamp(1 + t * 0.85, 0, 95), // RL
      clamp(0.5 + t * 0.78, 0, 95), // RR
      clamp(2 + t * 1.15, 0, 95), // FL (loaded corner wears fastest)
      clamp(1.2 + t * 0.92, 0, 95), // FR
    ],
    surfTemp: [
      98 + Math.sin(t * 0.7) * 6,
      96 + Math.cos(t * 0.6) * 5,
      111 + Math.sin(t * 0.9) * 5, // Hot FL surface
      99 + Math.cos(t * 0.8) * 6,
    ],
    carcTemp: [
      99 + Math.sin(t * 0.25) * 3,
      97 + Math.cos(t * 0.22) * 3,
      106 + Math.sin(t * 0.3) * 4, // Warm FL carcass
      98 + Math.cos(t * 0.28) * 3,
    ],
    pressurePsi: [20.6, 20.6, 22.8, 22.6],
    tyreDamage: dmgActive ? [4, 0, 12, 0] : [0, 0, 0, 0],
    brakeDamage: dmgActive ? [0, 0, 18, 5] : [0, 0, 0, 0],
    blisters: dmgActive ? [0, 0, 8, 0] : [0, 0, 0, 0],
    flWing: dmgActive ? 34 : 0,
    frWing: dmgActive ? 12 : 0,
    rearWing: 0,
    floor: dmgActive ? 22 : 0,
    diffuser: 0,
    sidepod: dmgActive ? 64 : 0,
    gearbox: dmgActive ? 14 : 0,
    engine: dmgActive ? 18 : 0,
    drsFault: dmgActive && (t % 20) >= 8,
    ersFault: false,
  };

  socket.send(buildLapPacket(frameId, sessionUID, t, state), opts.port, opts.host);
  socket.send(buildTelemetryPacket(frameId, sessionUID, t, state), opts.port, opts.host);
  if (frameId % 4 === 1) {
    socket.send(buildSessionPacket(frameId, sessionUID, t, state), opts.port, opts.host);
    socket.send(buildStatusPacket(frameId, sessionUID, t, state), opts.port, opts.host);
    socket.send(buildDamagePacket(frameId, sessionUID, t, state), opts.port, opts.host);
  }
  frameId++;
}, intervalMs);

process.on("SIGINT", () => {
  clearInterval(timer);
  socket.close();
  process.exit(0);
});
