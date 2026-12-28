import {
  decodeAccCar,
  normalizeTrackName,
} from "../shared/disciplineReferenceData";
import type {
  FullLapTrace60Hz,
  LapSummary,
  LapTraceBundle,
  ParsedSessionPayload,
  RacingDiscipline,
  SessionCapabilities,
  TracePoint,
} from "../shared/types";
import {
  buildSessionPreamble,
  computeLapDisciplineMetrics,
  computeLapInputMetricsFrom60Hz,
  createDynamicChannelDiscovery,
  createEmptyFullLapTrace,
  detectLapCorners60Hz,
  downsampleLapTrace,
  extractSessionTypeHintFromText,
  formatDurationHuman,
  inferDisciplineFromTelemetry,
  isRaceSessionType,
  reconstructTrackMapXY,
  recordExtraChannelSample,
  round1,
  round2,
  round3,
  selectExtraChannels,
  shouldConsiderExtraChannel,
} from "./analysisCore";
import type {
  ParseOutput,
  ParseProgress,
  TelemetryFileAdapter,
  TelemetryFileInput,
  TelemetryFileProbe,
} from "./adapter";

const BAR_TO_PSI = 14.503773773;
const KPA_TO_PSI = 0.14503773773;
const PA_TO_PSI = 0.00014503773773;
const MS_TO_KPH = 3.6;
const MPH_TO_KPH = 1.609344;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6371000;

interface MotecChannel {
  name: string;
  shortName: string;
  unit: string;
  freq: number;
  values: Float32Array;
}

interface MotecParsed {
  date: string;
  time: string;
  driver: string;
  vehicleId: string;
  venue: string;
  shortComment: string;
  eventName: string;
  sessionName: string;
  eventComment: string;
  vehicleType: string;
  channels: MotecChannel[];
  durationS: number;
}

