/**
 * ACC Shared Memory -> UDP JSON protocol decoder & SRT-TSV row emitter
 * for Pit Wall Coach.
 *
 * Consumes compact JSON UDP datagrams emitted by `tools/acc-shm-bridge.py`
 * (`proto: "pwc-acc-shm"`, `v: 1`) and outputs exact tab-separated ACC SRT
 * files (`ACC-<epoch>.csv`) that `MultiSrtAdapter` (src/telemetry/multiSrtParser.ts)
 * ingests with zero changes.
 */

import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

export const ACC_UDP_PROTO = "pwc-acc-shm";
export const ACC_UDP_VERSION = 1;

/**
 * Minimum circuit distance coverage (%) for an ACC lap to be retained in saved CSVs.
 * Empirical analysis of completed ACC sessions shows post-race cooldown laps land
 * between 3.5% and 10.9%, while genuine early-lap incidents/retirements start at 17%+.
 */
export const ACC_MIN_LAP_COVERAGE_PCT = 12;

/**
 * Canonical track spline lengths (meters) for all 25 official ACC circuits.
 * ACC Shared Memory leaves SPageFileStatic.trackSPlineLength unused (always 0.0).
 */
export const ACC_TRACK_LENGTH_M = {
  misano: 4226,
  monza: 5793,
  spa: 7004,
  imola: 4909,
  silverstone: 5891,
  brands_hatch: 3916,
  mount_panorama: 6213,
  nurburgring: 5148,
  nurburgring_24h: 25378,
  zolder: 4011,
  laguna_seca: 3602,
  watkins_glen: 5472,
  kyalami: 4522,
  donington: 4020,
  paul_ricard: 5770,
  valencia: 4005,
  barcelona: 4655,
  hungaroring: 4381,
  suzuka: 5807,
  zandvoort: 4259,
  snetterton: 4779,
  oulton_park: 4307,
  cota: 5513,
  indianapolis: 3925,
  red_bull_ring: 4318,
};

const ACC_TRACK_LENGTH_KEYS_LONGEST = Object.keys(ACC_TRACK_LENGTH_M).sort(
  (a, b) => b.length - a.length
);

export function lookupAccTrackLength(trackId) {
  const norm = String(trackId ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_");
  if (!norm) return 0;
  if (ACC_TRACK_LENGTH_M[norm]) return ACC_TRACK_LENGTH_M[norm];
  const stripped = norm.replace(/_20\d{2}$/, "");
  if (ACC_TRACK_LENGTH_M[stripped]) return ACC_TRACK_LENGTH_M[stripped];
  for (const key of ACC_TRACK_LENGTH_KEYS_LONGEST) {
    if (norm.includes(key)) return ACC_TRACK_LENGTH_M[key];
  }
  return 0;
}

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
  "last_lap_time",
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
  "tyre_compound_0",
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
  "turbo",
  "water_temp",
];

function fmt(n, digits = 3) {
  return Number.isFinite(n) ? n.toFixed(digits) : "0";
}

