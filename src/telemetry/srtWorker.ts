import { parseSrtStream } from "./srtParser";
import type { ParseProgress } from "./adapter";
import type { ParsedSessionPayload } from "../shared/types";

export interface SrtWorkerRequest {
  file: File;
}

export type SrtWorkerMessage =
  | { type: "progress"; progress: ParseProgress }
  | { type: "result"; payload: ParsedSessionPayload }
  | { type: "error"; message: string };

self.onmessage = async (event: MessageEvent<SrtWorkerRequest>) => {
  try {
    const { file } = event.data;
    const payload = await parseSrtStream(file.stream(), file.name, file.size, (progress) => {
      self.postMessage({ type: "progress", progress } satisfies SrtWorkerMessage);
    });
    self.postMessage({ type: "result", payload } satisfies SrtWorkerMessage);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to parse SRT telemetry file";
    self.postMessage({ type: "error", message } satisfies SrtWorkerMessage);
  }
};
