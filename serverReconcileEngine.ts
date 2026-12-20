import type {
  BalanceSummary,
  ExcludedExpense,
  ReconciledRecord,
  ReconciliationConfig,
  ReconciliationResult,
} from './src/types/reconciliation.ts';

const MONTH_MAP: Record<string, number> = {
  ene: 0,
  jan: 0,
  feb: 1,
  mar: 2,
  abr: 3,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  ago: 7,
  aug: 7,
  sep: 8,
  sept: 8,
  set: 8,
  oct: 9,
  nov: 10,
  dic: 11,
  dec: 11,
};

function hasYearInDateString(raw: unknown): boolean {
  if (raw instanceof Date) return !isNaN(raw.getTime());
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 90000) {
    return true;
  }
  const str = String(raw ?? '').trim();
  if (!str) return false;
  if (/^\d{5}$/.test(str)) return true;
  if (/\b(19|20)\d{2}\b/.test(str)) return true;
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2}(?:\s|$)/.test(str)) return true;
  if (/^\d{1,2}[-/\s]+[a-zA-ZáéíóúñÁÉÍÓÚÑ.]+[-/\s]+\d{2,4}(?:\s|$)/.test(str)) return true;
  return false;
}

function parseFlexibleDate(raw: unknown, defaultYear?: number): Date | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return new Date(Date.UTC(raw.getFullYear(), raw.getMonth(), raw.getDate()));
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 90000) {
    const excelEpoch = Date.UTC(1899, 11, 30);
    const d = new Date(excelEpoch + Math.round(raw) * 86400000);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  }

  const str = String(raw).trim();
  if (!str) return null;

  if (/^\d{5}$/.test(str)) {
    const serial = Number(str);
    if (serial > 20000 && serial < 90000) {
      const excelEpoch = Date.UTC(1899, 11, 30);
      const d = new Date(excelEpoch + serial * 86400000);
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
  }

  const fallbackYear =
    defaultYear && defaultYear >= 1990 && defaultYear <= 2100
      ? defaultYear
      : new Date().getFullYear();

  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, m, d));
      if (!isNaN(dt.getTime())) return dt;
    }
  }

  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})(?:\s.*)?$/);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]) - 1;
    let y = Number(dmyMatch[3]);
    if (y < 100) y += 2000;
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(y, m, d));
      if (!isNaN(dt.getTime())) return dt;
    }
  }

  const dmNoYearMatch = str.match(/^(\d{1,2})[-/](\d{1,2})(?:\s.*)?$/);
  if (dmNoYearMatch) {
    const d = Number(dmNoYearMatch[1]);
    const m = Number(dmNoYearMatch[2]) - 1;
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(fallbackYear, m, d));
      if (!isNaN(dt.getTime())) return dt;
    }
  }

  const cleanAlpha = str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\./g, '')
    .replace(/\bde\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const dayMonthMatch = cleanAlpha.match(
    /^(\d{1,2})[-/\s]+([a-z]{3,12})(?:[-/\s,]+(\d{2,4}))?$/
  );
  if (dayMonthMatch) {
    const d = Number(dayMonthMatch[1]);
    const mName = dayMonthMatch[2].slice(0, 4);
    const m = MONTH_MAP[mName] ?? MONTH_MAP[dayMonthMatch[2].slice(0, 3)];
    if (m !== undefined && d >= 1 && d <= 31) {
      let y = dayMonthMatch[3] ? Number(dayMonthMatch[3]) : fallbackYear;
      if (y < 100) y += 2000;
      const dt = new Date(Date.UTC(y, m, d));
      if (!isNaN(dt.getTime())) return dt;
    }
  }

  const monthDayMatch = cleanAlpha.match(
    /^([a-z]{3,12})[-/\s]+(\d{1,2})(?:[-/\s,]+(\d{2,4}))?$/
  );
  if (monthDayMatch) {
    const mName = monthDayMatch[1].slice(0, 4);
    const m = MONTH_MAP[mName] ?? MONTH_MAP[monthDayMatch[1].slice(0, 3)];
    const d = Number(monthDayMatch[2]);
    if (m !== undefined && d >= 1 && d <= 31) {
      let y = monthDayMatch[3] ? Number(monthDayMatch[3]) : fallbackYear;
      if (y < 100) y += 2000;
      const dt = new Date(Date.UTC(y, m, d));
      if (!isNaN(dt.getTime())) return dt;
    }
  }

  if (/\b(19|20)\d{2}\b/.test(str)) {
    const fallback = new Date(str);
    if (!isNaN(fallback.getTime())) {
      return new Date(
        Date.UTC(fallback.getUTCFullYear(), fallback.getUTCMonth(), fallback.getUTCDate())
      );
    }
  }

  return null;
}

