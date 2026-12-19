import { parseSrtStreamWithFullTraces } from "./srtParser";
import type { ParseProgress } from "./adapter";
import type { FullLapTrace60Hz, ParsedSessionPayload } from "../shared/types";

export interface GzippedFullLap {
  lap_number: number;
  gz: ArrayBuffer;
}

export interface SrtWorkerRequest {
  file: File;
}

export type SrtWorkerMessage =
  | { type: "progress"; progress: ParseProgress }
  | { type: "result"; payload: ParsedSessionPayload; gzippedFullLaps: GzippedFullLap[] }
  | { type: "error"; message: string };

async function gzipFullLap(lap: FullLapTrace60Hz): Promise<ArrayBuffer> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(lap));
  const compressedStream = new Blob([jsonBytes])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Response(compressedStream).arrayBuffer();
}

self.onmessage = async (event: MessageEvent<SrtWorkerRequest>) => {
  try {
    const { file } = event.data;
    const { payload, fullLaps60Hz } = await parseSrtStreamWithFullTraces(
      file.stream(),
      file.name,
      file.size,
      (progress) => {
        if (progress.stage !== "done") {
          self.postMessage({ type: "progress", progress } satisfies SrtWorkerMessage);
        }
      }
    );

    self.postMessage({
      type: "progress",
      progress: {
        bytesRead: file.size,
        totalBytes: file.size,
        rowsProcessed: fullLaps60Hz.reduce((acc, l) => acc + l.sample_count, 0),
        stage: "compressing",
      },
    } satisfies SrtWorkerMessage);

    const gzippedFullLaps: GzippedFullLap[] = [];
    const transferList: Transferable[] = [];
    for (const lap of fullLaps60Hz) {
      const gz = await gzipFullLap(lap);
      gzippedFullLaps.push({ lap_number: lap.lap_number, gz });
      transferList.push(gz);
    }

    const msg: SrtWorkerMessage = { type: "result", payload, gzippedFullLaps };
    self.postMessage(msg, { transfer: transferList });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to parse SRT telemetry file";
    self.postMessage({ type: "error", message } satisfies SrtWorkerMessage);
  }
};
