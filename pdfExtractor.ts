import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import type { GoogleGenAI } from '@google/genai';

export interface SuggestedMapping {
  dateCol: number;
  conceptCol: number;
  docCol: number;
  thirdPartyCol: number;
  amountMode: 'split' | 'signed';
  debitCol: number;
  creditCol: number;
  signedCol: number;
  invertSigned: boolean;
}

export interface PdfExtractionResponse {
  bankName: string;
  period: string;
  yearDetected: number | null;
  balances: {
    initial: string;
    final: string;
  };
  confidence: 'high' | 'medium' | 'low';
  needsManualReview: boolean;
  reviewReason: string;
  headers: string[];
  rawRows: string[][];
  suggestedMapping: SuggestedMapping;
  mode: 'fast-text' | 'scanned-ocr';
  pagesCount: number;
  elapsedMs: number;
}

interface TextSpan {
  str: string;
  x0: number;
  x1: number;
  y: number;
  height: number;
}

interface VisualLine {
  page: number;
  y: number;
  spans: TextSpan[];
  text: string;
}

interface ColumnSpec {
  label: string;
  align: 'left' | 'right';
  xMin: number;
  xMax: number;
}

interface SchemaDiscoveryResult {
  bankName: string;
  period: string;
  yearDetected: number | null;
  balances: { initial: string; final: string };
  confidence: 'high' | 'medium' | 'low';
  needsManualReview: boolean;
  reviewReason: string;
  columns: ColumnSpec[];
  headerMarkers: string[];
  stopKeywords: string[];
  skipRowKeywords: string[];
  suggestedMapping: SuggestedMapping;
}

const SCHEMA_DISCOVERY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    bankName: { type: 'string' },
    period: { type: 'string' },
    yearDetected: { type: ['integer', 'null'] },
    balances: {
      type: 'object',
      properties: {
        initial: { type: 'string' },
        final: { type: 'string' },
      },
      required: ['initial', 'final'],
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    needsManualReview: { type: 'boolean' },
    reviewReason: { type: 'string' },
    columns: {
      type: 'array',
      description:
        'Columnas reales de la tabla de movimientos en orden de izquierda a derecha, con sus rangos horizontales [xMin, xMax] en puntos PDF basados en los encabezados y filas de muestra.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          align: { type: 'string', enum: ['left', 'right'] },
          xMin: { type: 'number' },
          xMax: { type: 'number' },
        },
        required: ['label', 'align', 'xMin', 'xMax'],
      },
    },
    headerMarkers: {
      type: 'array',
      items: { type: 'string' },
      description:
        '2 a 4 palabras clave exactas del encabezado de la tabla de movimientos (ej. ["FECHA", "DESCRIPCION", "VALOR"]) para detectar dónde empieza o se repite la tabla en cada página.',
    },
    stopKeywords: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Frases exactas que indican el fin de la tabla de movimientos (ej. ["SALDO FINAL", "RESUMEN DEL PERIODO", "TOTAL DEBITOS", "DEFENSOR DEL CONSUMIDOR"]).',
    },
    skipRowKeywords: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Frases de filas de ruido/pie/encabezado repetido que no son movimientos (ej. ["SALDO ANTERIOR", "PAGINA", "FIN ESTADO DE CUENTA"]).',
    },
    suggestedMapping: {
      type: 'object',
      properties: {
        dateCol: { type: 'integer' },
        conceptCol: { type: 'integer' },
        docCol: { type: 'integer' },
        thirdPartyCol: { type: 'integer' },
        amountMode: { type: 'string', enum: ['split', 'signed'] },
        debitCol: { type: 'integer' },
        creditCol: { type: 'integer' },
        signedCol: { type: 'integer' },
        invertSigned: { type: 'boolean' },
      },
      required: [
        'dateCol',
        'conceptCol',
        'docCol',
        'thirdPartyCol',
        'amountMode',
        'debitCol',
        'creditCol',
        'signedCol',
        'invertSigned',
      ],
    },
  },
  required: [
    'bankName',
    'period',
    'yearDetected',
    'balances',
    'confidence',
    'needsManualReview',
    'reviewReason',
    'columns',
    'headerMarkers',
    'stopKeywords',
    'skipRowKeywords',
    'suggestedMapping',
  ],
};

