import type { ParsedSessionPayload } from "../shared/types";

export interface ParseProgress {
  bytesRead: number;
  totalBytes: number;
  rowsProcessed: number;
  stage: "reading" | "analyzing" | "compressing" | "uploading-60hz" | "done";
}

export interface TelemetryAdapter {
  readonly id: string;
  readonly displayName: string;
  canHandle(headerColumns: string[], filename: string): boolean;
  parseLines(
    filename: string,
    totalBytes: number,
    onProgress?: (p: ParseProgress) => void
  ): {
    feedLine: (line: string, bytesDelta: number) => void;
    finalize: () => ParsedSessionPayload;
  };
}
