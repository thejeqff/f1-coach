#!/usr/bin/env node
/**
 * Zero-dependency EA Sports F1 (24 / 25 / 26 & F1 25 2026 Season Pack)
 * UDP-to-SRT-TSV Session Recorder for Pit Wall Coach.
 * Kept outside src/ so Vite/Wrangler never bundles node:dgram.
 *
 * Emits exact tab-separated SRT files (`F1YYYY-<epoch>.csv`) that
 * F1SrtAdapter (src/telemetry/srtParser.ts) ingests with zero changes.
 *
 * Usage:
 *   node tools/f1-udp-recorder.mjs --out "C:\\Telemetry" --port 20777
 *   node tools/f1-udp-recorder.mjs --out "C:\\Telemetry" --standby --control-port 20778
 */

import { spawn, spawnSync } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACC_MIN_LAP_COVERAGE_PCT,
  ACC_SRT_COLUMNS,
  AccSessionState,
  buildLiveAccTelemetrySnapshot,
  decodeAccUdpPacket,
  filterShortAccLapsInCsvFile,
  isAccUdpPacket,
} from "./acc-udp-protocol.mjs";
import {
  WRC_CSV_COLUMNS,
  WrcSessionState,
  buildLiveWrcTelemetrySnapshot,
  decodeWrcPacket,
  isWrcUdpPacket,
} from "./wrc-udp-recorder.mjs";

export const F1_HEADER_BYTES = 29;
export const PSI_TO_PA = 6894.757293168361;
export const DEG_TO_RAD = Math.PI / 180;

export const F1_PACKET_ID = {
  MOTION: 0,
  SESSION: 1,
  LAP_DATA: 2,
  EVENT: 3,
  PARTICIPANTS: 4,
  CAR_SETUPS: 5,
  CAR_TELEMETRY: 6,
  CAR_STATUS: 7,
  FINAL_CLASSIFICATION: 8,
  LOBBY_INFO: 9,
  CAR_DAMAGE: 10,
  SESSION_HISTORY: 11,
  TYRE_SETS: 12,
  MOTION_EX: 13,
  TIME_TRIAL: 14,
  LAP_POSITIONS: 15,
  CAR_TELEMETRY_2: 16,
};

/**
 * Official EA Sports F1 track ID mapping to city/track strings recognized by srtParser.ts.
 */
export const F1_TRACK_ID_TO_NAME = {
  0: "Melbourne",
  1: "Paul Ricard",
  2: "Shanghai",
  3: "Sakhir",
  4: "Barcelona",
  5: "Monaco",
  6: "Montreal",
  7: "Silverstone",
  8: "Hockenheim",
  9: "Budapest",
  10: "Spa",
  11: "Monza",
  12: "Singapore",
  13: "Suzuka",
  14: "Abu Dhabi",
  15: "Austin",
  16: "Sao Paulo",
  17: "Spielberg",
  18: "Sochi",
  19: "Mexico City",
  20: "Baku",
  21: "Sakhir", // Sakhir Short
  22: "Silverstone", // Silverstone Short
  23: "Austin", // Texas Short
  24: "Suzuka", // Suzuka Short
  25: "Hanoi",
  26: "Zandvoort",
  27: "Imola",
  28: "Portimao",
  29: "Jeddah",
  30: "Miami",
  31: "Las Vegas",
  32: "Lusail",
  33: "Silverstone", // Legacy/alternate reverse layout IDs
  34: "Spielberg",
  35: "Zandvoort",
  36: "Madrid",
  39: "Silverstone", // Official F1 25 / 2026 Season Pack reverse layouts
  40: "Spielberg",
  41: "Zandvoort",
  42: "Madrid", // Official F1 25 2026 Season Pack / F1 26 Madrid (Madring)
};

/**
 * Exact SRT TSV column set consumed by src/telemetry/srtParser.ts.
 * Wheel arrays are mapped from UDP [RL, RR, FL, FR] -> SRT [FL, FR, RL, RR].
 */
export const F1_SRT_COLUMNS = [
  "validBin",
  "carId",
  "trackId",
  "trackLength",
  "regulations_2026",
  "gameMode",
  "ruleSet",
  "sessionLength",
  "sessionType",
  "isSprintWeekend",
  "totalLaps",
  "timeOfDay",
  "weather",
  "track_temp",
  "air_temp",
  "safetyCarStatus",
  "pitIdealLap",
  "pitLatestLap",
  "steeringAssist",
  "brakeAssist",
  "gearAssist",
  "pitAssist",
  "pitReleaseAssist",
  "ersAssist",
  "drsAssist",
  "absAssist",
  "tractionCtrlAssist",
  "racingLineAssist",
  "lap_number",
  "lap_distance",
  "lap_time",
  "last_lap_time",
  "lap_time_invalid",
  "pit_status",
  "numPitStops",
  "pitLaneTimerActive",
  "pitLaneTime",
  "pitStopTime",
  "warnings",
  "corner_cut_warnings",
  "penalties",
  "race_position",
  "startGridPosition",
  "velocity_X",
  "velocity_Y",
  "velocity_Z",
  "gforce_X",
  "gforce_Y",
  "gforce_Z",
  "world_position_X",
  "world_position_Y",
  "world_position_Z",
  "throttle",
  "brake",
  "clutch",
  "steering",
  "gear",
  "rpm",
  "drs",
  "drs_allowed",
  "activeAero_mode",
  "overtake",
  "ers_store",
  "ers_deployMode",
  "fuel",
  "front_brake_bias",
  "flags_status",
  "resultStatus",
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
  "front_left_wing_damage",
  "front_right_wing_damage",
  "rear_wing_damage",
  "floor_damage",
  "diffuser_damage",
  "sidepod_damage",
  "drs_damage",
  "ers_damage",
  "gear_box_damage",
  "engine_damage",
  "ice_damage",
  "mguk_damage",
  "mguh_damage",
  "es_damage",
  "ce_damage",
  "tc_damage",
  "wing_setup_0",
  "wing_setup_1",
  "diff_onThrottle_setup",
  "diff_offThrottle_setup",
  "camber_setup_0",
  "camber_setup_2",
  "toe_setup_0",
  "toe_setup_2",
  "susp_spring_setup_0",
  "susp_spring_setup_2",
  "arb_setup_0",
  "arb_setup_1",
  "susp_height_setup_0",
  "susp_height_setup_2",
  "brake_press_setup",
  "brake_bias_setup",
  "brake_engine_setup",
  "tyre_press_setup_0",
  "tyre_press_setup_2",
  "fuel_setup",
];

