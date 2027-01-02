#!/usr/bin/env node
/**
 * Zero-dependency EA Sports WRC UDP-to-CSV Stage Recorder for Pit Wall Coach.
 * Kept outside src/ so Vite/Wrangler never bundles node:dgram.
 *
 * Usage:
 *   node tools/wrc-udp-recorder.mjs --out "C:\\Telemetry" --port 20777
 *   node tools/wrc-udp-recorder.mjs --out ./telemetry --stage "Col de Turini" --car "Toyota GR Yaris Rally1" --class Rally1 --surface mixed
 *   node tools/wrc-udp-recorder.mjs --setup-wrc
 */

import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

export const WRC_PACKET_MIN_BYTES = 237;

export const WRC_CSV_COLUMNS = [
  "packet_uid",
  "game_total_time",
  "stage_current_time",
  "stage_current_distance",
  "stage_length",
  "vehicle_speed",
  "vehicle_transmission_speed",
  "vehicle_gear_index",
  "vehicle_gear_maximum",
  "vehicle_engine_rpm_current",
  "vehicle_engine_rpm_max",
  "vehicle_throttle",
  "vehicle_brake",
  "vehicle_clutch",
  "vehicle_steering",
  "vehicle_handbrake",
  "vehicle_position_x",
  "vehicle_position_y",
  "vehicle_position_z",
  "vehicle_velocity_x",
  "vehicle_velocity_y",
  "vehicle_velocity_z",
  "vehicle_acceleration_x",
  "vehicle_acceleration_y",
  "vehicle_acceleration_z",
  "vehicle_left_direction_x",
  "vehicle_left_direction_y",
  "vehicle_left_direction_z",
  "vehicle_forward_direction_x",
  "vehicle_forward_direction_y",
  "vehicle_forward_direction_z",
  "vehicle_up_direction_x",
  "vehicle_up_direction_y",
  "vehicle_up_direction_z",
  "vehicle_hub_position_bl",
  "vehicle_hub_position_br",
  "vehicle_hub_position_fl",
  "vehicle_hub_position_fr",
  "vehicle_cp_forward_speed_bl",
  "vehicle_cp_forward_speed_br",
  "vehicle_cp_forward_speed_fl",
  "vehicle_cp_forward_speed_fr",
  "vehicle_brake_temperature_bl",
  "vehicle_brake_temperature_br",
  "vehicle_brake_temperature_fl",
  "vehicle_brake_temperature_fr",
];

/**
 * Decode an EA Sports WRC official UDP `wrc` packet (little-endian).
 * @param {Buffer | Uint8Array} buf
 */
