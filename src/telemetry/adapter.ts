import type { FullLapTrace60Hz, ParsedSessionPayload } from "../shared/types";

export interface ParseProgress {
  bytesRead: number;
  totalBytes: number;
  rowsProcessed: number;
  stage: "reading" | "analyzing" | "compressing" | "uploading-60hz" | "done";
}

export interface TelemetryFileInput {
  file: File;
  companionFiles?: File[];
}

export interface TelemetryFileProbe {
  filename: string;
  ext: string;
  headerText: string;
  magicBytes: Uint8Array;
}

export interface ParseOutput {
  payload: ParsedSessionPayload;
  fullLaps60Hz: FullLapTrace60Hz[];
}

export interface TelemetryFileAdapter {
  readonly id: string;
  readonly displayName: string;
  canHandle(probe: TelemetryFileProbe): boolean;
  parseFile(
    input: TelemetryFileInput,
    onProgress?: (p: ParseProgress) => void
  ): Promise<ParseOutput>;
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