function toDataView(buf) {
  return buf instanceof DataView
    ? buf
    : new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Map EA Sports F1 wheel array [RL, RR, FL, FR] to SRT order [FL, FR, RL, RR]. */
export function remapWheelsToSrt(arr) {
  if (!arr || arr.length < 4) return [0, 0, 0, 0];
  return [arr[2], arr[3], arr[0], arr[1]];
}

/**
 * Decode the 29-byte little-endian PacketHeader shared by F1 23 / 24 / 25 / 26.
 */
export function decodePacketHeader(buf) {
  const view = toDataView(buf);
  if (view.byteLength < F1_HEADER_BYTES) {
    throw new Error(`F1 UDP packet too short for header: ${view.byteLength} bytes`);
  }
  return {
    packetFormat: view.getUint16(0, true),
    gameYear: view.getUint8(2),
    gameMajorVersion: view.getUint8(3),
    gameMinorVersion: view.getUint8(4),
    packetVersion: view.getUint8(5),
    packetId: view.getUint8(6),
    sessionUID: view.getBigUint64(7, true).toString(),
    sessionTime: view.getFloat32(15, true),
    frameIdentifier: view.getUint32(19, true),
    overallFrameIdentifier: view.getUint32(23, true),
    playerCarIndex: view.getUint8(27),
    secondaryPlayerCarIndex: view.getUint8(28),
  };
}

/**
 * Fast structural check whether a UDP datagram has a valid EA Sports F1
 * (F1 23 / 24 / 25 / 26 & F1 25 2026 Season Pack) 29-byte PacketHeader.
 * Note: m_gameYear is the game's release year (e.g. 25 for F1 25) and does NOT
 * always equal m_packetFormat % 100 (e.g. F1 25 2026 Season Pack sends
 * packetFormat=2026 with gameYear=25, and legacy UDP formats send 2024/2023
 * with gameYear=25).
 */
export function isF1UdpPacket(buf) {
  if (!buf || buf.byteLength < F1_HEADER_BYTES) return false;
  const view = toDataView(buf);
  // Reject JSON (ACC bridge packets start with '{')
  if (view.getUint8(0) === 0x7b) return false;
  const packetFormat = view.getUint16(0, true);
  const gameYear = view.getUint8(2);
  const packetVersion = view.getUint8(5);
  const packetId = view.getUint8(6);
  const sessionTime = view.getFloat32(15, true);
  const playerCarIndex = view.getUint8(27);
  const secondaryPlayerCarIndex = view.getUint8(28);
  return (
    packetFormat >= 2020 &&
    packetFormat <= 2039 &&
    gameYear >= 20 &&
    gameYear <= 39 &&
    packetVersion >= 1 &&
    packetVersion <= 20 &&
    packetId <= 31 &&
    Number.isFinite(sessionTime) &&
    sessionTime >= 0 &&
    (playerCarIndex <= 31 || playerCarIndex === 255) &&
    (secondaryPlayerCarIndex <= 31 || secondaryPlayerCarIndex === 255)
  );
}

function isFormat2026(packetFormat) {
  return packetFormat >= 2026;
}

/**
 * Decode Motion packet (ID 0) for the given car index.
 * F1 24/25: 22 cars, 60 bytes/car (float g-forces).
 * F1 26:    24 cars, 54 bytes/car (quantized int16 g-forces / 1000).
 */
export function decodeMotionPacket(buf, header) {
  const view = toDataView(buf);
  const is26 = isFormat2026(header.packetFormat);
  const maxCars = is26 ? 24 : 22;
  const stride = is26 ? 54 : 60;
  const idx = header.playerCarIndex;
  if (idx >= maxCars) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  const worldPosX = view.getFloat32(base, true);
  const worldPosY = view.getFloat32(base + 4, true);
  const worldPosZ = view.getFloat32(base + 8, true);
  const worldVelX = view.getFloat32(base + 12, true);
  const worldVelY = view.getFloat32(base + 16, true);
  const worldVelZ = view.getFloat32(base + 20, true);
  const gLat = is26 ? view.getInt16(base + 36, true) / 1000 : view.getFloat32(base + 36, true);
  const gLon = is26 ? view.getInt16(base + 38, true) / 1000 : view.getFloat32(base + 40, true);
  const gVert = is26 ? view.getInt16(base + 40, true) / 1000 : view.getFloat32(base + 44, true);
  const yaw = is26 ? view.getFloat32(base + 42, true) : view.getFloat32(base + 48, true);
  const pitch = is26 ? view.getFloat32(base + 46, true) : view.getFloat32(base + 52, true);
  const roll = is26 ? view.getFloat32(base + 50, true) : view.getFloat32(base + 56, true);

  return {
    worldPosX,
    worldPosY,
    worldPosZ,
    worldVelX,
    worldVelY,
    worldVelZ,
    gForceLateral: gLat,
    gForceLongitudinal: gLon,
    gForceVertical: gVert,
    yaw,
    pitch,
    roll,
  };
}

/**
 * Decode Session packet (ID 1).
 * The first 645+ bytes up through weekendStructure and sector distances are identical across F1 24/25/26.
 */
export function decodeSessionPacket(buf, header) {
  const view = toDataView(buf);
  const base = F1_HEADER_BYTES;
  // Minimum required through sector distances is 724 bytes + header = 753 bytes
  if (view.byteLength < base + 650) return null;

  const weather = view.getUint8(base + 0);
  const trackTemp = view.getInt8(base + 1);
  const airTemp = view.getInt8(base + 2);
  const totalLaps = view.getUint8(base + 3);
  const trackLength = view.getUint16(base + 4, true);
  const sessionType = view.getUint8(base + 6);
  const trackId = view.getInt8(base + 7);
  const formula = view.getUint8(base + 8);
  // timeLeft(2) at 9, duration(2) at 11, pitSpeedLimit(1) at 13, gamePaused(1) at 14, isSpectating(1) at 15, spectatorCarIdx(1) at 16, sliPro(1) at 17
  const gamePaused = view.getUint8(base + 14);
  const isSpectating = view.getUint8(base + 15);
  // numMarshalZones(1) at base+18, marshalZones[21] * 5 bytes = 105 bytes -> base+124
  const safetyCarStatus = view.getUint8(base + 124);
  // networkGame(1) at 125, numWeatherForecastSamples(1) at 126, weatherForecastSamples[64] * 8 bytes = 512 bytes -> 639
  // forecastAccuracy(1) 639, aiDifficulty(1) 640, seasonLink(4) 641, weekendLink(4) 645, sessionLink(4) 649
  const pitIdealLap = view.byteLength > base + 653 ? view.getUint8(base + 653) : 0;
  const pitLatestLap = view.byteLength > base + 654 ? view.getUint8(base + 654) : 0;
  // pitRejoinPosition(1) at 655
  const steeringAssist = view.byteLength > base + 656 ? view.getUint8(base + 656) : 0;
  const brakeAssist = view.byteLength > base + 657 ? view.getUint8(base + 657) : 0;
  const gearAssist = view.byteLength > base + 658 ? view.getUint8(base + 658) : 0;
  const pitAssist = view.byteLength > base + 659 ? view.getUint8(base + 659) : 0;
  const pitReleaseAssist = view.byteLength > base + 660 ? view.getUint8(base + 660) : 0;
  const ersAssist = view.byteLength > base + 661 ? view.getUint8(base + 661) : 0;
  const drsAssist = view.byteLength > base + 662 ? view.getUint8(base + 662) : 0;
  const racingLineAssist = view.byteLength > base + 663 ? view.getUint8(base + 663) : 0;
  // dynamicRacingLineType(1) at 664
  const gameMode = view.byteLength > base + 665 ? view.getUint8(base + 665) : 0;
  const ruleSet = view.byteLength > base + 666 ? view.getUint8(base + 666) : 0;
  const timeOfDay = view.byteLength > base + 670 ? view.getUint32(base + 667, true) : 0;
  const sessionLength = view.byteLength > base + 671 ? view.getUint8(base + 671) : 0;

  // m_numSessionsInWeekend(1) at base+703, m_weekendStructure[12] at base+704..715 (F1 24/25/26)
  const weekendStructure = [];
  if (view.byteLength >= base + 716) {
    const declaredCount = Math.min(12, view.getUint8(base + 703));
    const limit = declaredCount > 0 ? declaredCount : 12;
    for (let i = 0; i < limit; i++) {
      const st = view.getUint8(base + 704 + i);
      if (st > 0) weekendStructure.push(st);
    }
  }
  const hasSprintShootout = weekendStructure.some((st) => st >= 10 && st <= 14);
  const hasMultiRace = weekendStructure.includes(15) && weekendStructure.includes(16);
  const isSprintWeekend =
    weekendStructure.length > 0 ? (hasMultiRace || hasSprintShootout ? 1 : 0) : -1;

  let absAssist = 0;
  let tractionCtrlAssist = 0;
  if (isFormat2026(header.packetFormat) && view.byteLength >= 926) {
    // Trailing F1 26 assists: startReactionTime(4) + abs(1) + tc(1) ... at end of 926-byte packet
    absAssist = view.getUint8(921);
    tractionCtrlAssist = view.getUint8(922);
  }

  return {
    weather,
    trackTemp,
    airTemp,
    totalLaps,
    trackLength,
    sessionType,
    weekendStructure,
    isSprintWeekend,
    trackId,
    trackName: F1_TRACK_ID_TO_NAME[trackId] ?? `Track ${trackId}`,
    formula,
    gamePaused,
    isSpectating,
    safetyCarStatus,
    pitIdealLap,
    pitLatestLap,
    steeringAssist,
    brakeAssist,
    gearAssist,
    pitAssist,
    pitReleaseAssist,
    ersAssist,
    drsAssist,
    racingLineAssist,
    absAssist,
    tractionCtrlAssist,
    gameMode,
    ruleSet,
    timeOfDay,
    sessionLength,
  };
}

/**
 * Decode LapData packet (ID 2) for the player car.
 * Struct LapData is 57 bytes in F1 24 / F1 25 / F1 26 (22 cars in 24/25, 24 cars in 26).
 */
export function decodeLapDataPacket(buf, header) {
  const view = toDataView(buf);
  const maxCars = isFormat2026(header.packetFormat) ? 24 : 22;
  const stride = 57;
  const idx = header.playerCarIndex;
  if (idx >= maxCars) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  const lastLapTimeInMS = view.getUint32(base + 0, true);
  const currentLapTimeInMS = view.getUint32(base + 4, true);
  const lapDistance = view.getFloat32(base + 20, true);
  const totalDistance = view.getFloat32(base + 24, true);
  const carPosition = view.getUint8(base + 32);
  const currentLapNum = view.getUint8(base + 33);
  const pitStatus = view.getUint8(base + 34);
  const numPitStops = view.getUint8(base + 35);
  const sector = view.getUint8(base + 36);
  const currentLapInvalid = view.getUint8(base + 37);
  const penalties = view.getUint8(base + 38);
  const totalWarnings = view.getUint8(base + 39);
  const cornerCuttingWarnings = view.getUint8(base + 40);
  const gridPosition = view.getUint8(base + 43);
  const driverStatus = view.getUint8(base + 44);
  const resultStatus = view.getUint8(base + 45);
  const pitLaneTimerActive = view.getUint8(base + 46);
  const pitLaneTimeInMS = view.getUint16(base + 47, true);
  const pitStopTimerInMS = view.getUint16(base + 49, true);

  return {
    lastLapTimeInMS,
    currentLapTimeInMS,
    lapDistance,
    totalDistance,
    carPosition,
    currentLapNum,
    pitStatus,
    numPitStops,
    sector,
    currentLapInvalid,
    penalties,
    totalWarnings,
    cornerCuttingWarnings,
    gridPosition,
    driverStatus,
    resultStatus,
    pitLaneTimerActive,
    pitLaneTimeInMS,
    pitStopTimerInMS,
  };
}

/**
 * Decode Event packet (ID 3) 4-char string code.
 */
export function decodeEventPacket(buf) {
  const view = toDataView(buf);
  if (view.byteLength < F1_HEADER_BYTES + 4) return null;
  const code = String.fromCharCode(
    view.getUint8(F1_HEADER_BYTES),
    view.getUint8(F1_HEADER_BYTES + 1),
    view.getUint8(F1_HEADER_BYTES + 2),
    view.getUint8(F1_HEADER_BYTES + 3)
  );
  return { code };
}

/**
 * Decode CarSetups packet (ID 5) for the player car.
 * Struct CarSetupData is 50 bytes in F1 24/25/26 (22 cars in 24/25, 24 cars in 26).
 */
export function decodeCarSetupsPacket(buf, header) {
  const view = toDataView(buf);
  const maxCars = isFormat2026(header.packetFormat) ? 24 : 22;
  const stride = 50;
  const idx = header.playerCarIndex;
  if (idx >= maxCars) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  return {
    frontWing: view.getUint8(base + 0),
    rearWing: view.getUint8(base + 1),
    onThrottle: view.getUint8(base + 2),
    offThrottle: view.getUint8(base + 3),
    frontCamber: view.getFloat32(base + 4, true),
    rearCamber: view.getFloat32(base + 8, true),
    frontToe: view.getFloat32(base + 12, true),
    rearToe: view.getFloat32(base + 16, true),
    frontSuspension: view.getUint8(base + 20),
    rearSuspension: view.getUint8(base + 21),
    frontAntiRollBar: view.getUint8(base + 22),
    rearAntiRollBar: view.getUint8(base + 23),
    frontSuspensionHeight: view.getUint8(base + 24),
    rearSuspensionHeight: view.getUint8(base + 25),
    brakePressure: view.getUint8(base + 26),
    brakeBias: view.getUint8(base + 27),
    engineBraking: view.getUint8(base + 28),
    rearLeftTyrePressure: view.getFloat32(base + 29, true),
    rearRightTyrePressure: view.getFloat32(base + 33, true),
    frontLeftTyrePressure: view.getFloat32(base + 37, true),
    frontRightTyrePressure: view.getFloat32(base + 41, true),
    ballast: view.getUint8(base + 45),
    fuelLoad: view.getFloat32(base + 46, true),
  };
}

/**
 * Decode CarTelemetry packet (ID 6) for the player car.
 * F1 24/25: 22 cars, 60 bytes/car (engineTemperature is uint16).
 * F1 26:    24 cars, 59 bytes/car (engineTemperature is uint8).
 */
export function decodeCarTelemetryPacket(buf, header) {
  const view = toDataView(buf);
  const is26 = isFormat2026(header.packetFormat);
  const maxCars = is26 ? 24 : 22;
  const stride = is26 ? 59 : 60;
  const idx = header.playerCarIndex;
  if (idx >= maxCars) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  const speedKph = view.getUint16(base + 0, true);
  const throttle = view.getFloat32(base + 2, true);
  const steer = view.getFloat32(base + 6, true);
  const brake = view.getFloat32(base + 10, true);
  const clutch = view.getUint8(base + 14);
  const gear = view.getInt8(base + 15);
  const engineRPM = view.getUint16(base + 16, true);
  const drs = view.getUint8(base + 18);
  const tyresSurfaceTemp = [
    view.getUint8(base + 30),
    view.getUint8(base + 31),
    view.getUint8(base + 32),
    view.getUint8(base + 33),
  ];
  const tyresInnerTemp = [
    view.getUint8(base + 34),
    view.getUint8(base + 35),
    view.getUint8(base + 36),
    view.getUint8(base + 37),
  ];
  const engineTemperature = is26 ? view.getUint8(base + 38) : view.getUint16(base + 38, true);
  const pOff = is26 ? base + 39 : base + 40;
  const tyresPressure = [
    view.getFloat32(pOff, true),
    view.getFloat32(pOff + 4, true),
    view.getFloat32(pOff + 8, true),
    view.getFloat32(pOff + 12, true),
  ];
  const sOff = pOff + 16;
  const surfaceType = [
    view.getUint8(sOff),
    view.getUint8(sOff + 1),
    view.getUint8(sOff + 2),
    view.getUint8(sOff + 3),
  ];

  return {
    speedKph,
    throttle,
    steer,
    brake,
    clutch,
    gear,
    engineRPM,
    drs,
    tyresSurfaceTemp,
    tyresInnerTemp,
    engineTemperature,
    tyresPressure,
    surfaceType,
  };
}

/**
 * Decode CarStatus packet (ID 7) for the player car.
 * F1 24/25: 22 cars, 55 bytes/car.
 * F1 26:    24 cars, 59 bytes/car (adds float m_ersHarvestLimitPerLap).
 */
export function decodeCarStatusPacket(buf, header) {
  const view = toDataView(buf);
  const is26 = isFormat2026(header.packetFormat);
  const maxCars = is26 ? 24 : 22;
  const stride = is26 ? 59 : 55;
  const idx = header.playerCarIndex;
  if (idx >= maxCars) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  return {
    tractionControl: view.getUint8(base + 0),
    antiLockBrakes: view.getUint8(base + 1),
    fuelMix: view.getUint8(base + 2),
    frontBrakeBias: view.getUint8(base + 3),
    pitLimiterStatus: view.getUint8(base + 4),
    fuelInTank: view.getFloat32(base + 5, true),
    fuelCapacity: view.getFloat32(base + 9, true),
    fuelRemainingLaps: view.getFloat32(base + 13, true),
    drsAllowed: view.getUint8(base + 22),
    actualTyreCompound: view.getUint8(base + 25),
    visualTyreCompound: view.getUint8(base + 26),
    tyresAgeLaps: view.getUint8(base + 27),
    vehicleFiaFlags: view.getInt8(base + 28),
    ersStoreEnergy: view.getFloat32(base + 37, true),
    ersDeployMode: view.getUint8(base + 41),
  };
}

/**
 * Decode CarDamage packet (ID 10) for the player car.
 * F1 24:    22 cars, 42 bytes/car (no tyreBlisters).
 * F1 25:    22 cars, 46 bytes/car (adds uint8 m_tyreBlisters[4]).
 * F1 26:    24 cars, 46 bytes/car (adds uint8 m_tyreBlisters[4]).
 */
export function decodeCarDamagePacket(buf, header) {
  const view = toDataView(buf);
  const is26 = isFormat2026(header.packetFormat);
  const is25Plus = header.packetFormat >= 2025;
  const maxCars = is26 ? 24 : 22;
  const stride = is25Plus ? 46 : 42;
  const idx = header.playerCarIndex;
  if (idx >= maxCars) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  const tyresWear = [
    view.getFloat32(base + 0, true),
    view.getFloat32(base + 4, true),
    view.getFloat32(base + 8, true),
    view.getFloat32(base + 12, true),
  ];
  const tyresDamage = [
    view.getUint8(base + 16),
    view.getUint8(base + 17),
    view.getUint8(base + 18),
    view.getUint8(base + 19),
  ];
  const brakesDamage = [
    view.getUint8(base + 20),
    view.getUint8(base + 21),
    view.getUint8(base + 22),
    view.getUint8(base + 23),
  ];
  const tyreBlisters = is25Plus
    ? [
        view.getUint8(base + 24),
        view.getUint8(base + 25),
        view.getUint8(base + 26),
        view.getUint8(base + 27),
      ]
    : [0, 0, 0, 0];
  const dOff = is25Plus ? base + 28 : base + 24;
  return {
    tyresWear,
    tyresDamage,
    brakesDamage,
    tyreBlisters,
    frontLeftWingDamage: view.getUint8(dOff + 0),
    frontRightWingDamage: view.getUint8(dOff + 1),
    rearWingDamage: view.getUint8(dOff + 2),
    floorDamage: view.getUint8(dOff + 3),
    diffuserDamage: view.getUint8(dOff + 4),
    sidepodDamage: view.getUint8(dOff + 5),
    drsFault: view.getUint8(dOff + 6),
    ersFault: view.getUint8(dOff + 7),
    gearBoxDamage: view.getUint8(dOff + 8),
    engineDamage: view.getUint8(dOff + 9),
    mguhWear: view.getUint8(dOff + 10),
    esWear: view.getUint8(dOff + 11),
    ceWear: view.getUint8(dOff + 12),
    iceWear: view.getUint8(dOff + 13),
    mgukWear: view.getUint8(dOff + 14),
    tcWear: view.getUint8(dOff + 15),
    engineBlown: view.getUint8(dOff + 16),
    engineSeized: view.getUint8(dOff + 17),
  };
}

/**
 * Decode MotionEx packet (ID 13) for wheel slip ratio (same offset across F1 24/25/26).
 */
export function decodeMotionExPacket(buf) {
  const view = toDataView(buf);
  const base = F1_HEADER_BYTES;
  // suspensionPosition(16) + velocity(16) + accel(16) + wheelSpeed(16) = 64 bytes -> wheelSlipRatio[4] at base+64
  if (view.byteLength < base + 80) return null;
  return {
    wheelSlipRatio: [
      view.getFloat32(base + 64, true),
      view.getFloat32(base + 68, true),
      view.getFloat32(base + 72, true),
      view.getFloat32(base + 76, true),
    ],
  };
}

/**
 * Decode CarTelemetry2 packet (ID 16, F1 26 / 2026 Season Pack only).
 */
export function decodeCarTelemetry2Packet(buf, header) {
  const view = toDataView(buf);
  const stride = 10;
  const idx = header.playerCarIndex;
  if (idx >= 24) return null;
  const base = F1_HEADER_BYTES + idx * stride;
  if (view.byteLength < base + stride) return null;

  return {
    activeAeroMode: view.getUint8(base + 0),
    activeAeroAvailable: view.getUint8(base + 1),
    overtakeAvailable: view.getUint8(base + 4),
    overtakeActive: view.getUint8(base + 5),
    regulations2026: view.getUint8(base + 8),
    drivingWrongWay: view.getUint8(base + 9),
  };
}

function fmt(n, digits = 4) {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

/**
 * Stateful frame merger that combines EA Sports F1's multi-packet UDP stream
 * into SRT-compatible TSV rows ready for src/telemetry/srtParser.ts.
 */
export class F1SessionState {
  constructor() {
    this.reset();
  }

  reset() {
    this.sessionUID = "";
    this.packetFormat = 2026;
    this.motion = null;
    this.session = null;
    this.lap = null;
    this.setup = null;
    this.telemetry = null;
    this.status = null;
    this.damage = null;
    this.motionEx = null;
    this.telemetry2 = null;
    this.lastFrameId = -1;
    this.prevLapNum = -1;
    this.prevLapMs = -1;
    this.pendingSfCatchup = false;
    this.lapShift = 0;
    this.wasPausedOrGarage = false;
    this.pendingManualResume = false;
    this.lastSessionTime = -1;
    this.lastEmittedLap = -1;
    this.sawCheckeredFlag = false;
    this.finalResultStatus = 0;
  }

  /**
   * Apply a decoded UDP packet. Returns an SRT TSV row string when a new
   * CarTelemetry frame arrives and we have enough state to emit a valid row.
   */
  ingestPacket(buf) {
    const header = decodePacketHeader(buf);
    if (header.sessionUID && header.sessionUID !== this.sessionUID) {
      this.reset();
      this.sessionUID = header.sessionUID;
    }
    this.packetFormat = header.packetFormat;

    switch (header.packetId) {
      case F1_PACKET_ID.MOTION:
        this.motion = decodeMotionPacket(buf, header) ?? this.motion;
        break;
      case F1_PACKET_ID.SESSION:
        this.session = decodeSessionPacket(buf, header) ?? this.session;
        break;
      case F1_PACKET_ID.LAP_DATA: {
        const lapData = decodeLapDataPacket(buf, header);
        if (lapData) {
          this.lap = lapData;
          if (lapData.resultStatus === 3) {
            this.sawCheckeredFlag = true;
          }
          if (lapData.resultStatus >= 3) {
            this.finalResultStatus = lapData.resultStatus;
          }
        }
        break;
      }
      case F1_PACKET_ID.EVENT: {
        const evt = decodeEventPacket(buf);
        if (evt?.code === "CHQF") {
          this.sawCheckeredFlag = true;
        }
        break;
      }
      case F1_PACKET_ID.CAR_SETUPS:
        this.setup = decodeCarSetupsPacket(buf, header) ?? this.setup;
        break;
      case F1_PACKET_ID.CAR_TELEMETRY:
        this.telemetry = decodeCarTelemetryPacket(buf, header) ?? this.telemetry;
        break;
      case F1_PACKET_ID.CAR_STATUS:
        this.status = decodeCarStatusPacket(buf, header) ?? this.status;
        break;
      case F1_PACKET_ID.CAR_DAMAGE:
        this.damage = decodeCarDamagePacket(buf, header) ?? this.damage;
        break;
      case F1_PACKET_ID.MOTION_EX:
        this.motionEx = decodeMotionExPacket(buf) ?? this.motionEx;
        break;
      case F1_PACKET_ID.CAR_TELEMETRY_2:
        this.telemetry2 = decodeCarTelemetry2Packet(buf, header) ?? this.telemetry2;
        break;
      default:
        break;
    }

    // Emit one TSV row per CarTelemetry frame once LapData + Telemetry exist
    if (
      header.packetId === F1_PACKET_ID.CAR_TELEMETRY &&
      this.telemetry &&
      this.lap &&
      this.lap.currentLapNum > 0 &&
      header.frameIdentifier !== this.lastFrameId
    ) {
      this.lastFrameId = header.frameIdentifier;

      // Filter paused, spectating, retired/finished, and parked garage frames
      if (this.session?.gamePaused === 1 || this.session?.isSpectating === 1) {
        this.wasPausedOrGarage = true;
        return { header, row: null };
      }
      if ((this.lap.resultStatus ?? 0) >= 4) {
        return { header, row: null };
      }
      // Parked in the pit garage (driverStatus 0 = in garage). The engine idles
      // in the F1 25 garage, so RPM can't be used to detect it; a stationary
      // car flagged as in-garage is never useful driving data.
      if ((this.lap.driverStatus ?? 0) === 0 && (this.telemetry.speedKph ?? 0) < 5) {
        this.wasPausedOrGarage = true;
        return { header, row: null };
      }

      const rawLapNum = Math.max(0, (this.lap.currentLapNum ?? 1) - 1);
      const lapMs = this.lap.currentLapTimeInMS ?? 0;
      let emittedLap = rawLapNum + this.lapShift;
      if (this.prevLapNum < 0) {
        this.prevLapNum = rawLapNum;
        this.prevLapMs = lapMs;
      } else if (rawLapNum > this.prevLapNum) {
        if (this.pendingSfCatchup) {
          this.pendingSfCatchup = false;
          this.prevLapNum = rawLapNum;
          this.prevLapMs = lapMs;
          emittedLap = rawLapNum + this.lapShift;
        } else if (this.prevLapMs > 10000 && lapMs >= this.prevLapMs - 500 && lapMs > 10000) {
          // Lap counter flipped while lap time is still stale from the previous lap
          emittedLap = this.prevLapNum + this.lapShift;
          this.prevLapMs = Math.max(this.prevLapMs, lapMs);
        } else {
          this.prevLapNum = rawLapNum;
          this.prevLapMs = lapMs;
          emittedLap = rawLapNum + this.lapShift;
        }
      } else if (rawLapNum === this.prevLapNum) {
        if ((this.wasPausedOrGarage || this.pendingManualResume) && this.prevLapMs > 2000 && lapMs < 3000 && lapMs < this.prevLapMs - 1000) {
          this.lapShift = Math.max(
            this.lapShift + 1,
            this.lastEmittedLap >= 0 ? this.lastEmittedLap + 1 - rawLapNum : 0
          );
          this.pendingSfCatchup = false;
          emittedLap = rawLapNum + this.lapShift;
          this.prevLapMs = lapMs;
        } else if (!this.pendingSfCatchup && this.prevLapMs > 15000 && lapMs < 3000) {
          // Lap time reset 1-2 frames before lap counter flipped
          this.pendingSfCatchup = true;
          emittedLap = rawLapNum + this.lapShift + 1;
          this.prevLapMs = lapMs;
        } else if (this.pendingSfCatchup) {
          if (lapMs > 5000) {
            this.lapShift += 1;
            this.pendingSfCatchup = false;
            emittedLap = rawLapNum + this.lapShift;
          } else {
            emittedLap = rawLapNum + this.lapShift + 1;
          }
          this.prevLapMs = lapMs;
        } else {
          this.prevLapMs = lapMs;
        }
      } else {
        // Lap counter went backwards within the same sessionUID:
        // - True session restart reusing sessionUID: sessionTime also rewound near 0
        // - Practice programme / TT lap reset: sessionTime kept advancing -> stay in same file on next sequential lap
        // - Flashback across S/F line: lapMs is still large -> keep current shift
        const sessionTimeRewound =
          this.lastSessionTime > 30 &&
          Number.isFinite(header.sessionTime) &&
          header.sessionTime >= 0 &&
          header.sessionTime < 15;
        const restarted = rawLapNum === 0 && this.prevLapNum >= 1 && lapMs < 10000 && sessionTimeRewound;
        this.pendingSfCatchup = false;
        if (restarted) {
          this.lapShift = 0;
          this.prevLapNum = rawLapNum;
          this.prevLapMs = lapMs;
          this.wasPausedOrGarage = false;
          this.pendingManualResume = false;
          this.lastEmittedLap = rawLapNum;
          this.lastSessionTime = header.sessionTime;
          return { header, row: this.formatSrtRow(rawLapNum), lapReset: true };
        }
        if (lapMs < 10000 && this.lastEmittedLap >= 0) {
          // Stay in same file; allocate next sequential lap number to avoid colliding with earlier laps
          this.lapShift = Math.max(0, this.lastEmittedLap + 1 - rawLapNum);
        }
        this.prevLapNum = rawLapNum;
        this.prevLapMs = lapMs;
        emittedLap = rawLapNum + this.lapShift;
      }

      this.wasPausedOrGarage = false;
      this.pendingManualResume = false;
      this.lastEmittedLap = emittedLap;
      if (Number.isFinite(header.sessionTime) && header.sessionTime > this.lastSessionTime) {
        this.lastSessionTime = header.sessionTime;
      }
      return { header, row: this.formatSrtRow(emittedLap) };
    }
    return { header, row: null };
  }

  formatSrtRow(
    emittedLap = Math.max(0, (this.lap?.currentLapNum ?? 1) - 1),
    { forceCheckered = false } = {}
  ) {
    const s = this.session;
    const m = this.motion;
    const l = this.lap;
    const t = this.telemetry;
    const st = this.status;
    const d = this.damage;
    const su = this.setup;
    const ex = this.motionEx;
    const t2 = this.telemetry2;

    const slip = remapWheelsToSrt(ex?.wheelSlipRatio);
    const wear = remapWheelsToSrt(d?.tyresWear).map((v) => v / 100);
    const temp = remapWheelsToSrt(t?.tyresSurfaceTemp);
    const terrain = remapWheelsToSrt(t?.surfaceType);

    const vx = m?.worldVelX ?? (t?.speedKph ?? 0) / 3.6;
    const vy = m?.worldVelY ?? 0;
    const vz = m?.worldVelZ ?? 0;
    const reg2026 = t2?.regulations2026 ?? (this.packetFormat >= 2026 ? 1 : 0);
    const flagsStatus =
      forceCheckered || this.sawCheckeredFlag || l?.resultStatus === 3
        ? 5
        : (st?.vehicleFiaFlags ?? 0);
    const resultStatus =
      this.finalResultStatus >= 3
        ? this.finalResultStatus
        : (l?.resultStatus ?? 0);

    return [
      1, // validBin
      0, // carId
      s?.trackName ?? "Unknown Track",
      s?.trackLength ?? 0,
      reg2026,
      s?.gameMode ?? 0,
      s?.ruleSet ?? 0,
      s?.sessionLength ?? 0,
      s?.sessionType ?? 0,
      s?.isSprintWeekend ?? -1,
      s?.totalLaps ?? 0,
      s?.timeOfDay ?? 0,
      s?.weather ?? 0,
      s?.trackTemp ?? 0,
      s?.airTemp ?? 0,
      s?.safetyCarStatus ?? 0,
      s?.pitIdealLap ?? 0,
      s?.pitLatestLap ?? 0,
      s?.steeringAssist ?? 0,
      s?.brakeAssist ?? 0,
      s?.gearAssist ?? 0,
      s?.pitAssist ?? 0,
      s?.pitReleaseAssist ?? 0,
      s?.ersAssist ?? 0,
      s?.drsAssist ?? 0,
      st?.antiLockBrakes ?? s?.absAssist ?? 0,
      st?.tractionControl ?? s?.tractionCtrlAssist ?? 0,
      s?.racingLineAssist ?? 0,
      emittedLap, // SRT lap_number is 0-based
      fmt(l?.lapDistance ?? 0, 2),
      fmt((l?.currentLapTimeInMS ?? 0) / 1000, 4),
      fmt((l?.lastLapTimeInMS ?? 0) / 1000, 4),
      l?.currentLapInvalid ?? 0,
      l?.pitStatus ?? 0,
      l?.numPitStops ?? 0,
      l?.pitLaneTimerActive ?? 0,
      fmt((l?.pitLaneTimeInMS ?? 0) / 1000, 3),
      fmt((l?.pitStopTimerInMS ?? 0) / 1000, 3),
      l?.totalWarnings ?? 0,
      l?.cornerCuttingWarnings ?? 0,
      l?.penalties ?? 0,
      l?.carPosition ?? 0,
      l?.gridPosition > 0 ? l.gridPosition - 1 : -1,
      fmt(vx, 3),
      fmt(vy, 3),
      fmt(vz, 3),
      fmt(m?.gForceLongitudinal ?? 0, 3),
      fmt(m?.gForceLateral ?? 0, 3),
      fmt(m?.gForceVertical ?? 0, 3),
      fmt(m?.worldPosX ?? 0, 3),
      fmt(m?.worldPosZ ?? 0, 3), // horizontal X/Z map coordinates for srtParser
      fmt(m?.worldPosY ?? 0, 3),
      fmt(t?.throttle ?? 0, 4),
      fmt(t?.brake ?? 0, 4),
      fmt((t?.clutch ?? 0) / 100, 4),
      fmt(t?.steer ?? 0, 4),
      t?.gear ?? 0,
      t?.engineRPM ?? 0,
      t?.drs ?? 0,
      st?.drsAllowed ?? 0,
      t2?.activeAeroMode ?? 0,
      t2?.overtakeActive ?? 0,
      fmt(st?.ersStoreEnergy ?? 0, 1),
      st?.ersDeployMode ?? 0,
      fmt(st?.fuelInTank ?? 0, 2),
      fmt((st?.frontBrakeBias ?? 0) / 100, 4),
      flagsStatus,
      resultStatus,
      fmt(slip[0], 4),
      fmt(slip[1], 4),
      fmt(slip[2], 4),
      fmt(slip[3], 4),
      st?.visualTyreCompound ?? st?.actualTyreCompound ?? -1,
      st?.tyresAgeLaps ?? 0,
      fmt(wear[0], 4),
      fmt(wear[1], 4),
      fmt(wear[2], 4),
      fmt(wear[3], 4),
      temp[0],
      temp[1],
      temp[2],
      temp[3],
      terrain[0],
      terrain[1],
      terrain[2],
      terrain[3],
      fmt((d?.frontLeftWingDamage ?? 0) / 100, 3),
      fmt((d?.frontRightWingDamage ?? 0) / 100, 3),
      fmt((d?.rearWingDamage ?? 0) / 100, 3),
      fmt((d?.floorDamage ?? 0) / 100, 3),
      fmt((d?.diffuserDamage ?? 0) / 100, 3),
      fmt((d?.sidepodDamage ?? 0) / 100, 3),
      d?.drsFault ? 1 : 0, // binary fault flag, not a percentage
      d?.ersFault ? 1 : 0, // binary fault flag, not a percentage
      fmt((d?.gearBoxDamage ?? 0) / 100, 3),
      fmt((d?.engineDamage ?? 0) / 100, 3),
      fmt((d?.iceWear ?? 0) / 100, 3),
      fmt((d?.mgukWear ?? 0) / 100, 3),
      fmt((d?.mguhWear ?? 0) / 100, 3),
      fmt((d?.esWear ?? 0) / 100, 3),
      fmt((d?.ceWear ?? 0) / 100, 3),
      fmt((d?.tcWear ?? 0) / 100, 3),
      su?.frontWing ?? 0,
      su?.rearWing ?? 0,
      fmt((su?.onThrottle ?? 0) / 100, 4),
      fmt((su?.offThrottle ?? 0) / 100, 4),
      fmt((su?.frontCamber ?? 0) * DEG_TO_RAD, 5),
      fmt((su?.rearCamber ?? 0) * DEG_TO_RAD, 5),
      fmt((su?.frontToe ?? 0) * DEG_TO_RAD, 5),
      fmt((su?.rearToe ?? 0) * DEG_TO_RAD, 5),
      su?.frontSuspension ?? 0,
      su?.rearSuspension ?? 0,
      su?.frontAntiRollBar ?? 0,
      su?.rearAntiRollBar ?? 0,
      su?.frontSuspensionHeight ?? 0,
      su?.rearSuspensionHeight ?? 0,
      fmt((su?.brakePressure ?? 0) / 100, 4),
      fmt((su?.brakeBias ?? 0) / 100, 4),
      fmt((su?.engineBraking ?? 0) / 100, 4),
      fmt((su?.frontLeftTyrePressure ?? 0) * PSI_TO_PA, 1),
      fmt((su?.rearLeftTyrePressure ?? 0) * PSI_TO_PA, 1),
      fmt(su?.fuelLoad ?? 0, 2),
    ].join("\t");
  }
}

const F1_WEATHER_LABELS = {
  0: "Clear",
  1: "Light Cloud",
  2: "Overcast",
  3: "Light Rain",
  4: "Heavy Rain",
  5: "Storm",
};

const F1_SAFETY_CAR_LABELS = {
  0: "None",
  1: "Safety Car",
  2: "VSC",
  3: "Formation Lap",
};

const F1_SESSION_TYPE_LABELS = {
  0: "Unknown",
  1: "Practice 1",
  2: "Practice 2",
  3: "Practice 3",
  4: "Short Practice",
  5: "Quali 1",
  6: "Quali 2",
  7: "Quali 3",
  8: "Short Quali",
  9: "One-Shot Quali",
  10: "Sprint Shootout 1",
  11: "Sprint Shootout 2",
  12: "Sprint Shootout 3",
  13: "Short Shootout",
  14: "One-Shot Shootout",
  15: "Race",
  16: "Race 2",
  17: "Race 3",
  18: "Time Trial",
};

const F1_VISUAL_TYRE_MAP = {
  7: { label: "Inter", code: "I", wet: true },
  8: { label: "Wet", code: "W", wet: true },
  16: { label: "Soft", code: "S", wet: false },
  17: { label: "Medium", code: "M", wet: false },
  18: { label: "Hard", code: "H", wet: false },
  19: { label: "Super Soft", code: "SS", wet: false },
  20: { label: "Soft", code: "S", wet: false },
  21: { label: "Medium", code: "M", wet: false },
  22: { label: "Hard", code: "H", wet: false },
};

const F1_ACTUAL_TYRE_FALLBACK = {
  7: { label: "Inter", code: "I", wet: true },
  8: { label: "Wet", code: "W", wet: true },
  16: { label: "C5 Soft", code: "S", wet: false },
  17: { label: "C4", code: "M", wet: false },
  18: { label: "C3", code: "M", wet: false },
  19: { label: "C2", code: "H", wet: false },
  20: { label: "C1 Hard", code: "H", wet: false },
  21: { label: "C0 Hard", code: "H", wet: false },
  22: { label: "C6 Soft", code: "S", wet: false },
};

function roundNum(value, digits = 1) {
  if (!Number.isFinite(value)) return 0;
  const mult = 10 ** digits;
  return Math.round(value * mult) / mult;
}

/**
 * Build a normalized, sim-extensible live telemetry snapshot for the overlay HUD.
 * Wheel arrays are mapped from UDP [RL, RR, FL, FR] to display [FL, FR, RL, RR].
 */
export function buildLiveF1TelemetrySnapshot(state, { connected = false, now = Date.now() } = {}) {
  const s = state.session;
  const l = state.lap;
  const t = state.telemetry;
  const st = state.status;
  const d = state.damage;

  const hasAny = Boolean(s || l || t || st || d);
  if (!hasAny) return null;

  const visualCode = st?.visualTyreCompound ?? 0;
  const actualCode = st?.actualTyreCompound ?? 0;
  const compoundInfo =
    F1_VISUAL_TYRE_MAP[visualCode] ??
    F1_ACTUAL_TYRE_FALLBACK[actualCode] ??
    { label: "Unknown", code: "?", wet: false };

  const wearPct = remapWheelsToSrt(d?.tyresWear).map((v) => roundNum(v, 1));
  const surfaceTempC = remapWheelsToSrt(t?.tyresSurfaceTemp).map((v) => roundNum(v, 0));
  const carcassTempC = remapWheelsToSrt(t?.tyresInnerTemp).map((v) => roundNum(v, 0));
  const damagePct = remapWheelsToSrt(d?.tyresDamage).map((v) => Math.round(v || 0));
  const blisterPct = remapWheelsToSrt(d?.tyreBlisters).map((v) => Math.round(v || 0));
  const pressurePsi = remapWheelsToSrt(t?.tyresPressure).map((v) => roundNum(v, 1));
  const brakesPct = remapWheelsToSrt(d?.brakesDamage).map((v) => Math.round(v || 0));

  const trackLength = s?.trackLength ?? 0;
  const lapDistance = l?.lapDistance ?? 0;
  const lapProgress =
    trackLength > 0 ? Math.max(0, Math.min(1, lapDistance / trackLength)) : 0;

  const currentLap = l?.currentLapNum ?? 0;
  const totalLaps = s?.totalLaps ?? 0;
  const remainingLapsRaw = st?.fuelRemainingLaps;
  const remainingLaps =
    Number.isFinite(remainingLapsRaw) && remainingLapsRaw >= 0
      ? roundNum(remainingLapsRaw, 2)
      : null;

  // F1 UDP m_fuelRemainingLaps is fuel remaining in terms of laps (the MFD value).
  // In races (totalLaps > 1, currentLap >= 1), it already represents surplus/deficit
  // relative to race finish when small/negative or total laps of fuel in other modes.
  // Compute explicit raceDeltaLaps only when value clearly reflects total fuel-laps
  // remaining (> 0) and we know remaining race distance.
  let raceDeltaLaps = null;
  if (
    s &&
    s.sessionType >= 15 &&
    s.sessionType <= 17 &&
    totalLaps > 1 &&
    currentLap >= 1 &&
    Number.isFinite(remainingLapsRaw)
  ) {
    const lapsLeftInRace = Math.max(0, totalLaps - currentLap + (1 - lapProgress));
    // F1 games normally report m_fuelRemainingLaps as +/- delta vs race finish on MFD,
    // which can be negative (deficit) or typically within [-10, +10] of 0, whereas
    // absolute laps of fuel matches inTank / burnPerLap. Expose raceDeltaLaps when
    // clearly formatted as total laps >= lapsLeftInRace - 5, or pass through signed.
    if (remainingLapsRaw < 0 || Math.abs(remainingLapsRaw) < Math.max(3, lapsLeftInRace * 0.45)) {
      raceDeltaLaps = roundNum(remainingLapsRaw, 2);
    } else {
      raceDeltaLaps = roundNum(remainingLapsRaw - lapsLeftInRace, 2);
    }
  }

  const weatherCode = s?.weather ?? 0;
  const safetyCarStatus = s?.safetyCarStatus ?? 0;
  const sessionType = s?.sessionType ?? 0;
  const isSprintWeekend = s?.isSprintWeekend ?? -1;
  const sessionLabel =
    sessionType === 15 && isSprintWeekend === 1
      ? "Sprint"
      : sessionType === 16 && isSprintWeekend === 1
        ? "Grand Prix"
        : F1_SESSION_TYPE_LABELS[sessionType] ?? "Session";
  const inGarage = (l?.driverStatus ?? -1) === 0 && (t?.speedKph ?? 0) < 5;

  return {
    schemaVersion: 1,
    sim: "f1",
    packetFormat: state.packetFormat || 2025,
    timestamp: now,
    connected: Boolean(connected),
    gamePaused: s?.gamePaused === 1,
    inGarage,
    session: {
      trackName: s?.trackName ?? null,
      sessionType,
      sessionLabel,
      currentLap,
      totalLaps,
      lapProgress: roundNum(lapProgress, 3),
      safetyCarStatus,
      safetyCarLabel: F1_SAFETY_CAR_LABELS[safetyCarStatus] ?? "None",
    },
    track: {
      weatherCode,
      weatherLabel: F1_WEATHER_LABELS[weatherCode] ?? "Unknown",
      trackTempC: s?.trackTemp ?? 0,
      airTempC: s?.airTemp ?? 0,
    },
    tires: {
      visualCompound: visualCode,
      actualCompound: actualCode,
      compoundLabel: compoundInfo.label,
      compoundCode: compoundInfo.code,
      isWet: compoundInfo.wet,
      ageLaps: st?.tyresAgeLaps ?? 0,
      wearPct,
      surfaceTempC,
      carcassTempC,
      damagePct,
      blisterPct,
      pressurePsi,
    },
    fuel: {
      inTankKg: roundNum(st?.fuelInTank ?? 0, 2),
      capacityKg: roundNum(st?.fuelCapacity ?? 110, 1),
      remainingLaps: remainingLapsRaw !== undefined && Number.isFinite(remainingLapsRaw)
        ? roundNum(remainingLapsRaw, 2)
        : null,
      remainingLapsSafe: remainingLaps,
      raceDeltaLaps,
      mix: st?.fuelMix ?? 1,
    },
    damage: {
      flWing: Math.round(d?.frontLeftWingDamage ?? 0),
      frWing: Math.round(d?.frontRightWingDamage ?? 0),
      rearWing: Math.round(d?.rearWingDamage ?? 0),
      floor: Math.round(d?.floorDamage ?? 0),
      diffuser: Math.round(d?.diffuserDamage ?? 0),
      sidepod: Math.round(d?.sidepodDamage ?? 0),
      gearbox: Math.round(d?.gearBoxDamage ?? 0),
      engine: Math.round(d?.engineDamage ?? 0),
      drsFault: Boolean(d?.drsFault),
      ersFault: Boolean(d?.ersFault),
      engineBlown: Boolean(d?.engineBlown),
      engineSeized: Boolean(d?.engineSeized),
      brakes: brakesPct,
      tyres: damagePct,
    },
  };
}

const ALLOWED_ORIGIN_RE =
  /^(null|https:\/\/f1-coach\.jeffdesurra\.com|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i;

const LIVE_EMIT_INTERVAL_MS = 66; // ~15 Hz for smooth HUD updates

function parseArgs(argv) {
  const opts = {
    out: process.cwd(),
    port: 20777,
    controlPort: 20778,
    noControl: false,
    standby: false,
    idleMs: 15000,
    pauseGraceMs: 600000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") opts.out = argv[++i];
    else if (a === "--port") opts.port = Number(argv[++i]) || 20777;
    else if (a === "--control-port") opts.controlPort = Number(argv[++i]) || 20778;
    else if (a === "--no-control") opts.noControl = true;
    else if (a === "--standby") opts.standby = true;
    else if (a === "--idle-ms") opts.idleMs = Number(argv[++i]) || 15000;
    else if (a === "--pause-grace-ms") opts.pauseGraceMs = Number(argv[++i]) || 600000;
  }
  return opts;
}

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolvePythonCommand() {
  const candidates =
    process.platform === "win32"
      ? [
          { cmd: "python", args: [] },
          { cmd: "py", args: ["-3"] },
          { cmd: "python3", args: [] },
        ]
      : [
          { cmd: "python3", args: [] },
          { cmd: "python", args: [] },
        ];
  for (const c of candidates) {
    try {
      const check = spawnSync(c.cmd, [...c.args, "--version"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 2000,
      });
      if (check.status === 0) return c;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function resolveOverlayLaunchSpec(repoRoot) {
  const overlayDir = path.join(repoRoot, "overlay");
  if (!fs.existsSync(overlayDir)) {
    return { error: `Overlay folder not found at ${overlayDir}` };
  }
  if (process.platform === "win32") {
    const winBin = path.join(overlayDir, "node_modules", "electron", "dist", "electron.exe");
    if (fs.existsSync(winBin)) {
      return { cmd: winBin, args: ["."], cwd: overlayDir };
    }
    const winCmd = path.join(overlayDir, "node_modules", ".bin", "electron.cmd");
    if (fs.existsSync(winCmd)) {
      return { cmd: winCmd, args: ["."], cwd: overlayDir, shell: true };
    }
    return { cmd: "npm.cmd", args: ["--prefix", overlayDir, "start"], cwd: repoRoot, shell: true };
  }
  const unixBin = path.join(overlayDir, "node_modules", ".bin", "electron");
  if (fs.existsSync(unixBin)) {
    return { cmd: unixBin, args: ["."], cwd: overlayDir };
  }
  return { cmd: "npm", args: ["--prefix", overlayDir, "start"], cwd: repoRoot };
}

function killChildTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (process.platform === "win32" && child.pid) {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
      return;
    }
    child.kill("SIGTERM");
  } catch {
    // ignore already-exited child
  }
}

export function createF1RecorderController(opts) {
  fs.mkdirSync(opts.out, { recursive: true });
  const repoRoot = opts.repoRoot || DEFAULT_REPO_ROOT;
  const spawnFn = opts.spawnProcess || spawn;
  const state = new F1SessionState();
  const accState = new AccSessionState();
  const wrcState = new WrcSessionState();
  const liveSubscribers = new Set();

  const managedProcesses = {
    accBridge: { child: null, running: false, pid: null, error: null, startedAt: null },
    overlay: { child: null, running: false, pid: null, error: null, startedAt: null },
  };

  let socket = null;
  let listening = false;
  let manualPaused = false;
  let stream = null;
  let tmpPath = "";
  let finalPath = "";
  let activeFile = "";
  let activeSessionUID = "";
  let activeGame = ""; // "" | "f1" | "acc" | "wrc"
  let lastLiveGame = ""; // "" | "f1" | "acc" | "wrc"
  let rows = 0;
  let lastF1RowCheckered = false;
  let lastF1RowResultStatus = 0;
  let lastPacketAt = 0;
  let lastLiveEmitAt = 0;
  let lastEmittedConnected = false;
  let savedCount = 0;
  let lastSavedFile = "";
  let lastError = "";

  const getLiveTelemetry = () => {
    const now = Date.now();
    const connected = lastPacketAt > 0 && now - lastPacketAt < 3000;
    const sim = activeGame || lastLiveGame;
    if (sim === "acc") return buildLiveAccTelemetrySnapshot(accState, { connected, now });
    if (sim === "wrc") return buildLiveWrcTelemetrySnapshot(wrcState, { connected, now });
    return buildLiveF1TelemetrySnapshot(state, { connected, now });
  };

  const emitLive = (event, payload) => {
    if (liveSubscribers.size === 0) return;
    for (const cb of liveSubscribers) {
      try {
        cb(event, payload);
      } catch {
        // ignore broken subscriber callbacks
      }
    }
  };

  const emitStatus = () => {
    emitLive("status", getStatus());
  };

  const maybeEmitTelemetry = (force = false) => {
    if (liveSubscribers.size === 0) return;
    const now = Date.now();
    if (!force && now - lastLiveEmitAt < LIVE_EMIT_INTERVAL_MS) return;
    const snap = getLiveTelemetry();
    if (!snap) return;
    lastLiveEmitAt = now;
    lastEmittedConnected = Boolean(snap.connected);
    emitLive("telemetry", snap);
  };

  const subscribeLive = (cb) => {
    liveSubscribers.add(cb);
    return () => {
      liveSubscribers.delete(cb);
    };
  };

  const closeSession = (reason, { resetState = true } = {}) => {
    const prevGame = activeGame;
    if (!stream) {
      if (resetState) {
        if (prevGame === "acc") accState.reset();
        else if (prevGame === "wrc") wrcState.reset();
        else if (prevGame === "f1") state.reset();
      }
      lastF1RowCheckered = false;
      lastF1RowResultStatus = 0;
      return;
    }
    const s = stream;
    const tPath = tmpPath;
    const fPath = finalPath;
    const fName = activeFile;
    let count = rows;
    if (
      prevGame === "f1" &&
      reason !== "session restarted (lap counter reset)" &&
      state.lastEmittedLap >= 0 &&
      state.telemetry &&
      state.lap
    ) {
      const pendingCheckered =
        (state.sawCheckeredFlag || state.finalResultStatus === 3) && !lastF1RowCheckered;
      const pendingResult =
        state.finalResultStatus >= 3 && state.finalResultStatus !== lastF1RowResultStatus;
      if (pendingCheckered || pendingResult) {
        s.write(
          state.formatSrtRow(state.lastEmittedLap, {
            forceCheckered: state.sawCheckeredFlag || state.finalResultStatus === 3,
          }) + "\n"
        );
        count++;
      }
    } else if (prevGame === "wrc" && reason === "WRC stage finished") {
      s.write("# stage_finished=1\n");
    }
    const minRows = prevGame === "wrc" ? 30 : 120;
    stream = null;
    tmpPath = "";
    finalPath = "";
    activeFile = "";
    activeSessionUID = "";
    activeGame = "";
    rows = 0;
    lastF1RowCheckered = false;
    lastF1RowResultStatus = 0;
    if (resetState) {
      if (prevGame === "acc") accState.reset();
      else if (prevGame === "wrc") wrcState.reset();
      else if (prevGame === "f1") state.reset();
    }
    s.end(() => {
      if (count >= minRows) {
        if (prevGame === "acc") {
          try {
            const filtered = filterShortAccLapsInCsvFile(tPath, fPath);
            if (filtered.keptRows >= minRows) {
              savedCount++;
              lastSavedFile = fName;
              const trimNote =
                filtered.droppedLaps > 0
                  ? `, omitted ${filtered.droppedLaps} short lap(s) <${ACC_MIN_LAP_COVERAGE_PCT}% (${filtered.droppedRows} rows)`
                  : "";
              console.log(`[saved] ${fPath} (${filtered.keptRows} rows${trimNote}, reason: ${reason})`);
              emitStatus();
            } else {
              fs.rmSync(tPath, { force: true });
              fs.rmSync(fPath, { force: true });
              console.log(
                `[discarded] short ACC session after omitting <${ACC_MIN_LAP_COVERAGE_PCT}% laps (${filtered.keptRows} kept / ${count} total rows, reason: ${reason})`
              );
            }
            return;
          } catch (err) {
            console.error(`[warn] ACC short-lap filter failed (${err?.message || err}); saving unfiltered CSV`);
          }
        }
        fs.renameSync(tPath, fPath);
        savedCount++;
        lastSavedFile = fName;
        console.log(`[saved] ${fPath} (${count} rows, reason: ${reason})`);
        emitStatus();
      } else {
        fs.rmSync(tPath, { force: true });
        console.log(`[discarded] short session (${count} rows, reason: ${reason})`);
      }
    });
  };

  const openSession = (header) => {
    const ts = Date.now();
    const year = header.packetFormat >= 2020 ? header.packetFormat : 2026;
    const baseName = `F1${year}-${ts}.csv`;
    tmpPath = path.join(opts.out, `.${baseName}.tmp`);
    finalPath = path.join(opts.out, baseName);
    activeFile = baseName;
    activeSessionUID = header.sessionUID;
    activeGame = "f1";
    stream = fs.createWriteStream(tmpPath, { encoding: "utf8" });
    stream.write(F1_SRT_COLUMNS.join("\t") + "\n");
    const track = state.session?.trackName ?? "detecting...";
    console.log(`[recording] started ${baseName} (format=${header.packetFormat}, track=${track})`);
    emitStatus();
  };

  const openAccSession = (info) => {
    const ts = Date.now();
    const baseName = `ACC-${ts}.csv`;
    tmpPath = path.join(opts.out, `.${baseName}.tmp`);
    finalPath = path.join(opts.out, baseName);
    activeFile = baseName;
    activeSessionUID = info.sessionKey;
    activeGame = "acc";
    stream = fs.createWriteStream(tmpPath, { encoding: "utf8" });
    stream.write(ACC_SRT_COLUMNS.join("\t") + "\n");
    console.log(
      `[recording] started ${baseName} (game=ACC, track=${info.track || "detecting..."}, car=${info.car || "?"})`
    );
    emitStatus();
  };

  const openWrcSession = (info) => {
    const ts = Date.now();
    const stageLen = Math.round(info.stageLength || 0);
    const safeStage = (info.stageLabel || `stage_${stageLen}m`).replace(/[^a-zA-Z0-9_-]+/g, "_");
    const baseName = `WRC-${safeStage}-${ts}.csv`;
    tmpPath = path.join(opts.out, `.${baseName}.tmp`);
    finalPath = path.join(opts.out, baseName);
    activeFile = baseName;
    activeSessionUID = `wrc-${stageLen}`;
    activeGame = "wrc";
    stream = fs.createWriteStream(tmpPath, { encoding: "utf8" });
    stream.write("# sim=ea_wrc\n");
    if (info.stageLabel) stream.write(`# stage=${info.stageLabel}\n`);
    if (stageLen > 0) stream.write(`# stage_length=${stageLen}\n`);
    stream.write(`# recorded_at=${new Date(ts).toISOString()}\n`);
    stream.write(WRC_CSV_COLUMNS.join(",") + "\n");
    console.log(
      `[recording] started ${baseName} (game=EA WRC, stage=${info.stageLabel || "detecting..."}, len=${stageLen}m)`
    );
    emitStatus();
  };

  const handleMessage = (msg) => {
    const accPkt = isAccUdpPacket(msg) ? decodeAccUdpPacket(msg) : null;
    if (accPkt) {
      const accStatus = accPkt.status === undefined ? 2 : Number(accPkt.status);
      const isAccLiveDrive = accStatus === 2 && !(Number(accPkt.setupMenu) > 0);
      const otherSimActive =
        (activeGame && activeGame !== "acc") ||
        (!accState.sessionKey && lastLiveGame && lastLiveGame !== "acc");

      // Never let ACC_OFF or background pause/garage keepalives interrupt an active F1 or WRC session
      if (accStatus === 0) {
        if (otherSimActive) return;
        const result = accState.ingestPacket(accPkt);
        if (result.sessionEnded && stream && activeGame === "acc") {
          closeSession(result.reason || "ACC session ended", { resetState: true });
        }
        lastEmittedConnected = false;
        emitLive("snapshot", { status: getStatus(), telemetry: getLiveTelemetry() });
        return;
      }
      if (!isAccLiveDrive && otherSimActive) {
        return;
      }

      const simSwitched = lastLiveGame !== "acc";
      lastPacketAt = Date.now();
      lastLiveGame = "acc";
      if (stream && activeGame && activeGame !== "acc") {
        closeSession("switched to ACC stream");
      }
      const result = accState.ingestPacket(accPkt);
      if (result.sessionEnded && stream) {
        closeSession(result.reason || "ACC session ended", { resetState: true });
      } else if (result.sessionChanged && stream) {
        closeSession(result.reason || "ACC session changed", { resetState: false });
      }
      if (result.row && !manualPaused) {
        if (!stream) openAccSession(result);
        stream.write(result.row + "\n");
        rows++;
      }
      if (simSwitched) emitStatus();
      maybeEmitTelemetry(simSwitched);
      return;
    }

    if (isF1UdpPacket(msg)) {
      const simSwitched = lastLiveGame !== "f1";
      lastPacketAt = Date.now();
      lastLiveGame = "f1";

      let result;
      try {
        const header = decodePacketHeader(msg);
        if (stream && activeGame && activeGame !== "f1") {
          closeSession("switched to F1 stream");
        }
        if (header.packetId === F1_PACKET_ID.EVENT) {
          const evt = decodeEventPacket(msg);
          if (evt?.code === "SEND") {
            closeSession("session ended (SEND)");
            emitStatus();
            return;
          }
          // Only treat SSTA as a new session when it belongs to a different
          // sessionUID. Same-UID SSTAs (garage / practice-programme transitions)
          // keep appending to the current file; true restarts are caught below
          // via the lap counter reset or the sessionUID change check.
          if (evt?.code === "SSTA" && stream && header.sessionUID !== activeSessionUID) {
            closeSession("new session (SSTA)");
          }
        }
        if (stream && activeSessionUID && header.sessionUID !== activeSessionUID) {
          closeSession("sessionUID changed", { resetState: false });
        }
        const prevSessionType = state.session?.sessionType ?? 0;
        result = state.ingestPacket(msg);
        const nextSessionType = state.session?.sessionType ?? 0;
        if (
          stream &&
          activeGame === "f1" &&
          prevSessionType > 0 &&
          nextSessionType > 0 &&
          nextSessionType !== prevSessionType
        ) {
          closeSession(`sessionType changed (${prevSessionType} -> ${nextSessionType})`, { resetState: false });
          state.prevLapNum = -1;
          state.prevLapMs = -1;
          state.pendingSfCatchup = false;
          state.lapShift = 0;
          state.lastEmittedLap = -1;
          state.lastSessionTime = -1;
        }
      } catch {
        return;
      }

      if (result.row && !manualPaused) {
        if (result.lapReset && stream && activeGame === "f1") {
          closeSession("session restarted (lap counter reset)", { resetState: false });
        }
        if (!stream) openSession(result.header);
        stream.write(result.row + "\n");
        rows++;
        lastF1RowCheckered = state.sawCheckeredFlag || state.lap?.resultStatus === 3;
        lastF1RowResultStatus =
          state.finalResultStatus >= 3
            ? state.finalResultStatus
            : (state.lap?.resultStatus ?? 0);
      }

      if (simSwitched) emitStatus();
      maybeEmitTelemetry(simSwitched);
      return;
    }

    if (isWrcUdpPacket(msg)) {
      let pkt;
      try {
        pkt = decodeWrcPacket(msg);
      } catch {
        return;
      }
      const simSwitched = lastLiveGame !== "wrc";
      lastPacketAt = Date.now();
      lastLiveGame = "wrc";
      if (stream && activeGame && activeGame !== "wrc") {
        closeSession("switched to WRC stream");
      }
      const result = wrcState.ingestPacket(pkt);
      if (result.stageRestarted && stream) {
        closeSession("WRC stage restarted", { resetState: false });
      }
      if (result.row && !manualPaused) {
        if (!stream && result.shouldStart) {
          openWrcSession(result);
        }
        if (stream) {
          stream.write(result.row + "\n");
          rows++;
          if (result.stageFinished) {
            closeSession("WRC stage finished", { resetState: false });
          }
        }
      }
      if (simSwitched) emitStatus();
      maybeEmitTelemetry(simSwitched);
      return;
    }
  };

  const pauseRecording = () => {
    manualPaused = true;
    state.pendingManualResume = true;
    accState.wasPausedOrMenu = true;
    const status = getStatus();
    emitLive("status", status);
    return status;
  };

  const resumeRecording = () => {
    manualPaused = false;
    state.pendingManualResume = true;
    accState.wasPausedOrMenu = true;
    const status = getStatus();
    emitLive("status", status);
    return status;
  };

  const startListening = () =>
    new Promise((resolve) => {
      if (listening && socket) {
        resolve(getStatus());
        return;
      }
      lastError = "";
      const sock = dgram.createSocket("udp4");
      sock.on("error", (err) => {
        lastError = err.message;
        console.error(`[udp error] ${err.message}`);
        if (socket === sock) {
          try {
            sock.close();
          } catch {
            // ignore
          }
          socket = null;
          listening = false;
        }
        const status = getStatus();
        emitLive("status", status);
        resolve(status);
      });
      sock.on("message", handleMessage);
      sock.bind(opts.port, "0.0.0.0", () => {
        socket = sock;
        listening = true;
        console.log(`[listening] udp://0.0.0.0:${opts.port} -> ${opts.out}`);
        const status = getStatus();
        emitLive("status", status);
        resolve(status);
      });
    });

  const stopListening = (reason = "stopped via control API") =>
    new Promise((resolve) => {
      manualPaused = false;
      closeSession(reason);
      if (!socket) {
        listening = false;
        const status = getStatus();
        emitLive("status", status);
        resolve(status);
        return;
      }
      const sock = socket;
      socket = null;
      listening = false;
      sock.close(() => {
        console.log(`[standby] UDP listener stopped (${reason})`);
        const status = getStatus();
        emitLive("status", status);
        resolve(status);
      });
    });

  const getStatus = () => {
    const isAcc = activeGame === "acc";
    const isWrc = activeGame === "wrc";
    const isF1 = activeGame === "f1";
    const effectiveGame = activeGame || lastLiveGame;
    const gameLabel = isAcc
      ? "Assetto Corsa Competizione"
      : isWrc
        ? "EA Sports WRC"
        : isF1
          ? "EA Sports F1 (24 / 25 / 26)"
          : "F1 24/25/26 + ACC + WRC";
    const trackLabel =
      effectiveGame === "acc"
        ? accState.track
        : effectiveGame === "wrc"
          ? wrcState.stageLabel
          : effectiveGame === "f1"
            ? state.session?.trackName ?? null
            : accState.track || wrcState.stageLabel || state.session?.trackName || null;

    const getProcessSummary = (key) => {
      const entry = managedProcesses[key];
      return {
        running: Boolean(entry.running),
        pid: entry.pid || null,
        error: entry.error || null,
        startedAt: entry.startedAt || null,
      };
    };

    return {
      ok: true,
      listening,
      recording: Boolean(stream),
      manualPaused: Boolean(manualPaused),
      paused:
        Boolean(manualPaused) ||
        (Boolean(stream) &&
          ((isF1 && ((lastPacketAt > 0 && Date.now() - lastPacketAt > opts.idleMs) || state.wasPausedOrGarage)) ||
            (isAcc && accState.wasPausedOrMenu) ||
            (isWrc && wrcState.gamePaused))),
      udpPort: opts.port,
      controlPort: opts.noControl ? null : opts.controlPort,
      outDir: opts.out,
      game: gameLabel,
      packetFormat: isAcc || isWrc ? null : state.packetFormat || null,
      track: trackLabel,
      rows,
      file: activeFile || null,
      lastPacketAt: lastPacketAt || null,
      savedCount,
      lastSavedFile: lastSavedFile || null,
      error: lastError || null,
      processes: {
        accBridge: getProcessSummary("accBridge"),
        overlay: getProcessSummary("overlay"),
      },
    };
  };

  const launchManagedProcess = (key, label, spec) => {
    const entry = managedProcesses[key];
    if (entry.running && entry.child) {
      return getStatus();
    }
    if (spec?.error) {
      entry.running = false;
      entry.pid = null;
      entry.error = spec.error;
      entry.startedAt = null;
      emitStatus();
      return getStatus();
    }

    entry.error = null;
    try {
      const child = spawnFn(spec.cmd, spec.args, {
        cwd: spec.cwd || repoRoot,
        shell: Boolean(spec.shell),
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: Boolean(spec.windowsHide),
      });

      entry.child = child;
      entry.running = true;
      entry.pid = child.pid ?? null;
      entry.startedAt = Date.now();
      let stderrTail = "";

      if (child.stderr && typeof child.stderr.on === "function") {
        child.stderr.on("data", (chunk) => {
          stderrTail = (stderrTail + String(chunk)).slice(-400);
        });
      }

      child.on?.("error", (err) => {
        if (entry.child === child) {
          entry.child = null;
          entry.running = false;
          entry.pid = null;
          entry.startedAt = null;
          entry.error = `Failed to start ${label}: ${err?.message || String(err)}`;
          emitStatus();
        }
      });

      child.on?.("exit", (code, signal) => {
        if (entry.child === child) {
          entry.child = null;
          entry.running = false;
          entry.pid = null;
          entry.startedAt = null;
          if (code !== 0 && code !== null && !signal) {
            const detail = stderrTail.trim().split(/\r?\n/).pop();
            entry.error = detail
              ? `${label} exited (${code}): ${detail}`
              : `${label} exited with code ${code}`;
          }
          emitStatus();
        }
      });

      console.log(`[helper] Started ${label} (pid=${entry.pid ?? "?"})`);
      emitStatus();
    } catch (err) {
      entry.child = null;
      entry.running = false;
      entry.pid = null;
      entry.startedAt = null;
      entry.error = `Failed to start ${label}: ${err?.message || String(err)}`;
      emitStatus();
    }
    return getStatus();
  };

  const stopManagedProcess = (key, label) => {
    const entry = managedProcesses[key];
    const child = entry.child;
    entry.child = null;
    entry.running = false;
    entry.pid = null;
    entry.startedAt = null;
    entry.error = null;
    if (child) {
      killChildTree(child);
      console.log(`[helper] Stopped ${label}`);
    }
    emitStatus();
    return getStatus();
  };

  const startAccBridge = () => {
    const scriptPath = path.join(repoRoot, "tools", "acc-shm-bridge.py");
    if (!fs.existsSync(scriptPath)) {
      return launchManagedProcess("accBridge", "ACC Bridge", {
        error: `ACC bridge script not found at ${scriptPath}`,
      });
    }
    const py = opts.pythonCommand || resolvePythonCommand();
    if (!py) {
      return launchManagedProcess("accBridge", "ACC Bridge", {
        error: "Python 3 not found on PATH. Install Python 3 to run the ACC shared-memory bridge.",
      });
    }
    return launchManagedProcess("accBridge", "ACC Bridge", {
      cmd: py.cmd,
      args: [...py.args, scriptPath, "--host", "127.0.0.1", "--port", String(opts.port), "--hz", "60"],
      cwd: repoRoot,
      windowsHide: true,
    });
  };

  const stopAccBridge = () => stopManagedProcess("accBridge", "ACC Bridge");

  const startOverlay = () => {
    const spec = opts.overlayLaunchSpec || resolveOverlayLaunchSpec(repoRoot);
    return launchManagedProcess("overlay", "Overlay", spec);
  };

  const stopOverlay = () => stopManagedProcess("overlay", "Overlay");

  const idleTimer = setInterval(() => {
    const now = Date.now();
    if (lastEmittedConnected && lastPacketAt > 0 && now - lastPacketAt >= 3000) {
      lastEmittedConnected = false;
      emitStatus();
      maybeEmitTelemetry(true);
    }
    if (!stream || lastPacketAt <= 0 || manualPaused) return;
    const silentMs = now - lastPacketAt;
    // ACC streams send explicit pause keepalives, so a silent ACC stream really
    // has stopped. F1 goes quiet in the pause menu / pit garage screens, so keep
    // the same file open and resume it when the same sessionUID comes back.
    const limitMs =
      activeGame === "f1" ? Math.max(opts.idleMs, opts.pauseGraceMs ?? 600000) : opts.idleMs;
    if (silentMs > limitMs) {
      closeSession(activeGame === "f1" ? "telemetry idle beyond pause grace" : "telemetry idle timeout");
    }
  }, 2000);

  const shutdown = async () => {
    clearInterval(idleTimer);
    stopAccBridge();
    stopOverlay();
    await stopListening("interrupt");
  };

  return {
    startListening,
    stopListening,
    pauseRecording,
    resumeRecording,
    startAccBridge,
    stopAccBridge,
    startOverlay,
    stopOverlay,
    getStatus,
    getLiveTelemetry,
    subscribeLive,
    shutdown,
    handleMessage,
  };
}

function formatSseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createControlHttpServer(controller) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin || "";
    if (origin && ALLOWED_ORIGIN_RE.test(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    } else if (!origin) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.headers["access-control-request-private-network"] === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlPath = (req.url || "/").split("?")[0];

    if (req.method === "GET" && urlPath === "/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.flushHeaders?.();
      res.write(
        formatSseEvent("snapshot", {
          status: controller.getStatus(),
          telemetry: controller.getLiveTelemetry(),
        })
      );

      const unsubscribe = controller.subscribeLive((event, payload) => {
        try {
          res.write(formatSseEvent(event, payload));
        } catch {
          // ignore write after close
        }
      });

      const heartbeat = setInterval(() => {
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          // ignore
        }
      }, 1000);

      req.on("close", () => {
        clearInterval(heartbeat);
        unsubscribe();
      });
      return;
    }

    res.setHeader("Content-Type", "application/json");

    if (req.method === "GET" && urlPath === "/status") {
      res.writeHead(200);
      res.end(JSON.stringify(controller.getStatus()));
      return;
    }

    if (req.method === "GET" && urlPath === "/live") {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          status: controller.getStatus(),
          telemetry: controller.getLiveTelemetry(),
        })
      );
      return;
    }

    if (req.method === "POST" && urlPath === "/start") {
      const status = await controller.startListening();
      res.writeHead(status.error ? 500 : 200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/stop") {
      const status = await controller.stopListening("stopped from Pit Wall Coach");
      res.writeHead(200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/pause") {
      const status = controller.pauseRecording();
      res.writeHead(200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/resume") {
      const status = controller.resumeRecording();
      res.writeHead(200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/acc-bridge/start") {
      const status = controller.startAccBridge();
      res.writeHead(status.processes?.accBridge?.error ? 500 : 200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/acc-bridge/stop") {
      const status = controller.stopAccBridge();
      res.writeHead(200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/overlay/start") {
      const status = controller.startOverlay();
      res.writeHead(status.processes?.overlay?.error ? 500 : 200);
      res.end(JSON.stringify(status));
      return;
    }

    if (req.method === "POST" && urlPath === "/overlay/stop") {
      const status = controller.stopOverlay();
      res.writeHead(200);
      res.end(JSON.stringify(status));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  });
}

function startRecorder(opts) {
  const controller = createF1RecorderController(opts);
  let controlServer = null;

  if (!opts.noControl) {
    controlServer = createControlHttpServer(controller);
    controlServer.listen(opts.controlPort, "127.0.0.1", () => {
      console.log(
        `Pit Wall Coach control API ready on http://127.0.0.1:${opts.controlPort} (/status, /live, /stream, /start, /stop, /pause, /resume, /acc-bridge/*, /overlay/*)`
      );
    });
  }

  console.log(
    `Supports F1 24 / F1 25 / F1 26 (& 2026 Season Pack) + ACC (via tools/acc-shm-bridge.py) + EA Sports WRC`
  );
  console.log(`Writing Pit Wall Coach session CSVs to: ${opts.out}`);
  if (opts.standby) {
    console.log("Started in standby mode. Click Start UDP in Pit Wall Coach or the overlay to enable listening.");
  } else {
    void controller.startListening();
  }
  console.log("Press Ctrl+C to stop.");

  process.on("SIGINT", () => {
    void controller.shutdown().finally(() => {
      if (controlServer) controlServer.close();
      setTimeout(() => process.exit(0), 250);
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startRecorder(parseArgs(process.argv.slice(2)));
}