const CHUNK_OCR_JSON_SCHEMA = {
  type: 'object',
  properties: {
    bankName: { type: 'string' },
    period: { type: 'string' },
    yearDetected: { type: ['integer', 'null'] },
    balances: {
      type: 'object',
      properties: {
        initial: { type: 'string' },
        final: { type: 'string' },
      },
      required: ['initial', 'final'],
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    needsManualReview: { type: 'boolean' },
    reviewReason: { type: 'string' },
    headers: { type: 'array', items: { type: 'string' } },
    rawRows: {
      type: 'array',
      items: { type: 'array', items: { type: 'string' } },
    },
    suggestedMapping: {
      type: 'object',
      properties: {
        dateCol: { type: 'integer' },
        conceptCol: { type: 'integer' },
        docCol: { type: 'integer' },
        thirdPartyCol: { type: 'integer' },
        amountMode: { type: 'string', enum: ['split', 'signed'] },
        debitCol: { type: 'integer' },
        creditCol: { type: 'integer' },
        signedCol: { type: 'integer' },
        invertSigned: { type: 'boolean' },
      },
      required: [
        'dateCol',
        'conceptCol',
        'docCol',
        'thirdPartyCol',
        'amountMode',
        'debitCol',
        'creditCol',
        'signedCol',
        'invertSigned',
      ],
    },
  },
  required: [
    'bankName',
    'period',
    'yearDetected',
    'balances',
    'confidence',
    'needsManualReview',
    'reviewReason',
    'headers',
    'rawRows',
    'suggestedMapping',
  ],
};

function normalizeText(s: string): string {
  return s
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clampColIndex(val: unknown, maxCols: number): number {
  const n = typeof val === 'number' && Number.isInteger(val) ? val : -1;
  if (n < 0 || n >= maxCols) return -1;
  return n;
}

function looksLikeDateCell(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 24) return false;
  // Numeric dd/mm, dd/mm/yyyy, yyyy-mm-dd, dd-mm-yy
  if (/^\d{1,4}[-/]\d{1,2}(?:[-/]\d{2,4})?$/.test(s)) return true;
  // Text month "15 NOV", "03/ene/2026", "NOV 15"
  if (/^\d{1,2}[\s-/]+[a-zA-ZáéíóúñÁÉÍÓÚÑ.]{3,10}(?:[\s-/,]+\d{2,4})?$/.test(s)) {
    return true;
  }
  if (/^[a-zA-ZáéíóúñÁÉÍÓÚÑ.]{3,10}[\s-/]+\d{1,2}(?:[\s-/,]+\d{2,4})?$/.test(s)) {
    return true;
  }
  return false;
}

function looksLikeAmountCell(raw: string): boolean {
  const s = raw.replace(/[$€£COP\s]/gi, '').trim();
  if (!s) return false;
  return /^[(-]?[\d.,]+[-)]?$/.test(s) && /\d/.test(s);
}

/**
 * Extracts positioned text spans grouped into visual lines across all pages using pdf.js.
 */
async function extractDocumentLines(pdfBytes: Uint8Array): Promise<{
  pagesCount: number;
  pages: VisualLine[][];
  totalChars: number;
}> {
  const loadingTask = getDocument({
    data: pdfBytes,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  const doc = await loadingTask.promise;
  const pagesCount = doc.numPages;
  const pages: VisualLine[][] = [];
  let totalChars = 0;

  try {
    for (let p = 1; p <= pagesCount; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const rawSpans: TextSpan[] = [];

      for (const item of content.items) {
        if (!('str' in item)) continue;
        const text = String(item.str ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        totalChars += text.length;
        const x0 = Number(item.transform[4] ?? 0);
        const y = Number(item.transform[5] ?? 0);
        const width = Math.max(Number(item.width ?? 0), 1);
        const height = Math.max(
          Math.abs(Number(item.transform[3] ?? 0)),
          Number(item.height ?? 0),
          6
        );
        rawSpans.push({ str: text, x0, x1: x0 + width, y, height });
      }

      // Sort top-to-bottom (higher y first in PDF coordinates), then left-to-right
      rawSpans.sort((a, b) => {
        if (Math.abs(b.y - a.y) > 2) return b.y - a.y;
        return a.x0 - b.x0;
      });

      // Cluster into horizontal visual lines
      const lines: VisualLine[] = [];
      for (const span of rawSpans) {
        const prevLine = lines[lines.length - 1];
        const yTol = prevLine
          ? Math.max(2.6, Math.min(prevLine.spans[0].height, span.height) * 0.45)
          : 2.6;

        if (prevLine && Math.abs(prevLine.y - span.y) <= yTol) {
          prevLine.spans.push(span);
        } else {
          lines.push({ page: p, y: span.y, spans: [span], text: '' });
        }
      }

      // Sort spans left-to-right and merge tight intra-cell tokens
      for (const line of lines) {
        line.spans.sort((a, b) => a.x0 - b.x0);
        const merged: TextSpan[] = [];
        for (const sp of line.spans) {
          const prev = merged[merged.length - 1];
          if (prev) {
            const gap = sp.x0 - prev.x1;
            const avgChar =
              (prev.x1 - prev.x0) / Math.max(prev.str.length, 1);
            // Keep adjacent words inside the same column together, split real column gaps
            const mergeThreshold = Math.min(Math.max(avgChar * 1.4, 3.8), 7.5);
            if (gap <= mergeThreshold && gap >= -4) {
              const needsSpace =
                gap > 1.2 &&
                !prev.str.endsWith('-') &&
                !prev.str.endsWith('/') &&
                !sp.str.startsWith('/');
              prev.str = needsSpace ? `${prev.str} ${sp.str}` : `${prev.str}${sp.str}`;
              prev.x1 = Math.max(prev.x1, sp.x1);
              prev.height = Math.max(prev.height, sp.height);
              continue;
            }
          }
          merged.push({ ...sp });
        }
        line.spans = merged;
        line.text = merged.map((s) => s.str).join(' | ');
      }

      pages.push(lines);
    }
  } finally {
    await loadingTask.destroy();
  }

  return { pagesCount, pages, totalChars };
}

function formatLinesForPrompt(lines: VisualLine[], maxLines: number): string {
  return lines
    .slice(0, maxLines)
    .map((line, idx) => {
      const cols = line.spans
        .map((s) => `[${Math.round(s.x0)}..${Math.round(s.x1)}] "${s.str}"`)
        .join('  ');
      return `L${idx}: ${cols}`;
    })
    .join('\n');
}

function assignSpanToColumn(span: TextSpan, columns: ColumnSpec[]): number {
  const center = (span.x0 + span.x1) / 2;

  // 1. Direct interval containment (best overlap)
  let bestOverlapIdx = -1;
  let bestOverlap = 0;
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    const overlap = Math.min(span.x1, col.xMax) - Math.max(span.x0, col.xMin);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestOverlapIdx = i;
    }
  }
  if (bestOverlapIdx !== -1 && bestOverlap >= 1) {
    return bestOverlapIdx;
  }

  // 2. Fallback: nearest column edge based on alignment
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    let dist: number;
    if (col.align === 'right') {
      dist = Math.abs(span.x1 - col.xMax);
    } else if (col.align === 'left') {
      dist = Math.abs(span.x0 - col.xMin);
    } else {
      dist = Math.abs(center - (col.xMin + col.xMax) / 2);
    }
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

const DEFAULT_SKIP_PATTERNS = [
  /^PAGINA\s+\d+/i,
  /^PAGE\s+\d+/i,
  /^\d+\s+DE\s+\d+$/i,
  /^SALDO\s+ANTERIOR/i,
  /^SALDO\s+INICIAL/i,
  /^SALDO\s+FINAL/i,
  /^SALDO\s+ACTUAL/i,
  /^TOTAL\s+(ABONOS|CARGOS|DEBITOS|CREDITOS|MOVIMIENTOS|RETIROS|CONSIGNACIONES)/i,
  /^FIN\s+(DEL\s+)?ESTADO/i,
  /^DEFENSOR\s+DEL\s+CONSUMIDOR/i,
  /^RECUERDE\s+QUE/i,
  /^ESTE\s+DOCUMENTO/i,
];

function isHeaderLine(line: VisualLine, markersNorm: string[]): boolean {
  if (markersNorm.length === 0) return false;
  const lineNorm = normalizeText(line.spans.map((s) => s.str).join(' '));
  let hits = 0;
  for (const m of markersNorm) {
    if (m && lineNorm.includes(m)) hits++;
  }
  return hits >= Math.min(2, markersNorm.length);
}

/**
 * Deterministic, ultra-fast table reconstruction across all pages (runs in ~50–250 ms even for 500 pages).
 */
function parseAllPagesWithSchema(
  pages: VisualLine[][],
  schema: SchemaDiscoveryResult
): string[][] {
  const numCols = schema.columns.length;
  if (numCols < 2) return [];

  // Normalize & widen column intervals gently using midpoints so no tokens fall into gaps
  const sortedCols = [...schema.columns].sort((a, b) => a.xMin - b.xMin);
  const cols: ColumnSpec[] = sortedCols.map((c, idx) => {
    const prev = sortedCols[idx - 1];
    const next = sortedCols[idx + 1];
    const leftBound = prev ? (prev.xMax + c.xMin) / 2 : c.xMin - 24;
    const rightBound = next ? (c.xMax + next.xMin) / 2 : c.xMax + 24;
    return {
      ...c,
      xMin: Math.min(c.xMin, leftBound),
      xMax: Math.max(c.xMax, rightBound),
    };
  });

  const markersNorm = schema.headerMarkers.map(normalizeText).filter(Boolean);
  const stopNorm = schema.stopKeywords.map(normalizeText).filter(Boolean);
  const skipNorm = schema.skipRowKeywords.map(normalizeText).filter(Boolean);

  const dateCol = clampColIndex(schema.suggestedMapping.dateCol, numCols);
  const conceptCol = clampColIndex(schema.suggestedMapping.conceptCol, numCols);
  const debitCol = clampColIndex(schema.suggestedMapping.debitCol, numCols);
  const creditCol = clampColIndex(schema.suggestedMapping.creditCol, numCols);
  const signedCol = clampColIndex(schema.suggestedMapping.signedCol, numCols);
  const amountMode = schema.suggestedMapping.amountMode;

  const hasHeaderMarkers = markersNorm.length > 0;
  const rows: string[][] = [];
  let inTableEver = false;
  let reachedEnd = false;

  for (let pIdx = 0; pIdx < pages.length && !reachedEnd; pIdx++) {
    const pageLines = pages[pIdx];
    let inTableOnPage = !hasHeaderMarkers || inTableEver;

    // If this page repeats a table header, start right below it (skips repeated bank banners/addresses)
    if (hasHeaderMarkers) {
      const hdrIdx = pageLines.findIndex((l) => isHeaderLine(l, markersNorm));
      if (hdrIdx !== -1) {
        inTableOnPage = true;
        inTableEver = true;
        // Skip header line itself
        for (let li = hdrIdx + 1; li < pageLines.length; li++) {
          const line = pageLines[li];
          const res = processLine(line);
          if (res === 'stop') {
            reachedEnd = true;
            break;
          }
        }
        continue;
      }
    }

    if (!inTableOnPage) continue;

    for (let li = 0; li < pageLines.length; li++) {
      const line = pageLines[li];
      if (isHeaderLine(line, markersNorm)) continue;
      const res = processLine(line);
      if (res === 'stop') {
        reachedEnd = true;
        break;
      }
    }
  }

  function processLine(line: VisualLine): 'ok' | 'stop' {
    const joined = line.spans.map((s) => s.str).join(' ').trim();
    if (!joined) return 'ok';
    const norm = normalizeText(joined);

    // Stop if explicit end-of-movements section reached (only after collecting at least 1 row)
    if (rows.length > 0 && stopNorm.some((kw) => kw.length >= 5 && norm.includes(kw))) {
      return 'stop';
    }

    // Skip repeated headers / noise rows
    if (
      DEFAULT_SKIP_PATTERNS.some((rx) => rx.test(norm)) ||
      skipNorm.some((kw) => kw.length >= 4 && norm.includes(kw))
    ) {
      return 'ok';
    }

    // Map each span to its column
    const cells = Array.from({ length: numCols }, () => '');
    for (const sp of line.spans) {
      const ci = assignSpanToColumn(sp, cols);
      cells[ci] = cells[ci] ? `${cells[ci]} ${sp.str}` : sp.str;
    }

    const dateVal = dateCol >= 0 ? cells[dateCol].trim() : '';
    const conceptVal = conceptCol >= 0 ? cells[conceptCol].trim() : '';
    const hasAmount =
      amountMode === 'signed'
        ? signedCol >= 0 && looksLikeAmountCell(cells[signedCol])
        : (debitCol >= 0 && looksLikeAmountCell(cells[debitCol])) ||
          (creditCol >= 0 && looksLikeAmountCell(cells[creditCol]));
    const hasDate = dateCol >= 0 ? looksLikeDateCell(dateVal) : false;

    if (hasDate || hasAmount) {
      // Avoid bogus single-number summary rows with no date and no concept
      if (!hasDate && !conceptVal) return 'ok';
      rows.push(cells.map((c) => c.trim()));
      return 'ok';
    }

    // Multi-line wrapped description continuation: attach to previous movement row!
    if (rows.length > 0 && conceptVal && !hasDate && !hasAmount) {
      const nonEmptyCount = cells.filter((c) => c.trim() !== '').length;
      if (nonEmptyCount <= 2 && conceptVal.length <= 120) {
        const last = rows[rows.length - 1];
        // Avoid merging long legal disclaimers onto the last row
        const isLegalNote =
          /^(ESTIMADO|NOTA:|RECUERDE|SUPERINTENDENCIA|VIGILADO|LIN(EA|ÉA)\s+DE\s+ATENCI)/i.test(
            norm
          );
        if (!isLegalNote) {
          last[conceptCol] = last[conceptCol]
            ? `${last[conceptCol]} ${conceptVal}`
            : conceptVal;
        }
      }
    }

    return 'ok';
  }

  return rows;
}

async function discoverSchemaWithAI(
  ai: GoogleGenAI,
  fileName: string,
  targetSheet: 'extracto' | 'auxiliar',
  firstPageLines: VisualLine[],
  lastPageLines: VisualLine[],
  pagesCount: number
): Promise<SchemaDiscoveryResult> {
  const sheetLabel =
    targetSheet === 'extracto' ? 'Extracto Bancario' : 'Auxiliar Contable';

  const firstSample = formatLinesForPrompt(firstPageLines, 55);
  const lastSample =
    pagesCount > 1
      ? `\n\n--- ÚLTIMA PÁGINA (pág. ${pagesCount}) ---\n${formatLinesForPrompt(
          lastPageLines.slice(Math.max(0, lastPageLines.length - 30)),
          30
        )}`
      : '';

  const systemInstruction = `Eres un experto en análisis de estructura de extractos bancarios de Colombia y Latinoamérica (Bancolombia, Davivienda, Banco de Bogotá, BBVA, Occidente, Caja Social, Banco Agrario, Itaú, Colpatria, Nequi).

NO extraigas las filas de movimientos: el sistema las extraerá localmente con sus coordenadas exactas a velocidad récord.
Tu ÚNICA tarea es identificar la estructura exacta de la tabla de movimientos usando los rangos horizontales [x0..x1] de las líneas de muestra para "${sheetLabel}".

REGLAS:
1. En "columns", define cada columna REAL de la tabla de izquierda a derecha, con su etiqueta limpia (label), alineación ("left" para fecha/texto/concepto, "right" para números/valores/saldos) y su rango horizontal [xMin, xMax] cubriendo tanto el encabezado como las filas de datos de muestra.
2. Asegúrate de que NO se solapen los rangos [xMin, xMax] de columnas adyacentes, especialmente entre VALOR / DÉBITO / CRÉDITO y SALDO.
3. NO confundas la columna SALDO (saldo acumulado) con CRÉDITO, DÉBITO o VALOR.
4. "suggestedMapping": usa índices 0-based en "columns". Si hay una sola columna de valor con signo (+/-), usa amountMode: "signed", signedCol: índice, debitCol: -1, creditCol: -1, invertSigned: false (negativos son egresos/débitos). Si hay dos columnas separadas (Débito/Crédito, Cargo/Abono, Retiros/Consignaciones), usa amountMode: "split".
5. "headerMarkers": 2 a 4 palabras clave exactas del encabezado de la tabla (en mayúsculas, sin tildes) para reconocer el inicio de la tabla en todas las páginas.
6. "stopKeywords": frases que marcan el final definitivo de los movimientos en la última página (ej. "RESUMEN DEL PERIODO", "TOTAL ABONOS"). No pongas frases que aparezcan al final de cada página intermedia (esas van en "skipRowKeywords").
7. "skipRowKeywords": frases de filas de ruido que se repiten por página o no son movimientos (ej. "SALDO ANTERIOR", "PAGINA", "FIN ESTADO DE CUENTA").
8. "yearDetected": año de 4 dígitos del encabezado o periodo del extracto (ej. 2026) o null.
9. "balances": saldo inicial ("SALDO ANTERIOR") y saldo final ("SALDO ACTUAL" / "SALDO FINAL") si aparecen en la muestra, en formato numérico limpio o "".
10. Si la tabla tiene estructura ambigua, columnas muy juntas o signos poco claros, marca needsManualReview: true con una breve explicación en reviewReason.`;

  const prompt = `Archivo: "${fileName}" (${pagesCount} página(s)). Analiza las coordenadas [x0..x1] de muestra y devuelve el esquema de columnas.\n\n--- PRIMERA PÁGINA ---\n${firstSample}${lastSample}`;

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: systemInstruction,
    input: prompt,
    generation_config: {
      thinking_level: 'minimal',
    },
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: SCHEMA_DISCOVERY_JSON_SCHEMA,
    },
  });

  const outputText = interaction.output_text?.trim();
  if (!outputText) {
    throw new Error('No se pudo detectar la estructura de columnas del PDF.');
  }

  return JSON.parse(outputText) as SchemaDiscoveryResult;
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  async function runWorker() {
    while (nextIdx < items.length) {
      const cur = nextIdx++;
      results[cur] = await worker(items[cur], cur);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}

interface RawChunkResponse {
  bankName: string;
  period: string;
  yearDetected: number | null;
  balances: { initial: string; final: string };
  confidence: 'high' | 'medium' | 'low';
  needsManualReview: boolean;
  reviewReason: string;
  headers: string[];
  rawRows: string[][];
  suggestedMapping: SuggestedMapping;
}

/**
 * Fallback for scanned (image-only) PDFs: slices PDF into 4-page chunks and runs Gemini in parallel.
 */
async function extractScannedPdfInParallel(
  ai: GoogleGenAI,
  pdfBytes: Uint8Array,
  fileName: string,
  targetSheet: 'extracto' | 'auxiliar',
  startedAt: number
): Promise<PdfExtractionResponse> {
  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const CHUNK_SIZE = 4;
  const MAX_CONCURRENCY = 4;

  const pageRanges: number[][] = [];
  for (let i = 0; i < totalPages; i += CHUNK_SIZE) {
    const batch: number[] = [];
    for (let j = i; j < Math.min(i + CHUNK_SIZE, totalPages); j++) {
      batch.push(j);
    }
    pageRanges.push(batch);
  }

  const sheetLabel =
    targetSheet === 'extracto' ? 'Extracto Bancario' : 'Auxiliar Contable';

  const systemInstruction = `Eres un experto contable en extractos bancarios de Colombia y Latinoamérica. Extrae TODOS los movimientos tabulares de estas páginas para "${sheetLabel}".
REGLAS:
1. Conserva las columnas exactas del documento en "headers" y exactamente esa longitud en cada fila de "rawRows".
2. NO incluyas encabezados repetidos, subtotales, "SALDO ANTERIOR", "SALDO ACTUAL" ni pies de página en "rawRows".
3. NO confundas SALDO acumulado con CRÉDITO, DÉBITO o VALOR.
4. Preserva el signo y decimales exactos de cada monto.
5. Reporta "yearDetected" (4 dígitos) si aparece en el encabezado o fechas, y "balances" si aparecen en estas páginas.
6. Marca needsManualReview: true si hay ambigüedad de columnas o signo.`;

  const chunkResults = await runWithConcurrency(
    pageRanges,
    MAX_CONCURRENCY,
    async (indices, chunkIdx) => {
      const subDoc = await PDFDocument.create();
      const copied = await subDoc.copyPages(srcDoc, indices);
      copied.forEach((p) => subDoc.addPage(p));
      const subBytes = await subDoc.save();
      const subBase64 = Buffer.from(subBytes).toString('base64');

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: [
          {
            type: 'document',
            mime_type: 'application/pdf',
            data: subBase64,
          },
          {
            type: 'text',
            text: `Archivo "${fileName}", lote ${chunkIdx + 1}/${pageRanges.length} (páginas ${indices[0] + 1}-${indices[indices.length - 1] + 1}). Extrae la tabla de movimientos completa.`,
          },
        ],
        generation_config: {
          thinking_level: 'low',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: CHUNK_OCR_JSON_SCHEMA,
        },
      });

      const txt = interaction.output_text?.trim();
      if (!txt) return null;
      return JSON.parse(txt) as RawChunkResponse;
    }
  );

  const validChunks = chunkResults.filter((c): c is RawChunkResponse => c !== null);
  if (validChunks.length === 0) {
    throw new Error('No se pudieron leer movimientos de las páginas del PDF.');
  }

  const primary = validChunks[0];
  let maxCols = primary.headers.length;
  for (const ch of validChunks) {
    if (ch.headers.length > maxCols) maxCols = ch.headers.length;
    for (const r of ch.rawRows) {
      if (Array.isArray(r) && r.length > maxCols) maxCols = r.length;
    }
  }

  const headers = Array.from(
    { length: maxCols },
    (_, i) => primary.headers[i] || `Col ${i + 1}`
  );
  const rawRows: string[][] = [];
  for (const ch of validChunks) {
    for (const r of ch.rawRows) {
      if (!Array.isArray(r)) continue;
      const padded = Array.from({ length: maxCols }, (_, i) => String(r[i] ?? '').trim());
      if (padded.some((v) => v !== '')) rawRows.push(padded);
    }
  }

  const initialBal =
    validChunks.find((c) => c.balances?.initial)?.balances.initial || '';
  const finalBal =
    [...validChunks].reverse().find((c) => c.balances?.final)?.balances.final || '';

  return finalizeResponse(
    {
      bankName: primary.bankName || '',
      period: primary.period || '',
      yearDetected:
        validChunks.find((c) => typeof c.yearDetected === 'number')?.yearDetected ?? null,
      balances: { initial: initialBal, final: finalBal },
      confidence: validChunks.some((c) => c.confidence === 'low')
        ? 'low'
        : validChunks.some((c) => c.confidence === 'medium')
        ? 'medium'
        : 'high',
      needsManualReview: validChunks.some((c) => c.needsManualReview),
      reviewReason:
        validChunks.find((c) => c.reviewReason)?.reviewReason || '',
      headers,
      rawRows,
      suggestedMapping: primary.suggestedMapping,
    },
    'scanned-ocr',
    totalPages,
    Date.now() - startedAt
  );
}

