import ExcelJS from 'exceljs';
import { ReconciliationResult, ReconciledRecord } from '../types/reconciliation';
import {
  formatCOP,
  formatFechaUTC,
  hasYearInDateString,
  parseFlexibleAmount,
  parseFlexibleDate,
} from './reconcileEngine';

export interface RawSpreadsheetData {
  fileName: string;
  rawRows: string[][];
  maxCols: number;
}

export interface ColumnMappingInput {
  targetSheet: 'extracto' | 'auxiliar';
  dateCol: number;
  conceptCol: number;
  docCol: number;
  thirdPartyCol: number;
  amountMode: 'split' | 'signed';
  debitCol: number;
  creditCol: number;
  signedCol: number;
  invertSigned: boolean;
  skipRows: number;
  defaultYear?: number;
}

function extractExcelCellText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date && !isNaN(val.getTime())) {
    return formatFechaUTC(
      new Date(Date.UTC(val.getFullYear(), val.getMonth(), val.getDate()))
    );
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) =>
          part && typeof part === 'object' && 'text' in part
            ? String((part as { text: unknown }).text ?? '')
            : ''
        )
        .join('')
        .trim();
    }
    if ('result' in obj) {
      return extractExcelCellText(obj.result);
    }
    if ('text' in obj) {
      return extractExcelCellText(obj.text);
    }
    if ('error' in obj) {
      return '';
    }
    return '';
  }
  return String(val).trim();
}

export async function readRawSpreadsheet(file: File): Promise<RawSpreadsheetData> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    const buf = await file.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('\uFFFD')) {
      text = new TextDecoder('windows-1252').decode(buf);
    }
    text = text.replace(/^\uFEFF/, '');

    const lines = text
      .replace(/\r/g, '')
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);

    if (lines.length === 0) return { fileName: file.name, rawRows: [], maxCols: 0 };

    const sampleForDelimiter = lines.slice(0, 15).join('\n');
    const tabCount = (sampleForDelimiter.match(/\t/g) || []).length;
    const semiCount = (sampleForDelimiter.match(/;/g) || []).length;
    const commaCount = (sampleForDelimiter.match(/,/g) || []).length;
    const delimiter =
      tabCount >= semiCount && tabCount >= commaCount && tabCount > 0
        ? '\t'
        : semiCount >= commaCount && semiCount > 0
        ? ';'
        : ',';

    let maxCols = 0;
    const parsed = lines.map((line) => {
      const cells = splitDelimitedLine(line, delimiter).map((c) => c.trim());
      if (cells.length > maxCols) maxCols = cells.length;
      return cells;
    });

    const normalized = parsed.map((row) =>
      Array.from({ length: maxCols }, (_, i) => row[i] ?? '')
    );

    return { fileName: file.name, rawRows: normalized, maxCols };
  }

  const buffer = await file.arrayBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return { fileName: file.name, rawRows: [], maxCols: 0 };

  let maxCols = 0;
  const rows: string[][] = [];
  ws.eachRow((row) => {
    const colCount = Math.max(row.cellCount, row.actualCellCount, 1);
    if (colCount > maxCols) maxCols = colCount;
    const arr: string[] = [];
    for (let c = 1; c <= colCount; c++) {
      arr.push(extractExcelCellText(row.getCell(c).value));
    }
    if (arr.some((v) => v !== '')) {
      rows.push(arr);
    }
  });

  const normalized = rows.map((row) =>
    Array.from({ length: maxCols }, (_, i) => row[i] ?? '')
  );

  return { fileName: file.name, rawRows: normalized, maxCols };
}