function intOrDefault(val, fallback = -1) {
  if (val === undefined || val === null || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? Math.round(n) : fallback;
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
 * Requires opening '{' (0x7b) and closing '}' (0x7d, ignoring trailing whitespace)
 * so binary EA Sports WRC packets whose `packet_uid` low byte is 0x7b (123, 379, ...)
 * are never misidentified as ACC JSON.
 */
export function isAccUdpPacket(buf) {
  if (!buf || buf.byteLength < 2) return false;
  const view =
    buf instanceof DataView
      ? buf
      : new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (view.getUint8(0) !== 0x7b) return false;
  let end = view.byteLength - 1;
  while (end > 0) {
    const b = view.getUint8(end);
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      end--;
      continue;
    }
    return b === 0x7d;
  }
  return false;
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
 * and flags session boundaries (track, car, session type, session index, restart, or ACC_OFF).
 */
export class AccSessionState {
  constructor() {
    this.reset();
  }

  reset() {
    this.sessionKey = "";
    this.track = null;
    this.car = null;
    this.lastPktId = -1;
    this.lastTrackLen = 0;
    this.prevRawLap = -1;
    this.prevLapMs = -1;
    this.prevLapDistN = -1;
    this.prevDistTraveled = -1;
    this.lapStartDistTraveled = 0;
    this.estLapDistM = 0;
    this.prevTs = 0;
    this.calStartDist = -1;
    this.calStartNorm = -1;
    this.calLastDist = -1;
    this.calLastNorm = -1;
    this.lapShift = 0;
    this.pendingSfCatchup = false;
    this.wasPausedOrMenu = false;
    this.lastEmittedLap = -1;
    this.awaitingSfDistWrap = false;
    this.lastPacket = null;
    this.gamePaused = false;
    this.inGarage = false;
  }

  ingestPacket(p) {
    if (!p || typeof p !== "object") {
      return { row: null, sessionChanged: false, sessionEnded: false, reason: "" };
    }

    const status = p.status === undefined ? undefined : Number(p.status);
    // ACC_OFF (0): close active session immediately
    if (status === 0) {
      if (this.sessionKey) {
        this.reset();
        return {
          row: null,
          sessionChanged: false,
          sessionEnded: true,
          reason: "ACC session ended (ACC_OFF)",
        };
      }
      return { row: null, sessionChanged: false, sessionEnded: false, reason: "" };
    }

    // Only record when ACC status is LIVE (2) and setup/garage menu is closed.
    if ((status !== undefined && status !== 2) || Number(p.setupMenu) > 0) {
      if (this.sessionKey && p.track !== undefined && p.car !== undefined && p.session !== undefined) {
        const track = String(p.track ?? "").trim();
        const car = String(p.car ?? "").trim();
        const session = intOrDefault(p.session, -1);
        const sessionIdx = intOrDefault(p.sessionIdx, 0);
        const nextKey = `${track}|${car}|${session}|${sessionIdx}`;
        if (track && car && nextKey !== this.sessionKey) {
          this.reset();
          return {
            row: null,
            sessionChanged: true,
            sessionEnded: false,
            reason: "ACC session/track/car changed",
          };
        }
      }
      this.wasPausedOrMenu = true;
      this.gamePaused = status === 3;
      this.inGarage = Number(p.setupMenu) > 0;
      this.lastPktId = -1;
      return { row: null, sessionChanged: false, sessionEnded: false, reason: "" };
    }

    const vel = arr3(p.vel);
    const spd = Number.isFinite(Number(p.spd)) ? Number(p.spd) : Math.hypot(vel[0], vel[1], vel[2]) * 3.6;
    const gear = Math.round(Number(p.gear) || 0);
    const rpm = Math.round(Number(p.rpm) || 0);
    const thr = Number(p.thr) || 0;
    const brk = Number(p.brk) || 0;
    const tT = arr4(p.tT);

    // Filter unloaded-car garage dump frames (even while g.status remains ACC_LIVE)
    if (
      rpm <= 0 &&
      spd < 0.5 &&
      gear <= -1 &&
      Math.max(tT[0], tT[1], tT[2], tT[3]) <= 0.5 &&
      thr < 0.01 &&
      brk < 0.01
    ) {
      this.wasPausedOrMenu = true;
      this.lastPktId = -1;
      return { row: null, sessionChanged: false, sessionEnded: false, reason: "" };
    }

    const track = String(p.track ?? "").trim();
    const car = String(p.car ?? "").trim();
    const session = intOrDefault(p.session, -1);
    const sessionIdx = intOrDefault(p.sessionIdx, 0);
    const nextKey = `${track}|${car}|${session}|${sessionIdx}`;
    const rawLap = Math.max(0, Math.round(Number(p.lap) || 0));
    const distTraveled = Number.isFinite(Number(p.distTraveled)) ? Math.max(0, Number(p.distTraveled)) : 0;

    let sessionChanged = false;
    let reason = "";
    if (this.sessionKey && nextKey !== this.sessionKey) {
      sessionChanged = true;
      reason = "ACC session/track/car changed";
      this.reset();
    } else if (
      this.sessionKey &&
      nextKey === this.sessionKey &&
      this.prevRawLap >= 1 &&
      rawLap === 0 &&
      distTraveled < 100
    ) {
      sessionChanged = true;
      reason = "ACC session restarted";
      this.reset();
    }

    const pktId = intOrDefault(p.pkt, -1);
    if (pktId >= 0 && pktId === this.lastPktId) {
      return { row: null, sessionChanged: false, sessionEnded: false, reason: "" };
    }

    this.sessionKey = nextKey;
    if (track) this.track = track;
    if (car) this.car = car;
    this.lastPktId = pktId;

    const pit = Math.round(Number(p.pit) || 0);
    const hasLapDistN = p.lapDistN !== undefined && p.lapDistN !== null && Number.isFinite(Number(p.lapDistN));
    const lapDistN = hasLapDistN ? Number(p.lapDistN) : 0;
    const lapMs = Number(p.lapMs) || 0;
    const rawLastLapMs = Number(p.lastLapMs);
    const lastLapTimeS =
      Number.isFinite(rawLastLapMs) && rawLastLapMs > 5000 && rawLastLapMs < 3_600_000
        ? rawLastLapMs / 1000
        : 0;

    // Resolve track length: packet -> cached -> known ACC lookup -> dynamic calibration
    let trackLen = Number(p.trackLen) > 100 ? Number(p.trackLen) : 0;
    if (trackLen <= 100 && this.lastTrackLen > 100) {
      trackLen = this.lastTrackLen;
    }
    if (trackLen <= 100) {
      trackLen = lookupAccTrackLength(track);
    }
    if (
      trackLen <= 100 &&
      pit === 0 &&
      spd > 20 &&
      distTraveled > 0 &&
      lapDistN > 0.01 &&
      lapDistN < 0.99
    ) {
      if (
        this.calStartDist < 0 ||
        lapDistN < this.calLastNorm ||
        distTraveled < this.calLastDist
      ) {
        this.calStartDist = distTraveled;
        this.calStartNorm = lapDistN;
      } else {
        const dNorm = lapDistN - this.calStartNorm;
        const dDist = distTraveled - this.calStartDist;
        if (dNorm >= 0.05 && dDist >= 100) {
          const est = Math.round(dDist / dNorm);
          if (est >= 500 && est <= 30000) {
            trackLen = est;
          }
        }
      }
      this.calLastDist = distTraveled;
      this.calLastNorm = lapDistN;
    }
    if (trackLen > 100) this.lastTrackLen = trackLen;

    // Resolve S/F lap-boundary desync and garage-return lap splits
    let emittedLap = rawLap + this.lapShift;
    let deferredRawLap = false;
    let startNewLapDist = false;

    if (this.prevRawLap < 0) {
      if (distTraveled > 0) this.lapStartDistTraveled = distTraveled;
    } else if (rawLap === this.prevRawLap) {
      if (
        this.wasPausedOrMenu &&
        this.prevLapMs > 2000 &&
        lapMs < 3000 &&
        lapMs < this.prevLapMs - 1000
      ) {
        // Garage return / pause restart on SAME rawLap: advance sequentially past lastEmittedLap
        this.lapShift = Math.max(
          this.lapShift + 1,
          this.lastEmittedLap >= 0 ? this.lastEmittedLap + 1 - rawLap : 0
        );
        this.pendingSfCatchup = false;
        emittedLap = rawLap + this.lapShift;
        startNewLapDist = true;
      } else if (this.pendingSfCatchup) {
        if (lapMs > 5000 && lapMs < 30000) {
          // completedLaps did not catch up (e.g. rolling start -> Race Lap 1 or non-paused teleport)
          this.lapShift += 1;
          this.pendingSfCatchup = false;
          emittedLap = rawLap + this.lapShift;
        } else if (lapMs >= 30000) {
          // Stale/torn read jumped back to the old lap's timer — cancel pending catchup without shifting
          this.pendingSfCatchup = false;
          emittedLap = rawLap + this.lapShift;
        } else {
          emittedLap = rawLap + this.lapShift + 1;
        }
      } else if (this.prevLapMs > 10000 && lapMs < 3000) {
        // Case 1: iCurrentTime reset 1–2 frames BEFORE completedLaps incremented at S/F
        // (regardless of whether normalizedCarPosition wrapped a frame early, in sync, or late).
        // Hold in pendingSfCatchup so completedLaps incrementing a frame later never double-bumps
        // emittedLap (+2); if completedLaps never increments (e.g. rolling start -> Race Lap 1 or
        // a non-paused teleport), lapShift commits cleanly once lapMs crosses 5s.
        this.pendingSfCatchup = true;
        emittedLap = rawLap + this.lapShift + 1;
        startNewLapDist = true;
      }
    } else if (rawLap > this.prevRawLap) {
      if (this.pendingSfCatchup) {
        this.pendingSfCatchup = false;
        emittedLap = rawLap + this.lapShift;
      } else if (this.prevLapMs > 15000 && lapMs >= this.prevLapMs - 500 && lapMs > 10000) {
        // Case 3: completedLaps incremented 1–2 frames BEFORE iCurrentTime reset
        emittedLap = rawLap - 1 + this.lapShift;
        deferredRawLap = true;
      } else {
        emittedLap = rawLap + this.lapShift;
        startNewLapDist = true;
      }
    }

    if (startNewLapDist && distTraveled > 0) {
      this.lapStartDistTraveled = distTraveled;
    } else if (distTraveled > 0 && distTraveled < this.lapStartDistTraveled) {
      this.lapStartDistTraveled = 0;
    }

    const ts = Number.isFinite(Number(p.ts)) && Number(p.ts) > 0 ? Number(p.ts) : 0;
    const dt =
      ts > 0 && this.prevTs > 0 && ts > this.prevTs
        ? Math.min(0.25, (ts - this.prevTs) / 1000)
        : 1 / 60;
    if (emittedLap !== this.lastEmittedLap) {
      this.estLapDistM = 0;
      this.awaitingSfDistWrap = this.lastEmittedLap >= 0;
    } else {
      this.estLapDistM += Math.max(0, spd / 3.6) * dt;
    }

    let lapDist = 0;
    if (trackLen > 100 && hasLapDistN) {
      if (this.awaitingSfDistWrap) {
        if (lapDistN <= 0.5 || pit > 0) {
          this.awaitingSfDistWrap = false;
          lapDist = Math.max(0, Math.min(trackLen * 1.05, lapDistN * trackLen));
        } else if (lapDistN > 0.85 && lapMs < 3000) {
          // Pre-wrap S/F spline lag: completedLaps/iCurrentTime flipped before normalizedCarPosition wrapped
          lapDist = 0;
        } else {
          this.awaitingSfDistWrap = false;
          lapDist = Math.max(0, Math.min(trackLen * 1.05, lapDistN * trackLen));
        }
      } else {
        lapDist = Math.max(0, Math.min(trackLen * 1.05, lapDistN * trackLen));
      }
    } else if (distTraveled > 0) {
      lapDist = Math.max(0, distTraveled - this.lapStartDistTraveled);
    } else {
      lapDist = this.estLapDistM;
    }

    if (!deferredRawLap) {
      this.prevRawLap = rawLap;
    }
    this.prevLapMs = deferredRawLap ? Math.max(this.prevLapMs, lapMs) : lapMs;
    this.prevLapDistN = lapDistN;
    this.prevDistTraveled = distTraveled;
    this.prevTs = ts;
    this.lastEmittedLap = emittedLap;
    this.wasPausedOrMenu = false;
    this.gamePaused = false;
    this.inGarage = false;
    this.lastPacket = p;

    const lapTimeS = lapMs / 1000;
    const validLap = p.valid === undefined ? 1 : Number(p.valid);
    const lapTimeInvalid = validLap ? 0 : 1;

    const g = arr3(p.g);
    const wpos = arr3(p.wpos);
    const tP = arr4(p.tP);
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
      intOrDefault(p.grip, -1),
      Math.round(Number(p.online) || 0),
      intOrDefault(p.penEn, -1),
      emittedLap,
      fmt(lapDist, 2),
      fmt(lapTimeS, 4),
      fmt(lastLapTimeS, 4),
      lapTimeInvalid,
      0, // lapFlag (explicit gameMode handles classification)
      Math.round(Number(p.pos) || 0),
      Number(p.globalCheq) > 0 ? 5 : Math.round(Number(p.flag) || 0),
      fmt(Number(p.pen) || 0, 2),
      Math.round(Number(p.penType) || 0),
      pit,
      Math.round(Number(p.pitLim) || 0),
      intOrDefault(p.mandPit, -1),
      intOrDefault(p.missPit, -1),
      p.pitWinS === undefined ? "" : intOrDefault(p.pitWinS, ""),
      p.pitWinE === undefined ? "" : intOrDefault(p.pitWinE, ""),
      Math.round(Number(p.ai) || 0),
      fmt(vel[0], 3),
      fmt(vel[1], 3),
      fmt(vel[2], 3),
      // ACC SRT raw convention: gforce_X = accG[2], gforce_Y = accG[0], gforce_Z = accG[1]
      // multiSrtParser auto-calibrates / flips braking-positive G to negative.
      fmt(g[2], 3),
      fmt(g[0], 3),
      fmt(g[1], 3),
      // Map horizontal X/Z -> world_position_X/Y, elevation Y -> Z for TrackMap
      fmt(wpos[0], 3),
      fmt(wpos[2], 3),
      fmt(wpos[1], 3),
      fmt(thr, 4),
      fmt(brk, 4),
      // ACC native clutch polarity (1.0 released, 0.0 pressed); multiSrtParser inverts for isAcc.
      fmt(p.clt === undefined ? 1 : Number(p.clt), 4),
      fmt(Number(p.str) || 0, 4),
      gear,
      rpm,
      fmt(Number(p.abs) || 0, 3),
      fmt(Number(p.tc) || 0, 3),
      intOrDefault(p.tcLvl, -1),
      intOrDefault(p.tcCut, -1),
      intOrDefault(p.absLvl, -1),
      intOrDefault(p.engMap, -1),
      p.bb === undefined ? -1 : fmt(Number(p.bb), 4),
      intOrDefault(p.fPad, -1),
      intOrDefault(p.rPad, -1),
      intOrDefault(p.tSet, -1),
      Number(p.rainTyres) > 0 ? 1 : 0, // tyre_compound_0 (0=Dry Slick, 1=Wet)
      fmt(Number(p.fuel) || 0, 3),
      fmt(Number(p.kerb) || 0, 3),
      Math.round(Number(p.autoSh) || 0),
      p.aidStab === undefined ? -1 : fmt(Number(p.aidStab), 3),
      intOrDefault(p.aidClt, -1),
      intOrDefault(p.aidBlip, -1),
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
      fmt(Number(p.turbo) || 0, 3),
      fmt(Number(p.wTemp) || 0, 1),
    ].join("\t");

    return {
      row,
      sessionChanged,
      sessionEnded: false,
      reason,
      track: this.track,
      car: this.car,
      sessionKey: this.sessionKey,
    };
  }
}

const ACC_SESSION_LABELS = {
  0: "Practice",
  1: "Qualifying",
  2: "Race",
  3: "Hotlap",
  4: "Time Attack",
  5: "Drift",
  6: "Drag",
  7: "Hotstint",
  8: "Superpole",
};

const ACC_RAIN_LABELS = {
  0: "Dry",
  1: "Drizzle",
  2: "Light Rain",
  3: "Medium Rain",
  4: "Heavy Rain",
  5: "Monsoon",
};

const ACC_GRIP_LABELS = {
  0: "Green",
  1: "Fast",
  2: "Optimum",
  3: "Greasy",
  4: "Damp",
  5: "Wet",
  6: "Flooded",
};

const ACC_FLAG_BADGES = {
  1: "BLUE",
  2: "YELLOW",
  3: "BLACK",
  4: "WHITE",
  5: "CHECKERED",
  6: "PENALTY",
  8: "MECH",
};

const ACC_TRACK_DISPLAY_NAMES = {
  spa: "Spa",
  monza: "Monza",
  imola: "Imola",
  misano: "Misano",
  silverstone: "Silverstone",
  brands_hatch: "Brands Hatch",
  mount_panorama: "Bathurst",
  nurburgring: "Nürburgring",
  nurburgring_24h: "Nürburgring 24h",
  zolder: "Zolder",
  laguna_seca: "Laguna Seca",
  watkins_glen: "Watkins Glen",
  kyalami: "Kyalami",
  donington: "Donington",
  paul_ricard: "Paul Ricard",
  valencia: "Valencia",
  barcelona: "Barcelona",
  hungaroring: "Hungaroring",
  suzuka: "Suzuka",
  zandvoort: "Zandvoort",
  snetterton: "Snetterton",
  oulton_park: "Oulton Park",
  cota: "COTA",
  indianapolis: "Indianapolis",
  red_bull_ring: "Red Bull Ring",
};

function roundNum(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const mult = 10 ** digits;
  return Math.round(n * mult) / mult;
}

function formatAccTrackName(trackId) {
  if (!trackId) return null;
  const norm = String(trackId).toLowerCase().trim().replace(/[\s-]+/g, "_");
  const stripped = norm.replace(/_20\d{2}$/, "");
  if (ACC_TRACK_DISPLAY_NAMES[norm]) return ACC_TRACK_DISPLAY_NAMES[norm];
  if (ACC_TRACK_DISPLAY_NAMES[stripped]) return ACC_TRACK_DISPLAY_NAMES[stripped];
  return stripped
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function formatAccCarName(carId) {
  if (!carId) return null;
  return String(carId)
    .trim()
    .split("_")
    .filter(Boolean)
    .map((w) =>
      /^(bmw|amg|gt3|gt4|gt2|amr|nsx|r8|m4|m6|v8|v12|v10|evo|ii|cup)$/i.test(w)
        ? w.toUpperCase()
        : w.charAt(0).toUpperCase() + w.slice(1)
    )
    .join(" ");
}

function accRainToWeatherCode(rain) {
  const r = Math.round(Number(rain) || 0);
  if (r <= 0) return 0;
  if (r <= 2) return 3;
  if (r <= 4) return 4;
  return 5;
}

/**
 * Build a normalized live telemetry snapshot for Assetto Corsa Competizione (ACC).
 * ACC native wheel arrays are already in display order: [FL, FR, RL, RR].
 */
export function buildLiveAccTelemetrySnapshot(accState, { connected = false, now = Date.now() } = {}) {
  const p = accState?.lastPacket;
  if (!p) return null;

  const rain = Math.round(Number(p.rain) || 0);
  const rain10 = p.rain10 === undefined ? 0 : Math.round(Number(p.rain10) || 0);
  const grip = intOrDefault(p.grip, -1);
  const sessionType = intOrDefault(p.session, -1);
  const flag = Number(p.globalCheq) > 0 ? 5 : Math.round(Number(p.flag) || 0);
  const isWet = Number(p.rainTyres) > 0;

  const tP = arr4(p.tP).map((v) => roundNum(v, 1));
  const tCore = arr4(p.tT).map((v) => roundNum(v, 0));
  const rawSurf = Array.isArray(p.tSurf) && p.tSurf.length >= 4 ? arr4(p.tSurf) : [0, 0, 0, 0];
  const hasSurf = rawSurf.some((v) => v > 1);
  const surfaceTempC = hasSurf ? rawSurf.map((v) => roundNum(v, 0)) : null;
  const brakeTempC = arr4(p.bT).map((v) => roundNum(v, 0));

  // ACC physics tyreWear counts down from 100 (fresh) toward 0 (worn), or reports 0 when unavailable.
  const rawWear = arr4(p.tW);
  const hasWear = rawWear.some((v) => v > 0 && v <= 100);
  const wearPct = hasWear
    ? rawWear.map((v) => roundNum(Math.max(0, Math.min(100, 100 - v)), 1))
    : null;

  const fuelLiters = roundNum(Number(p.fuel) || 0, 2);
  const maxFuelRaw = Number(p.maxFuel);
  const capacityLiters =
    Number.isFinite(maxFuelRaw) && maxFuelRaw > 1 ? roundNum(maxFuelRaw, 1) : 120;
  const fuelEstRaw = Number(p.fuelEstLaps);
  const fuelXLapRaw = Number(p.fuelXLap);
  const remainingLaps =
    Number.isFinite(fuelEstRaw) && fuelEstRaw > 0
      ? roundNum(fuelEstRaw, 1)
      : Number.isFinite(fuelXLapRaw) && fuelXLapRaw > 0.05
        ? roundNum(fuelLiters / fuelXLapRaw, 1)
        : null;

  const dmg = arr5(p.dmg).map((v) => roundNum(Math.max(0, v), 1));
  const suspDmg =
    Array.isArray(p.suspDmg) && p.suspDmg.length >= 4
      ? arr4(p.suspDmg).map((v) => roundNum(Math.max(0, v), 1))
      : [0, 0, 0, 0];

  const currentLap = accState.lastEmittedLap >= 0 ? accState.lastEmittedLap + 1 : Math.max(1, Math.round(Number(p.lap) || 0) + 1);
  const totalLaps = Math.max(0, Math.round(Number(p.numLaps) || 0));
  const timeLeftMs = Number(p.timeLeft);
  const lapProgress = Number.isFinite(Number(p.lapDistN))
    ? roundNum(Math.max(0, Math.min(1, Number(p.lapDistN))), 3)
    : 0;

  return {
    schemaVersion: 1,
    sim: "acc",
    simLabel: "ACC",
    packetFormat: null,
    timestamp: now,
    connected: Boolean(connected),
    gamePaused: Boolean(accState.gamePaused),
    inGarage: Boolean(accState.inGarage),
    session: {
      trackName: formatAccTrackName(accState.track || p.track),
      carName: formatAccCarName(accState.car || p.car),
      sessionType,
      sessionLabel: ACC_SESSION_LABELS[sessionType] ?? "Session",
      currentLap,
      totalLaps,
      sessionTimeLeftMs: Number.isFinite(timeLeftMs) && timeLeftMs > 0 ? Math.round(timeLeftMs) : null,
      lapProgress,
      safetyCarStatus: 0,
      safetyCarLabel: "None",
      flagCode: flag,
      flagLabel: ACC_FLAG_BADGES[flag] ?? null,
    },
    track: {
      available: true,
      weatherCode: accRainToWeatherCode(rain),
      weatherLabel: ACC_RAIN_LABELS[rain] ?? "Dry",
      gripLabel: grip >= 0 ? ACC_GRIP_LABELS[grip] ?? null : null,
      rainIn10Label: rain10 > 0 ? ACC_RAIN_LABELS[rain10] ?? null : null,
      trackTempC: roundNum(Number(p.tTemp) || 0, 1),
      airTempC: roundNum(Number(p.aTemp) || 0, 1),
    },
    tires: {
      available: true,
      compoundLabel: isWet ? "Wet" : "Slick",
      compoundCode: isWet ? "W" : "D",
      isWet,
      ageLaps: null,
      tyreSet: intOrDefault(p.tSet, -1) >= 0 ? intOrDefault(p.tSet, -1) : null,
      wearAvailable: hasWear,
      wearPct,
      surfaceTempC,
      carcassTempC: tCore,
      pressurePsi: tP,
      brakeTempC,
      damagePct: suspDmg,
      blisterPct: [0, 0, 0, 0],
    },
    fuel: {
      available: true,
      unit: "volume",
      inTankLiters: fuelLiters,
      capacityLiters,
      inTankKg: roundNum(fuelLiters * 0.75, 2),
      capacityKg: roundNum(capacityLiters * 0.75, 1),
      remainingLaps,
      fuelPerLapLiters: Number.isFinite(fuelXLapRaw) && fuelXLapRaw > 0 ? roundNum(fuelXLapRaw, 2) : null,
      raceDeltaLaps: null,
    },
    electronics: {
      tc: intOrDefault(p.tcLvl, -1) >= 0 ? intOrDefault(p.tcLvl, -1) : null,
      tcCut: intOrDefault(p.tcCut, -1) >= 0 ? intOrDefault(p.tcCut, -1) : null,
      abs: intOrDefault(p.absLvl, -1) >= 0 ? intOrDefault(p.absLvl, -1) : null,
      brakeBiasPct: Number(p.bb) > 0 ? roundNum(Number(p.bb) * 100, 1) : null,
      engineMap: intOrDefault(p.engMap, -1) >= 0 ? intOrDefault(p.engMap, -1) : null,
    },
    damage: {
      available: true,
      layout: "gt5",
      front: dmg[0],
      rear: dmg[1],
      left: dmg[2],
      right: dmg[3],
      center: dmg[4],
      suspension: suspDmg,
    },
  };
}

function addForwardInterval(intervals, raw0, raw1, maxStepM) {
  if (!Number.isFinite(raw0) || !Number.isFinite(raw1)) return;
  const step = raw1 - raw0;
  if (step <= 0 || step > maxStepM) return;
  const last = intervals.length > 0 ? intervals[intervals.length - 1] : null;
  if (last && raw0 <= last[1] && raw1 >= last[0]) {
    if (raw0 < last[0]) last[0] = raw0;
    if (raw1 > last[1]) last[1] = raw1;
  } else {
    intervals.push([raw0, raw1]);
  }
}

function mergedIntervalLength(intervals, trackLengthM) {
  if (!intervals || intervals.length === 0) return 0;
  const clampMax = trackLengthM > 0 ? trackLengthM : Number.POSITIVE_INFINITY;
  const clamped = [];
  for (let i = 0; i < intervals.length; i++) {
    const s = Math.max(0, Math.min(clampMax, intervals[i][0]));
    const e = Math.max(0, Math.min(clampMax, intervals[i][1]));
    if (e > s) clamped.push([s, e]);
  }
  if (clamped.length === 0) return 0;
  clamped.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = clamped[0][0];
  let curEnd = clamped[0][1];
  for (let i = 1; i < clamped.length; i++) {
    const [s, e] = clamped[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

/**
 * Compute unique forward distance covered along an ACC lap by merging consecutive
 * forward distance intervals [d0, d1] and rejecting S/F wraps or teleport jumps.
 */
export function computeAccCoveredDistanceM(distances, trackLengthM) {
  if (!Array.isArray(distances) || distances.length < 2) return 0;
  const maxStepM = trackLengthM > 0 ? Math.max(250, trackLengthM * 0.15) : 500;
  const intervals = [];
  for (let i = 1; i < distances.length; i++) {
    addForwardInterval(intervals, Number(distances[i - 1]), Number(distances[i]), maxStepM);
  }
  return mergedIntervalLength(intervals, trackLengthM);
}

function forEachLineSync(filePath, onLine) {
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.allocUnsafe(256 * 1024);
  const decoder = new StringDecoder("utf8");
  let leftover = "";
  let lineIdx = 0;
  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      leftover += decoder.write(buf.subarray(0, bytesRead));
      let start = 0;
      let nl = leftover.indexOf("\n", start);
      while (nl !== -1) {
        let end = nl;
        if (end > start && leftover.charCodeAt(end - 1) === 13) end--;
        onLine(leftover.slice(start, end), lineIdx++);
        start = nl + 1;
        nl = leftover.indexOf("\n", start);
      }
      leftover = start > 0 ? leftover.slice(start) : leftover;
    }
    leftover += decoder.end();
    if (leftover.length > 0) {
      const clean = leftover.endsWith("\r") ? leftover.slice(0, -1) : leftover;
      if (clean.length > 0) onLine(clean, lineIdx++);
    }
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Low-memory two-pass filter that omits ACC lap segments whose contiguous forward
 * distance coverage is below `minCoveragePct` (default 12%) before finalizing the CSV.
 *
 * If checkered flag (`flags_status === 5`) was only observed on a dropped trailing
 * cooldown lap, stamps `flags_status = 5` onto the last kept row so race-finish
 * detection remains intact.
 */
export function filterShortAccLapsInCsvFile(
  srcPath,
  dstPath,
  { minCoveragePct = ACC_MIN_LAP_COVERAGE_PCT } = {}
) {
  let idxLapNum = -1;
  let idxLapDist = -1;
  let idxLapTime = -1;
  let idxTrackLen = -1;
  let idxTrackId = -1;
  let idxFlags = -1;
  let idxValidBin = -1;
  let idxLapFlag = -1;

  let trackLengthM = 0;
  let trackId = "";
  let maxRawDist = 0;
  let totalDataRows = 0;
  const segments = [];
  let curSeg = null;

  forEachLineSync(srcPath, (line, lineIdx) => {
    if (lineIdx === 0) {
      const cols = line.replace(/^\uFEFF/, "").split("\t").map((s) => s.trim());
      idxLapNum = cols.findIndex((c) => c === "lapNum" || c === "lap_number" || c === "lapIndex");
      idxLapDist = cols.indexOf("lap_distance");
      idxLapTime = cols.indexOf("lap_time");
      idxTrackLen = cols.indexOf("trackLength");
      idxTrackId = cols.indexOf("trackId");
      idxFlags = cols.indexOf("flags_status");
      idxValidBin = cols.indexOf("validBin");
      idxLapFlag = cols.indexOf("lapFlag");
      return;
    }
    if (!line) return;
    const parts = line.split("\t");
    if (parts.length < 5) return;
    totalDataRows++;

    const validRow = idxValidBin < 0 || parts[idxValidBin] === "1";
    if (!validRow) {
      if (curSeg) {
        curSeg.endLine = lineIdx;
        curSeg.rows++;
      }
      return;
    }

    if (!trackId && idxTrackId >= 0) trackId = (parts[idxTrackId] || "").trim();
    if (trackLengthM <= 100 && idxTrackLen >= 0) {
      const tl = Number(parts[idxTrackLen]);
      if (Number.isFinite(tl) && tl > 100) trackLengthM = tl;
    }

    const rawLap = idxLapNum >= 0 ? Math.round(Number(parts[idxLapNum]) || 0) : 0;
    const d = idxLapDist >= 0 ? Number(parts[idxLapDist]) : 0;
    const distVal = Number.isFinite(d) ? d : 0;
    const t = idxLapTime >= 0 ? Number(parts[idxLapTime]) : 0;
    const timeVal = Number.isFinite(t) ? t : 0;
    const flags = idxFlags >= 0 ? Math.round(Number(parts[idxFlags]) || 0) : 0;
    const lapFlag = idxLapFlag >= 0 ? Math.round(Number(parts[idxLapFlag]) || 0) : 0;

    if (distVal > maxRawDist) maxRawDist = distVal;

    let startNew = false;
    if (!curSeg) {
      startNew = true;
    } else if (rawLap === curSeg.rawLap) {
      if (curSeg.maxT > 10 && timeVal < 3 && curSeg.prevT - timeVal > 5) {
        startNew = true;
      }
    } else if (
      rawLap === curSeg.rawLap + 1 &&
      curSeg.maxT > 10 &&
      timeVal >= curSeg.prevT - 0.5 &&
      timeVal > 10
    ) {
      // Reverse S/F desync: lap counter flipped while lap_time is still stale from previous lap
      startNew = false;
    } else if (
      rawLap === curSeg.rawLap + 1 &&
      curSeg.rows <= 8 &&
      curSeg.maxT < 3 &&
      timeVal >= curSeg.prevT &&
      timeVal < 5
    ) {
      // Early timer-reset prefix merge
      curSeg.rawLap = rawLap;
      startNew = false;
    } else {
      startNew = true;
    }

    if (startNew) {
      curSeg = {
        rawLap,
        startLine: lineIdx,
        endLine: lineIdx,
        rows: 0,
        prevD: null,
        prevT: timeVal,
        maxT: timeVal,
        intervals: [],
        sawCheckered: false,
        hasRaceStartFlag: false,
        keep: true,
      };
      segments.push(curSeg);
    }

    const maxStepM = trackLengthM > 100 ? Math.max(250, trackLengthM * 0.15) : 500;
    if (curSeg.prevD !== null) {
      addForwardInterval(curSeg.intervals, curSeg.prevD, distVal, maxStepM);
    }
    curSeg.prevD = distVal;
    curSeg.prevT = timeVal;
    if (timeVal > curSeg.maxT) curSeg.maxT = timeVal;
    if (flags === 5) curSeg.sawCheckered = true;
    if (lapFlag === 1) curSeg.hasRaceStartFlag = true;
    curSeg.endLine = lineIdx;
    curSeg.rows++;
  });

  const effectiveTrackLen =
    trackLengthM > 100
      ? trackLengthM
      : lookupAccTrackLength(trackId) || (maxRawDist > 100 ? Math.round(maxRawDist) : 0);

  if (idxLapNum < 0 || idxLapDist < 0 || effectiveTrackLen <= 100 || segments.length === 0) {
    if (srcPath !== dstPath) fs.renameSync(srcPath, dstPath);
    return {
      keptRows: totalDataRows,
      droppedRows: 0,
      droppedLaps: 0,
      keptLaps: segments.length,
      preservedCheckered: false,
    };
  }

  let keptRows = 0;
  let droppedRows = 0;
  let keptLaps = 0;
  let droppedLaps = 0;
  let lastKeptSegIdx = -1;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const coveredM = mergedIntervalLength(seg.intervals, effectiveTrackLen);
    const coveragePct = Math.min(100, Math.max(0, (coveredM / effectiveTrackLen) * 100));
    seg.keep = seg.hasRaceStartFlag || coveragePct >= minCoveragePct;
    if (seg.keep) {
      keptRows += seg.rows;
      keptLaps++;
      lastKeptSegIdx = i;
    } else {
      droppedRows += seg.rows;
      droppedLaps++;
    }
  }

  if (droppedLaps === 0) {
    if (srcPath !== dstPath) fs.renameSync(srcPath, dstPath);
    return {
      keptRows: totalDataRows,
      droppedRows: 0,
      droppedLaps: 0,
      keptLaps,
      preservedCheckered: false,
    };
  }

  if (keptRows === 0 || lastKeptSegIdx < 0) {
    fs.rmSync(srcPath, { force: true });
    return {
      keptRows: 0,
      droppedRows,
      droppedLaps,
      keptLaps: 0,
      preservedCheckered: false,
    };
  }

  const keptSawCheckered = segments.some((s) => s.keep && s.sawCheckered);
  const droppedTrailingSawCheckered = segments
    .slice(lastKeptSegIdx + 1)
    .some((s) => !s.keep && s.sawCheckered);
  const shouldStampCheckered = !keptSawCheckered && droppedTrailingSawCheckered && idxFlags >= 0;
  const lastKeptLineIdx = segments[lastKeptSegIdx].endLine;
  const keptSegs = segments.filter((s) => s.keep);
  const droppedNonTrailing = segments.slice(0, lastKeptSegIdx).some((s) => !s.keep);
  const keptRaceSegs = keptSegs.filter((s) => !s.hasRaceStartFlag);
  let hasKeptLapGap = false;
  for (let i = 1; i < keptRaceSegs.length; i++) {
    if (keptRaceSegs[i].rawLap !== keptRaceSegs[i - 1].rawLap + 1) {
      hasKeptLapGap = true;
      break;
    }
  }
  const shouldRenumberLaps = (droppedNonTrailing || hasKeptLapGap) && idxLapNum >= 0;
  let nextSeqLap = 0;
  const keptRanges = keptSegs.map((s) => ({
    start: s.startLine,
    end: s.endLine,
    outLap: shouldRenumberLaps ? (s.hasRaceStartFlag ? 0 : nextSeqLap++) : null,
  }));

  const writeTarget = path.join(path.dirname(dstPath), `.${path.basename(dstPath)}.filtered.tmp`);
  const outFd = fs.openSync(writeTarget, "w");
  let rangePtr = 0;
  let outBuf = "";
  const flushOut = () => {
    if (outBuf.length > 0) {
      fs.writeSync(outFd, outBuf, null, "utf8");
      outBuf = "";
    }
  };
  let preservedCheckered = false;
  try {
    forEachLineSync(srcPath, (line, lineIdx) => {
      if (lineIdx === 0) {
        outBuf += line + "\n";
        return;
      }
      while (rangePtr < keptRanges.length && lineIdx > keptRanges[rangePtr].end) {
        rangePtr++;
      }
      if (rangePtr >= keptRanges.length) return;
      const range = keptRanges[rangePtr];
      if (lineIdx < range.start || lineIdx > range.end) return;

      const stampHere = shouldStampCheckered && lineIdx === lastKeptLineIdx;
      const renumberHere = range.outLap !== null;
      if (stampHere || renumberHere) {
        const parts = line.split("\t");
        if (renumberHere && idxLapNum < parts.length) {
          parts[idxLapNum] = String(range.outLap);
        }
        if (stampHere && idxFlags < parts.length) {
          parts[idxFlags] = "5";
          preservedCheckered = true;
        }
        outBuf += parts.join("\t") + "\n";
      } else {
        outBuf += line + "\n";
      }
      if (outBuf.length >= 256 * 1024) flushOut();
    });
    flushOut();
  } catch (err) {
    fs.closeSync(outFd);
    fs.rmSync(writeTarget, { force: true });
    throw err;
  }
  fs.closeSync(outFd);

  fs.renameSync(writeTarget, dstPath);
  if (srcPath !== dstPath) {
    fs.rmSync(srcPath, { force: true });
  }

  return {
    keptRows,
    droppedRows,
    droppedLaps,
    keptLaps,
    preservedCheckered,
  };
}