function inferDominantYear(rows: string[][]): number | null {
  const counts = new Map<number, number>();
  const sampleLimit = Math.min(rows.length, 200);
  for (let i = 0; i < sampleLimit; i++) {
    const cell = rows[i]?.[0];
    if (!cell || !hasYearInDateString(cell)) continue;
    const parsed = parseFlexibleDate(cell);
    if (parsed) {
      const y = parsed.getUTCFullYear();
      if (y >= 2000 && y <= 2100) {
        counts.set(y, (counts.get(y) ?? 0) + 1);
      }
    }
  }
  let bestYear: number | null = null;
  let bestCount = 0;
  counts.forEach((c, y) => {
    if (c > bestCount) {
      bestCount = c;
      bestYear = y;
    }
  });
  return bestYear;
}

function parseFlexibleAmount(raw: unknown, keepSign = false): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return 0;
    const rounded = Math.round(raw * 100) / 100;
    return keepSign ? rounded : Math.abs(rounded);
  }

  let s = String(raw).trim();
  if (!s) return 0;

  let isNegative = false;
  if (
    (s.startsWith('(') && s.endsWith(')')) ||
    s.startsWith('-') ||
    s.endsWith('-')
  ) {
    isNegative = true;
  }

  s = s.replace(/[$€£COP\s]/gi, '');
  if (s.startsWith('(') && s.endsWith(')')) {
    s = s.slice(1, -1);
  }
  s = s.replace(/^-/, '').replace(/-$/, '');

  if (!s) return 0;

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');

  if (hasComma && hasDot) {
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma > lastDot) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = s.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      s = parts[0] + '.' + parts[1];
    } else if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) {
      s = s.replace(/,/g, '');
    } else {
      s = s.replace(',', '.');
    }
  } else if (hasDot) {
    const parts = s.split('.');
    if (parts.length > 2) {
      s = s.replace(/\./g, '');
    } else if (parts.length === 2 && parts[1].length === 3 && parts[0].length >= 1) {
      s = s.replace(/\./g, '');
    }
  }

  const num = Number(s);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(Math.abs(num) * 100) / 100;
  return keepSign && isNegative ? -rounded : rounded;
}

interface ParsedExtractoItem {
  idx: number;
  fecha: Date | null;
  concepto: string;
  debito: number;
  credito: number;
}

interface ParsedAuxiliarItem {
  idx: number;
  fecha: Date | null;
  concepto: string;
  doc: string;
  tercero: string;
  debito: number;
  credito: number;
}

function findSubsetMatch<T extends { amount: number }>(
  items: T[],
  targetAmount: number,
  maxTol: number
): { indices: number[]; diff: number } | null {
  const pool = items.slice(0, 16);
  const n = pool.length;
  if (n < 2) return null;

  let bestIndices: number[] | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;

  const backtrack = (start: number, currentSum: number, chosen: number[]) => {
    if (chosen.length >= 2) {
      const diff = Math.round(Math.abs(currentSum - targetAmount) * 100) / 100;
      if (diff <= maxTol + 0.0001) {
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIndices = [...chosen];
        }
        if (diff <= 0.005) return;
      }
    }
    if (chosen.length >= 6) return;
    if (currentSum > targetAmount + maxTol + 0.005) return;

    for (let i = start; i < n; i++) {
      chosen.push(i);
      backtrack(i + 1, currentSum + pool[i].amount, chosen);
      chosen.pop();
      if (bestDiff <= 0.005) return;
    }
  };

  backtrack(0, 0, []);
  if (!bestIndices) return null;
  return { indices: bestIndices, diff: bestDiff };
}