export function applyColumnMapping(
  rawRows: string[][],
  mapping: ColumnMappingInput
): string[][] {
  const sliced = rawRows.slice(Math.max(0, mapping.skipRows));
  const out: string[][] = [];

  for (const row of sliced) {
    const rawFecha = mapping.dateCol >= 0 ? (row[mapping.dateCol] ?? '').trim() : '';
    let fecha = rawFecha;
    if (rawFecha && !hasYearInDateString(rawFecha)) {
      const parsed = parseFlexibleDate(rawFecha, mapping.defaultYear);
      if (parsed) {
        fecha = formatFechaUTC(parsed);
      }
    }
    const concepto =
      mapping.conceptCol >= 0 ? (row[mapping.conceptCol] ?? '').trim() : '';

    let debitoStr = '';
    let creditoStr = '';

    if (mapping.amountMode === 'split') {
      debitoStr = mapping.debitCol >= 0 ? (row[mapping.debitCol] ?? '').trim() : '';
      creditoStr = mapping.creditCol >= 0 ? (row[mapping.creditCol] ?? '').trim() : '';
    } else {
      const rawSigned =
        mapping.signedCol >= 0 ? (row[mapping.signedCol] ?? '').trim() : '';
      if (rawSigned !== '') {
        let num = parseFlexibleAmount(rawSigned, true);
        if (mapping.invertSigned) num = -num;
        if (num < 0) {
          debitoStr = Math.abs(num).toFixed(2);
        } else if (num > 0) {
          creditoStr = num.toFixed(2);
        }
      }
    }

    if (!fecha && !concepto && !debitoStr && !creditoStr) continue;

    if (mapping.targetSheet === 'extracto') {
      out.push([fecha, concepto, debitoStr, creditoStr]);
    } else {
      const doc = mapping.docCol >= 0 ? (row[mapping.docCol] ?? '').trim() : '';
      const tercero =
        mapping.thirdPartyCol >= 0 ? (row[mapping.thirdPartyCol] ?? '').trim() : '';
      out.push([fecha, concepto, doc, tercero, debitoStr, creditoStr]);
    }
  }

  return out;
}

