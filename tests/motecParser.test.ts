import { describe, expect, it } from "vitest";
import { MotecLdAdapter, parseMotecLdBuffer, parseMotecLdxBeacons } from "../src/telemetry/motecParser";
import { parseTelemetryFile } from "../src/telemetry/registry";

function writeCStr(bytes: Uint8Array, offset: number, str: string, maxLen: number) {
  for (let i = 0; i < Math.min(str.length, maxLen - 1); i++) {
    bytes[offset + i] = str.charCodeAt(i);
  }
}

function encodeFloat16(val: number): number {
  const f32 = new Float32Array([val]);
  const u32 = new Uint32Array(f32.buffer)[0];
  const sign = (u32 >> 16) & 0x8000;
  let exp = ((u32 >> 23) & 0xff) - 127 + 15;
  const mant = u32 & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | (mant >> 13);
}

interface SynthChan {
  name: string;
  shortName: string;
  unit: string;
  freq: number;
  kind: "f32" | "f16" | "i16";
  scale?: number;
  decPlaces?: number;
  mul?: number;
  shift?: number;
  data: number[];
}

function buildSyntheticMotecLd(opts: {
  venue: string;
  vehicle: string;
  comment: string;
  channels: SynthChan[];
}): ArrayBuffer {
  const headerSize = 1800;
  const chanHdrSize = 124;
  const metaStart = headerSize;
  const dataStart = metaStart + opts.channels.length * chanHdrSize;

  let totalDataBytes = 0;
  for (const ch of opts.channels) {
    const elemSize = ch.kind === "f32" ? 4 : 2;
    totalDataBytes += ch.data.length * elemSize;
  }

  const buf = new ArrayBuffer(dataStart + totalDataBytes);
  const dv = new DataView(buf);
  const bytes = new Uint8Array(buf);

  dv.setUint32(0, 0x40, true);
  dv.setUint32(8, metaStart, true);
  dv.setUint32(12, dataStart, true);
  dv.setUint16(86, opts.channels.length, true);
  writeCStr(bytes, 94, "22/12/2026", 16);
  writeCStr(bytes, 126, "14:30:00", 16);
  writeCStr(bytes, 158, "Jeff", 64);
  writeCStr(bytes, 222, opts.vehicle, 64);
  writeCStr(bytes, 350, opts.venue, 64);
  writeCStr(bytes, 1572, opts.comment, 64);

  let dataOff = dataStart;
  opts.channels.forEach((ch, idx) => {
    const ptr = metaStart + idx * chanHdrSize;
    const prevPtr = idx > 0 ? metaStart + (idx - 1) * chanHdrSize : 0;
    const nextPtr = idx < opts.channels.length - 1 ? metaStart + (idx + 1) * chanHdrSize : 0;
    const elemSize = ch.kind === "f32" ? 4 : 2;
    const dtypeA = ch.kind === "i16" ? 0x05 : 0x07;

    dv.setUint32(ptr + 0, prevPtr, true);
    dv.setUint32(ptr + 4, nextPtr, true);
    dv.setUint32(ptr + 8, dataOff, true);
    dv.setUint32(ptr + 12, ch.data.length, true);
    dv.setUint16(ptr + 18, dtypeA, true);
    dv.setUint16(ptr + 20, elemSize, true);
    dv.setUint16(ptr + 22, ch.freq, true);
    dv.setInt16(ptr + 24, ch.shift ?? 0, true);
    dv.setInt16(ptr + 26, ch.mul ?? 1, true);
    dv.setInt16(ptr + 28, ch.scale ?? 1, true);
    dv.setInt16(ptr + 30, ch.decPlaces ?? 0, true);
    writeCStr(bytes, ptr + 32, ch.name, 32);
    writeCStr(bytes, ptr + 64, ch.shortName, 8);
    writeCStr(bytes, ptr + 72, ch.unit, 12);

    for (let i = 0; i < ch.data.length; i++) {
      if (ch.kind === "f32") dv.setFloat32(dataOff + i * 4, ch.data[i], true);
      else if (ch.kind === "f16") dv.setUint16(dataOff + i * 2, encodeFloat16(ch.data[i]), true);
      else dv.setInt16(dataOff + i * 2, Math.round(ch.data[i]), true);
    }
    dataOff += ch.data.length * elemSize;
  });

  return buf;
}

