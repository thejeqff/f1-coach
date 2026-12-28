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
      if (this.pendingSfCatchup) {
        if (lapMs > 5000) {
          this.lapShift += 1;
          this.pendingSfCatchup = false;
          emittedLap = rawLap + this.lapShift;
        } else {
          emittedLap = rawLap + this.lapShift + 1;
        }
      } else if (
        this.prevLapMs > 15000 &&
        lapMs < 3000 &&
        !this.wasPausedOrMenu &&
        ((this.prevLapDistN > 0.8 && lapDistN < 0.2) || (this.prevLapDistN <= 0 && spd > 20))
      ) {
        // Case 1: iCurrentTime reset 1–2 frames BEFORE completedLaps incremented at S/F
        this.pendingSfCatchup = true;
        emittedLap = rawLap + this.lapShift + 1;
        startNewLapDist = true;
      } else if (
        (this.prevLapMs > 10000 &&
          lapMs < 3000 &&
          (this.wasPausedOrMenu || !(this.prevLapDistN > 0.8 && lapDistN < 0.2))) ||
        (this.wasPausedOrMenu && this.prevLapMs > 2000 && lapMs < 3000 && lapMs < this.prevLapMs - 1000)
      ) {
        // Case 2: garage return / teleport / pause restart on SAME rawLap
        this.lapShift += 1;
        emittedLap = rawLap + this.lapShift;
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
    } else {
      this.estLapDistM += Math.max(0, spd / 3.6) * dt;
    }

    let lapDist = 0;
    if (trackLen > 100 && hasLapDistN) {
      lapDist = Math.max(0, Math.min(trackLen * 1.05, lapDistN * trackLen));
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
      Math.round(Number(p.flag) || 0),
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