function readCStr(bytes: Uint8Array, offset: number, maxLen: number): string {
  const end = Math.min(bytes.length, offset + maxLen);
  let out = "";
  for (let i = offset; i < end; i++) {
    const b = bytes[i];
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

function decodeFloat16(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -1 : 1) * Infinity;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

/**
 * Pure TypeScript DataView parser for MoTeC binary `.ld` files
 * following the gotzl/ldparser layout (magic 0x40).
 */
export function parseMotecLdBuffer(buffer: ArrayBuffer): MotecParsed {
  const dv = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 1800) {
    throw new Error("MoTeC .ld file is too small or truncated.");
  }
  const magic = dv.getUint32(0, true);
  if (magic !== 0x40) {
    throw new Error(`Invalid MoTeC .ld header magic: 0x${magic.toString(16)}`);
  }

  const metaPtr = dv.getUint32(8, true);
  const eventPtr = dv.getUint32(36, true);
  const numChanns = dv.getUint16(86, true);
  const date = readCStr(bytes, 94, 16);
  const time = readCStr(bytes, 126, 16);
  const driver = readCStr(bytes, 158, 64);
  const vehicleId = readCStr(bytes, 222, 64);
  let venue = readCStr(bytes, 350, 64);
  const shortComment = readCStr(bytes, 1572, 64);

  let eventName = "";
  let sessionName = "";
  let eventComment = "";
  let vehicleType = "";
  if (eventPtr > 0 && eventPtr + 1154 <= bytes.length) {
    eventName = readCStr(bytes, eventPtr, 64);
    sessionName = readCStr(bytes, eventPtr + 64, 64);
    eventComment = readCStr(bytes, eventPtr + 128, 1024);
    const venuePtr = dv.getUint16(eventPtr + 1152, true);
    if (venuePtr > 0 && venuePtr + 1100 <= bytes.length) {
      const vName = readCStr(bytes, venuePtr, 64);
      if (vName && !venue) venue = vName;
      const vehiclePtr = dv.getUint16(venuePtr + 1098, true);
      if (vehiclePtr > 0 && vehiclePtr + 260 <= bytes.length) {
        vehicleType = readCStr(bytes, vehiclePtr + 196, 32);
      }
    }
  }

  const channels: MotecChannel[] = [];
  let ptr = metaPtr;
  let durationS = 0;
  const visited = new Set<number>();

  for (let c = 0; c < Math.max(numChanns, 256) && ptr > 0; c++) {
    if (visited.has(ptr) || ptr + 124 > bytes.length) break;
    visited.add(ptr);

    const nextPtr = dv.getUint32(ptr + 4, true);
    const dataPtr = dv.getUint32(ptr + 8, true);
    const nData = dv.getUint32(ptr + 12, true);
    const dtypeA = dv.getUint16(ptr + 18, true);
    const dtype = dv.getUint16(ptr + 20, true);
    const freq = dv.getUint16(ptr + 22, true);
    const shift = dv.getInt16(ptr + 24, true);
    const mul = dv.getInt16(ptr + 26, true);
    const scale = dv.getInt16(ptr + 28, true);
    const decPlaces = dv.getInt16(ptr + 30, true);
    const name = readCStr(bytes, ptr + 32, 32);
    const shortName = readCStr(bytes, ptr + 64, 8);
    const unit = readCStr(bytes, ptr + 72, 12);

    if (nData > 0 && freq > 0 && dataPtr > 0 && dtype > 0) {
      const byteSize = nData * dtype;
      if (dataPtr + byteSize <= bytes.length) {
        const values = new Float32Array(nData);
        const effScale = scale === 0 ? 1 : scale;
        const effMul = mul === 0 ? 1 : mul;
        const decFactor = Math.pow(10, -decPlaces);

        for (let i = 0; i < nData; i++) {
          const off = dataPtr + i * dtype;
          let raw = 0;
          if (dtypeA === 0x07) {
            if (dtype === 2) raw = decodeFloat16(dv.getUint16(off, true));
            else if (dtype === 4) raw = dv.getFloat32(off, true);
          } else if (dtypeA === 0x08 && dtype === 8) {
            raw = dv.getFloat64(off, true);
          } else if (dtype === 2) {
            raw = dv.getInt16(off, true);
          } else if (dtype === 4) {
            raw = dv.getInt32(off, true);
          } else if (dtype === 1) {
            raw = dv.getInt8(off);
          }
          values[i] = Number.isFinite(raw) ? ((raw / effScale) * decFactor + shift) * effMul : 0;
        }

        channels.push({ name: name || shortName, shortName, unit, freq, values });
        const chDur = nData / freq;
        if (chDur > durationS) durationS = chDur;
      }
    }

    ptr = nextPtr;
  }

  return {
    date,
    time,
    driver,
    vehicleId,
    venue,
    shortComment,
    eventName,
    sessionName,
    eventComment,
    vehicleType,
    channels,
    durationS,
  };
}

export function parseMotecLdxBeacons(xmlText: string): { beaconsS: number[]; details: Record<string, string> } {
  const beaconsS: number[] = [];
  const details: Record<string, string> = {};

  const markerRe = /<Marker\b[^>]*\bTime="([0-9.eE+-]+)"[^>]*\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = markerRe.exec(xmlText)) !== null) {
    const us = Number(m[1]);
    if (Number.isFinite(us) && us > 0) {
      beaconsS.push(us / 1_000_000);
    }
  }
  beaconsS.sort((a, b) => a - b);

  const detailRe = /<String\b[^>]*\bId="([^"]+)"[^>]*\bValue="([^"]*)"[^>]*\/?>/gi;
  while ((m = detailRe.exec(xmlText)) !== null) {
    details[m[1]] = m[2];
  }

  return { beaconsS, details };
}

function normChan(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findChan(channels: MotecChannel[], aliases: RegExp[]): MotecChannel | undefined {
  for (const re of aliases) {
    const hit = channels.find((ch) => re.test(normChan(ch.name)) || re.test(normChan(ch.shortName)));
    if (hit) return hit;
  }
  return undefined;
}

function sampleAt(ch: MotecChannel | undefined, tS: number): number {
  if (!ch || ch.values.length === 0) return 0;
  const idx = tS * ch.freq;
  if (idx <= 0) return ch.values[0];
  const lo = Math.floor(idx);
  if (lo >= ch.values.length - 1) return ch.values[ch.values.length - 1];
  const frac = idx - lo;
  return ch.values[lo] * (1 - frac) + ch.values[lo + 1] * frac;
}

function convertUnit(val: number, unit: string, target: "kph" | "psi" | "mm" | "c" | "deg"): number {
  const u = (unit || "").toLowerCase().trim();
  if (target === "kph") {
    if (u === "m/s" || u === "mps") return val * MS_TO_KPH;
    if (u === "mph") return val * MPH_TO_KPH;
    return val;
  }
  if (target === "psi") {
    if (u === "bar") return val * BAR_TO_PSI;
    if (u === "kpa") return val * KPA_TO_PSI;
    if (u === "pa") return val * PA_TO_PSI;
    return val;
  }
  if (target === "mm") {
    if (u === "m") return val * 1000;
    if (u === "cm") return val * 10;
    if (u === "in") return val * 25.4;
    return val;
  }
  if (target === "c") {
    if (u === "f" || u === "°f" || u === "degf") return (val - 32) * (5 / 9);
    return val;
  }
  if (target === "deg") {
    if (u === "rad" || u === "rad/s") return val * RAD_TO_DEG;
    return val;
  }
  return val;
}

function detectMotecSim(meta: MotecParsed, filename: string, details: Record<string, string>): {
  sim: string;
  display: string;
} {
  const blob = `${meta.shortComment} ${meta.eventName} ${meta.sessionName} ${meta.vehicleType} ${details["Comment"] ?? ""} ${filename}`.toLowerCase();
  if (blob.includes("assetto corsa competizione") || blob.includes("acc") || /\bgt3\b/.test(blob) && blob.includes("kunos")) {
    return { sim: "acc", display: "Assetto Corsa Competizione (MoTeC)" };
  }
  if (blob.includes("le mans ultimate") || blob.includes("lmu")) {
    return { sim: "lmu", display: "Le Mans Ultimate (MoTeC)" };
  }
  if (blob.includes("rfactor 2") || blob.includes("rf2")) {
    return { sim: "rf2", display: "rFactor 2 (MoTeC)" };
  }
  if (blob.includes("richard burns") || blob.includes("rbr")) {
    return { sim: "rbr", display: "Richard Burns Rally (MoTeC)" };
  }
  if (blob.includes("iracing")) {
    return { sim: "iracing", display: "iRacing (MoTeC)" };
  }
  if (blob.includes("assetto corsa") || blob.includes("acti")) {
    return { sim: "ac", display: "Assetto Corsa (MoTeC)" };
  }
  return { sim: "motec", display: "MoTeC Telemetry (.ld)" };
}

function parseMotecDate(dateStr: string, timeStr: string): string {
  const dMatch = dateStr.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dMatch) {
    const [, dd, mm, yyyy] = dMatch;
    const tMatch = timeStr.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    const hh = tMatch ? tMatch[1].padStart(2, "0") : "12";
    const mi = tMatch ? tMatch[2].padStart(2, "0") : "00";
    const ss = tMatch && tMatch[3] ? tMatch[3].padStart(2, "0") : "00";
    const iso = `${yyyy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}T${hh}:${mi}:${ss}Z`;
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

export class MotecLdAdapter implements TelemetryFileAdapter {
  readonly id = "motec_ld";
  readonly displayName = "MoTeC Native Binary (.ld + optional .ldx)";

  canHandle(probe: TelemetryFileProbe): boolean {
    if (!/\.ld$/i.test(probe.filename)) return false;
    if (probe.magicBytes.length < 4) return false;
    const dv = new DataView(
      probe.magicBytes.buffer,
      probe.magicBytes.byteOffset,
      probe.magicBytes.byteLength
    );
    return dv.getUint32(0, true) === 0x40;
  }

  async parseFile(
    input: TelemetryFileInput,
    onProgress?: (p: ParseProgress) => void
  ): Promise<ParseOutput> {
    const file = input.file;
    onProgress?.({ bytesRead: 0, totalBytes: file.size, rowsProcessed: 0, stage: "reading" });
    const buffer = await file.arrayBuffer();
    const parsed = parseMotecLdBuffer(buffer);
    if (parsed.channels.length === 0 || parsed.durationS <= 0) {
      throw new Error(`No telemetry channels found in ${file.name}.`);
    }

    // Companion .ldx sidecar
    const stem = file.name.replace(/\.ld$/i, "").toLowerCase();
    const ldxFile = input.companionFiles?.find(
      (f) => f.name.replace(/\.ldx$/i, "").toLowerCase() === stem && /\.ldx$/i.test(f.name)
    );
    let beaconsS: number[] = [];
    let ldxDetails: Record<string, string> = {};
    if (ldxFile) {
      const ldxText = await ldxFile.text();
      const res = parseMotecLdxBeacons(ldxText);
      beaconsS = res.beaconsS;
      ldxDetails = res.details;
    }

    onProgress?.({ bytesRead: file.size, totalBytes: file.size, rowsProcessed: parsed.channels.length, stage: "analyzing" });

    // Channel mapping
    const chSpeed = findChan(parsed.channels, [/^(ground)?speed$/, /^carspeed$/, /^vel$/, /^vehspeed$/]);
    const chThr = findChan(parsed.channels, [/^throttle(pos)?$/, /^thrott$/, /^gas$/, /^accel(erator)?$/]);
    const chBrk = findChan(parsed.channels, [/^brake(pos)?$/, /^brakepress(ure)?$/]);
    const chClt = findChan(parsed.channels, [/^clutch(pos)?$/]);
    const chHb = findChan(parsed.channels, [/^handbrake$/]);
    const chStr = findChan(parsed.channels, [/^steer(ing)?(angle|pos)?$/, /^steerang$/]);
    const chGear = findChan(parsed.channels, [/^gear$/, /^currentgear$/]);
    const chRpm = findChan(parsed.channels, [/^(engine)?rpm$/, /^rpms$/]);
    const chGx = findChan(parsed.channels, [/^g(force)?long(itudinal)?$/, /^longg$/, /^ax$/]);
    const chGy = findChan(parsed.channels, [/^g(force)?lat(eral)?$/, /^latg$/, /^ay$/]);
    const chGz = findChan(parsed.channels, [/^g(force)?vert(ical)?$/, /^vertg$/, /^az$/]);
    const chYaw = findChan(parsed.channels, [/^yawrate$/, /^slipangle$/, /^roty$/]);
    const chAbs = findChan(parsed.channels, [/^abs(active|status)?$/]);
    const chTc = findChan(parsed.channels, [/^tc(active|status)?$/, /^tractioncontrol$/]);
    const chFuel = findChan(parsed.channels, [/^fuel(level|remaining|qty)?$/]);
    const chDist = findChan(parsed.channels, [/^lapdist(ance)?$/, /^corrdist(ance)?$/, /^dist$/]);
    const chLat = findChan(parsed.channels, [/^gpslat(itude)?$/, /^latitude$/]);
    const chLon = findChan(parsed.channels, [/^gpslon(gitude)?$/, /^longitude$/]);
    const chAlt = findChan(parsed.channels, [/^gpsalt(itude)?$/, /^altitude$/, /^elev(ation)?$/]);
    const chBeacon = findChan(parsed.channels, [/^beacon$/, /^lapbeacon$/]);

    const wheelChans = (patterns: [RegExp[], RegExp[], RegExp[], RegExp[]]): Array<MotecChannel | undefined> =>
      patterns.map((p) => findChan(parsed.channels, p));

    const chTyreT = wheelChans([
      [/^tyretemp(core|mid|center)?fl$/, /^tiretempfl$/],
      [/^tyretemp(core|mid|center)?fr$/, /^tiretempfr$/],
      [/^tyretemp(core|mid|center)?rl$/, /^tiretemprl$/],
      [/^tyretemp(core|mid|center)?rr$/, /^tiretemprr$/],
    ]);
    const chTyreP = wheelChans([
      [/^tyrepress(ure)?fl$/, /^tirepressfl$/],
      [/^tyrepress(ure)?fr$/, /^tirepressfr$/],
      [/^tyrepress(ure)?rl$/, /^tirepressrl$/],
      [/^tyrepress(ure)?rr$/, /^tirepressrr$/],
    ]);
    const chBrakeT = wheelChans([
      [/^braketempfl$/],
      [/^braketempfr$/],
      [/^braketemprl$/],
      [/^braketemprr$/],
    ]);
    const chSusp = wheelChans([
      [/^susp(pos|travel)?fl$/, /^rideheightfl$/],
      [/^susp(pos|travel)?fr$/, /^rideheightfr$/],
      [/^susp(pos|travel)?rl$/, /^rideheightrl$/],
      [/^susp(pos|travel)?rr$/, /^rideheightrr$/],
    ]);
    const chSlip = wheelChans([
      [/^(wheel)?slip(ratio)?fl$/],
      [/^(wheel)?slip(ratio)?fr$/],
      [/^(wheel)?slip(ratio)?rl$/],
      [/^(wheel)?slip(ratio)?rr$/],
    ]);

    // Fallback to LAP_BEACON channel if .ldx didn't supply beacons
    if (beaconsS.length === 0 && chBeacon) {
      let prev = chBeacon.values[0];
      for (let i = 1; i < chBeacon.values.length; i++) {
        const cur = chBeacon.values[i];
        if (prev < 0.5 && cur >= 0.5) {
          const ts = i / chBeacon.freq;
          if (beaconsS.length === 0 || ts - beaconsS[beaconsS.length - 1] > 5) {
            beaconsS.push(ts);
          }
        }
        prev = cur;
      }
    }

    // Build lap intervals [startS, endS]
    const intervals: Array<{ startS: number; endS: number }> = [];
    if (beaconsS.length === 0) {
      intervals.push({ startS: 0, endS: parsed.durationS });
    } else {
      const filtered = beaconsS.filter((t) => t > 0.5 && t < parsed.durationS - 0.5);
      const pts = [0, ...filtered, parsed.durationS];
      for (let i = 0; i < pts.length - 1; i++) {
        if (pts[i + 1] - pts[i] >= 5) {
          intervals.push({ startS: pts[i], endS: pts[i + 1] });
        }
      }
      if (intervals.length === 0) intervals.push({ startS: 0, endS: parsed.durationS });
    }

    // Determine uniform sample rate (clamped 20–100 Hz)
    const maxChanFreq = Math.max(20, ...parsed.channels.map((c) => c.freq));
    const sampleRateHz = Math.max(20, Math.min(100, Math.min(maxChanFreq, 60)));
    const dt = 1 / sampleRateHz;

    const mappedSet = new Set<MotecChannel>(
      [
        chSpeed, chThr, chBrk, chClt, chHb, chStr, chGear, chRpm, chGx, chGy, chGz, chYaw,
        chAbs, chTc, chFuel, chDist, chLat, chLon, chAlt, chBeacon,
        ...chTyreT, ...chTyreP, ...chBrakeT, ...chSusp, ...chSlip,
      ].filter((c): c is MotecChannel => Boolean(c))
    );

    const extraChans: MotecChannel[] = [];
    const disc = createDynamicChannelDiscovery();
    for (const ch of parsed.channels) {
      if (mappedSet.has(ch) || !shouldConsiderExtraChannel(ch.name)) continue;
      if (extraChans.length >= 8) break;
      extraChans.push(ch);
      const step = Math.max(1, Math.floor(ch.values.length / 200));
      for (let i = 0; i < ch.values.length; i += step) {
        const v = ch.values[i];
        if (Number.isFinite(v)) recordExtraChannelSample(disc, ch.name, v, String(round2(v)), false);
      }
    }
    const { dynamic: extraMeta, constants: autoConstants } = selectExtraChannels(disc, 8);
    const activeExtraChans = extraChans.filter((c) => extraMeta.some((m) => m.key === c.name)).map((c) => {
      const m = extraMeta.find((em) => em.key === c.name)!;
      if (c.unit) m.unit = c.unit;
      return c;
    });

    // Normalize steering max to -1..1
    let maxSteerAbs = 1;
    if (chStr) {
      for (let i = 0; i < chStr.values.length; i++) {
        const a = Math.abs(chStr.values[i]);
        if (a > maxSteerAbs) maxSteerAbs = a;
      }
      if (maxSteerAbs <= 1.2) maxSteerAbs = 1;
    }

    const simInfo = detectMotecSim(parsed, file.name, ldxDetails);
    const trackCity = normalizeTrackName(parsed.venue || "Unknown Track", simInfo.sim);
    let carDisplay = parsed.vehicleId || parsed.vehicleType || "Unknown Car";
    let carClass = "";
    if (simInfo.sim === "acc") {
      const dec = decodeAccCar(carDisplay);
      carDisplay = dec.name;
      carClass = dec.carClass;
    }

    const hasGps = Boolean(chLat && chLon);
    let refLat = 0;
    let refLon = 0;
    if (hasGps && chLat && chLon) {
      refLat = chLat.values.find((v) => Math.abs(v) > 0.01) ?? 0;
      refLon = chLon.values.find((v) => Math.abs(v) > 0.01) ?? 0;
    }

    const maxGearObserved = chGear
      ? Math.max(5, Math.round(chGear.values.reduce((m, v) => (v > m && v < 12 ? v : m), 0)))
      : 6;
    const maxSpeedObserved = chSpeed
      ? Math.max(...Array.from({ length: Math.min(chSpeed.values.length, 5000) }, (_, i) =>
          convertUnit(Math.abs(chSpeed.values[Math.floor((i * chSpeed.values.length) / Math.min(chSpeed.values.length, 5000))]), chSpeed.unit, "kph")
        ))
      : 0;

    const caps: SessionCapabilities = {
      has_ers: false,
      has_aero_drs: false,
      has_overtake: false,
      has_abs_tc_channels: Boolean(chAbs || chTc),
      has_clutch: Boolean(chClt),
      has_handbrake: Boolean(chHb),
      has_tyre_temps: chTyreT.some(Boolean),
      has_tyre_pressures: chTyreP.some(Boolean),
      has_tyre_wear: false,
      has_brake_temps: chBrakeT.some(Boolean),
      has_suspension: chSusp.some(Boolean),
      has_slip: chSlip.some(Boolean),
      has_terrain: false,
      has_fuel: Boolean(chFuel),
      fuel_unit: "L",
      has_gps: true,
      gps_reconstructed: !hasGps,
      has_elevation: Boolean(chAlt),
      has_yaw: Boolean(chYaw),
      max_gear: maxGearObserved,
      ...(extraMeta.length > 0 ? { extra_channels: extraMeta } : {}),
    };

    const p95LatG = chGy
      ? (() => {
          const vals = Array.from({ length: Math.min(chGy.values.length, 1000) }, (_, i) =>
            Math.abs(chGy.values[Math.floor((i * chGy.values.length) / Math.min(chGy.values.length, 1000))])
          ).sort((a, b) => a - b);
          return vals[Math.floor(vals.length * 0.95)] ?? 0;
        })()
      : 0;

    const sessionFormat = simInfo.sim === "rbr" ? "stage" : "circuit";
    const discipline: RacingDiscipline = inferDisciplineFromTelemetry({
      carId: carDisplay,
      sim: simInfo.sim,
      caps,
      maxSpeedKph: maxSpeedObserved,
      p95LatG,
      sessionFormat,
    });

    // Estimate track length from max integrated distance across laps
    const lapLengths: number[] = [];
    const laps: LapSummary[] = [];
    const traces: LapTraceBundle[] = [];
    const fullLaps60Hz: FullLapTrace60Hz[] = [];
    let bestLapTime = Infinity;
    let bestLapIdx = -1;

    const rawLapData = intervals.map((iv) => {
      const n = Math.max(2, Math.floor((iv.endS - iv.startS) / dt));
      const d: number[] = [];
      const t: number[] = [];
      const spd: number[] = [];
      const gy: number[] = [];
      const yawArr: number[] = [];
      const xRaw: number[] = [];
      const yRaw: number[] = [];
      let accumD = 0;
      const distStart = chDist ? sampleAt(chDist, iv.startS) : 0;

      for (let i = 0; i < n; i++) {
        const ts = iv.startS + i * dt;
        const s = chSpeed ? Math.max(0, convertUnit(sampleAt(chSpeed, ts), chSpeed.unit, "kph")) : 0;
        if (i > 0) accumD += (s / MS_TO_KPH) * dt;
        const dVal = chDist ? Math.max(0, sampleAt(chDist, ts) - distStart) : accumD;
        d.push(dVal > 0 || !chDist ? dVal : accumD);
        t.push(i * dt);
        spd.push(s);
        gy.push(chGy ? sampleAt(chGy, ts) : 0);
        yawArr.push(
          chYaw
            ? chYaw.unit.toLowerCase().includes("rad")
              ? sampleAt(chYaw, ts)
              : sampleAt(chYaw, ts) / RAD_TO_DEG
            : 0
        );
        if (hasGps && chLat && chLon) {
          const lat = sampleAt(chLat, ts);
          const lon = sampleAt(chLon, ts);
          xRaw.push((lon - refLon) * (Math.PI / 180) * EARTH_RADIUS_M * Math.cos(refLat * (Math.PI / 180)));
          yRaw.push((lat - refLat) * (Math.PI / 180) * EARTH_RADIUS_M);
        }
      }
      const len = d[d.length - 1] || 0;
      lapLengths.push(len);
      return { iv, n, d, t, spd, gy, yawArr, xRaw, yRaw, len };
    });

    const trackLengthM = Math.round(Math.max(...lapLengths, 100));

    rawLapData.forEach((ld, idx) => {
      const lapNumber = idx + 1;
      const coveragePct = trackLengthM > 0 ? round1(Math.min(100, (ld.len / trackLengthM) * 100)) : 100;
      const isPartial = intervals.length > 1 && coveragePct < 95;
      const lapTimeS = round3(ld.iv.endS - ld.iv.startS);
      const isValid = !isPartial && lapTimeS > 10;

      let xyX = ld.xRaw;
      let xyY = ld.yRaw;
      if (!hasGps) {
        const res = reconstructTrackMapXY(
          ld.spd,
          ld.gy,
          chYaw ? ld.yawArr : null,
          ld.t,
          sessionFormat === "circuit" && !isPartial
        );
        xyX = res.x;
        xyY = res.y;
      }

      const full = createEmptyFullLapTrace(lapNumber, sampleRateHz, caps);
      const tracePoints: TracePoint[] = [];
      let maxSpd = 0;
      let tyreTempSum = 0;
      let tyreTempCount = 0;
      let maxTyreTemp = 0;

      const pctScaleForChannel = (ch: MotecChannel | null | undefined): number => {
        if (!ch) return 1;
        if ((ch.unit || "").includes("%")) return 1;
        let maxVal = 0;
        for (let k = 0; k < ch.values.length; k++) {
          const v = ch.values[k];
          if (Number.isFinite(v) && v > maxVal) maxVal = v;
        }
        return maxVal > 1.2 ? 1 : 100;
      };
      const thrScale = pctScaleForChannel(chThr);
      const brkScale = pctScaleForChannel(chBrk);
      const cltScale = pctScaleForChannel(chClt);
      const hbScale = pctScaleForChannel(chHb);

      for (let i = 0; i < ld.n; i++) {
        const ts = ld.iv.startS + i * dt;
        const s = ld.spd[i];
        if (s > maxSpd) maxSpd = s;
        const thrRaw = chThr ? sampleAt(chThr, ts) : 0;
        const brkRaw = chBrk ? sampleAt(chBrk, ts) : 0;
        const thr = Math.max(0, Math.min(100, thrRaw * thrScale));
        const brk = Math.max(0, Math.min(100, brkRaw * brkScale));
        const str = chStr ? Math.max(-1, Math.min(1, sampleAt(chStr, ts) / maxSteerAbs)) : 0;
        const g = chGear ? Math.round(sampleAt(chGear, ts)) : 0;
        const rpm = chRpm ? Math.round(sampleAt(chRpm, ts)) : 0;
        const gx = chGx ? sampleAt(chGx, ts) : 0;
        const gy = ld.gy[i];
        const gz = chGz ? sampleAt(chGz, ts) : 0;
        const cltRaw = chClt ? sampleAt(chClt, ts) : 0;
        const clt = Math.max(0, Math.min(100, cltRaw * cltScale));
        const hbRaw = chHb ? sampleAt(chHb, ts) : 0;
        const hb = Math.max(0, Math.min(100, hbRaw * hbScale));
        const absV = chAbs ? sampleAt(chAbs, ts) : 0;
        const tcV = chTc ? sampleAt(chTc, ts) : 0;
        const zV = chAlt ? sampleAt(chAlt, ts) : 0;
        const yawDeg = chYaw ? convertUnit(sampleAt(chYaw, ts), chYaw.unit, "deg") : 0;

        full.d.push(round1(ld.d[i]));
        full.t.push(round3(ld.t[i]));
        full.spd.push(round1(s));
        full.thr.push(round1(thr));
        full.brk.push(round1(brk));
        full.str.push(round3(str));
        full.g.push(g);
        full.rpm.push(rpm);
        full.ers.push(0);
        full.ers_mode.push(0);
        full.aero.push(0);
        full.ot.push(0);
        full.gx.push(round2(gx));
        full.gy.push(round2(gy));
        full.x.push(round1(xyX[i] ?? 0));
        full.y.push(round1(xyY[i] ?? 0));

        let psiSum = 0;
        let psiCount = 0;
        let btSum = 0;
        let btCount = 0;

        for (let w = 0; w < 4; w++) {
          const sl = chSlip[w] ? sampleAt(chSlip[w], ts) : 0;
          const tt = chTyreT[w] ? convertUnit(sampleAt(chTyreT[w], ts), chTyreT[w]!.unit, "c") : 0;
          full.slip[w].push(round3(sl));
          full.tyre_t[w].push(round1(tt));
          full.terrain[w].push(0);
          if (tt > 10 && tt < 250) {
            tyreTempSum += tt;
            tyreTempCount++;
            if (tt > maxTyreTemp) maxTyreTemp = tt;
          }
          if (full.tyre_p && chTyreP[w]) {
            const pPsi = round1(convertUnit(sampleAt(chTyreP[w], ts), chTyreP[w]!.unit, "psi"));
            full.tyre_p[w].push(pPsi);
            if (pPsi > 0) {
              psiSum += pPsi;
              psiCount++;
            }
          } else if (full.tyre_p) {
            full.tyre_p[w].push(0);
          }
          if (full.brake_t && chBrakeT[w]) {
            const btC = round1(convertUnit(sampleAt(chBrakeT[w], ts), chBrakeT[w]!.unit, "c"));
            full.brake_t[w].push(btC);
            if (btC > 0) {
              btSum += btC;
              btCount++;
            }
          } else if (full.brake_t) {
            full.brake_t[w].push(0);
          }
          if (full.susp && chSusp[w]) {
            full.susp[w].push(round1(convertUnit(sampleAt(chSusp[w], ts), chSusp[w]!.unit, "mm")));
          } else if (full.susp) {
            full.susp[w].push(0);
          }
        }

        if (full.clt) full.clt.push(round1(clt));
        if (full.hb) full.hb.push(round1(hb));
        if (full.abs) full.abs.push(round2(absV));
        if (full.tc) full.tc.push(round2(tcV));
        if (full.z) full.z.push(round1(zV));
        if (full.yaw) full.yaw.push(round1(yawDeg));
        if (full.gz) full.gz.push(round2(gz));

        const extraPt: Record<string, number> = {};
        if (full.extra_channels) {
          for (const ec of activeExtraChans) {
            const val = round2(sampleAt(ec, ts));
            full.extra_channels[ec.name].push(val);
            extraPt[ec.name] = val;
          }
        }

        const avgPsi = caps.has_tyre_pressures && psiCount > 0 ? round1(psiSum / psiCount) : undefined;
        const avgBt = caps.has_brake_temps && btCount > 0 ? round1(btSum / btCount) : undefined;
        const isHi = brk >= 5 || Math.abs(str) >= 0.08 || Math.abs(gy) >= 0.9 || absV > 0.01 || tcV > 0.01 ? 1 : 0;
        tracePoints.push({
          d: round1(ld.d[i]),
          t: round3(ld.t[i]),
          spd: round1(s),
          thr: round1(thr),
          brk: round1(brk),
          str: round3(str),
          g,
          rpm,
          ers: 0,
          aero: 0,
          ot: 0,
          gx: round2(gx),
          gy: round2(gy),
          x: round1(xyX[i] ?? 0),
          y: round1(xyY[i] ?? 0),
          hi: isHi,
          ...(caps.has_clutch ? { clt: round1(clt) } : {}),
          ...(caps.has_handbrake ? { hb: round1(hb) } : {}),
          ...(caps.has_abs_tc_channels ? { abs: round2(absV), tc: round2(tcV) } : {}),
          ...(caps.has_elevation ? { z: round1(zV) } : {}),
          ...(caps.has_yaw ? { yaw: round1(yawDeg) } : {}),
          ...(avgPsi !== undefined ? { tp: avgPsi } : {}),
          ...(avgBt !== undefined ? { bt: avgBt } : {}),
          ...(Object.keys(extraPt).length > 0 ? { extra: extraPt } : {}),
        });
      }

      full.sample_count = full.d.length;
      const inputMetrics = computeLapInputMetricsFrom60Hz(full);
      const discMetrics = computeLapDisciplineMetrics(full, caps, discipline, trackLengthM);
      const corners = detectLapCorners60Hz(full, trackLengthM, trackCity, {
        discipline,
        capabilities: caps,
      });

      const lapSummary: LapSummary = {
        lap_number: lapNumber,
        lap_time_s: lapTimeS,
        is_valid: isValid,
        is_partial: isPartial,
        is_best: false,
        coverage_pct: coveragePct,
        compound: "Unknown",
        tyre_age: 0,
        fuel_start_kg: chFuel ? round2(sampleAt(chFuel, ld.iv.startS)) : 0,
        fuel_end_kg: chFuel ? round2(sampleAt(chFuel, ld.iv.endS)) : 0,
        wear_fl_pct: 0,
        wear_fr_pct: 0,
        wear_rl_pct: 0,
        wear_rr_pct: 0,
        max_speed_kph: round1(maxSpd),
        avg_tyre_temp_c: tyreTempCount > 0 ? round1(tyreTempSum / tyreTempCount) : 0,
        max_tyre_temp_c: round1(maxTyreTemp),
        ers_end_pct: 0,
        pos_end: 0,
        lockup_events: corners.filter((c) => (c.lockup_wheels?.length ?? 0) > 0).length,
        wheelspin_events: corners.filter((c) => (c.wheelspin_wheels?.length ?? 0) > 0).length,
        corner_metrics: corners,
        input_metrics: inputMetrics,
        discipline_metrics: discMetrics,
      };

      if (isValid && lapTimeS < bestLapTime) {
        bestLapTime = lapTimeS;
        bestLapIdx = laps.length;
      }

      laps.push(lapSummary);
      traces.push({
        lap_number: lapNumber,
        points: downsampleLapTrace(tracePoints, trackLengthM > 8000 ? 1000 : 650),
      });
      fullLaps60Hz.push(full);
    });

    if (bestLapIdx >= 0) laps[bestLapIdx].is_best = true;

    const recordedAt = parseMotecDate(parsed.date, parsed.time);
    const constantGroups: Record<string, Record<string, string>> = {};
    if (Object.keys(autoConstants).length > 0) {
      constantGroups["Auto-Discovered Parameters"] = autoConstants;
    }

    let sessionType = sessionFormat === "stage" ? "STAGE" : "PRACTICE";
    let gameModeLabel = parsed.sessionName || (sessionFormat === "stage" ? "Stage" : "Practice");
    let sessionConfidence: "high" | "medium" | "low" = ldxFile ? "medium" : "low";
    let classificationBasis = "No explicit session metadata or filename hint (defaulted to Practice)";
    if (sessionFormat !== "stage") {
      const hintCandidates: Array<{ label: string; text?: string }> = [
        { label: "MoTeC Session", text: parsed.sessionName },
        { label: ".ldx Session", text: ldxDetails["Session"] },
        { label: ".ldx Event", text: ldxDetails["Event"] },
        { label: "MoTeC Event", text: parsed.eventName },
        { label: "MoTeC Short Comment", text: parsed.shortComment },
        { label: "MoTeC Event Comment", text: parsed.eventComment },
        { label: "Filename", text: file.name },
      ];
      for (const cand of hintCandidates) {
        if (!cand.text) continue;
        const hint = extractSessionTypeHintFromText(cand.text, simInfo.sim);
        if (hint) {
          sessionType = hint.sessionType;
          gameModeLabel = hint.gameModeLabel;
          sessionConfidence = "high";
          classificationBasis = `${cand.label} hint ("${hint.matchedToken}")`;
          break;
        }
      }
    } else {
      classificationBasis = "Stage format telemetry";
    }

    const totalDrivingTimeS = round1(laps.reduce((s, l) => s + l.lap_time_s, 0));
    const isRace = isRaceSessionType(sessionType);
    const completionStatus = isRace
      ? "Unconfirmed Finish — MoTeC .ld logs stint channels up to the Telemetry Laps cap and does not include checkered-flag/finish telemetry (verify with driver)"
      : `Non-Race Session (${gameModeLabel}) — Practice/Qualifying/Stint Only (NOT a race finish)`;
    constantGroups["Session & Rules"] = {
      "Session Type": `${sessionType} (${gameModeLabel})`,
      "Completion Status": completionStatus,
      "Recorded Driving Time": `${formatDurationHuman(totalDrivingTimeS)} (${laps.length} recorded ${sessionFormat === "stage" ? "run" : "lap"}${laps.length === 1 ? "" : "s"})`,
      "Classification Basis": classificationBasis,
    };

    const basePayload: Omit<ParsedSessionPayload, "preamble_text"> = {
      sim: simInfo.sim,
      game_display_name: simInfo.display,
      filename: file.name,
      car_id: carDisplay,
      track_raw: parsed.venue || trackCity,
      track_city: trackCity,
      track_length_m: trackLengthM,
      regulation_year: "",
      discipline,
      car_class: carClass || undefined,
      session_format: sessionFormat,
      surface_type: "tarmac",
      sample_rate_hz: sampleRateHz,
      capabilities: caps,
      session_type: sessionType,
      session_confidence: sessionConfidence,
      session_reason: `${simInfo.display} · ${parsed.channels.length} ch @ ${sampleRateHz} Hz${ldxFile ? " + .ldx beacons" : " (no .ldx)"} · ${classificationBasis}`,
      game_mode_label: gameModeLabel,
      recorded_at: recordedAt,
      weather: "Dry",
      track_temp_c: 0,
      air_temp_c: 0,
      best_lap_s: bestLapIdx >= 0 ? bestLapTime : null,
      valid_lap_count: laps.filter((l) => l.is_valid).length,
      total_lap_count: laps.length,
      constant_groups: constantGroups,
      assists: {},
      setup: {},
      events: [],
      laps,
      traces,
      trace_resolution: "60hz",
      source_file_size: file.size,
    };

    return {
      payload: { ...basePayload, preamble_text: buildSessionPreamble(basePayload) },
      fullLaps60Hz,
    };
  }
}
