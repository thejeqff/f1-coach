import type { LapTraceBundle } from "../../shared/types";

/**
 * Store trace bundles in R2 with gzip compression (~75-85% smaller than raw JSON).
 */
export async function putTraceBundle(
  bucket: R2Bucket,
  key: string,
  traces: LapTraceBundle[]
): Promise<void> {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(traces));
  const compressedStream = new Blob([jsonBytes])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  const compressedBuffer = await new Response(compressedStream).arrayBuffer();

  await bucket.put(key, compressedBuffer, {
    httpMetadata: {
      contentType: "application/json",
      contentEncoding: "gzip",
    },
  });
}

/**
 * Read trace bundles from R2, transparently supporting both gzipped and legacy uncompressed JSON blobs.
 */
export async function getTraceBundle(
  bucket: R2Bucket,
  key: string
): Promise<LapTraceBundle[]> {
  const obj = await bucket.get(key);
  if (!obj) return [];

  const buf = await obj.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const isGzip =
    obj.httpMetadata?.contentEncoding === "gzip" ||
    (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);

  if (isGzip) {
    const decompressedStream = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const text = await new Response(decompressedStream).text();
    return JSON.parse(text) as LapTraceBundle[];
  }

  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as LapTraceBundle[];
}
