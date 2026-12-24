import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfExtractResult {
  text: string;
  pageCount: number;
  extractedPages: number;
}

interface TextItemLike {
  str: string;
  hasEOL?: boolean;
  transform?: number[];
}

/**
 * Extracts readable text from a PDF file in the browser, preserving line and
 * paragraph breaks via Y-coordinate changes and marking each non-empty page.
 */
export async function extractTextFromPdf(
  file: File,
  onProgress?: (currentPage: number, totalPages: number) => void
): Promise<PdfExtractResult> {
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data, verbosity: 0 });
  const doc = await loadingTask.promise;
  const pages: string[] = [];

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      onProgress?.(pageNum, doc.numPages);
      const page = await doc.getPage(pageNum);
      let content: Awaited<ReturnType<typeof page.getTextContent>>;
      try {
        content = await page.getTextContent();
      } finally {
        page.cleanup();
      }

      const lines: string[] = [];
      let currentLine = "";
      let lastY: number | null = null;

      for (const rawItem of content.items) {
        if (!("str" in rawItem)) continue;
        const item = rawItem as TextItemLike;
        const str = item.str;
        const y = Array.isArray(item.transform) ? item.transform[5] : null;

        // Detect a new line when Y shifts significantly
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
          }
          // Larger vertical gap suggests a paragraph break
          if (Math.abs(y - lastY) > 18 && lines.length > 0 && lines[lines.length - 1] !== "") {
            lines.push("");
          }
          currentLine = str;
        } else {
          if (currentLine && str && !currentLine.endsWith(" ") && !str.startsWith(" ")) {
            currentLine += " ";
          }
          currentLine += str;
        }

        if (y !== null) lastY = y;

        if (item.hasEOL) {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
          }
          currentLine = "";
        }
      }

      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }

      const pageText = lines
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

      if (pageText.length > 0) {
        pages.push(`[Page ${pageNum}]\n${pageText}`);
      }
    }

    return {
      text: pages.join("\n\n"),
      pageCount: doc.numPages,
      extractedPages: pages.length,
    };
  } finally {
    await loadingTask.destroy();
  }
}
