/**
 * ACC Shared Memory -> UDP JSON protocol decoder & SRT-TSV row emitter
 * for Pit Wall Coach.
 *
 * Consumes compact JSON UDP datagrams emitted by `tools/acc-shm-bridge.py`
 * (`proto: "pwc-acc-shm"`, `v: 1`) and outputs exact tab-separated ACC SRT
 * files (`ACC-<epoch>.csv`) that `MultiSrtAdapter` (src/telemetry/multiSrtParser.ts)
 * ingests with zero changes.
 */

export const ACC_UDP_PROTO = "pwc-acc-shm";
export const ACC_UDP_VERSION = 1;

/**
 * Exact SRT TSV column set consumed by MultiSrtAdapter (src/telemetry/multiSrtParser.ts).
 * Wheel arrays are in ACC native order: [FL, FR, RL, RR].
 */
export const ACC_SRT_COLUMNS = [
  "validBin",
  "carId",
  "trackId",
  "trackLength",
  "gameMode",
  "track_temp",
  "air_temp",
  "rain_status",
  "track_grip_status",
  "networkGame",
  "penaltiesEnabled",
  "lapNum",
  "lap_distance",
  "lap_time",
  "lap_time_invalid",
  "lapFlag",
  "race_position",
  "flags_status",
  "penalties",
  "penalty_type",
  "pit_status",
  "pit_limiter",
  "mandatory_pit",
  "missing_pits",
  "pit_win_start",
  "pit_win_end",
  "ai",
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
  "abs",
  "traction_ctrl",
  "tc_lvl",
  "tccut_lvl",
  "abs_lvl",
  "engine_map",
  "front_brake_bias",
  "front_brake_type",
  "rear_brake_type",
  "tyre_set",
  "fuel",
  "kerb_vibr",
  "auto_shifter",
  "aid_stability",
  "aid_clutch",
  "aid_blip",
  "tyre_press_0",
  "tyre_press_1",
  "tyre_press_2",
  "tyre_press_3",
  "tyre_tempCore_0",
  "tyre_tempCore_1",
  "tyre_tempCore_2",
  "tyre_tempCore_3",
  "tyre_wear_0",
  "tyre_wear_1",
  "tyre_wear_2",
  "tyre_wear_3",
  "brake_temp_0",
  "brake_temp_1",
  "brake_temp_2",
  "brake_temp_3",
  "susp_pos_0",
  "susp_pos_1",
  "susp_pos_2",
  "susp_pos_3",
  "slipRatio_0",
  "slipRatio_1",
  "slipRatio_2",
  "slipRatio_3",
  "slipAngle_0",
  "slipAngle_1",
  "slipAngle_2",
  "slipAngle_3",
  "front_damage",
  "rear_damage",
  "left_damage",
  "right_damage",
  "center_damage",
];