function finalizeResponse(
  base: Omit<PdfExtractionResponse, 'mode' | 'pagesCount' | 'elapsedMs'>,
  mode: 'fast-text' | 'scanned-ocr',
  pagesCount: number,
  elapsedMs: number
): PdfExtractionResponse {
  const maxCols = Math.max(
    base.headers.length,
    ...base.rawRows.map((r) => r.length),
    0
  );
  const headers = Array.from(
    { length: maxCols },
    (_, i) => base.headers[i] || `Col ${i + 1}`
  );
  const rawRows = base.rawRows.map((r) =>
    Array.from({ length: maxCols }, (_, i) => String(r[i] ?? '').trim())
  );

  const amountMode: 'split' | 'signed' =
    base.suggestedMapping.amountMode === 'signed' ? 'signed' : 'split';
  const suggestedMapping: SuggestedMapping = {
    dateCol: clampColIndex(base.suggestedMapping.dateCol, maxCols),
    conceptCol: clampColIndex(base.suggestedMapping.conceptCol, maxCols),
    docCol: clampColIndex(base.suggestedMapping.docCol, maxCols),
    thirdPartyCol: clampColIndex(base.suggestedMapping.thirdPartyCol, maxCols),
    amountMode,
    debitCol: clampColIndex(base.suggestedMapping.debitCol, maxCols),
    creditCol: clampColIndex(base.suggestedMapping.creditCol, maxCols),
    signedCol: clampColIndex(base.suggestedMapping.signedCol, maxCols),
    invertSigned: Boolean(base.suggestedMapping.invertSigned),
  };

  const hasValidAmountMapping =
    amountMode === 'split'
      ? suggestedMapping.debitCol !== -1 || suggestedMapping.creditCol !== -1
      : suggestedMapping.signedCol !== -1;

  let needsManualReview = base.needsManualReview;
  let reviewReason = base.reviewReason.trim();

  if (suggestedMapping.dateCol === -1 || !hasValidAmountMapping || maxCols < 2) {
    needsManualReview = true;
    if (!reviewReason) {
      reviewReason =
        'No se pudieron identificar con certeza todas las columnas principales (Fecha, Débito/Crédito o Valor). Selecciona manualmente dónde ubicar cada columna.';
    }
  } else if (base.confidence !== 'high') {
    needsManualReview = true;
    if (!reviewReason) {
      reviewReason =
        'El formato del extracto tiene columnas o signos que conviene confirmar antes de cargar los movimientos.';
    }
  }

  return {
    bankName: base.bankName.trim(),
    period: base.period.trim(),
    yearDetected:
      typeof base.yearDetected === 'number' &&
      Number.isInteger(base.yearDetected) &&
      base.yearDetected >= 1990 &&
      base.yearDetected <= 2100
        ? base.yearDetected
        : null,
    balances: {
      initial: String(base.balances.initial ?? '').trim(),
      final: String(base.balances.final ?? '').trim(),
    },
    confidence: base.confidence,
    needsManualReview,
    reviewReason,
    headers,
    rawRows,
    suggestedMapping,
    mode,
    pagesCount,
    elapsedMs,
  };
}

