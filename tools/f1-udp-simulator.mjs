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
import { ACC_UDP_PROTO, ACC_UDP_VERSION } from "./acc-udp-protocol.mjs";
import { WRC_PACKET_MIN_BYTES } from "./wrc-udp-recorder.mjs";

function parseArgs(argv) {
  const opts = {
    sim: "f1", // "f1" | "acc" | "wrc"
    host: "127.0.0.1",
    port: 20777,
    hz: 20,
    trackId: 7, // Silverstone (F1)
    forceDamage: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sim") {
      const val = String(argv[++i] || "f1").toLowerCase();
      opts.sim = val === "acc" || val === "wrc" ? val : "f1";
    } else if (a === "--host") opts.host = argv[++i];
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

function buildAccSimPacket(frameId, t, forceDamage) {
  const lapDuration = 138;
  const lapProgress = (t % lapDuration) / lapDuration;
  const lap = Math.floor(t / lapDuration);
  const phase = t * 0.6;
  const speedKph = Math.round(165 + Math.sin(phase) * 95);
  const throttle = clamp(0.65 + Math.sin(phase + 0.25) * 0.5, 0, 1);
  const brake = throttle < 0.22 ? clamp((0.22 - throttle) * 4.0, 0, 1) : 0;
  const dmgActive = forceDamage || (t % 30) >= 8;
  const rain = t % 60 < 35 ? 0 : t % 60 < 50 ? 2 : 3;
  const rain10 = rain === 0 && t % 60 >= 20 ? 2 : 0;
  const fuel = Math.max(4.5, 62.4 - t * 0.032);
  const fuelXLap = 2.85;

  const payload = {
    proto: ACC_UDP_PROTO,
    v: ACC_UDP_VERSION,
    ts: Date.now(),
    pkt: frameId,
    status: 2,
    setupMenu: 0,
    session: 2, // Race
    sessionIdx: 0,
    car: "bmw_m4_gt3",
    track: "spa",
    trackLen: 7004,
    online: 0,
    penEn: 1,
    pitWinS: 10,
    pitWinE: 20,
    lap,
    numLaps: 0,
    timeLeft: Math.max(0, (1800 - t) * 1000),
    lapDistN: Number(lapProgress.toFixed(5)),
    distTraveled: Number((t * 48).toFixed(2)),
    lapMs: Math.round(lapProgress * lapDuration * 1000),
    lastLapMs: 138420,
    valid: 1,
    pos: 3,
    flag: t % 50 >= 42 ? 2 : 7, // occasional Yellow flag
    pen: 0,
    penType: 0,
    pit: 0,
    pitLim: 0,
    mandPit: 0,
    missPit: 1,
    ai: 0,
    engOn: 1,
    tTemp: rain > 0 ? 24.5 : Number((32.4 + Math.sin(t * 0.1) * 1.5).toFixed(1)),
    aTemp: rain > 0 ? 18.2 : 21.5,
    rain,
    rain10,
    rain30: rain > 0 ? 3 : 1,
    rainTyres: rain >= 3 ? 1 : 0,
    grip: rain >= 3 ? 5 : rain > 0 ? 4 : 2, // Optimum / Damp / Wet
    thr: Number(throttle.toFixed(3)),
    brk: Number(brake.toFixed(3)),
    clt: 1,
    str: Number((Math.sin(phase * 1.2) * 0.25).toFixed(3)),
    gear: clamp(Math.round(speedKph / 42), 1, 6),
    rpm: Math.round(5200 + throttle * 2600),
    spd: speedKph,
    vel: [speedKph / 3.6, 0, 0],
    g: [Number((Math.sin(phase) * 1.4).toFixed(2)), 0.02, Number((brake * 1.3 - throttle * 0.4).toFixed(2))],
    wpos: [Math.cos(lapProgress * Math.PI * 2) * 600, 12, Math.sin(lapProgress * Math.PI * 2) * 450],
    abs: brake > 0.7 ? 0.4 : 0,
    tc: throttle > 0.85 ? 0.2 : 0,
    tcLvl: 4,
    tcCut: 3,
    absLvl: 3,
    engMap: 1,
    bb: 0.562,
    fPad: 0,
    rPad: 0,
    tSet: 2,
    fuel: Number(fuel.toFixed(2)),
    maxFuel: 120.0,
    fuelEstLaps: Number((fuel / fuelXLap).toFixed(1)),
    fuelXLap,
    tP: [
      Number((26.6 + Math.sin(t * 0.35) * 0.8).toFixed(1)), // FL
      Number((26.4 + Math.cos(t * 0.3) * 0.5).toFixed(1)),  // FR
      Number((26.2 + Math.sin(t * 0.25) * 0.4).toFixed(1)), // RL
      Number((26.3 + Math.cos(t * 0.28) * 0.4).toFixed(1)), // RR
    ],
    tT: [
      Number((88 + Math.sin(t * 0.4) * 8).toFixed(1)),
      Number((85 + Math.cos(t * 0.35) * 6).toFixed(1)),
      Number((82 + Math.sin(t * 0.3) * 5).toFixed(1)),
      Number((83 + Math.cos(t * 0.32) * 5).toFixed(1)),
    ],
    tSurf: [
      Number((93 + Math.sin(t * 0.8) * 9).toFixed(1)),
      Number((88 + Math.cos(t * 0.7) * 7).toFixed(1)),
      Number((84 + Math.sin(t * 0.6) * 6).toFixed(1)),
      Number((85 + Math.cos(t * 0.65) * 6).toFixed(1)),
    ],
    tW: [
      clamp(100 - t * 0.45, 25, 100),
      clamp(100 - t * 0.38, 25, 100),
      clamp(100 - t * 0.32, 25, 100),
      clamp(100 - t * 0.30, 25, 100),
    ].map((v) => Number(v.toFixed(1))),
    bT: [
      Math.round(380 + brake * 260),
      Math.round(385 + brake * 250),
      Math.round(310 + brake * 170),
      Math.round(315 + brake * 165),
    ],
    susp: [0.042, 0.041, 0.051, 0.05],
    suspDmg: dmgActive ? [12, 0, 0, 0] : [0, 0, 0, 0],
    slip: [0.02, 0.02, 0.018, 0.018],
    slipA: [0.03, 0.028, 0.022, 0.021],
    dmg: dmgActive ? [22.5, 6.0, 38.0, 0, 14.0] : [0, 0, 0, 0, 0],
  };

  return Buffer.from(JSON.stringify(payload), "utf8");
}

function buildWrcSimPacket(frameId, t) {
  const buf = new ArrayBuffer(WRC_PACKET_MIN_BYTES);
  const dv = new DataView(buf);
  let off = 0;
  const u64 = (v) => { dv.setBigUint64(off, v, true); off += 8; };
  const f32 = (v) => { dv.setFloat32(off, v, true); off += 4; };
  const f64 = (v) => { dv.setFloat64(off, v, true); off += 8; };
  const u8 = (v) => { dv.setUint8(off, v); off += 1; };

  const stageLen = 16895; // Col de Turini
  const phase = t * 0.85;
  const speedMs = clamp(26 + Math.sin(phase) * 18, 4, 52);
  const throttle = clamp(0.65 + Math.sin(phase + 0.4) * 0.55, 0, 1);
  const brake = throttle < 0.25 ? clamp((0.25 - throttle) * 3.8, 0, 1) : 0;
  const handbrake = (t % 14) > 12.2 ? 0.85 : 0;
  const clutch = handbrake > 0.5 ? 0.9 : 0;
  const steering = Math.sin(phase * 1.6) * 0.75;
  const gear = clamp(Math.round(speedMs / 8.5), 1, 5);
  const rpmMax = 8500;
  const rpmCur = clamp(2400 + ((speedMs % 9) / 9) * 5800 + throttle * 600, 1200, rpmMax);
  const shiftFrac = clamp((rpmCur - 5800) / (rpmMax - 5800), 0, 1);
  const dist = (t * 28) % (stageLen - 50);

  u64(BigInt(frameId)); // packet_uid
  f32(t); // game_total_time
  f32(0.05); // game_delta_time
  u64(BigInt(frameId)); // game_frame_count
  f32(shiftFrac);
  f32(5800);
  f32(rpmMax);
  u8(1); // shiftlights valid
  u8(gear);
  u8(0); // neutral
  u8(10); // reverse
  u8(5); // gear max
  f32(speedMs);
  f32(speedMs);
  f32(dist * 0.6); f32(800 + Math.sin(t * 0.05) * 40); f32(dist * 0.8); // pos
  f32(speedMs * 0.9); f32(0); f32(speedMs * 0.4); // vel
  f32(Math.sin(phase) * 11.5); f32(9.81); f32((throttle * 0.7 - brake * 1.2) * 9.81); // accel
  f32(1); f32(0); f32(0); // left
  f32(0); f32(0); f32(1); // forward
  f32(0); f32(1); f32(0); // up
  // hub position [BL, BR, FL, FR] (m)
  f32(0.015 + Math.sin(t * 7) * 0.02);
  f32(0.015 + Math.cos(t * 7.3) * 0.02);
  f32(0.022 + Math.sin(t * 6.5) * 0.028);
  f32(0.022 + Math.cos(t * 6.8) * 0.028);
  f32(0); f32(0); f32(0); f32(0); // hub vel
  // cp forward speed [BL, BR, FL, FR] (m/s)
  const rearSpeed = handbrake > 0.5 ? speedMs * 0.25 : speedMs + throttle * 3.5;
  const frontSpeed = brake > 0.75 ? speedMs * 0.65 : speedMs + throttle * 1.5;
  f32(rearSpeed); f32(rearSpeed); f32(frontSpeed); f32(frontSpeed);
  // brake temp [BL, BR, FL, FR] (°C)
  f32(230 + brake * 180 + handbrake * 90);
  f32(235 + brake * 175 + handbrake * 90);
  f32(340 + brake * 250);
  f32(330 + brake * 245);
  f32(rpmMax);
  f32(1100);
  f32(rpmCur);
  f32(throttle);
  f32(brake);
  f32(clutch);
  f32(steering);
  f32(handbrake);
  f32(t); // stage_current_time
  f64(dist); // stage_current_distance
  f64(stageLen); // stage_length

  return Buffer.from(buf);
}

const opts = parseArgs(process.argv.slice(2));
const socket = dgram.createSocket("udp4");
const sessionUID = BigInt(Date.now());
let frameId = 1;
const startTime = Date.now();
const intervalMs = Math.round(1000 / opts.hz);

const simLabel =
  opts.sim === "acc" ? "ACC GT3" : opts.sim === "wrc" ? "EA Sports WRC" : "F1 25";
console.log(
  `[sim:${opts.sim}] Sending ${simLabel} UDP telemetry to ${opts.host}:${opts.port} at ${opts.hz} Hz (damage preset: ${opts.forceDamage})`
);

const timer = setInterval(() => {
  const t = (Date.now() - startTime) / 1000;

  if (opts.sim === "acc") {
    socket.send(buildAccSimPacket(frameId, t, opts.forceDamage), opts.port, opts.host);
    frameId++;
    return;
  }

  if (opts.sim === "wrc") {
    socket.send(buildWrcSimPacket(frameId, t), opts.port, opts.host);
    frameId++;
    return;
  }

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
