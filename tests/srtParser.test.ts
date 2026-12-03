import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { parseSrtStream } from "../src/telemetry/srtParser";

function fileToWebStream(filePath: string): ReadableStream<Uint8Array> {
  const nodeStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
}

const SAMPLE_DIR = "E:\\SRT Telemetry";
const hasRealSamples = fs.existsSync(SAMPLE_DIR);

describe("F1SrtAdapter streaming parser", () => {
  it("parses 2026 regulation Haas Zandvoort file", async () => {
    const filePath = path.join(SAMPLE_DIR, "F12026-1796246724669.csv");
    if (!hasRealSamples || !fs.existsSync(filePath)) return;

    const stat = fs.statSync(filePath);
    const result = await parseSrtStream(fileToWebStream(filePath), path.basename(filePath), stat.size);

    expect(result.track_city).toBe("Zandvoort");
    expect(result.car_id).toContain("Haas");
    expect(result.regulation_year).toBe("2026");
    expect(result.total_lap_count).toBeGreaterThan(0);
    expect(Object.keys(result.setup).length).toBeGreaterThan(5);
    expect(Object.keys(result.assists).length).toBeGreaterThan(3);
    expect(result.traces.length).toBe(result.laps.length);
  });

  it("parses 75MB 2025 regulation Aston Martin Melbourne file with corners & valid laps", async () => {
    const filePath = path.join(SAMPLE_DIR, "F12026-1794288380669.csv");
    if (!hasRealSamples || !fs.existsSync(filePath)) return;

    const stat = fs.statSync(filePath);
    const result = await parseSrtStream(fileToWebStream(filePath), path.basename(filePath), stat.size);

    expect(result.track_city).toBe("Melbourne");
    expect(result.car_id).toContain("Aston Martin");
    expect(result.regulation_year).toBe("2025");
    expect(result.valid_lap_count).toBeGreaterThanOrEqual(5);
    expect(result.best_lap_s).not.toBeNull();
    expect(result.best_lap_s!).toBeGreaterThan(75);
    expect(result.best_lap_s!).toBeLessThan(95);

    const bestLap = result.laps.find((l) => l.is_best);
    expect(bestLap).toBeDefined();
    expect(bestLap!.corner_metrics.length).toBeGreaterThan(4);

    const bestTrace = result.traces.find((t) => t.lap_number === bestLap!.lap_number);
    expect(bestTrace).toBeDefined();
    expect(bestTrace!.points.length).toBeGreaterThan(100);
    expect(bestTrace!.points.length).toBeLessThanOrEqual(650);
  }, 30000);

  it("parses 2024 regulation APXGP Mexico City file", async () => {
    const filePath = path.join(SAMPLE_DIR, "F12026-1795153832603.csv");
    if (!hasRealSamples || !fs.existsSync(filePath)) return;

    const stat = fs.statSync(filePath);
    const result = await parseSrtStream(fileToWebStream(filePath), path.basename(filePath), stat.size);

    expect(result.track_city).toBe("Mexico City");
    expect(result.car_id).toContain("APXGP");
    expect(result.regulation_year).toBe("2024");
    expect(result.preamble_text).toContain("Mexico City");
  }, 30000);
});