export function decodeWrcPacket(buf) {
  const view =
    buf instanceof DataView
      ? buf
      : new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.byteLength < WRC_PACKET_MIN_BYTES) {
    throw new Error(
      `WRC UDP packet too short: ${view.byteLength} bytes (need >= ${WRC_PACKET_MIN_BYTES})`
    );
  }

  let off = 0;
  const u64 = () => {
    const v = view.getBigUint64(off, true);
    off += 8;
    return v;
  };
  const f32 = () => {
    const v = view.getFloat32(off, true);
    off += 4;
    return v;
  };
  const f64 = () => {
    const v = view.getFloat64(off, true);
    off += 8;
    return v;
  };
  const u8 = () => {
    const v = view.getUint8(off);
    off += 1;
    return v;
  };

  const packet_uid = u64();
  const game_total_time = f32();
  const game_delta_time = f32();
  const game_frame_count = u64();
  const shiftlights_fraction = f32();
  const shiftlights_rpm_start = f32();
  const shiftlights_rpm_end = f32();
  const shiftlights_rpm_valid = u8();
  const vehicle_gear_index = u8();
  const vehicle_gear_index_neutral = u8();
  const vehicle_gear_index_reverse = u8();
  const vehicle_gear_maximum = u8();
  const vehicle_speed = f32();
  const vehicle_transmission_speed = f32();
  const vehicle_position_x = f32();
  const vehicle_position_y = f32();
  const vehicle_position_z = f32();
  const vehicle_velocity_x = f32();
  const vehicle_velocity_y = f32();
  const vehicle_velocity_z = f32();
  const vehicle_acceleration_x = f32();
  const vehicle_acceleration_y = f32();
  const vehicle_acceleration_z = f32();
  const vehicle_left_direction_x = f32();
  const vehicle_left_direction_y = f32();
  const vehicle_left_direction_z = f32();
  const vehicle_forward_direction_x = f32();
  const vehicle_forward_direction_y = f32();
  const vehicle_forward_direction_z = f32();
  const vehicle_up_direction_x = f32();
  const vehicle_up_direction_y = f32();
  const vehicle_up_direction_z = f32();
  const vehicle_hub_position_bl = f32();
  const vehicle_hub_position_br = f32();
  const vehicle_hub_position_fl = f32();
  const vehicle_hub_position_fr = f32();
  const vehicle_hub_velocity_bl = f32();
  const vehicle_hub_velocity_br = f32();
  const vehicle_hub_velocity_fl = f32();
  const vehicle_hub_velocity_fr = f32();
  const vehicle_cp_forward_speed_bl = f32();
  const vehicle_cp_forward_speed_br = f32();
  const vehicle_cp_forward_speed_fl = f32();
  const vehicle_cp_forward_speed_fr = f32();
  const vehicle_brake_temperature_bl = f32();
  const vehicle_brake_temperature_br = f32();
  const vehicle_brake_temperature_fl = f32();
  const vehicle_brake_temperature_fr = f32();
  const vehicle_engine_rpm_max = f32();
  const vehicle_engine_rpm_idle = f32();
  const vehicle_engine_rpm_current = f32();
  const vehicle_throttle = f32();
  const vehicle_brake = f32();
  const vehicle_clutch = f32();
  const vehicle_steering = f32();
  const vehicle_handbrake = f32();
  const stage_current_time = f32();
  const stage_current_distance = f64();
  const stage_length = f64();

  return {
    packet_uid: packet_uid.toString(),
    game_total_time,
    game_delta_time,
    game_frame_count: game_frame_count.toString(),
    shiftlights_fraction,
    shiftlights_rpm_start,
    shiftlights_rpm_end,
    shiftlights_rpm_valid,
    vehicle_gear_index,
    vehicle_gear_index_neutral,
    vehicle_gear_index_reverse,
    vehicle_gear_maximum,
    vehicle_speed,
    vehicle_transmission_speed,
    vehicle_position_x,
    vehicle_position_y,
    vehicle_position_z,
    vehicle_velocity_x,
    vehicle_velocity_y,
    vehicle_velocity_z,
    vehicle_acceleration_x,
    vehicle_acceleration_y,
    vehicle_acceleration_z,
    vehicle_left_direction_x,
    vehicle_left_direction_y,
    vehicle_left_direction_z,
    vehicle_forward_direction_x,
    vehicle_forward_direction_y,
    vehicle_forward_direction_z,
    vehicle_up_direction_x,
    vehicle_up_direction_y,
    vehicle_up_direction_z,
    vehicle_hub_position_bl,
    vehicle_hub_position_br,
    vehicle_hub_position_fl,
    vehicle_hub_position_fr,
    vehicle_hub_velocity_bl,
    vehicle_hub_velocity_br,
    vehicle_hub_velocity_fl,
    vehicle_hub_velocity_fr,
    vehicle_cp_forward_speed_bl,
    vehicle_cp_forward_speed_br,
    vehicle_cp_forward_speed_fl,
    vehicle_cp_forward_speed_fr,
    vehicle_brake_temperature_bl,
    vehicle_brake_temperature_br,
    vehicle_brake_temperature_fl,
    vehicle_brake_temperature_fr,
    vehicle_engine_rpm_max,
    vehicle_engine_rpm_idle,
    vehicle_engine_rpm_current,
    vehicle_throttle,
    vehicle_brake,
    vehicle_clutch,
    vehicle_steering,
    vehicle_handbrake,
    stage_current_time,
    stage_current_distance,
    stage_length,
  };
}

function fmt(n, digits = 4) {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

function roundNum(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const mult = 10 ** digits;
  return Math.round(n * mult) / mult;
}

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

const WRC_STAGE_HINTS = [
  { length_m: 16895, stage: "Col de Turini" },
  { length_m: 18442, stage: "La Bollene-Vesubie" },
  { length_m: 9850, stage: "Les Boreons" },
  { length_m: 10912, stage: "Umea" },
  { length_m: 14198, stage: "Vargasen" },
  { length_m: 11260, stage: "Ouninpohja (Short)" },
  { length_m: 16244, stage: "Laukaa" },
  { length_m: 19402, stage: "Fafe" },
  { length_m: 11420, stage: "El Condor" },
  { length_m: 14820, stage: "Soysambu" },
  { length_m: 12180, stage: "Lousada / Baltar" },
];

export function matchWrcStageName(stageLengthM) {
  if (!Number.isFinite(stageLengthM) || stageLengthM <= 500) return null;
  let best = null;
  let bestDiff = 25;
  for (const h of WRC_STAGE_HINTS) {
    const diff = Math.abs(h.length_m - stageLengthM);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = h.stage;
    }
  }
  return best;
}

