import { describe, expect, it } from "vitest";
import { parseTelemetryFile } from "../src/telemetry/registry";
import {
  decodeWrcPacket,
  WRC_CSV_COLUMNS,
  WRC_PACKET_MIN_BYTES,
} from "../tools/wrc-udp-recorder.mjs";

function makeWrcPacket(overrides: Partial<Record<string, number>> = {}): ArrayBuffer {
  const buf = new ArrayBuffer(WRC_PACKET_MIN_BYTES);
  const dv = new DataView(buf);
  let off = 0;
  const u64 = (v: bigint) => { dv.setBigUint64(off, v, true); off += 8; };
  const f32 = (v: number) => { dv.setFloat32(off, v, true); off += 4; };
  const f64 = (v: number) => { dv.setFloat64(off, v, true); off += 8; };
  const u8 = (v: number) => { dv.setUint8(off, v); off += 1; };

  u64(101n); // packet_uid
  f32(overrides.game_total_time ?? 12.5);
  f32(0.016);
  u64(750n); // frame_count
  f32(0.5); f32(6000); f32(8000); u8(1); // shiftlights
  u8(overrides.gear ?? 3); u8(0); u8(0); u8(5); // gears
  f32(overrides.speed ?? 30); // m/s (108 kph)
  f32(overrides.speed ?? 30);
  f32(10); f32(100); f32(200); // pos x/y/z
  f32(28); f32(0); f32(10); // vel x/y/z (angled drift)
  f32(0); f32(9.80665); f32(-9.80665); // accel x/y/z (-1G longitudinal braking)
  f32(1); f32(0); f32(0); // left
  f32(0); f32(0); f32(1); // forward
  f32(0); f32(1); f32(0); // up
  f32(0.02); f32(0.02); f32(0.03); f32(0.03); // hub pos bl/br/fl/fr
  f32(0); f32(0); f32(0); f32(0); // hub vel
  f32(34); f32(34); f32(30); f32(30); // cp forward speed bl/br/fl/fr
  f32(220); f32(225); f32(310); f32(315); // brake temp
  f32(8500); f32(1000); f32(6500); // rpm max/idle/cur
  f32(0.8); f32(0.2); f32(0.1); f32(-0.3); f32(0.75); // thr/brk/clt/str/hb
  f32(overrides.stage_current_time ?? 45.2);
  f64(overrides.stage_current_distance ?? 1234.5);
  f64(overrides.stage_length ?? 16895);

  return buf;
}

