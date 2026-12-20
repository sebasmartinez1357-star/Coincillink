import {
  BalanceSummary,
  ExcludedExpense,
  ReconciledRecord,
  ReconciliationConfig,
} from '../types/reconciliation';

export const DEFAULT_EXPENSE_KEYWORDS = [
  'GMF',
  '4X1000',
  '4 X 1000',
  'COMISION',
  'CUOTA DE MANEJO',
  'IVA COMISION',
  'COBRO CHEQUERA',
  'INTERESES',
  'RETEFUENTE',
  'GRAVAMEN',
];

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

export function hasYearInDateString(raw: unknown): boolean {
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

export function inferDominantYear(rows: string[][]): number | null {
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

export function parseFlexibleDate(raw: unknown, defaultYear?: number): Date | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return new Date(Date.UTC(raw.getFullYear(), raw.getMonth(), raw.getDate()));
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 90000) {
    const excelEpoch = Date.UTC(1899, 11, 30);
    const ms = excelEpoch + Math.round(raw) * 86400000;
    const d = new Date(ms);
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

  // Yearless numeric date: dd/mm or dd-mm (common in Colombian bank statements)
  const dmNoYearMatch = str.match(/^(\d{1,2})[-/](\d{1,2})(?:\s.*)?$/);
  if (dmNoYearMatch) {
    const d = Number(dmNoYearMatch[1]);
    const m = Number(dmNoYearMatch[2]) - 1;
    if (m >= 0 && m <= 11 && d >= 1 && d <= 31) {
      const dt = new Date(Date.UTC(fallbackYear, m, d));
      if (!isNaN(dt.getTime())) return dt;
    }
  }

  // Text month dates: "15-Nov", "15/ene", "15 nov 2026", "Nov 15", "Nov-15-2026"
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

  // Only allow JS Date fallback if string explicitly has a 4-digit year (avoids V8 defaulting to 2001)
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

export function formatFechaUTC(d: Date | null | undefined): string {
  if (!d || isNaN(d.getTime())) return '';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function parseFlexibleAmount(raw: unknown, keepSign = false): number {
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

export function formatCOP(n: number | '' | null | undefined): string {
  if (n === '' || n === null || n === undefined) return '';
  return Number(n).toLocaleString('es-CO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function computeBalanceSummary(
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

  // Determine which Auxiliar column represents an outflow (salida) vs inflow (entrada)
  // - In "directo" mode: Aux follows bank convention (Débito = salida, Crédito = entrada)
  // - In "contable" (invertido) mode: Aux follows accounting asset convention (Débito = entrada, Crédito = salida)
  const auxOutflowsNotInBank =
    config.matchMode === 'contable' ? unmatchedAuxCredits : unmatchedAuxDebits;
  const auxInflowsNotInBank =
    config.matchMode === 'contable' ? unmatchedAuxDebits : unmatchedAuxCredits;

  // Exact bank-reconciliation adjustment from Saldo Final Contabilidad -> Saldo Final Banco
  // using ONLY unreconciled items (plus excluded bank expenses, which are bank-only items not in books):
  //   + Unmatched Bank Credits (entran en banco, faltan en contabilidad)
  //   - Unmatched Bank Debits  (salen en banco, faltan en contabilidad)
  //   + Excluded Expense Credits (ingresos bancarios excluidos del cruce)
  //   - Excluded Expense Debits  (gastos bancarios / GMF / comisiones excluidos del cruce)
  //   + Aux Outflows Not In Bank (salidas registradas en contabilidad que aún no debita el banco)
  //   - Aux Inflows Not In Bank  (entradas registradas en contabilidad que aún no acredita el banco)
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

  // Classic "saldo real / verdadero" (only bank-side adjustments applied to books, vs aux-side applied to bank)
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
