import type { Timestamp } from 'firebase/firestore';

export type SheetKey = 'extracto' | 'auxiliar' | 'diccionario';

export type MatchMode = 'contable' | 'directo';

export interface BalanceInputs {
  bankInitial: string;
  bankFinal: string;
  auxInitial: string;
  auxFinal: string;
}

export interface ReconciliationConfig {
  minTolerance: number; // e.g., 0.10 COP
  maxTolerance: number; // e.g., 0.50 COP
  dateToleranceDays: number; // 0 = exact date, 1..3 = days window
  matchMode: MatchMode;
  excludeBankExpenses: boolean;
  enableGroupedMatching: boolean;
  balances?: {
    bankInitial: number | null;
    bankFinal: number | null;
    auxInitial: number | null;
    auxFinal: number | null;
  };
}

export type MatchStatus =
  | 'Conciliado'
  | 'Conciliado (Dif. valor)'
  | 'Conciliado (Dif. fecha)'
  | 'Conciliado (Agrupado)'
  | 'Conciliado (Manual)'
  | 'No conciliado (Banco)'
  | 'No conciliado (Auxiliar)';

export interface GroupedMatchItem {
  fecha: Date | null;
  concepto: string;
  doc?: string;
  tercero?: string;
  debito: number;
  credito: number;
}

export interface ReconciledRecord {
  id: string;
  bancoFecha: Date | null;
  bancoConcepto: string;
  bancoDebito: number;
  bancoCredito: number;
  auxFecha: Date | null;
  auxConcepto: string;
  auxDoc: string;
  auxTercero: string;
  auxDebito: number;
  auxCredito: number;
  estado: MatchStatus;
  observacion: string;
  diferenciaValor: number;
  diferenciaDias: number;
  groupDetails?: {
    bankItems: GroupedMatchItem[];
    auxItems: GroupedMatchItem[];
  };
}

export interface ExcludedExpense {
  fecha: Date | null;
  concepto: string;
  debito: number;
  credito: number;
}

export interface BalanceSummary {
  bankInitial: number | null;
  bankFinal: number | null;
  auxInitial: number | null;
  auxFinal: number | null;
  rawDiff: number | null;
  initialDiff: number | null;
  unmatchedBankDebits: number;
  unmatchedBankCredits: number;
  unmatchedAuxDebits: number;
  unmatchedAuxCredits: number;
  auxOutflowsNotInBank: number;
  auxInflowsNotInBank: number;
  excludedExpenseDebits: number;
  excludedExpenseCredits: number;
  netAdjustmentToBooks: number;
  reconciledBookBalance: number | null;
  finalDiff: number | null;
  adjustedBankBalance: number | null;
  adjustedAuxBalance: number | null;
}

export interface ReconciliationResult {
  conciliadosExactos: ReconciledRecord[];
  conciliadosDiferenciaValor: ReconciledRecord[];
  conciliadosDiferenciaFecha: ReconciledRecord[];
  conciliadosAgrupados: ReconciledRecord[];
  conciliadosManuales: ReconciledRecord[];
  noBanco: ReconciledRecord[];
  noAuxiliar: ReconciledRecord[];
  gastosExcluidos: ExcludedExpense[];
  totales: {
    bancoDebito: number;
    bancoCredito: number;
    auxDebito: number;
    auxCredito: number;
  };
  balanceSummary: BalanceSummary;
  executedAt: Date;
  config: ReconciliationConfig;
}

export interface ImportTemplate {
  id: string;
  ownerUid: string;
  name: string;
  targetSheet: 'extracto' | 'auxiliar';
  dateCol: number;
  conceptCol: number;
  docCol?: number;
  thirdPartyCol?: number;
  amountMode: 'split' | 'signed';
  debitCol?: number;
  creditCol?: number;
  signedCol?: number;
  skipRows: number;
  createdAt?: Timestamp;
}

export type LicensePlanType =
  | 'mensual'
  | 'trimestral'
  | 'semestral'
  | 'anual'
  | 'personalizado';

export type LicenseStatus = 'active' | 'suspended';

export interface ClientLicense {
  id: string;
  email: string;
  clientName: string;
  planType: LicensePlanType;
  status: LicenseStatus;
  startsAt: Timestamp;
  expiresAt: Timestamp;
  notes?: string;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface SavedReconciliation {
  id: string;
  ownerUid: string;
  ownerEmail: string;
  title: string;
  bankName?: string;
  minTolerance: number;
  maxTolerance: number;
  conciliadosCount: number;
  diferenciaValorCount: number;
  noBancoCount: number;
  noAuxiliarCount: number;
  gastosCount: number;
  totalBancoDebito: number;
  totalBancoCredito: number;
  totalAuxDebito: number;
  totalAuxCredito: number;
  createdAt: Timestamp;
}