describe("EA Sports WRC UDP recorder & stage CSV parser", () => {
  it("decodes binary EA Sports WRC UDP packets accurately", () => {
    const pkt = decodeWrcPacket(new Uint8Array(makeWrcPacket()));
    expect(pkt.packet_uid).toBe("101");
    expect(pkt.vehicle_gear_index).toBe(3);
    expect(pkt.vehicle_speed).toBeCloseTo(30, 2);
    expect(pkt.vehicle_handbrake).toBeCloseTo(0.75, 2);
    expect(pkt.stage_current_distance).toBeCloseTo(1234.5, 1);
    expect(pkt.stage_length).toBeCloseTo(16895, 1);
  });

  it("parses WRC stage CSV with local-frame G's, drift slip angle, wheel slip, jumps, stage hints, and multi-attempt split", async () => {
    const lines: string[] = [
      "# sim=ea_wrc",
      "# car=Toyota GR Yaris Rally1",
      "# car_class=Rally1",
      "# stage_length=16895", // matches Col de Turini hint when # stage is omitted!
      WRC_CSV_COLUMNS.join(","),
    ];

    const pushRow = (t: number, d: number, spd: number, hb: number, az: number, elev: number, brk: number, thr: number, str: number) => {
      lines.push(
        [
          "1", t.toFixed(3), t.toFixed(3), d.toFixed(1), "16895",
          spd.toFixed(2), spd.toFixed(2), "3", "5", "6200", "8500",
          thr.toFixed(2), brk.toFixed(2), "0", str.toFixed(2), hb.toFixed(2),
          (d * 0.8).toFixed(1), elev.toFixed(1), (d * 0.4).toFixed(1),
          "12", "0", (spd * 0.8).toFixed(1), // angled vel -> non-zero yaw slip
          "5.0", az.toFixed(2), (-brk * 9.80665).toFixed(2),
          "1", "0", "0", // left
          "0", "0", "1", // forward
          "0", "1", "0", // up
          "0.03", "0.03", "0.04", "0.04", // susp m
          (spd * 1.15).toFixed(2), (spd * 1.15).toFixed(2), spd.toFixed(2), spd.toFixed(2), // rear slip
          "210", "215", "300", "305",
        ].join(",")
      );
    };

    // Attempt 1 (partial -> restarts after 500m)
    for (let i = 0; i < 30; i++) {
      pushRow(i * 0.2, i * 20, 28, 0, 9.80665, 100 + i * 0.5, 0, 1, 0);
    }
    // Attempt 2 (restarts at 0m, includes jump, hairpin w/ handbrake, LFB overlap, climb)
    for (let i = 0; i < 60; i++) {
      const d = i * 25;
      const inCorner = i >= 20 && i <= 32;
      const inAir = i >= 40 && i <= 44;
      pushRow(
        i * 0.2,
        d,
        inCorner ? 14 : 32,
        inCorner && i >= 22 && i <= 25 ? 0.9 : 0,
        inAir ? 1.0 : 9.80665, // negative gz airtime
        100 + i * 1.2,
        inCorner ? 0.6 : 0,
        inCorner ? 0.4 : 1,
        inCorner ? 0.45 : 0
      );
    }

    const file = new File([lines.join("\n")], "WRC-test.csv", { type: "text/csv" });
    const { payload, fullLaps60Hz } = await parseTelemetryFile({ file });

    expect(payload.sim).toBe("ea_wrc");
    expect(payload.discipline).toBe("rally");
    expect(payload.session_format).toBe("stage");
    expect(payload.track_city).toBe("Col de Turini"); // matched from stage_length hint!
    expect(payload.surface_type).toBe("mixed");
    expect(payload.capabilities?.has_tyre_temps).toBe(false);
    expect(payload.capabilities?.has_tyre_wear).toBe(false);
    expect(payload.capabilities?.has_handbrake).toBe(true);
    expect(payload.capabilities?.has_elevation).toBe(true);
    expect(payload.capabilities?.has_yaw).toBe(true);
    expect(payload.laps).toHaveLength(2); // split on restart
    const run2 = payload.laps[1];
    expect(run2.discipline_metrics?.handbrake_events).toBeGreaterThanOrEqual(1);
    expect(run2.discipline_metrics?.jump_count).toBeGreaterThanOrEqual(1);
    expect(run2.discipline_metrics?.elevation_gain_m).toBeGreaterThan(20);
    expect(run2.discipline_metrics?.max_slip_angle_deg).toBeGreaterThan(10);
    expect(run2.input_metrics?.pedal_overlap_ms).toBeGreaterThan(0); // intentional LFB preserved!
    expect(fullLaps60Hz[1].version).toBe(2);
  });

  it("parses trailing # stage_finished=1 marker into Session & Rules Completion Status", async () => {
    const lines: string[] = [
      "# sim=ea_wrc",
      "# stage_length=1000",
      WRC_CSV_COLUMNS.join(","),
    ];
    for (let i = 0; i < 15; i++) {
      lines.push(
        [
          String(i + 1), (i * 0.5).toFixed(3), (i * 0.5).toFixed(3), (i * 71.5).toFixed(1), "1000",
          "25", "25", "3", "5", "6000", "8500",
          "1", "0", "0", "0", "0",
          (i * 71.5).toFixed(1), "0", "0",
          "25", "0", "0",
          "0", "9.8", "0",
          "1", "0", "0",
          "0", "0", "1",
          "0", "1", "0",
          "0", "0", "0", "0",
          "25", "25", "25", "25",
          "200", "200", "250", "250",
        ].join(",")
      );
    }
    lines.push("# stage_finished=1");

    const file = new File([lines.join("\n")], "WRC-finished.csv", { type: "text/csv" });
    const { payload } = await parseTelemetryFile({ file });
    expect(payload.constant_groups["Session & Rules"]["Finish Marker"]).toBe("Observed (recorder)");
    expect(payload.constant_groups["Session & Rules"]["Completion Status"]).toContain("Stage Finished");
    expect(payload.preamble_text).toContain("Completion Status: Stage Finished");
  });
});