function isUnitVector3(x, y, z) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  const normSq = x * x + y * y + z * z;
  return normSq >= 0.5 && normSq <= 1.5;
}

/**
 * Fast heuristic check whether a UDP datagram is an EA Sports WRC binary `wrc` packet
 * (while rejecting ACC JSON and EA Sports F1 23/24/25/26 headers).
 */
export function isWrcUdpPacket(buf) {
  if (!buf || buf.byteLength < WRC_PACKET_MIN_BYTES) return false;

  const view =
    buf instanceof DataView
      ? buf
      : new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Reject JSON object datagrams (ACC bridge packets start with '{"' and end with '}')
  if (
    view.getUint8(0) === 0x7b &&
    view.getUint8(1) === 0x22 &&
    view.getUint8(view.byteLength - 1) === 0x7d
  ) {
    return false;
  }

  // Reject valid EA Sports F1 23/24/25/26 headers (including F1 25 2026 Season Pack
  // where packetFormat=2026 & gameYear=25, legacy UDP formats, and packetId=16 CarTelemetry2)
  const maybeF1Format = view.getUint16(0, true);
  const maybeF1Year = view.getUint8(2);
  const maybeF1PacketVersion = view.getUint8(5);
  const maybeF1PacketId = view.getUint8(6);
  const maybeF1SessionTime = view.getFloat32(15, true);
  const maybeF1PlayerIdx = view.getUint8(27);
  const maybeF1SecondaryIdx = view.getUint8(28);
  if (
    maybeF1Format >= 2020 &&
    maybeF1Format <= 2039 &&
    maybeF1Year >= 20 &&
    maybeF1Year <= 39 &&
    maybeF1PacketVersion >= 1 &&
    maybeF1PacketVersion <= 20 &&
    maybeF1PacketId <= 31 &&
    Number.isFinite(maybeF1SessionTime) &&
    maybeF1SessionTime >= 0 &&
    (maybeF1PlayerIdx <= 31 || maybeF1PlayerIdx === 255) &&
    (maybeF1SecondaryIdx <= 31 || maybeF1SecondaryIdx === 255)
  ) {
    return false;
  }

  try {
    const p = decodeWrcPacket(view);
    if (!Number.isFinite(p.game_total_time) || p.game_total_time < 0 || p.game_total_time > 1e7) return false;
    if (!Number.isFinite(p.game_delta_time) || p.game_delta_time < 0 || p.game_delta_time > 2) return false;
    if (p.shiftlights_rpm_valid > 1) return false;
    if (p.vehicle_gear_maximum < 1 || p.vehicle_gear_maximum > 12) return false;
    if (p.vehicle_gear_index_neutral > 15) return false;
    if (p.vehicle_gear_index_reverse > 15 && p.vehicle_gear_index_reverse !== 255) return false;
    if (!Number.isFinite(p.stage_length) || p.stage_length < 0 || p.stage_length > 500000) return false;
    if (!Number.isFinite(p.stage_current_time) || p.stage_current_time < 0 || p.stage_current_time > 1e6) return false;
    if (
      !Number.isFinite(p.stage_current_distance) ||
      p.stage_current_distance < -500 ||
      p.stage_current_distance > Math.max(500000, p.stage_length + 5000)
    ) {
      return false;
    }
    if (!Number.isFinite(p.vehicle_throttle) || p.vehicle_throttle < -0.05 || p.vehicle_throttle > 1.05) return false;
    if (!Number.isFinite(p.vehicle_brake) || p.vehicle_brake < -0.05 || p.vehicle_brake > 1.05) return false;
    if (!Number.isFinite(p.vehicle_clutch) || p.vehicle_clutch < -0.05 || p.vehicle_clutch > 1.05) return false;
    if (!Number.isFinite(p.vehicle_steering) || p.vehicle_steering < -1.05 || p.vehicle_steering > 1.05) return false;
    if (!Number.isFinite(p.vehicle_handbrake) || p.vehicle_handbrake < -0.05 || p.vehicle_handbrake > 1.05) return false;
    if (!Number.isFinite(p.vehicle_engine_rpm_max) || p.vehicle_engine_rpm_max < 500 || p.vehicle_engine_rpm_max > 25000) {
      return false;
    }
    if (
      !Number.isFinite(p.vehicle_engine_rpm_idle) ||
      p.vehicle_engine_rpm_idle < 0 ||
      p.vehicle_engine_rpm_idle > p.vehicle_engine_rpm_max
    ) {
      return false;
    }
    if (
      !Number.isFinite(p.vehicle_engine_rpm_current) ||
      p.vehicle_engine_rpm_current < -100 ||
      p.vehicle_engine_rpm_current > p.vehicle_engine_rpm_max * 1.5
    ) {
      return false;
    }
    if (
      !isUnitVector3(p.vehicle_left_direction_x, p.vehicle_left_direction_y, p.vehicle_left_direction_z) ||
      !isUnitVector3(p.vehicle_forward_direction_x, p.vehicle_forward_direction_y, p.vehicle_forward_direction_z) ||
      !isUnitVector3(p.vehicle_up_direction_x, p.vehicle_up_direction_y, p.vehicle_up_direction_z)
    ) {
      return false;
    }
    const dotLF =
      p.vehicle_left_direction_x * p.vehicle_forward_direction_x +
      p.vehicle_left_direction_y * p.vehicle_forward_direction_y +
      p.vehicle_left_direction_z * p.vehicle_forward_direction_z;
    const dotLU =
      p.vehicle_left_direction_x * p.vehicle_up_direction_x +
      p.vehicle_left_direction_y * p.vehicle_up_direction_y +
      p.vehicle_left_direction_z * p.vehicle_up_direction_z;
    const dotFU =
      p.vehicle_forward_direction_x * p.vehicle_up_direction_x +
      p.vehicle_forward_direction_y * p.vehicle_up_direction_y +
      p.vehicle_forward_direction_z * p.vehicle_up_direction_z;
    if (Math.abs(dotLF) > 0.35 || Math.abs(dotLU) > 0.35 || Math.abs(dotFU) > 0.35) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function formatWrcCsvRow(p) {
  return [
    p.packet_uid,
    fmt(p.game_total_time, 3),
    fmt(p.stage_current_time, 3),
    fmt(p.stage_current_distance, 2),
    fmt(p.stage_length, 2),
    fmt(p.vehicle_speed, 3),
    fmt(p.vehicle_transmission_speed, 3),
    p.vehicle_gear_index,
    p.vehicle_gear_maximum,
    fmt(p.vehicle_engine_rpm_current, 1),
    fmt(p.vehicle_engine_rpm_max, 1),
    fmt(p.vehicle_throttle, 4),
    fmt(p.vehicle_brake, 4),
    fmt(p.vehicle_clutch, 4),
    fmt(p.vehicle_steering, 4),
    fmt(p.vehicle_handbrake, 4),
    fmt(p.vehicle_position_x, 3),
    fmt(p.vehicle_position_y, 3),
    fmt(p.vehicle_position_z, 3),
    fmt(p.vehicle_velocity_x, 3),
    fmt(p.vehicle_velocity_y, 3),
    fmt(p.vehicle_velocity_z, 3),
    fmt(p.vehicle_acceleration_x, 3),
    fmt(p.vehicle_acceleration_y, 3),
    fmt(p.vehicle_acceleration_z, 3),
    fmt(p.vehicle_left_direction_x, 4),
    fmt(p.vehicle_left_direction_y, 4),
    fmt(p.vehicle_left_direction_z, 4),
    fmt(p.vehicle_forward_direction_x, 4),
    fmt(p.vehicle_forward_direction_y, 4),
    fmt(p.vehicle_forward_direction_z, 4),
    fmt(p.vehicle_up_direction_x, 4),
    fmt(p.vehicle_up_direction_y, 4),
    fmt(p.vehicle_up_direction_z, 4),
    fmt(p.vehicle_hub_position_bl, 4),
    fmt(p.vehicle_hub_position_br, 4),
    fmt(p.vehicle_hub_position_fl, 4),
    fmt(p.vehicle_hub_position_fr, 4),
    fmt(p.vehicle_cp_forward_speed_bl, 3),
    fmt(p.vehicle_cp_forward_speed_br, 3),
    fmt(p.vehicle_cp_forward_speed_fl, 3),
    fmt(p.vehicle_cp_forward_speed_fr, 3),
    fmt(p.vehicle_brake_temperature_bl, 1),
    fmt(p.vehicle_brake_temperature_br, 1),
    fmt(p.vehicle_brake_temperature_fl, 1),
    fmt(p.vehicle_brake_temperature_fr, 1),
  ].join(",");
}

/**
 * Stateful EA Sports WRC stage tracker for CSV recording and live overlay HUD snapshots.
 */
export class WrcSessionState {
  constructor() {
    this.reset();
  }

  reset() {
    this.lastPacket = null;
    this.lastDist = 0;
    this.stageLength = 0;
    this.stageLabel = null;
    this.lastFrameCount = "";
    this.gamePaused = false;
  }

  ingestPacket(p) {
    if (!p || typeof p !== "object") {
      return {
        row: null,
        stageRestarted: false,
        stageFinished: false,
        shouldStart: false,
        stageLength: this.stageLength,
        stageLabel: this.stageLabel,
      };
    }

    this.lastPacket = p;
    if (Number.isFinite(p.stage_length) && p.stage_length > 100) {
      this.stageLength = p.stage_length;
      this.stageLabel =
        matchWrcStageName(p.stage_length) ||
        `Stage ${(p.stage_length / 1000).toFixed(1)} km`;
    }

    if (p.game_delta_time <= 0) {
      this.gamePaused = true;
      return {
        row: null,
        stageRestarted: false,
        stageFinished: false,
        shouldStart: false,
        stageLength: this.stageLength,
        stageLabel: this.stageLabel,
      };
    }
    this.gamePaused = false;

    if (p.game_frame_count && p.game_frame_count !== "0") {
      if (p.game_frame_count === this.lastFrameCount) {
        return {
          row: null,
          stageRestarted: false,
          stageFinished: false,
          shouldStart: false,
          stageLength: this.stageLength,
          stageLabel: this.stageLabel,
        };
      }
      this.lastFrameCount = p.game_frame_count;
    }

    const stageRestarted = this.lastDist > 200 && p.stage_current_distance < 50;
    const shouldStart =
      p.stage_length > 100 &&
      p.stage_current_time >= 0 &&
      p.stage_current_distance >= 0 &&
      (p.vehicle_speed > 0.5 || p.stage_current_time > 0.05);

    this.lastDist = p.stage_current_distance;
    const stageFinished =
      this.stageLength > 100 &&
      p.stage_current_distance >= this.stageLength - 5 &&
      p.vehicle_speed < 1.0;

    return {
      row: formatWrcCsvRow(p),
      stageRestarted,
      stageFinished,
      shouldStart,
      stageLength: this.stageLength,
      stageLabel: this.stageLabel,
    };
  }
}

function formatWrcGear(gearIdx, neutralIdx, reverseIdx) {
  if (reverseIdx !== neutralIdx && gearIdx === reverseIdx) return "R";
  if (gearIdx === neutralIdx) return "N";
  if (gearIdx === 10 || gearIdx === 255) return "R";
  if (gearIdx === 0) return "N";
  return String(gearIdx);
}

/**
 * Build an honest, normalized live telemetry snapshot for EA Sports WRC.
 * Wheel arrays are remapped from WRC [BL, BR, FL, FR] to display [FL, FR, RL, RR].
 * Channels absent from EA Sports WRC UDP (tyre temps/wear, weather, fuel, damage)
 * are explicitly flagged `available: false` and never fabricated.
 */
export function buildLiveWrcTelemetrySnapshot(wrcState, { connected = false, now = Date.now() } = {}) {
  const p = wrcState?.lastPacket;
  if (!p) return null;

  const stageLen = Number.isFinite(p.stage_length) && p.stage_length > 0 ? p.stage_length : 0;
  const stageDist = Math.max(0, Number.isFinite(p.stage_current_distance) ? p.stage_current_distance : 0);
  const stageProgress = stageLen > 0 ? roundNum(clamp(stageDist / stageLen, 0, 1), 3) : 0;
  const stageName =
    wrcState.stageLabel ||
    matchWrcStageName(stageLen) ||
    (stageLen > 100 ? `Stage ${(stageLen / 1000).toFixed(1)} km` : "Rally Stage");

  const speedMs = Math.abs(Number(p.vehicle_speed) || 0);
  const speedKph = roundNum(speedMs * 3.6, 1);

  // Project world acceleration onto vehicle local axes (forward & left) for G-forces
  const ax = Number(p.vehicle_acceleration_x) || 0;
  const ay = Number(p.vehicle_acceleration_y) || 0;
  const az = Number(p.vehicle_acceleration_z) || 0;
  const lx = Number(p.vehicle_left_direction_x) || 0;
  const ly = Number(p.vehicle_left_direction_y) || 0;
  const lz = Number(p.vehicle_left_direction_z) || 0;
  const fx = Number(p.vehicle_forward_direction_x) || 0;
  const fy = Number(p.vehicle_forward_direction_y) || 0;
  const fz = Number(p.vehicle_forward_direction_z) || 0;
  const gLat = roundNum((ax * lx + ay * ly + az * lz) / 9.80665, 2);
  const gLon = roundNum((ax * fx + ay * fy + az * fz) / 9.80665, 2);

  // Remap WRC [BL, BR, FL, FR] -> display [FL, FR, RL, RR]
  const brakeTempC = [
    roundNum(p.vehicle_brake_temperature_fl, 0),
    roundNum(p.vehicle_brake_temperature_fr, 0),
    roundNum(p.vehicle_brake_temperature_bl, 0),
    roundNum(p.vehicle_brake_temperature_br, 0),
  ];

  const wheelSlipKph = [
    roundNum(((Number(p.vehicle_cp_forward_speed_fl) || 0) - speedMs) * 3.6, 1),
    roundNum(((Number(p.vehicle_cp_forward_speed_fr) || 0) - speedMs) * 3.6, 1),
    roundNum(((Number(p.vehicle_cp_forward_speed_bl) || 0) - speedMs) * 3.6, 1),
    roundNum(((Number(p.vehicle_cp_forward_speed_br) || 0) - speedMs) * 3.6, 1),
  ];

  const hubPosMm = [
    roundNum((Number(p.vehicle_hub_position_fl) || 0) * 1000, 1),
    roundNum((Number(p.vehicle_hub_position_fr) || 0) * 1000, 1),
    roundNum((Number(p.vehicle_hub_position_bl) || 0) * 1000, 1),
    roundNum((Number(p.vehicle_hub_position_br) || 0) * 1000, 1),
  ];

  const rpm = Math.max(0, Math.round(Number(p.vehicle_engine_rpm_current) || 0));
  const rpmMax = Math.max(0, Math.round(Number(p.vehicle_engine_rpm_max) || 0));
  const shiftLightFraction = p.shiftlights_rpm_valid
    ? roundNum(clamp(Number(p.shiftlights_fraction) || 0, 0, 1), 3)
    : rpmMax > 0
      ? roundNum(clamp(rpm / rpmMax, 0, 1), 3)
      : 0;

  return {
    schemaVersion: 1,
    sim: "ea_wrc",
    simLabel: "EA WRC",
    packetFormat: null,
    timestamp: now,
    connected: Boolean(connected),
    gamePaused: Boolean(wrcState.gamePaused),
    inGarage: false,
    session: {
      trackName: stageName,
      sessionLabel: "Rally Stage",
      currentLap: 1,
      totalLaps: 1,
      lapProgress: stageProgress,
      stageCurrentTimeS: roundNum(Math.max(0, Number(p.stage_current_time) || 0), 1),
      stageCurrentDistM: roundNum(stageDist, 1),
      stageLengthM: roundNum(stageLen, 1),
      stageProgress,
      safetyCarStatus: 0,
      safetyCarLabel: "None",
    },
    track: {
      available: false,
    },
    tires: {
      available: false,
      note: "EA Sports WRC UDP does not emit tyre temps, pressures, or wear",
    },
    fuel: {
      available: false,
    },
    damage: {
      available: false,
    },
    wrc: {
      speedKph,
      gear: formatWrcGear(
        p.vehicle_gear_index,
        p.vehicle_gear_index_neutral,
        p.vehicle_gear_index_reverse
      ),
      gearMax: p.vehicle_gear_maximum || 5,
      rpm,
      rpmMax,
      shiftLightFraction,
      throttlePct: roundNum(clamp(Number(p.vehicle_throttle) || 0, 0, 1) * 100, 1),
      brakePct: roundNum(clamp(Number(p.vehicle_brake) || 0, 0, 1) * 100, 1),
      clutchPct: roundNum(clamp(Number(p.vehicle_clutch) || 0, 0, 1) * 100, 1),
      handbrakePct: roundNum(clamp(Number(p.vehicle_handbrake) || 0, 0, 1) * 100, 1),
      steering: roundNum(clamp(Number(p.vehicle_steering) || 0, -1, 1), 3),
      brakeTempC,
      wheelSlipKph,
      hubPosMm,
      gLat,
      gLon,
    },
  };
}

function parseArgs(argv) {
  const opts = {
    out: process.cwd(),
    port: 20777,
    car: "",
    carClass: "",
    stage: "",
    surface: "",
    setupWrc: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") opts.out = argv[++i];
    else if (a === "--port") opts.port = Number(argv[++i]) || 20777;
    else if (a === "--car") opts.car = argv[++i] || "";
    else if (a === "--class") opts.carClass = argv[++i] || "";
    else if (a === "--stage") opts.stage = argv[++i] || "";
    else if (a === "--surface") opts.surface = argv[++i] || "";
    else if (a === "--setup-wrc") opts.setupWrc = true;
  }
  return opts;
}

function setupWrcConfig(port) {
  const docsDir = path.join(os.homedir(), "Documents", "My Games", "WRC", "telemetry");
  const configPath = path.join(docsDir, "config.json");
  fs.mkdirSync(docsDir, { recursive: true });
  const cfg = {
    schemaVersion: 1,
    udp: {
      packets: [
        {
          structure: "wrc",
          packet: "session_update",
          ip: "127.0.0.1",
          port,
          frequencyHz: 60,
          bEnabled: true,
        },
      ],
    },
  };
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), "utf8");
  console.log(`Wrote EA Sports WRC telemetry config to:\n  ${configPath}`);
  console.log(`Now restart EA Sports WRC and run:\n  node tools/wrc-udp-recorder.mjs --out <your-sync-folder> --port ${port}`);
}

