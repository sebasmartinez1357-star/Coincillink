import { auth } from '../firebase';
import type {
  ExcludedExpense,
  GroupedMatchItem,
  ReconciledRecord,
  ReconciliationConfig,
  ReconciliationResult,
} from '../types/reconciliation';

function reviveDate(val: unknown): Date | null {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === 'string') {
    const d = new Date(val);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function reviveGroupItem(item: Record<string, unknown>): GroupedMatchItem {
  return {
    fecha: reviveDate(item.fecha),
    concepto: String(item.concepto ?? ''),
    doc: typeof item.doc === 'string' ? item.doc : undefined,
    tercero: typeof item.tercero === 'string' ? item.tercero : undefined,
    debito: Number(item.debito ?? 0),
    credito: Number(item.credito ?? 0),
  };
}

function reviveRecord(rec: Record<string, unknown>): ReconciledRecord {
  const rawGd = rec.groupDetails as
    | { bankItems?: Record<string, unknown>[]; auxItems?: Record<string, unknown>[] }
    | undefined;
  return {
    ...(rec as unknown as ReconciledRecord),
    bancoFecha: reviveDate(rec.bancoFecha),
    auxFecha: reviveDate(rec.auxFecha),
    groupDetails: rawGd
      ? {
          bankItems: Array.isArray(rawGd.bankItems)
            ? rawGd.bankItems.map(reviveGroupItem)
            : [],
          auxItems: Array.isArray(rawGd.auxItems)
            ? rawGd.auxItems.map(reviveGroupItem)
            : [],
        }
      : undefined,
  };
}

function reviveExpense(exp: Record<string, unknown>): ExcludedExpense {
  return {
    fecha: reviveDate(exp.fecha),
    concepto: String(exp.concepto ?? ''),
    debito: Number(exp.debito ?? 0),
    credito: Number(exp.credito ?? 0),
  };
}

export async function getAuthBearerHeader(): Promise<Record<string, string>> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Debes iniciar sesión para ejecutar esta operación.');
  }
  const token = await currentUser.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

export async function runReconciliationApi(
  extractoRows: string[][],
  auxiliarRows: string[][],
  diccionarioRows: string[][],
  config: ReconciliationConfig
): Promise<ReconciliationResult> {
  const authHeader = await getAuthBearerHeader();

  const response = await fetch('/api/reconcile', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeader,
    },
    body: JSON.stringify({
      extractoRows,
      auxiliarRows,
      diccionarioRows,
      config,
    }),
  });

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error('No se pudo interpretar la respuesta del servidor.');
  }

  if (!response.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : 'No se pudo ejecutar la conciliación en el servidor.';
    throw new Error(errMsg);
  }

  const raw = data as Record<string, unknown>;
  const mapList = (key: string) =>
    Array.isArray(raw[key])
      ? (raw[key] as Record<string, unknown>[]).map(reviveRecord)
      : [];

  return {
    conciliadosExactos: mapList('conciliadosExactos'),
    conciliadosDiferenciaValor: mapList('conciliadosDiferenciaValor'),
    conciliadosDiferenciaFecha: mapList('conciliadosDiferenciaFecha'),
    conciliadosAgrupados: mapList('conciliadosAgrupados'),
    conciliadosManuales: mapList('conciliadosManuales'),
    noBanco: mapList('noBanco'),
    noAuxiliar: mapList('noAuxiliar'),
    gastosExcluidos: Array.isArray(raw.gastosExcluidos)
      ? (raw.gastosExcluidos as Record<string, unknown>[]).map(reviveExpense)
      : [],
    totales: raw.totales as ReconciliationResult['totales'],
    balanceSummary: raw.balanceSummary as ReconciliationResult['balanceSummary'],
    executedAt: reviveDate(raw.executedAt) ?? new Date(),
    config: raw.config as ReconciliationConfig,
  };
}
