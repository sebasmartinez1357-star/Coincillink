import { ColumnMappingInput, RawSpreadsheetData } from './excelHelper';
import { getAuthBearerHeader } from './reconcileClient';

const MAX_PDF_BYTES = 25 * 1024 * 1024;

export interface PdfExtractionResult {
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
  rawData: RawSpreadsheetData;
  suggestedMapping: ColumnMappingInput;
  mode?: 'fast-text' | 'scanned-ocr';
  pagesCount?: number;
  elapsedMs?: number;
}

interface PdfApiPayload {
  bankName: string;
  period: string;
  yearDetected: number | null;
  balances: { initial: string; final: string };
  confidence: 'high' | 'medium' | 'low';
  needsManualReview: boolean;
  reviewReason: string;
  headers: string[];
  rawRows: string[][];
  suggestedMapping: {
    dateCol: number;
    conceptCol: number;
    docCol: number;
    thirdPartyCol: number;
    amountMode: 'split' | 'signed';
    debitCol: number;
    creditCol: number;
    signedCol: number;
    invertSigned: boolean;
  };
  mode?: 'fast-text' | 'scanned-ocr';
  pagesCount?: number;
  elapsedMs?: number;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo PDF en el navegador.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Formato de lectura inválido para el archivo PDF.'));
        return;
      }
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export async function extractPdfStatement(
  file: File,
  targetSheet: 'extracto' | 'auxiliar'
): Promise<PdfExtractionResult> {
  if (file.size === 0) {
    throw new Error('El archivo PDF está vacío.');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error(
      'El archivo PDF supera el límite de 25 MB. Divide el extracto o descárgalo en Excel/CSV.'
    );
  }

  const fileBase64 = await fileToBase64(file);
  const authHeader = await getAuthBearerHeader();

  const response = await fetch('/api/extract-pdf', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeader,
    },
    body: JSON.stringify({
      fileName: file.name,
      fileBase64,
      targetSheet,
    }),
  });

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(
      response.ok
        ? 'La respuesta del servidor no pudo interpretarse.'
        : 'No se pudo conectar con el servicio de lectura de PDF.'
    );
  }

  if (!response.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : 'No se pudo procesar el archivo PDF.';
    throw new Error(errMsg);
  }

  const payload = data as PdfApiPayload;
  const maxCols = Math.max(
    payload.headers.length,
    ...payload.rawRows.map((r) => r.length),
    0
  );

  // Prepend detected headers as row 0 so skipRows: 1 displays column names cleanly in ColumnMappingModal
  const normalizedHeader = Array.from(
    { length: maxCols },
    (_, i) => payload.headers[i] || `Col ${i + 1}`
  );
  const normalizedRows = payload.rawRows.map((row) =>
    Array.from({ length: maxCols }, (_, i) => row[i] ?? '')
  );

  const rawData: RawSpreadsheetData = {
    fileName: file.name,
    rawRows: [normalizedHeader, ...normalizedRows],
    maxCols,
  };

  const defaultYear = payload.yearDetected ?? new Date().getFullYear();

  const suggestedMapping: ColumnMappingInput = {
    targetSheet,
    dateCol: payload.suggestedMapping.dateCol,
    conceptCol: payload.suggestedMapping.conceptCol,
    docCol: targetSheet === 'auxiliar' ? payload.suggestedMapping.docCol : -1,
    thirdPartyCol: targetSheet === 'auxiliar' ? payload.suggestedMapping.thirdPartyCol : -1,
    amountMode: payload.suggestedMapping.amountMode,
    debitCol: payload.suggestedMapping.debitCol,
    creditCol: payload.suggestedMapping.creditCol,
    signedCol: payload.suggestedMapping.signedCol,
    invertSigned: payload.suggestedMapping.invertSigned,
    skipRows: 1,
    defaultYear,
  };

  return {
    bankName: payload.bankName || '',
    period: payload.period || '',
    yearDetected: payload.yearDetected,
    balances: payload.balances || { initial: '', final: '' },
    confidence: payload.confidence,
    needsManualReview: payload.needsManualReview,
    reviewReason: payload.reviewReason || '',
    rawData,
    suggestedMapping,
    mode: payload.mode,
    pagesCount: payload.pagesCount,
    elapsedMs: payload.elapsedMs,
  };
}