function startRecorder(opts) {
  fs.mkdirSync(opts.out, { recursive: true });
  const socket = dgram.createSocket("udp4");
  let stream = null;
  let tmpPath = "";
  let finalPath = "";
  let rows = 0;
  let lastDist = 0;
  let lastStageLen = 0;
  let lastPacketAt = 0;
  let lastFrameCount = "";

  const closeStage = (reason) => {
    if (!stream) return;
    const s = stream;
    const tPath = tmpPath;
    const fPath = finalPath;
    const count = rows;
    stream = null;
    tmpPath = "";
    finalPath = "";
    rows = 0;
    lastDist = 0;
    lastFrameCount = "";
    if (reason === "stage finish") {
      s.write("# stage_finished=1\n");
    }
    s.end(() => {
      if (count >= 30) {
        fs.renameSync(tPath, fPath);
        console.log(`[saved] ${fPath} (${count} rows, reason: ${reason})`);
      } else {
        fs.rmSync(tPath, { force: true });
        console.log(`[discarded] short run (${count} rows, reason: ${reason})`);
      }
    });
  };

  const openStage = (stageLen) => {
    const ts = Date.now();
    const safeStage = (opts.stage || `stage_${Math.round(stageLen)}m`).replace(/[^a-zA-Z0-9_-]+/g, "_");
    const baseName = `WRC-${safeStage}-${ts}.csv`;
    tmpPath = path.join(opts.out, `.${baseName}.tmp`);
    finalPath = path.join(opts.out, baseName);
    stream = fs.createWriteStream(tmpPath, { encoding: "utf8" });
    stream.write("# sim=ea_wrc\n");
    if (opts.stage) stream.write(`# stage=${opts.stage}\n`);
    if (opts.car) stream.write(`# car=${opts.car}\n`);
    if (opts.carClass) stream.write(`# car_class=${opts.carClass}\n`);
    if (opts.surface) stream.write(`# surface=${opts.surface}\n`);
    stream.write(`# stage_length=${Math.round(stageLen)}\n`);
    stream.write(`# recorded_at=${new Date(ts).toISOString()}\n`);
    stream.write(WRC_CSV_COLUMNS.join(",") + "\n");
    console.log(`[recording] started ${baseName} (len=${Math.round(stageLen)}m)`);
  };

  socket.on("message", (msg) => {
    if (msg.length < WRC_PACKET_MIN_BYTES) return;
    let p;
    try {
      p = decodeWrcPacket(msg);
    } catch {
      return;
    }
    lastPacketAt = Date.now();

    // Skip paused or duplicate simulation frames
    if (p.game_delta_time <= 0) return;
    if (p.game_frame_count && p.game_frame_count !== "0") {
      if (p.game_frame_count === lastFrameCount) return;
      lastFrameCount = p.game_frame_count;
    }

    // Detect stage restart or finish
    if (stream && lastDist > 200 && p.stage_current_distance < 50) {
      closeStage("restart");
    }
    if (!stream && p.stage_length > 100 && p.stage_current_time >= 0 && p.stage_current_distance >= 0) {
      if (p.vehicle_speed > 0.5 || p.stage_current_time > 0.05) {
        openStage(p.stage_length);
      }
    }
    if (!stream) return;

    const line = [
      p.packet_uid,
      fmt(p.game_total_time, 3),
      fmt(p.stage_current_time, 3),
      fmt(p.stage_current_distance, 2),
      fmt(p.stage_length, 2),
      fmt(p.vehicle_speed, 3),
      fmt(p.vehicle_transmission_speed, 3),
      p.vehicle_gear_index,
      p.vehicle_gear_maximum,
      fmt(p.vehicle_engine_rpm_current, 1),
      fmt(p.vehicle_engine_rpm_max, 1),
      fmt(p.vehicle_throttle, 4),
      fmt(p.vehicle_brake, 4),
      fmt(p.vehicle_clutch, 4),
      fmt(p.vehicle_steering, 4),
      fmt(p.vehicle_handbrake, 4),
      fmt(p.vehicle_position_x, 3),
      fmt(p.vehicle_position_y, 3),
      fmt(p.vehicle_position_z, 3),
      fmt(p.vehicle_velocity_x, 3),
      fmt(p.vehicle_velocity_y, 3),
      fmt(p.vehicle_velocity_z, 3),
      fmt(p.vehicle_acceleration_x, 3),
      fmt(p.vehicle_acceleration_y, 3),
      fmt(p.vehicle_acceleration_z, 3),
      fmt(p.vehicle_left_direction_x, 4),
      fmt(p.vehicle_left_direction_y, 4),
      fmt(p.vehicle_left_direction_z, 4),
      fmt(p.vehicle_forward_direction_x, 4),
      fmt(p.vehicle_forward_direction_y, 4),
      fmt(p.vehicle_forward_direction_z, 4),
      fmt(p.vehicle_up_direction_x, 4),
      fmt(p.vehicle_up_direction_y, 4),
      fmt(p.vehicle_up_direction_z, 4),
      fmt(p.vehicle_hub_position_bl, 4),
      fmt(p.vehicle_hub_position_br, 4),
      fmt(p.vehicle_hub_position_fl, 4),
      fmt(p.vehicle_hub_position_fr, 4),
      fmt(p.vehicle_cp_forward_speed_bl, 3),
      fmt(p.vehicle_cp_forward_speed_br, 3),
      fmt(p.vehicle_cp_forward_speed_fl, 3),
      fmt(p.vehicle_cp_forward_speed_fr, 3),
      fmt(p.vehicle_brake_temperature_bl, 1),
      fmt(p.vehicle_brake_temperature_br, 1),
      fmt(p.vehicle_brake_temperature_fl, 1),
      fmt(p.vehicle_brake_temperature_fr, 1),
    ].join(",");

    stream.write(line + "\n");
    rows++;
    lastDist = p.stage_current_distance;
    lastStageLen = p.stage_length;

    if (lastStageLen > 100 && p.stage_current_distance >= lastStageLen - 5 && p.vehicle_speed < 1.0) {
      closeStage("stage finish");
    }
  });

  const idleTimer = setInterval(() => {
    if (stream && lastPacketAt > 0 && Date.now() - lastPacketAt > 5000) {
      closeStage("telemetry idle timeout");
    }
  }, 1500);

  socket.bind(opts.port, "0.0.0.0", () => {
    console.log(`Pit Wall Coach WRC UDP recorder listening on udp://0.0.0.0:${opts.port}`);
    console.log(`Writing completed stage CSV files to: ${opts.out}`);
    console.log("Press Ctrl+C to stop.");
  });

  process.on("SIGINT", () => {
    clearInterval(idleTimer);
    closeStage("interrupt");
    socket.close();
    setTimeout(() => process.exit(0), 200);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.setupWrc) {
    setupWrcConfig(opts.port);
  } else {
    startRecorder(opts);
  }
}