/**
 * Main entry point: Hybrid record-speed extraction.
 * 1) Digital PDFs (99% of bank downloads): extracts coordinates locally across ALL pages (even 500+)
 *    and sends ONLY ~2 KB of page-1/last-page sample text to Gemini with thinking_level: "minimal".
 * 2) Scanned / image-only PDFs (or complex vector tables): parallel 4-page chunk OCR with pdf-lib + Gemini.
 */
export async function extractBankPdfHybrid(
  ai: GoogleGenAI,
  pdfBytes: Uint8Array,
  fileName: string,
  targetSheet: 'extracto' | 'auxiliar'
): Promise<PdfExtractionResponse> {
  const startedAt = Date.now();

  let layout: { pagesCount: number; pages: VisualLine[][]; totalChars: number } | null =
    null;

  try {
    layout = await extractDocumentLines(pdfBytes);
  } catch (err) {
    console.warn('Local pdf.js extraction skipped, falling back to OCR:', err);
  }

  const avgCharsPerPage =
    layout && layout.pagesCount > 0 ? layout.totalChars / layout.pagesCount : 0;
  const totalLines = layout
    ? layout.pages.reduce((sum, p) => sum + p.length, 0)
    : 0;

  // Fast Path: Digital text-based PDF
  if (layout && avgCharsPerPage >= 80 && totalLines >= 4) {
    const firstPage = layout.pages[0] || [];
    const lastPage = layout.pages[layout.pages.length - 1] || firstPage;

    try {
      const schema = await discoverSchemaWithAI(
        ai,
        fileName,
        targetSheet,
        firstPage,
        lastPage,
        layout.pagesCount
      );

      if (schema.columns && schema.columns.length >= 2) {
        const extractedRows = parseAllPagesWithSchema(layout.pages, schema);

        // If coordinate parser extracted rows cleanly, return in ~1–2 seconds!
        if (extractedRows.length >= 1) {
          return finalizeResponse(
            {
              bankName: schema.bankName || '',
              period: schema.period || '',
              yearDetected: schema.yearDetected,
              balances: schema.balances || { initial: '', final: '' },
              confidence: schema.confidence || 'medium',
              needsManualReview: Boolean(schema.needsManualReview),
              reviewReason: schema.reviewReason || '',
              headers: schema.columns.map((c) => c.label),
              rawRows: extractedRows,
              suggestedMapping: schema.suggestedMapping,
            },
            'fast-text',
            layout.pagesCount,
            Date.now() - startedAt
          );
        }
      }
    } catch (err) {
      console.warn('Fast schema extraction fell back to parallel OCR:', err);
    }
  }

  // Fallback Path: Scanned image PDF or non-standard vector layout -> parallel 4-page batching
  return extractScannedPdfInParallel(ai, pdfBytes, fileName, targetSheet, startedAt);
}