export function computeBalanceSummaryServer(
  config: ReconciliationConfig,
  noBanco: ReconciledRecord[],
  noAuxiliar: ReconciledRecord[],
  gastosExcluidos: ExcludedExpense[]
): BalanceSummary {
  const bankInitial = config.balances?.bankInitial ?? null;
  const bankFinal = config.balances?.bankFinal ?? null;
  const auxInitial = config.balances?.auxInitial ?? null;
  const auxFinal = config.balances?.auxFinal ?? null;

  const unmatchedBankDebits = Math.round(
    noBanco.reduce((s, r) => s + r.bancoDebito, 0) * 100
  ) / 100;
  const unmatchedBankCredits = Math.round(
    noBanco.reduce((s, r) => s + r.bancoCredito, 0) * 100
  ) / 100;
  const unmatchedAuxDebits = Math.round(
    noAuxiliar.reduce((s, r) => s + r.auxDebito, 0) * 100
  ) / 100;
  const unmatchedAuxCredits = Math.round(
    noAuxiliar.reduce((s, r) => s + r.auxCredito, 0) * 100
  ) / 100;
  const excludedExpenseDebits = Math.round(
    gastosExcluidos.reduce((s, g) => s + g.debito, 0) * 100
  ) / 100;
  const excludedExpenseCredits = Math.round(
    gastosExcluidos.reduce((s, g) => s + g.credito, 0) * 100
  ) / 100;

  const initialDiff =
    bankInitial !== null && auxInitial !== null
      ? Math.round((bankInitial - auxInitial) * 100) / 100
      : null;

  const rawDiff =
    bankFinal !== null && auxFinal !== null
      ? Math.round((bankFinal - auxFinal) * 100) / 100
      : null;

  const auxOutflowsNotInBank =
    config.matchMode === 'contable' ? unmatchedAuxCredits : unmatchedAuxDebits;
  const auxInflowsNotInBank =
    config.matchMode === 'contable' ? unmatchedAuxDebits : unmatchedAuxCredits;

  const netAdjustmentToBooks =
    Math.round(
      (unmatchedBankCredits -
        unmatchedBankDebits +
        excludedExpenseCredits -
        excludedExpenseDebits +
        auxOutflowsNotInBank -
        auxInflowsNotInBank) *
        100
    ) / 100;

  const reconciledBookBalance =
    auxFinal !== null
      ? Math.round((auxFinal + netAdjustmentToBooks) * 100) / 100
      : null;

  const finalDiff =
    reconciledBookBalance !== null && bankFinal !== null
      ? Math.round((reconciledBookBalance - bankFinal) * 100) / 100
      : null;

  const adjustedBankBalance =
    bankFinal !== null
      ? Math.round((bankFinal + auxInflowsNotInBank - auxOutflowsNotInBank) * 100) / 100
      : null;

  const adjustedAuxBalance =
    auxFinal !== null
      ? Math.round(
          (auxFinal +
            unmatchedBankCredits -
            unmatchedBankDebits +
            excludedExpenseCredits -
            excludedExpenseDebits) *
            100
        ) / 100
      : null;

  return {
    bankInitial,
    bankFinal,
    auxInitial,
    auxFinal,
    rawDiff,
    initialDiff,
    unmatchedBankDebits,
    unmatchedBankCredits,
    unmatchedAuxDebits,
    unmatchedAuxCredits,
    auxOutflowsNotInBank,
    auxInflowsNotInBank,
    excludedExpenseDebits,
    excludedExpenseCredits,
    netAdjustmentToBooks,
    reconciledBookBalance,
    finalDiff,
    adjustedBankBalance,
    adjustedAuxBalance,
  };
}

