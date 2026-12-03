import { describe, expect, it } from "vitest";
import { getTraceBundle, putTraceBundle } from "../src/worker/services/traceStorage";
import {
  scanFolderForNewTelemetry,
  type DirectoryHandleLike,
  type FileHandleLike,
} from "../src/client/folderSync";
import type { LapTraceBundle } from "../src/shared/types";

function createMockBucket() {
  const store = new Map<
    string,
    { body: ArrayBuffer; httpMetadata?: { contentType?: string; contentEncoding?: string } }
  >();
  return {
    store,
    bucket: {
      async put(
        key: string,
        value: ArrayBuffer | string,
        opts?: { httpMetadata?: { contentType?: string; contentEncoding?: string } }
      ) {
        const body =
          typeof value === "string"
            ? new TextEncoder().encode(value).buffer
            : value;
        store.set(key, { body, httpMetadata: opts?.httpMetadata });
      },
      async get(key: string) {
        const entry = store.get(key);
        if (!entry) return null;
        return {
          httpMetadata: entry.httpMetadata,
          async arrayBuffer() {
            return entry.body;
          },
        };
      },
    } as unknown as R2Bucket,
  };
}

function makeFakeFileHandle(name: string, size: number, lastModified: number): FileHandleLike {
  return {
    kind: "file",
    name,
    async getFile() {
      return {
        name,
        size,
        lastModified,
      } as unknown as File;
    },
  };
}

function makeFakeDir(
  name: string,
  entries: Array<FileHandleLike | DirectoryHandleLike>
): DirectoryHandleLike {
  return {
    kind: "directory",
    name,
    async *values() {
      for (const e of entries) yield e;
    },
    async queryPermission() {
      return "granted";
    },
    async requestPermission() {
      return "granted";
    },
  };
}

describe("traceStorage gzip compression", () => {
  it("compresses trace bundles on write and decompresses on read", async () => {
    const { bucket, store } = createMockBucket();
    const sample: LapTraceBundle[] = [
      {
        lap_number: 1,
        points: Array.from({ length: 200 }, (_, i) => ({
          d: i * 25,
          t: i * 0.4,
          spd: 280 - (i % 50),
          thr: 100,
          brk: 0,
          str: 0.05,
          g: 7,
          rpm: 11200,
          ers: 80,
          aero: 1,
          ot: 0,
          gx: 0.2,
          gy: 1.1,
          x: i * 10,
          y: i * 5,
          hi: i % 5 === 0 ? 1 : 0,
        })),
      },
    ];

    const rawSize = JSON.stringify(sample).length;
    await putTraceBundle(bucket, "traces/test.json", sample);

    const stored = store.get("traces/test.json")!;
    expect(stored.httpMetadata?.contentEncoding).toBe("gzip");
    expect(stored.body.byteLength).toBeLessThan(rawSize * 0.5);

    const decoded = await getTraceBundle(bucket, "traces/test.json");
    expect(decoded).toEqual(sample);
  });

  it("transparently reads legacy uncompressed JSON blobs", async () => {
    const { bucket } = createMockBucket();
    const legacy: LapTraceBundle[] = [{ lap_number: 3, points: [] }];
    await bucket.put("traces/legacy.json", JSON.stringify(legacy), {
      httpMetadata: { contentType: "application/json" },
    });

    const decoded = await getTraceBundle(bucket, "traces/legacy.json");
    expect(decoded).toEqual(legacy);
  });
});

describe("scanFolderForNewTelemetry", () => {
  it("skips known duplicates, non-csv files, empty files, and in-progress writes", async () => {
    const oldTime = Date.now() - 60_000;
    const justNow = Date.now() - 500;

    const dir = makeFakeDir("SRT Telemetry", [
      makeFakeFileHandle("F12026-1000000000001.csv", 1024, oldTime), // already uploaded
      makeFakeFileHandle("F12026-1000000000002.csv", 2048, oldTime + 1000), // new (newer)
      makeFakeFileHandle("notes.txt", 500, oldTime), // non-csv
      makeFakeFileHandle("F12026-1000000000003.csv", 0, oldTime), // empty
      makeFakeFileHandle("F12026-1000000000004.csv", 4096, justNow), // still writing
      makeFakeDir("sub", [
        makeFakeFileHandle("F12026-1000000000000.csv", 2048, oldTime - 1000), // new (older, in subdir)
      ]),
    ]);

    const known = new Set(["f12026-1000000000001.csv"]);
    const found = await scanFolderForNewTelemetry(dir, known, { minAgeMs: 5000 });

    expect(found.map((f) => f.name)).toEqual([
      "F12026-1000000000000.csv",
      "F12026-1000000000002.csv",
    ]);
  });
});