function fmt(n, digits = 3) {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

function arr4(val) {
  if (!Array.isArray(val) || val.length < 4) return [0, 0, 0, 0];
  return [Number(val[0]) || 0, Number(val[1]) || 0, Number(val[2]) || 0, Number(val[3]) || 0];
}

function arr3(val) {
  if (!Array.isArray(val) || val.length < 3) return [0, 0, 0];
  return [Number(val[0]) || 0, Number(val[1]) || 0, Number(val[2]) || 0];
}

function arr5(val) {
  if (!Array.isArray(val) || val.length < 5) return [0, 0, 0, 0, 0];
  return [
    Number(val[0]) || 0,
    Number(val[1]) || 0,
    Number(val[2]) || 0,
    Number(val[3]) || 0,
    Number(val[4]) || 0,
  ];
}

/**
 * Fast check whether a UDP datagram looks like a JSON ACC bridge packet.
 * Binary EA Sports F1 packets start with uint16 packetFormat (2024..2027), never 0x7b ('{').
 */
export function isAccUdpPacket(buf) {
  return buf && buf.length >= 2 && buf[0] === 0x7b;
}

/**
 * Parse and validate an ACC Shared Memory UDP JSON datagram.
 * Returns null if invalid or not a `pwc-acc-shm` packet.
 */
export function decodeAccUdpPacket(buf) {
  if (!isAccUdpPacket(buf)) return null;
  let obj;
  try {
    obj = JSON.parse(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString("utf8"));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  if (obj.proto !== ACC_UDP_PROTO || obj.v !== ACC_UDP_VERSION) return null;
  return obj;
}

/**
 * Stateful ACC session tracker that converts bridge packets into SRT TSV rows
 * and flags session boundaries (track, car, session type, or session index change).
 */
export class AccSessionState {
  constructor() {
    this.sessionKey = "";
    this.track = null;
    this.car = null;
    this.lastPktId = -1;
    this.lastTrackLen = 0;
  }

  ingestPacket(p) {
    if (!p || typeof p !== "object") {
      return { row: null, sessionChanged: false, reason: "" };
    }
    // Only record when ACC status is LIVE (2); allow undefined for minimal test packets.
    if (p.status !== undefined && Number(p.status) !== 2) {
      return { row: null, sessionChanged: false, reason: "" };
    }

    const track = String(p.track ?? "").trim();
    const car = String(p.car ?? "").trim();
    const session = Number.isFinite(Number(p.session)) ? Math.round(Number(p.session)) : -1;
    const sessionIdx = Number.isFinite(Number(p.sessionIdx)) ? Math.round(Number(p.sessionIdx)) : 0;
    const nextKey = `${track}|${car}|${session}|${sessionIdx}`;

    let sessionChanged = false;
    let reason = "";
    if (this.sessionKey && nextKey !== this.sessionKey) {
      sessionChanged = true;
      reason = "ACC session/track/car changed";
      this.lastPktId = -1;
    }

    const pktId = Number.isFinite(Number(p.pkt)) ? Math.round(Number(p.pkt)) : -1;
    if (pktId >= 0 && pktId === this.lastPktId) {
      return { row: null, sessionChanged: false, reason: "" };
    }

    this.sessionKey = nextKey;
    if (track) this.track = track;
    if (car) this.car = car;
    this.lastPktId = pktId;

    const trackLen = Number(p.trackLen) > 100 ? Number(p.trackLen) : this.lastTrackLen;
    if (trackLen > 100) this.lastTrackLen = trackLen;

    const lapDistN = Number(p.lapDistN) || 0;
    const lapDist = trackLen > 100 ? Math.max(0, Math.min(trackLen * 1.05, lapDistN * trackLen)) : 0;
    const lapTimeS = (Number(p.lapMs) || 0) / 1000;
    const validLap = p.valid === undefined ? 1 : Number(p.valid);
    const lapTimeInvalid = validLap ? 0 : 1;

    const vel = arr3(p.vel);
    const g = arr3(p.g);
    const wpos = arr3(p.wpos);
    const tP = arr4(p.tP);
    const tT = arr4(p.tT);
    const tW = arr4(p.tW);
    const bT = arr4(p.bT);
    const susp = arr4(p.susp);
    const slip = arr4(p.slip);
    const slipA = arr4(p.slipA);
    const dmg = arr5(p.dmg);

    const row = [
      1, // validBin
      car,
      track,
      fmt(trackLen, 1),
      session >= 0 ? session : "",
      fmt(Number(p.tTemp) || 0, 1),
      fmt(Number(p.aTemp) || 0, 1),
      Math.round(Number(p.rain) || 0),
      Math.round(Number(p.grip) ?? -1),
      Math.round(Number(p.online) || 0),
      Math.round(Number(p.penEn) ?? -1),
      Math.round(Number(p.lap) || 0),
      fmt(lapDist, 2),
      fmt(lapTimeS, 4),
      lapTimeInvalid,
      0, // lapFlag (explicit gameMode handles classification)
      Math.round(Number(p.pos) || 0),
      Math.round(Number(p.flag) || 0),
      fmt(Number(p.pen) || 0, 2),
      Math.round(Number(p.penType) || 0),
      Math.round(Number(p.pit) || 0),
      Math.round(Number(p.pitLim) || 0),
      p.mandPit === undefined ? -1 : Math.round(Number(p.mandPit)),
      p.missPit === undefined ? -1 : Math.round(Number(p.missPit)),
      p.pitWinS === undefined ? "" : Math.round(Number(p.pitWinS)),
      p.pitWinE === undefined ? "" : Math.round(Number(p.pitWinE)),
      Math.round(Number(p.ai) || 0),
      fmt(vel[0], 3),
      fmt(vel[1], 3),
      fmt(vel[2], 3),
      // ACC SRT raw convention: gforce_X = accG[2], gforce_Y = accG[0], gforce_Z = accG[1]
      // multiSrtParser sets invertGx = isAcc so raw braking-positive G flips to negative.
      fmt(g[2], 3),
      fmt(g[0], 3),
      fmt(g[1], 3),
      // Map horizontal X/Z -> world_position_X/Y, elevation Y -> Z for TrackMap
      fmt(wpos[0], 3),
      fmt(wpos[2], 3),
      fmt(wpos[1], 3),
      fmt(Number(p.thr) || 0, 4),
      fmt(Number(p.brk) || 0, 4),
      // ACC native clutch polarity (1.0 released, 0.0 pressed); multiSrtParser inverts for isAcc.
      fmt(p.clt === undefined ? 1 : Number(p.clt), 4),
      fmt(Number(p.str) || 0, 4),
      Math.round(Number(p.gear) || 0),
      Math.round(Number(p.rpm) || 0),
      fmt(Number(p.abs) || 0, 3),
      fmt(Number(p.tc) || 0, 3),
      p.tcLvl === undefined ? -1 : Math.round(Number(p.tcLvl)),
      p.tcCut === undefined ? -1 : Math.round(Number(p.tcCut)),
      p.absLvl === undefined ? -1 : Math.round(Number(p.absLvl)),
      p.engMap === undefined ? -1 : Math.round(Number(p.engMap)),
      p.bb === undefined ? -1 : fmt(Number(p.bb), 4),
      p.fPad === undefined ? -1 : Math.round(Number(p.fPad)),
      p.rPad === undefined ? -1 : Math.round(Number(p.rPad)),
      p.tSet === undefined ? -1 : Math.round(Number(p.tSet)),
      fmt(Number(p.fuel) || 0, 3),
      fmt(Number(p.kerb) || 0, 3),
      Math.round(Number(p.autoSh) || 0),
      p.aidStab === undefined ? -1 : fmt(Number(p.aidStab), 3),
      p.aidClt === undefined ? -1 : Math.round(Number(p.aidClt)),
      p.aidBlip === undefined ? -1 : Math.round(Number(p.aidBlip)),
      fmt(tP[0], 2),
      fmt(tP[1], 2),
      fmt(tP[2], 2),
      fmt(tP[3], 2),
      fmt(tT[0], 1),
      fmt(tT[1], 1),
      fmt(tT[2], 1),
      fmt(tT[3], 1),
      fmt(tW[0], 2),
      fmt(tW[1], 2),
      fmt(tW[2], 2),
      fmt(tW[3], 2),
      fmt(bT[0], 1),
      fmt(bT[1], 1),
      fmt(bT[2], 1),
      fmt(bT[3], 1),
      fmt(susp[0], 4),
      fmt(susp[1], 4),
      fmt(susp[2], 4),
      fmt(susp[3], 4),
      fmt(slip[0], 4),
      fmt(slip[1], 4),
      fmt(slip[2], 4),
      fmt(slip[3], 4),
      fmt(slipA[0], 4),
      fmt(slipA[1], 4),
      fmt(slipA[2], 4),
      fmt(slipA[3], 4),
      fmt(dmg[0], 1),
      fmt(dmg[1], 1),
      fmt(dmg[2], 1),
      fmt(dmg[3], 1),
      fmt(dmg[4], 1),
    ].join("\t");

    return {
      row,
      sessionChanged,
      reason,
      track: this.track,
      car: this.car,
      sessionKey: this.sessionKey,
    };
  }
}