export function runReconciliationOnServer(
  extractoRows: string[][],
  auxiliarRows: string[][],
  diccionarioRows: string[][],
  config: ReconciliationConfig
): ReconciliationResult {
  const auxDominantYear = inferDominantYear(auxiliarRows);
  const bankDominantYear = inferDominantYear(extractoRows);
  const currentYear = new Date().getFullYear();
  const bankFallbackYear = bankDominantYear ?? auxDominantYear ?? currentYear;
  const auxFallbackYear = auxDominantYear ?? bankDominantYear ?? currentYear;

  const keywords = diccionarioRows
    .map((r) => String(r[0] || '').trim().toUpperCase())
    .filter(Boolean);

  const gastosExcluidos: ExcludedExpense[] = [];
  const extractoValidos: ParsedExtractoItem[] = [];

  extractoRows.forEach((row, idx) => {
    const hasData = row.some((cell) => String(cell ?? '').trim() !== '');
    if (!hasData) return;

    const fecha = parseFlexibleDate(row[0], bankFallbackYear);
    const concepto = String(row[1] ?? '').trim();
    const debito = parseFlexibleAmount(row[2]);
    const credito = parseFlexibleAmount(row[3]);

    if (!fecha && debito === 0 && credito === 0) return;

    if (config.excludeBankExpenses && keywords.length > 0) {
      const upperConcept = concepto.toUpperCase();
      const isExpense = keywords.some((kw) => upperConcept.includes(kw));
      if (isExpense) {
        gastosExcluidos.push({ fecha, concepto, debito, credito });
        return;
      }
    }

    extractoValidos.push({ idx, fecha, concepto, debito, credito });
  });

  const auxiliarValidos: ParsedAuxiliarItem[] = [];
  auxiliarRows.forEach((row, idx) => {
    const hasData = row.some((cell) => String(cell ?? '').trim() !== '');
    if (!hasData) return;

    const fecha = parseFlexibleDate(row[0], auxFallbackYear);
    const concepto = String(row[1] ?? '').trim();
    const doc = String(row[2] ?? '').trim();
    const tercero = String(row[3] ?? '').trim();
    const debito = parseFlexibleAmount(row[4]);
    const credito = parseFlexibleAmount(row[5]);

    if (!fecha && debito === 0 && credito === 0) return;

    auxiliarValidos.push({ idx, fecha, concepto, doc, tercero, debito, credito });
  });

  const usedBank = new Set<number>();
  const usedAux = new Set<number>();

  const conciliadosExactos: ReconciledRecord[] = [];
  const conciliadosDiferenciaValor: ReconciledRecord[] = [];
  const conciliadosDiferenciaFecha: ReconciledRecord[] = [];
  const conciliadosAgrupados: ReconciledRecord[] = [];

  const getComparableDiff = (
    b: ParsedExtractoItem,
    a: ParsedAuxiliarItem
  ): { matchable: boolean; diff: number } => {
    if (config.matchMode === 'contable') {
      if (b.debito > 0 && a.credito > 0 && b.credito === 0 && a.debito === 0) {
        return { matchable: true, diff: Math.abs(b.debito - a.credito) };
      }
      if (b.credito > 0 && a.debito > 0 && b.debito === 0 && a.credito === 0) {
        return { matchable: true, diff: Math.abs(b.credito - a.debito) };
      }
      if (b.debito > 0 && a.credito > 0) return { matchable: true, diff: Math.abs(b.debito - a.credito) };
      if (b.credito > 0 && a.debito > 0) return { matchable: true, diff: Math.abs(b.credito - a.debito) };
      return { matchable: false, diff: Number.POSITIVE_INFINITY };
    } else {
      if (b.debito > 0 && a.debito > 0 && b.credito === 0 && a.credito === 0) {
        return { matchable: true, diff: Math.abs(b.debito - a.debito) };
      }
      if (b.credito > 0 && a.credito > 0 && b.debito === 0 && a.debito === 0) {
        return { matchable: true, diff: Math.abs(b.credito - a.credito) };
      }
      if (b.debito > 0 && a.debito > 0) return { matchable: true, diff: Math.abs(b.debito - a.debito) };
      if (b.credito > 0 && a.credito > 0) return { matchable: true, diff: Math.abs(b.credito - a.credito) };
      return { matchable: false, diff: Number.POSITIVE_INFINITY };
    }
  };

  const makeMatchedRecord = (
    b: ParsedExtractoItem,
    a: ParsedAuxiliarItem,
    estado: ReconciledRecord['estado'],
    observacion: string,
    diferenciaValor: number,
    diferenciaDias: number
  ): ReconciledRecord => ({
    id: `m-${b.idx}-${a.idx}`,
    bancoFecha: b.fecha,
    bancoConcepto: b.concepto,
    bancoDebito: b.debito,
    bancoCredito: b.credito,
    auxFecha: a.fecha,
    auxConcepto: a.concepto,
    auxDoc: a.doc,
    auxTercero: a.tercero,
    auxDebito: a.debito,
    auxCredito: a.credito,
    estado,
    observacion,
    diferenciaValor: Math.round(diferenciaValor * 100) / 100,
    diferenciaDias,
  });

  const dateKey = (d: Date | null): string => {
    if (!d || isNaN(d.getTime())) return 'none';
    return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
  };

  const auxByDate = new Map<string, number[]>();
  auxiliarValidos.forEach((a, ai) => {
    const key = dateKey(a.fecha);
    const bucket = auxByDate.get(key);
    if (bucket) bucket.push(ai);
    else auxByDate.set(key, [ai]);
  });

  // PASS 1: Exact Date + Exact Value
  for (let bi = 0; bi < extractoValidos.length; bi++) {
    if (usedBank.has(bi)) continue;
    const b = extractoValidos[bi];
    const candidates = auxByDate.get(dateKey(b.fecha));
    if (!candidates) continue;

    for (let k = 0; k < candidates.length; k++) {
      const ai = candidates[k];
      if (usedAux.has(ai)) continue;
      const a = auxiliarValidos[ai];

      const { matchable, diff } = getComparableDiff(b, a);
      if (matchable && diff <= 0.005) {
        usedBank.add(bi);
        usedAux.add(ai);
        conciliadosExactos.push(
          makeMatchedRecord(b, a, 'Conciliado', 'Coincidencia exacta', 0, 0)
        );
        break;
      }
    }
  }

  // PASS 2: Exact Date + Tolerance range
  for (let bi = 0; bi < extractoValidos.length; bi++) {
    if (usedBank.has(bi)) continue;
    const b = extractoValidos[bi];
    const candidates = auxByDate.get(dateKey(b.fecha));
    if (!candidates) continue;

    let bestAi = -1;
    let bestDiff = Number.POSITIVE_INFINITY;

    for (let k = 0; k < candidates.length; k++) {
      const ai = candidates[k];
      if (usedAux.has(ai)) continue;
      const a = auxiliarValidos[ai];

      const { matchable, diff } = getComparableDiff(b, a);
      const roundedDiff = Math.round(diff * 100) / 100;
      if (matchable && roundedDiff > 0 && roundedDiff <= config.maxTolerance + 0.0001) {
        if (roundedDiff < bestDiff) {
          bestDiff = roundedDiff;
          bestAi = ai;
        }
      }
    }

    if (bestAi !== -1) {
      const a = auxiliarValidos[bestAi];
      usedBank.add(bi);
      usedAux.add(bestAi);
      const inRangeLabel =
        bestDiff >= config.minTolerance - 0.0001
          ? `Dif. en rango ($${bestDiff.toFixed(2)})`
          : `Dif. centavos ($${bestDiff.toFixed(2)})`;
      conciliadosDiferenciaValor.push(
        makeMatchedRecord(b, a, 'Conciliado (Dif. valor)', inRangeLabel, bestDiff, 0)
      );
    }
  }

  // PASS 3: Date tolerance window
  if (config.dateToleranceDays > 0) {
    for (let bi = 0; bi < extractoValidos.length; bi++) {
      if (usedBank.has(bi)) continue;
      const b = extractoValidos[bi];
      if (!b.fecha) continue;

      let bestAi = -1;
      let bestScore = Number.POSITIVE_INFINITY;
      let bestDiffVal = 0;
      let bestDays = 0;

      for (let offset = -config.dateToleranceDays; offset <= config.dateToleranceDays; offset++) {
        if (offset === 0) continue;
        const targetDate = new Date(b.fecha.getTime() + offset * 86400000);
        const candidates = auxByDate.get(dateKey(targetDate));
        if (!candidates) continue;

        const days = Math.abs(offset);
        for (let k = 0; k < candidates.length; k++) {
          const ai = candidates[k];
          if (usedAux.has(ai)) continue;
          const a = auxiliarValidos[ai];

          const { matchable, diff } = getComparableDiff(b, a);
          const roundedDiff = Math.round(diff * 100) / 100;
          if (matchable && roundedDiff <= config.maxTolerance + 0.0001) {
            const score = days * 10 + roundedDiff;
            if (score < bestScore) {
              bestScore = score;
              bestAi = ai;
              bestDiffVal = roundedDiff;
              bestDays = days;
            }
          }
        }
      }

      if (bestAi !== -1) {
        const a = auxiliarValidos[bestAi];
        usedBank.add(bi);
        usedAux.add(bestAi);
        const obs =
          bestDiffVal > 0
            ? `Dif. ${bestDays} día(s) y $${bestDiffVal.toFixed(2)}`
            : `Dif. ${bestDays} día(s)`;
        conciliadosDiferenciaFecha.push(
          makeMatchedRecord(
            b,
            a,
            'Conciliado (Dif. fecha)',
            obs,
            bestDiffVal,
            bestDays
          )
        );
      }
    }
  }

  // PASS 4: Grouped Matching (1↔N / N↔1)
  if (config.enableGroupedMatching) {
    for (let bi = 0; bi < extractoValidos.length; bi++) {
      if (usedBank.has(bi)) continue;
      const b = extractoValidos[bi];
      const candidates = auxByDate.get(dateKey(b.fecha));
      if (!candidates || candidates.length < 2) continue;

      const isBankDeb = b.debito > 0 && b.credito === 0;
      const isBankCred = b.credito > 0 && b.debito === 0;
      if (!isBankDeb && !isBankCred) continue;

      const targetAmt = isBankDeb ? b.debito : b.credito;
      const expectAuxDeb = config.matchMode === 'directo' ? isBankDeb : isBankCred;

      const pool = candidates
        .filter((ai) => !usedAux.has(ai))
        .map((ai) => {
          const a = auxiliarValidos[ai];
          const amt = expectAuxDeb
            ? a.debito > 0 && a.credito === 0
              ? a.debito
              : 0
            : a.credito > 0 && a.debito === 0
            ? a.credito
            : 0;
          return { ai, item: a, amount: amt };
        })
        .filter((x) => x.amount > 0 && x.amount < targetAmt);

      const found = findSubsetMatch(pool, targetAmt, config.maxTolerance);
      if (found) {
        usedBank.add(bi);
        const matchedAux = found.indices.map((pi) => pool[pi]);
        matchedAux.forEach((m) => usedAux.add(m.ai));
        const auxDebSum = matchedAux.reduce((s, m) => s + m.item.debito, 0);
        const auxCredSum = matchedAux.reduce((s, m) => s + m.item.credito, 0);
        const docs = matchedAux
          .map((m) => m.item.doc || m.item.concepto)
          .filter(Boolean)
          .slice(0, 3)
          .join(', ');

        conciliadosAgrupados.push({
          id: `g-b${b.idx}-a${matchedAux.map((m) => m.item.idx).join('_')}`,
          bancoFecha: b.fecha,
          bancoConcepto: b.concepto,
          bancoDebito: b.debito,
          bancoCredito: b.credito,
          auxFecha: matchedAux[0].item.fecha,
          auxConcepto: `Agrupado (${matchedAux.length} movs): ${docs}`,
          auxDoc: `${matchedAux.length} docs`,
          auxTercero: matchedAux[0].item.tercero,
          auxDebito: Math.round(auxDebSum * 100) / 100,
          auxCredito: Math.round(auxCredSum * 100) / 100,
          estado: 'Conciliado (Agrupado)',
          observacion:
            found.diff > 0.005
              ? `Cruce 1↔${matchedAux.length} (Dif. $${found.diff.toFixed(2)})`
              : `Cruce 1↔${matchedAux.length} exacto`,
          diferenciaValor: found.diff,
          diferenciaDias: 0,
          groupDetails: {
            bankItems: [
              {
                fecha: b.fecha,
                concepto: b.concepto,
                debito: b.debito,
                credito: b.credito,
              },
            ],
            auxItems: matchedAux.map((m) => ({
              fecha: m.item.fecha,
              concepto: m.item.concepto,
              doc: m.item.doc,
              tercero: m.item.tercero,
              debito: m.item.debito,
              credito: m.item.credito,
            })),
          },
        });
      }
    }

    const bankByDate = new Map<string, number[]>();
    extractoValidos.forEach((b, bi) => {
      if (usedBank.has(bi)) return;
      const key = dateKey(b.fecha);
      const bucket = bankByDate.get(key);
      if (bucket) bucket.push(bi);
      else bankByDate.set(key, [bi]);
    });

    for (let ai = 0; ai < auxiliarValidos.length; ai++) {
      if (usedAux.has(ai)) continue;
      const a = auxiliarValidos[ai];
      const candidates = bankByDate.get(dateKey(a.fecha));
      if (!candidates || candidates.length < 2) continue;

      const isAuxDeb = a.debito > 0 && a.credito === 0;
      const isAuxCred = a.credito > 0 && a.debito === 0;
      if (!isAuxDeb && !isAuxCred) continue;

      const targetAmt = isAuxDeb ? a.debito : a.credito;
      const expectBankDeb = config.matchMode === 'directo' ? isAuxDeb : isAuxCred;

      const pool = candidates
        .filter((bi) => !usedBank.has(bi))
        .map((bi) => {
          const b = extractoValidos[bi];
          const amt = expectBankDeb
            ? b.debito > 0 && b.credito === 0
              ? b.debito
              : 0
            : b.credito > 0 && b.debito === 0
            ? b.credito
            : 0;
          return { bi, item: b, amount: amt };
        })
        .filter((x) => x.amount > 0 && x.amount < targetAmt);

      const found = findSubsetMatch(pool, targetAmt, config.maxTolerance);
      if (found) {
        usedAux.add(ai);
        const matchedBank = found.indices.map((pi) => pool[pi]);
        matchedBank.forEach((m) => usedBank.add(m.bi));
        const bankDebSum = matchedBank.reduce((s, m) => s + m.item.debito, 0);
        const bankCredSum = matchedBank.reduce((s, m) => s + m.item.credito, 0);
        const concepts = matchedBank
          .map((m) => m.item.concepto)
          .filter(Boolean)
          .slice(0, 2)
          .join(', ');

        conciliadosAgrupados.push({
          id: `g-bn${matchedBank.map((m) => m.item.idx).join('_')}-a${a.idx}`,
          bancoFecha: matchedBank[0].item.fecha,
          bancoConcepto: `Agrupado (${matchedBank.length} movs): ${concepts}`,
          bancoDebito: Math.round(bankDebSum * 100) / 100,
          bancoCredito: Math.round(bankCredSum * 100) / 100,
          auxFecha: a.fecha,
          auxConcepto: a.concepto,
          auxDoc: a.doc,
          auxTercero: a.tercero,
          auxDebito: a.debito,
          auxCredito: a.credito,
          estado: 'Conciliado (Agrupado)',
          observacion:
            found.diff > 0.005
              ? `Cruce ${matchedBank.length}↔1 (Dif. $${found.diff.toFixed(2)})`
              : `Cruce ${matchedBank.length}↔1 exacto`,
          diferenciaValor: found.diff,
          diferenciaDias: 0,
          groupDetails: {
            bankItems: matchedBank.map((m) => ({
              fecha: m.item.fecha,
              concepto: m.item.concepto,
              debito: m.item.debito,
              credito: m.item.credito,
            })),
            auxItems: [
              {
                fecha: a.fecha,
                concepto: a.concepto,
                doc: a.doc,
                tercero: a.tercero,
                debito: a.debito,
                credito: a.credito,
              },
            ],
          },
        });
      }
    }
  }

  const noBanco: ReconciledRecord[] = [];
  extractoValidos.forEach((b, bi) => {
    if (usedBank.has(bi)) return;
    noBanco.push({
      id: `nb-${b.idx}`,
      bancoFecha: b.fecha,
      bancoConcepto: b.concepto,
      bancoDebito: b.debito,
      bancoCredito: b.credito,
      auxFecha: null,
      auxConcepto: '',
      auxDoc: '',
      auxTercero: '',
      auxDebito: 0,
      auxCredito: 0,
      estado: 'No conciliado (Banco)',
      observacion: 'Sin registro equivalente en Auxiliar',
      diferenciaValor: 0,
      diferenciaDias: 0,
    });
  });

  const noAuxiliar: ReconciledRecord[] = [];
  auxiliarValidos.forEach((a, ai) => {
    if (usedAux.has(ai)) return;
    noAuxiliar.push({
      id: `na-${a.idx}`,
      bancoFecha: null,
      bancoConcepto: '',
      bancoDebito: 0,
      bancoCredito: 0,
      auxFecha: a.fecha,
      auxConcepto: a.concepto,
      auxDoc: a.doc,
      auxTercero: a.tercero,
      auxDebito: a.debito,
      auxCredito: a.credito,
      estado: 'No conciliado (Auxiliar)',
      observacion: 'Sin registro equivalente en Extracto',
      diferenciaValor: 0,
      diferenciaDias: 0,
    });
  });

  const allBank = [
    ...conciliadosExactos,
    ...conciliadosDiferenciaValor,
    ...conciliadosDiferenciaFecha,
    ...conciliadosAgrupados,
    ...noBanco,
  ];
  const allAux = [
    ...conciliadosExactos,
    ...conciliadosDiferenciaValor,
    ...conciliadosDiferenciaFecha,
    ...conciliadosAgrupados,
    ...noAuxiliar,
  ];

  const bancoDebito = allBank.reduce((s, r) => s + r.bancoDebito, 0);
  const bancoCredito = allBank.reduce((s, r) => s + r.bancoCredito, 0);
  const auxDebito = allAux.reduce((s, r) => s + r.auxDebito, 0);
  const auxCredito = allAux.reduce((s, r) => s + r.auxCredito, 0);

  const balanceSummary = computeBalanceSummaryServer(
    config,
    noBanco,
    noAuxiliar,
    gastosExcluidos
  );

  return {
    conciliadosExactos,
    conciliadosDiferenciaValor,
    conciliadosDiferenciaFecha,
    conciliadosAgrupados,
    conciliadosManuales: [],
    noBanco,
    noAuxiliar,
    gastosExcluidos,
    totales: {
      bancoDebito: Math.round(bancoDebito * 100) / 100,
      bancoCredito: Math.round(bancoCredito * 100) / 100,
      auxDebito: Math.round(auxDebito * 100) / 100,
      auxCredito: Math.round(auxCredito * 100) / 100,
    },
    balanceSummary,
    executedAt: new Date(),
    config,
  };
}