export async function parseSpreadsheetFile(
  file: File,
  expectedCols: number
): Promise<string[][]> {
  const { rawRows } = await readRawSpreadsheet(file);
  const padded = rawRows.map((row) =>
    Array.from({ length: expectedCols }, (_, idx) => (row[idx] ?? '').trim())
  );
  return stripHeaderIfMatched(padded);
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === delimiter && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

function stripHeaderIfMatched(rows: string[][]): string[][] {
  if (rows.length === 0) return rows;
  const firstRowText = rows[0].join(' ').toUpperCase();
  if (
    firstRowText.includes('FECHA') ||
    firstRowText.includes('CONCEPTO') ||
    firstRowText.includes('DEBITO') ||
    firstRowText.includes('DÉBITO')
  ) {
    return rows.slice(1);
  }
  return rows;
}

function fillStyle(argb: string): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

export async function exportReconciliationToExcel(
  result: ReconciliationResult
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('CONCILIACION');
  ws.views = [{ state: 'frozen', ySplit: 8 }];

  ws.mergeCells('A1:L1');
  ws.getCell('A1').value = 'CONCILIACIÓN BANCARIA vs AUXILIAR CONTABLE';
  ws.getCell('A1').fill = fillStyle('FF0F172A');
  ws.getCell('A1').font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 13 };
  ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };

  ws.mergeCells('A2:L2');
  ws.getCell('A2').value = `Exportado: ${new Date().toLocaleString('es-CO')} | Rango tolerancia: $${result.config.minTolerance.toFixed(2)} – $${result.config.maxTolerance.toFixed(2)} | Cruce: ${result.config.matchMode === 'directo' ? 'Directo (Débito↔Débito)' : 'Invertido'}`;
  ws.getCell('A2').fill = fillStyle('FF1D4ED8');
  ws.getCell('A2').font = { color: { argb: 'FFFFFFFF' }, size: 9 };
  ws.getCell('A2').alignment = { horizontal: 'center' };

  const totalConciliados =
    result.conciliadosExactos.length +
    result.conciliadosDiferenciaValor.length +
    result.conciliadosDiferenciaFecha.length +
    result.conciliadosAgrupados.length +
    result.conciliadosManuales.length;
  const totalUniverso =
    totalConciliados + result.noBanco.length + result.noAuxiliar.length;
  const pct =
    totalUniverso > 0 ? ((totalConciliados / totalUniverso) * 100).toFixed(1) : '0.0';

  const stats = [
    ['Conciliados exactos', result.conciliadosExactos.length, '', 'No conciliados (Banco)', result.noBanco.length],
    ['Conciliados dif. valor / agrupados / manual', result.conciliadosDiferenciaValor.length + result.conciliadosAgrupados.length + result.conciliadosManuales.length, '', 'No conciliados (Auxiliar)', result.noAuxiliar.length],
    ['Gastos bancarios excluidos', result.gastosExcluidos.length, '', '% Conciliación', `${pct}%`],
  ];

  stats.forEach((row, i) => {
    const r = 3 + i;
    row.forEach((v, c) => {
      ws.getCell(r, c + 1).value = v;
    });
    ['A', 'B'].forEach((col) => {
      ws.getCell(`${col}${r}`).fill = fillStyle('FFEFF6FF');
    });
    ['D', 'E'].forEach((col) => {
      ws.getCell(`${col}${r}`).fill = fillStyle('FFF1F5F9');
    });
    ws.getCell(`A${r}`).font = { bold: true };
    ws.getCell(`D${r}`).font = { bold: true };
    ws.getCell(`B${r}`).alignment = { horizontal: 'center' };
    ws.getCell(`E${r}`).alignment = { horizontal: 'center' };
  });

  let fila = 7;
  ws.mergeCells(`A${fila}:D${fila}`);
  ws.getCell(`A${fila}`).value = 'EXTRACTO BANCARIO';
  ws.getCell(`A${fila}`).fill = fillStyle('FF1E40AF');
  ws.getCell(`A${fila}`).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getCell(`A${fila}`).alignment = { horizontal: 'center' };

  ws.mergeCells(`E${fila}:J${fila}`);
  ws.getCell(`E${fila}`).value = 'AUXILIAR CONTABLE';
  ws.getCell(`E${fila}`).fill = fillStyle('FF334155');
  ws.getCell(`E${fila}`).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getCell(`E${fila}`).alignment = { horizontal: 'center' };

  ws.mergeCells(`K${fila}:L${fila}`);
  ws.getCell(`K${fila}`).value = 'RESULTADO';
  ws.getCell(`K${fila}`).fill = fillStyle('FF0F172A');
  ws.getCell(`K${fila}`).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getCell(`K${fila}`).alignment = { horizontal: 'center' };

  fila++;
  const headers = [
    'FECHA BANCO',
    'CONCEPTO BANCO',
    'DÉBITO BANCO',
    'CRÉDITO BANCO',
    'FECHA AUXILIAR',
    'CONCEPTO AUXILIAR',
    'DOC CONTABLE',
    'TERCERO',
    'DÉBITO AUXILIAR',
    'CRÉDITO AUXILIAR',
    'ESTADO',
    'OBSERVACIÓN',
  ];
  headers.forEach((h, i) => {
    const cell = ws.getCell(fila, i + 1);
    cell.value = h;
    cell.fill = fillStyle('FF1E293B');
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  fila++;

  const writeSection = (
    title: string,
    records: ReconciledRecord[],
    bgEven: string,
    bgOdd: string
  ) => {
    if (records.length === 0) return;
    ws.mergeCells(`A${fila}:L${fila}`);
    ws.getCell(`A${fila}`).value = title;
    ws.getCell(`A${fila}`).fill = fillStyle('FF475569');
    ws.getCell(`A${fila}`).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    fila++;

    records.forEach((r, idx) => {
      const bg = idx % 2 === 0 ? bgEven : bgOdd;
      const vals: (string | number)[] = [
        formatFechaUTC(r.bancoFecha),
        r.bancoConcepto,
        r.bancoDebito || '',
        r.bancoCredito || '',
        formatFechaUTC(r.auxFecha),
        r.auxConcepto,
        r.auxDoc,
        r.auxTercero,
        r.auxDebito || '',
        r.auxCredito || '',
        r.estado,
        r.observacion,
      ];
      vals.forEach((v, c) => {
        const cell = ws.getCell(fila, c + 1);
        cell.value = v;
        cell.fill = fillStyle(bg);
        if (c === 2 || c === 3 || c === 8 || c === 9) {
          cell.numFmt = '#,##0.00';
        }
        if (c === 10) cell.font = { bold: true };
      });
      fila++;
    });
  };

  writeSection('CONCILIADOS EXACTOS', result.conciliadosExactos, 'FFDCFCE7', 'FFF0FDF4');
  writeSection(
    'CONCILIADOS CON DIFERENCIA DE VALOR (TOLERANCIA)',
    result.conciliadosDiferenciaValor,
    'FFFEF3C7',
    'FFFFFBEB'
  );
  writeSection(
    'CONCILIADOS CON DIFERENCIA DE FECHA',
    result.conciliadosDiferenciaFecha,
    'FFE0F2FE',
    'FFF0F9FF'
  );
  writeSection(
    'CONCILIADOS AGRUPADOS (1↔N / N↔1)',
    result.conciliadosAgrupados,
    'FFE0E7FF',
    'FFEEF2FF'
  );
  writeSection(
    'CONCILIADOS MANUALMENTE',
    result.conciliadosManuales,
    'FFD1FAE5',
    'FFECFDF5'
  );
  writeSection('NO CONCILIADOS — BANCO', result.noBanco, 'FFFEE2E2', 'FFFEF2F2');
  writeSection('NO CONCILIADOS — AUXILIAR', result.noAuxiliar, 'FFFFEDD5', 'FFFFF7ED');

  fila++;
  ws.mergeCells(`A${fila}:L${fila}`);
  ws.getCell(`A${fila}`).value = 'TOTALES DE VERIFICACIÓN';
  ws.getCell(`A${fila}`).fill = fillStyle('FF334155');
  ws.getCell(`A${fila}`).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  fila++;

  const totHeaders = [
    '',
    'TOTAL DÉBITO BANCO',
    'TOTAL CRÉDITO BANCO',
    '',
    'TOTAL DÉBITO AUXILIAR',
    'TOTAL CRÉDITO AUXILIAR',
  ];
  totHeaders.forEach((h, i) => {
    const cell = ws.getCell(fila, i + 1);
    cell.value = h;
    cell.fill = fillStyle('FF475569');
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  });
  fila++;

  const totVals: (string | number)[] = [
    'TOTALES',
    result.totales.bancoDebito,
    result.totales.bancoCredito,
    '',
    result.totales.auxDebito,
    result.totales.auxCredito,
  ];
  totVals.forEach((v, i) => {
    const cell = ws.getCell(fila, i + 1);
    cell.value = v;
    cell.fill = fillStyle('FFF1F5F9');
    cell.font = { bold: true };
    if (i === 1 || i === 2 || i === 4 || i === 5) cell.numFmt = '#,##0.00';
  });

  if (result.gastosExcluidos.length > 0) {
    const colInicio = 14;
    ws.mergeCells(1, colInicio, 1, colInicio + 3);
    ws.getCell(1, colInicio).value = 'GASTOS BANCARIOS EXCLUIDOS';
    ws.getCell(1, colInicio).fill = fillStyle('FF0F766E');
    ws.getCell(1, colInicio).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getCell(1, colInicio).alignment = { horizontal: 'center' };

    ['FECHA', 'CONCEPTO', 'DÉBITO', 'CRÉDITO'].forEach((h, i) => {
      const cell = ws.getCell(3, colInicio + i);
      cell.value = h;
      cell.fill = fillStyle('FF115E59');
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    });

    const consMap = new Map<string, { deb: number; cred: number; count: number }>();
    let fg = 4;
    let totDeb = 0;
    let totCred = 0;
    result.gastosExcluidos.forEach((g, idx) => {
      totDeb += g.debito;
      totCred += g.credito;

      const key = g.concepto || 'Sin concepto';
      const cur = consMap.get(key) || { deb: 0, cred: 0, count: 0 };
      cur.deb += g.debito;
      cur.cred += g.credito;
      cur.count += 1;
      consMap.set(key, cur);

      const bg = idx % 2 === 0 ? 'FFCCFBF1' : 'FFFFFFFF';
      [formatFechaUTC(g.fecha), g.concepto, g.debito || '', g.credito || ''].forEach(
        (v, c) => {
          const cell = ws.getCell(fg, colInicio + c);
          cell.value = v;
          cell.fill = fillStyle(bg);
          if (c === 2 || c === 3) cell.numFmt = '#,##0.00';
        }
      );
      fg++;
    });

    ['TOTAL', '', totDeb, totCred].forEach((v, c) => {
      const cell = ws.getCell(fg, colInicio + c);
      cell.value = v;
      cell.fill = fillStyle('FF99F6E4');
      cell.font = { bold: true };
      if (c === 2 || c === 3) cell.numFmt = '#,##0.00';
    });

    const expensesConsolidated = Array.from(consMap.entries()).map(
      ([concepto, vals]) => ({
        concepto,
        deb: Math.round(vals.deb * 100) / 100,
        cred: Math.round(vals.cred * 100) / 100,
        count: vals.count,
      })
    );

    // Consolidated table right below excluded bank expenses on main sheet
    let fc = fg + 2;
    ws.mergeCells(fc, colInicio, fc, colInicio + 3);
    ws.getCell(fc, colInicio).value = 'CONSOLIDADO DE GASTOS POR CONCEPTO';
    ws.getCell(fc, colInicio).fill = fillStyle('FF134E4A');
    ws.getCell(fc, colInicio).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getCell(fc, colInicio).alignment = { horizontal: 'center' };
    fc++;

    ['CONCEPTO', 'TOTAL DÉBITO', 'TOTAL CRÉDITO', 'REGISTROS'].forEach((h, i) => {
      const cell = ws.getCell(fc, colInicio + i);
      cell.value = h;
      cell.fill = fillStyle('FF115E59');
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    });
    fc++;

    expensesConsolidated.forEach((item, idx) => {
      const bg = idx % 2 === 0 ? 'FFCCFBF1' : 'FFFFFFFF';
      [item.concepto, item.deb, item.cred, item.count].forEach((v, c) => {
        const cell = ws.getCell(fc, colInicio + c);
        cell.value = v;
        cell.fill = fillStyle(bg);
        if (c === 1 || c === 2) cell.numFmt = '#,##0.00';
      });
      fc++;
    });

    ['TOTAL CONSOLIDADO', totDeb, totCred, result.gastosExcluidos.length].forEach(
      (v, c) => {
        const cell = ws.getCell(fc, colInicio + c);
        cell.value = v;
        cell.fill = fillStyle('FF99F6E4');
        cell.font = { bold: true };
        if (c === 1 || c === 2) cell.numFmt = '#,##0.00';
      }
    );

    // Dedicated GASTOS_BANCARIOS sheet for easy review and printing
    const wsGastos = wb.addWorksheet('GASTOS_BANCARIOS');
    wsGastos.mergeCells('A1:D1');
    wsGastos.getCell('A1').value = 'CONSOLIDADO DE GASTOS BANCARIOS POR CONCEPTO';
    wsGastos.getCell('A1').fill = fillStyle('FF134E4A');
    wsGastos.getCell('A1').font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    wsGastos.getCell('A1').alignment = { horizontal: 'center' };

    ['CONCEPTO', 'TOTAL DÉBITO', 'TOTAL CRÉDITO', 'REGISTROS'].forEach((h, i) => {
      const cell = wsGastos.getCell(3, i + 1);
      cell.value = h;
      cell.fill = fillStyle('FF115E59');
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    });

    let gr = 4;
    expensesConsolidated.forEach((item, idx) => {
      const bg = idx % 2 === 0 ? 'FFF0FDFA' : 'FFFFFFFF';
      [item.concepto, item.deb, item.cred, item.count].forEach((v, c) => {
        const cell = wsGastos.getCell(gr, c + 1);
        cell.value = v;
        cell.fill = fillStyle(bg);
        if (c === 1 || c === 2) cell.numFmt = '#,##0.00';
      });
      gr++;
    });

    ['TOTAL CONSOLIDADO', totDeb, totCred, result.gastosExcluidos.length].forEach(
      (v, c) => {
        const cell = wsGastos.getCell(gr, c + 1);
        cell.value = v;
        cell.fill = fillStyle('FF99F6E4');
        cell.font = { bold: true };
        if (c === 1 || c === 2) cell.numFmt = '#,##0.00';
      }
    );

    gr += 2;
    wsGastos.mergeCells(gr, 1, gr, 4);
    wsGastos.getCell(gr, 1).value = 'DETALLE DE GASTOS BANCARIOS EXCLUIDOS';
    wsGastos.getCell(gr, 1).fill = fillStyle('FF0F766E');
    wsGastos.getCell(gr, 1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    wsGastos.getCell(gr, 1).alignment = { horizontal: 'center' };
    gr++;

    ['FECHA', 'CONCEPTO', 'DÉBITO', 'CRÉDITO'].forEach((h, i) => {
      const cell = wsGastos.getCell(gr, i + 1);
      cell.value = h;
      cell.fill = fillStyle('FF115E59');
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    });
    gr++;

    result.gastosExcluidos.forEach((g, idx) => {
      const bg = idx % 2 === 0 ? 'FFF0FDFA' : 'FFFFFFFF';
      [formatFechaUTC(g.fecha), g.concepto, g.debito || '', g.credito || ''].forEach(
        (v, c) => {
          const cell = wsGastos.getCell(gr, c + 1);
          cell.value = v;
          cell.fill = fillStyle(bg);
          if (c === 2 || c === 3) cell.numFmt = '#,##0.00';
        }
      );
      gr++;
    });

    ['TOTAL', '', totDeb, totCred].forEach((v, c) => {
      const cell = wsGastos.getCell(gr, c + 1);
      cell.value = v;
      cell.fill = fillStyle('FF99F6E4');
      cell.font = { bold: true };
      if (c === 2 || c === 3) cell.numFmt = '#,##0.00';
    });

    wsGastos.getColumn(1).width = 34;
    wsGastos.getColumn(2).width = 34;
    wsGastos.getColumn(3).width = 18;
    wsGastos.getColumn(4).width = 18;
  }

  // Dedicated Cuadre de Saldos sheet: Ajuste de Contabilidad hacia Saldo Final del Banco
  const bs = result.balanceSummary;
  if (bs.bankFinal !== null || bs.auxFinal !== null) {
    const wsBal = wb.addWorksheet('CUADRE_SALDOS');
    const isInvertido = result.config.matchMode === 'contable';

    wsBal.mergeCells('A1:C1');
    wsBal.getCell('A1').value = 'CUADRE Y AJUSTE DE SALDOS (DE CONTABILIDAD A BANCO)';
    wsBal.getCell('A1').fill = fillStyle('FF0F172A');
    wsBal.getCell('A1').font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
    wsBal.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
    wsBal.getRow(1).height = 26;

    wsBal.mergeCells('A2:C2');
    wsBal.getCell('A2').value = `Modo de cruce: ${
      isInvertido
        ? 'Invertido (Débito Aux = Entrada / Crédito Aux = Salida)'
        : 'Directo (Débito Aux = Salida / Crédito Aux = Entrada)'
    } | Ajuste calculado únicamente con valores no conciliados`;
    wsBal.getCell('A2').fill = fillStyle('FF1D4ED8');
    wsBal.getCell('A2').font = { color: { argb: 'FFFFFFFF' }, size: 9 };
    wsBal.getCell('A2').alignment = { horizontal: 'center' };

    ['CONCEPTO', 'SIGNO', 'VALOR ($ COP)'].forEach((h, i) => {
      const cell = wsBal.getCell(4, i + 1);
      cell.value = h;
      cell.fill = fillStyle('FF1E293B');
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { horizontal: i === 2 ? 'right' : i === 1 ? 'center' : 'left' };
    });

    const auxOutLabel = isInvertido
      ? 'Salidas en Contabilidad no reflejadas en Banco (Créditos Aux no conciliados)'
      : 'Salidas en Contabilidad no reflejadas en Banco (Débitos Aux no conciliados)';
    const auxInLabel = isInvertido
      ? 'Entradas en Contabilidad no reflejadas en Banco (Débitos Aux no conciliados)'
      : 'Entradas en Contabilidad no reflejadas en Banco (Créditos Aux no conciliados)';

    const lines: {
      row: number;
      label: string;
      sign: string;
      value: ExcelJS.CellValue;
      bold?: boolean;
      bg?: string;
      fontColor?: string;
    }[] = [
      {
        row: 5,
        label: 'Saldo Final según Contabilidad (Auxiliar)',
        sign: '=',
        value: bs.auxFinal ?? 'No informado',
        bold: true,
        bg: 'FFF1F5F9',
      },
      {
        row: 6,
        label: 'Entradas en Banco no registradas en Contabilidad (Créditos Banco no conc.)',
        sign: '(+)',
        value: bs.unmatchedBankCredits,
      },
      {
        row: 7,
        label: 'Salidas en Banco no registradas en Contabilidad (Débitos Banco no conc.)',
        sign: '(-)',
        value: bs.unmatchedBankDebits,
      },
      {
        row: 8,
        label: 'Ingresos / abonos en gastos bancarios excluidos (Créditos)',
        sign: '(+)',
        value: bs.excludedExpenseCredits,
      },
      {
        row: 9,
        label: 'Gastos bancarios excluidos no registrados en Contabilidad (Débitos)',
        sign: '(-)',
        value: bs.excludedExpenseDebits,
      },
      {
        row: 10,
        label: auxOutLabel,
        sign: '(+)',
        value: bs.auxOutflowsNotInBank,
      },
      {
        row: 11,
        label: auxInLabel,
        sign: '(-)',
        value: bs.auxInflowsNotInBank,
      },
      {
        row: 12,
        label: 'Total ajuste neto aplicado a Contabilidad',
        sign: '=',
        value: {
          formula: 'C6-C7+C8-C9+C10-C11',
          result: bs.netAdjustmentToBooks,
        },
        bold: true,
        bg: 'FFEFF6FF',
      },
      {
        row: 13,
        label: 'SALDO FINAL AJUSTADO EN CONTABILIDAD',
        sign: '=',
        value:
          bs.auxFinal !== null
            ? {
                formula: 'C5+C12',
                result: bs.reconciledBookBalance ?? undefined,
              }
            : 'No informado',
        bold: true,
        bg: 'FFDBEAFE',
      },
      {
        row: 14,
        label: 'Saldo Final según Extracto Bancario',
        sign: '=',
        value: bs.bankFinal ?? 'No informado',
        bold: true,
        bg: 'FFF1F5F9',
      },
      {
        row: 15,
        label: 'DIFERENCIA (Contabilidad Ajustada − Extracto Bancario)',
        sign: '=',
        value:
          bs.reconciledBookBalance !== null && bs.bankFinal !== null
            ? {
                formula: 'C13-C14',
                result: bs.finalDiff ?? undefined,
              }
            : 'N/A',
        bold: true,
        bg:
          bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.01
            ? 'FFDCFCE7'
            : bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.5
            ? 'FFFEF3C7'
            : 'FFFEE2E2',
        fontColor:
          bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.01
            ? 'FF166534'
            : bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.5
            ? 'FF92400E'
            : 'FF991B1B',
      },
    ];

    lines.forEach((ln) => {
      const cA = wsBal.getCell(ln.row, 1);
      const cB = wsBal.getCell(ln.row, 2);
      const cC = wsBal.getCell(ln.row, 3);
      cA.value = ln.label;
      cB.value = ln.sign;
      cC.value = ln.value;
      cB.alignment = { horizontal: 'center' };
      cC.alignment = { horizontal: 'right' };
      cC.numFmt = '#,##0.00';

      if (ln.bg) {
        cA.fill = fillStyle(ln.bg);
        cB.fill = fillStyle(ln.bg);
        cC.fill = fillStyle(ln.bg);
      }
      if (ln.bold || ln.fontColor) {
        const font: Partial<ExcelJS.Font> = {
          bold: Boolean(ln.bold),
          color: ln.fontColor ? { argb: ln.fontColor } : undefined,
        };
        cA.font = font;
        cB.font = font;
        cC.font = font;
      }
    });

    // Informational complementary check (initial balances & classic true book balance)
    let rInfo = 17;
    wsBal.mergeCells(`A${rInfo}:C${rInfo}`);
    wsBal.getCell(`A${rInfo}`).value = 'VERIFICACIÓN COMPLEMENTARIA (INFORMATIVO)';
    wsBal.getCell(`A${rInfo}`).fill = fillStyle('FF475569');
    wsBal.getCell(`A${rInfo}`).font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    rInfo++;

    const infoRows: [string, string, ExcelJS.CellValue][] = [
      ['Saldo Inicial Extracto Bancario', '', bs.bankInitial ?? 'No informado'],
      ['Saldo Inicial Auxiliar Contable', '', bs.auxInitial ?? 'No informado'],
      [
        'Diferencia en saldos iniciales (Banco − Auxiliar)',
        '=',
        bs.initialDiff !== null
          ? { formula: `C${rInfo}-C${rInfo + 1}`, result: bs.initialDiff }
          : 'N/A',
      ],
      [
        'Diferencia bruta antes de ajustes (Banco − Auxiliar Final)',
        '=',
        bs.rawDiff !== null
          ? { formula: 'C14-C5', result: bs.rawDiff }
          : 'N/A',
      ],
      [
        'Saldo real en Libros (solo aplicando movimientos pendientes del Banco y Gastos)',
        '=',
        bs.adjustedAuxBalance !== null
          ? { formula: 'C5+C6-C7+C8-C9', result: bs.adjustedAuxBalance }
          : 'N/A',
      ],
      [
        'Saldo real en Banco (solo revirtiendo movimientos en tránsito de Contabilidad)',
        '=',
        bs.adjustedBankBalance !== null
          ? { formula: 'C14-C10+C11', result: bs.adjustedBankBalance }
          : 'N/A',
      ],
    ];

    infoRows.forEach(([label, sign, val], idx) => {
      const rr = rInfo + idx;
      const cA = wsBal.getCell(rr, 1);
      const cB = wsBal.getCell(rr, 2);
      const cC = wsBal.getCell(rr, 3);
      cA.value = label;
      cB.value = sign;
      cC.value = val;
      cB.alignment = { horizontal: 'center' };
      cC.alignment = { horizontal: 'right' };
      if (typeof val === 'number' || (typeof val === 'object' && val !== null)) {
        cC.numFmt = '#,##0.00';
      }
      if (idx % 2 === 0) {
        cA.fill = fillStyle('FFF8FAFC');
        cB.fill = fillStyle('FFF8FAFC');
        cC.fill = fillStyle('FFF8FAFC');
      }
    });

    // Audit detail: summarize counts and list unreconciled records right below
    let rDet = rInfo + infoRows.length + 2;
    const writeUnmatchedDetail = (
      title: string,
      headerBg: string,
      headersArr: string[],
      dataRows: (string | number)[][]
    ) => {
      if (dataRows.length === 0) return;
      wsBal.mergeCells(`A${rDet}:D${rDet}`);
      wsBal.getCell(`A${rDet}`).value = title;
      wsBal.getCell(`A${rDet}`).fill = fillStyle(headerBg);
      wsBal.getCell(`A${rDet}`).font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      rDet++;

      headersArr.forEach((h, i) => {
        const cell = wsBal.getCell(rDet, i + 1);
        cell.value = h;
        cell.fill = fillStyle('FFE2E8F0');
        cell.font = { bold: true, size: 9 };
      });
      rDet++;

      dataRows.forEach((vals) => {
        vals.forEach((v, c) => {
          const cell = wsBal.getCell(rDet, c + 1);
          cell.value = v;
          if (c === 2 || c === 3) {
            cell.numFmt = '#,##0.00';
            cell.alignment = { horizontal: 'right' };
          }
        });
        rDet++;
      });
      rDet++;
    };

    writeUnmatchedDetail(
      `DETALLE: NO CONCILIADOS BANCO (${result.noBanco.length})`,
      'FF991B1B',
      ['FECHA', 'CONCEPTO', 'DÉBITO', 'CRÉDITO'],
      result.noBanco.map((r) => [
        formatFechaUTC(r.bancoFecha),
        r.bancoConcepto,
        r.bancoDebito || '',
        r.bancoCredito || '',
      ])
    );

    writeUnmatchedDetail(
      `DETALLE: NO CONCILIADOS AUXILIAR (${result.noAuxiliar.length})`,
      'FF9A3412',
      ['FECHA', 'CONCEPTO / DOC', 'DÉBITO', 'CRÉDITO'],
      result.noAuxiliar.map((r) => [
        formatFechaUTC(r.auxFecha),
        r.auxDoc ? `${r.auxDoc} · ${r.auxConcepto}` : r.auxConcepto,
        r.auxDebito || '',
        r.auxCredito || '',
      ])
    );

    wsBal.getColumn(1).width = 62;
    wsBal.getColumn(2).width = 10;
    wsBal.getColumn(3).width = 20;
    wsBal.getColumn(4).width = 20;
  }

  ws.columns.forEach((col, i) => {
    col.width = i === 1 || i === 5 || i === 13 || i === 14 ? 30 : 16;
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Conciliacion_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