describe("MoTeC .ld + .ldx parser", () => {
  it("parses binary float32/float16/int16 channels, .ldx beacons, reconstructed track map, and extra channels", async () => {
    const durationS = 100;
    const f20 = durationS * 20;
    const f10 = durationS * 10;

    const speedData = Array.from({ length: f20 }, (_, i) => {
      const t = i / 20;
      const inCorner = (t > 15 && t < 22) || (t > 65 && t < 72);
      return inCorner ? 110 : 210;
    });
    const thrData = Array.from({ length: f20 }, (_, i) => {
      const t = i / 20;
      return (t > 14 && t < 20) || (t > 64 && t < 70) ? 0 : 100;
    });
    const brkData = Array.from({ length: f20 }, (_, i) => {
      const t = i / 20;
      return (t > 14 && t < 18) || (t > 64 && t < 68) ? 90 : 0;
    });
    const strData = Array.from({ length: f20 }, (_, i) => {
      const t = i / 20;
      return (t > 15 && t < 22) || (t > 65 && t < 72) ? 0.35 : 0;
    });
    const latGData = Array.from({ length: f20 }, (_, i) => {
      const t = i / 20;
      return (t > 15 && t < 22) || (t > 65 && t < 72) ? 1.6 : 0;
    });
    const absData = Array.from({ length: f20 }, (_, i) => {
      const t = i / 20;
      return (t > 15 && t < 17) ? 1 : 0;
    });
    const psiData = Array.from({ length: f10 }, () => 185); // 1.85 bar * scale 100 -> 26.8 PSI
    const boostData = Array.from({ length: f10 }, (_, i) => 0.4 + Math.sin(i / 5) * 0.8);

    const buf = buildSyntheticMotecLd({
      venue: "imola",
      vehicle: "bmw_m4_gt3",
      comment: "Assetto Corsa Competizione MoTeC Log",
      channels: [
        { name: "Ground Speed", shortName: "SPD", unit: "km/h", freq: 20, kind: "f32", data: speedData },
        { name: "Throttle", shortName: "THR", unit: "%", freq: 20, kind: "f16", data: thrData },
        { name: "Brake", shortName: "BRK", unit: "%", freq: 20, kind: "f16", data: brkData },
        { name: "Steer Angle", shortName: "STR", unit: "", freq: 20, kind: "f32", data: strData },
        { name: "G Force Lat", shortName: "LAT", unit: "g", freq: 20, kind: "f32", data: latGData },
        { name: "ABS Active", shortName: "ABS", unit: "", freq: 20, kind: "i16", data: absData },
        { name: "Tyre Press FL", shortName: "TPFL", unit: "bar", freq: 10, kind: "i16", scale: 100, data: psiData },
        { name: "Turbo Boost", shortName: "BST", unit: "bar", freq: 10, kind: "f32", data: boostData },
      ],
    });

    const parsedRaw = parseMotecLdBuffer(buf);
    expect(parsedRaw.venue).toBe("imola");
    expect(parsedRaw.channels).toHaveLength(8);
    expect(parsedRaw.channels[6].values[0]).toBeCloseTo(1.85, 2);

    const ldxXml = `<?xml version="1.0"?><LDXFile><Markers><Marker Time="50000000"/></Markers></LDXFile>`;
    const beacons = parseMotecLdxBeacons(ldxXml);
    expect(beacons.beaconsS).toEqual([50]);

    const ldFile = new File([buf], "imola-gt3.ld", { type: "application/octet-stream" });
    const ldxFile = new File([ldxXml], "imola-gt3.ldx", { type: "text/xml" });

    const { payload, fullLaps60Hz } = await parseTelemetryFile({
      file: ldFile,
      companionFiles: [ldxFile],
    });

    expect(payload.sim).toBe("acc");
    expect(payload.discipline).toBe("gt");
    expect(payload.regulation_year).toBe("");
    expect(payload.track_city).toBe("Imola");
    expect(payload.car_id).toBe("BMW M4 GT3");
    expect(payload.car_class).toBe("GT3");
    expect(payload.laps).toHaveLength(2);
    expect(payload.capabilities?.gps_reconstructed).toBe(true);
    expect(payload.capabilities?.has_abs_tc_channels).toBe(true);
    expect(payload.capabilities?.has_tyre_pressures).toBe(true);
    expect(payload.capabilities?.extra_channels?.some((e) => e.key === "Turbo Boost")).toBe(true);
    expect(payload.laps[0].discipline_metrics?.avg_tyre_psi?.[0]).toBeCloseTo(26.8, 0);
    expect(payload.traces[0].points.some((p) => (p.tp ?? 0) > 20)).toBe(true);
    expect(payload.session_reason).toContain("+ .ldx");
    expect(fullLaps60Hz[0].version).toBe(2);
  });

  it("handles .ld files without a companion .ldx as a single run", async () => {
    const adapter = new MotecLdAdapter();
    const buf = buildSyntheticMotecLd({
      venue: "Spa",
      vehicle: "Oreca 07 LMP2",
      comment: "Le Mans Ultimate",
      channels: [
        { name: "Speed", shortName: "SPD", unit: "m/s", freq: 20, kind: "f32", data: Array(400).fill(50) },
        { name: "Throttle", shortName: "THR", unit: "%", freq: 20, kind: "f32", data: Array(400).fill(100) },
      ],
    });
    const ldFile = new File([buf], "spa-lmp2.ld");
    const { payload } = await adapter.parseFile({ file: ldFile });
    expect(payload.sim).toBe("lmu");
    expect(payload.discipline).toBe("prototype");
    expect(payload.laps).toHaveLength(1);
    expect(payload.session_reason).toContain("(no .ldx)");
    expect(payload.laps[0].max_speed_kph).toBeCloseTo(180, 0);
  });

  it("classifies MoTeC .ld / .ldx sessions from sessionName, .ldx Session, and filename with honest Completion Status", async () => {
    const adapter = new MotecLdAdapter();
    const baseChannels: SynthChan[] = [
      { name: "Speed", shortName: "SPD", unit: "km/h", freq: 20, kind: "f32", data: Array(400).fill(180) },
      { name: "Throttle", shortName: "THR", unit: "%", freq: 20, kind: "f32", data: Array(400).fill(100) },
    ];

    const withEventSession = (sessionName: string): ArrayBuffer => {
      const base = buildSyntheticMotecLd({
        venue: "Monza",
        vehicle: "bmw_m4_gt3",
        comment: "Assetto Corsa Competizione",
        channels: baseChannels,
      });
      const eventOffset = base.byteLength;
      const extended = new ArrayBuffer(eventOffset + 1154);
      new Uint8Array(extended).set(new Uint8Array(base), 0);
      const dv = new DataView(extended);
      const bytes = new Uint8Array(extended);
      dv.setUint32(36, eventOffset, true);
      writeCStr(bytes, eventOffset + 64, sessionName, 64);
      return extended;
    };

    const qualiRes = await adapter.parseFile({
      file: new File([withEventSession("Qualifying")], "monza_log.ld"),
    });
    expect(qualiRes.payload.session_type).toBe("QUALIFYING");
    expect(qualiRes.payload.session_confidence).toBe("high");
    expect(qualiRes.payload.session_reason).toContain("(no .ldx)");
    expect(qualiRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Non-Race Session");

    const sprintBuf = buildSyntheticMotecLd({
      venue: "Monza",
      vehicle: "bmw_m4_gt3",
      comment: "Assetto Corsa Competizione",
      channels: baseChannels,
    });
    const sprintLdx = `<?xml version="1.0"?><LDXFile><Details><String Id="Session" Value="Sprint Cup"/></Details></LDXFile>`;
    const sprintRes = await adapter.parseFile({
      file: new File([sprintBuf], "monza_log.ld"),
      companionFiles: [new File([sprintLdx], "monza_log.ldx")],
    });
    expect(sprintRes.payload.session_type).toBe("SPRINT");
    expect(sprintRes.payload.session_confidence).toBe("high");
    expect(sprintRes.payload.session_reason).toContain("+ .ldx beacons");
    expect(sprintRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Unconfirmed Finish");

    const raceRes = await adapter.parseFile({
      file: new File([sprintBuf], "ACC_Spa_Race_1.ld"),
    });
    expect(raceRes.payload.session_type).toBe("RACE");
    expect(raceRes.payload.session_confidence).toBe("high");
    expect(raceRes.payload.constant_groups["Session & Rules"]?.["Completion Status"]).toContain("Telemetry Laps");
  });

  it("keeps 0..100% brake channel values like 1.0% unscaled instead of turning them into 100%", async () => {
    const adapter = new MotecLdAdapter();
    const brkData = Array.from({ length: 400 }, (_, i) => (i === 50 ? 1.0 : i >= 100 && i <= 150 ? 80.0 : 0.0));
    const buf = buildSyntheticMotecLd({
      venue: "Monza",
      vehicle: "bmw_m4_gt3",
      comment: "Assetto Corsa Competizione",
      channels: [
        { name: "Speed", shortName: "SPD", unit: "km/h", freq: 20, kind: "f32", data: Array(400).fill(180) },
        { name: "Throttle", shortName: "THR", unit: "%", freq: 20, kind: "f32", data: Array(400).fill(100) },
        // Deliberately omit "%" unit to verify max-value channel detection too
        { name: "Brake", shortName: "BRK", unit: "", freq: 20, kind: "f32", data: brkData },
      ],
    });
    const res = await adapter.parseFile({
      file: new File([buf], "monza_brk_pct.ld"),
    });
    expect(res.fullLaps60Hz[0].brk[50]).toBe(1);
    expect(res.fullLaps60Hz[0].brk[120]).toBe(80);
  });
});
