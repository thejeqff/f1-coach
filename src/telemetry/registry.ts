import type {
  ParseOutput,
  ParseProgress,
  TelemetryFileAdapter,
  TelemetryFileInput,
  TelemetryFileProbe,
} from "./adapter";
import { GenericCsvAdapter } from "./genericCsvParser";
import { MotecLdAdapter } from "./motecParser";
import { MultiSrtAdapter } from "./multiSrtParser";
import { parseSrtStreamWithFullTraces } from "./srtParser";
import { WrcCsvAdapter } from "./wrcParser";

export class F1SrtAdapter implements TelemetryFileAdapter {
  readonly id = "ea_f1_srt";
  readonly displayName = "EA Sports F1 SRT CSV";

  canHandle(probe: TelemetryFileProbe): boolean {
    if (!/\.(csv|tsv|txt)$/i.test(probe.filename)) return false;
    const firstLine = probe.headerText.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
    if (!firstLine.includes("\t")) return false;
    const cols = new Set(firstLine.split("\t").map((s) => s.trim()));
    return (
      cols.has("ers_store_energy") ||
      cols.has("activeAero_mode") ||
      cols.has("drs_allowed") ||
      (cols.has("drs") && cols.has("ers_deploy_mode"))
    );
  }

  async parseFile(
    input: TelemetryFileInput,
    onProgress?: (p: ParseProgress) => void
  ): Promise<ParseOutput> {
    const file = input.file;
    return parseSrtStreamWithFullTraces(file.stream(), file.name, file.size, onProgress);
  }
}

export const TELEMETRY_ADAPTERS: TelemetryFileAdapter[] = [
  new F1SrtAdapter(),
  new MotecLdAdapter(),
  new WrcCsvAdapter(),
  new MultiSrtAdapter(),
  new GenericCsvAdapter(),
];

export async function probeTelemetryFile(file: File): Promise<TelemetryFileProbe> {
  const slice = file.slice(0, 4096);
  const buf = await slice.arrayBuffer();
  const magicBytes = new Uint8Array(buf);
  const headerText = new TextDecoder("utf-8", { fatal: false }).decode(magicBytes);
  const extMatch = file.name.match(/(\.[a-z0-9]+)$/i);
  return {
    filename: file.name,
    ext: extMatch ? extMatch[1].toLowerCase() : "",
    headerText,
    magicBytes,
  };
}

export function selectTelemetryAdapter(probe: TelemetryFileProbe): TelemetryFileAdapter {
  for (const adapter of TELEMETRY_ADAPTERS) {
    if (adapter.canHandle(probe)) return adapter;
  }
  throw new Error(
    `Unsupported telemetry file "${probe.filename}". Supported formats: EA F1/ACC/AC/AMS2 SRT (.csv), MoTeC (.ld/.ldx), EA Sports WRC stage CSV, and generic telemetry CSV/TSV.`
  );
}

export async function parseTelemetryFile(
  input: TelemetryFileInput,
  onProgress?: (p: ParseProgress) => void
): Promise<ParseOutput> {
  const probe = await probeTelemetryFile(input.file);
  const adapter = selectTelemetryAdapter(probe);
  return adapter.parseFile(input, onProgress);
}
