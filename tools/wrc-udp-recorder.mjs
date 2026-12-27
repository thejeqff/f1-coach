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
