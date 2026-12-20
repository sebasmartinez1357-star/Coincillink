import React, { useMemo, useState } from 'react';
import {
  Download,
  Save,
  Search,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  GitMerge,
} from 'lucide-react';
import { ReconciledRecord, ReconciliationResult } from '../types/reconciliation';
import { formatCOP, formatFechaUTC } from '../utils/reconcileEngine';
import { exportReconciliationToExcel } from '../utils/excelHelper';

interface ReconciliationReportProps {
  result: ReconciliationResult | null;
  onGoToInputs: () => void;
  onSaveSummary: (title: string, bankName: string) => Promise<void>;
  onManualMatch: (bankIds: string[], auxIds: string[]) => void;
}

type StatusFilter =
  | 'all'
  | 'exact'
  | 'diff_val'
  | 'grouped'
  | 'manual'
  | 'diff_date'
  | 'no_bank'
  | 'no_aux';

const REPORT_PAGE_SIZE = 100;

export const ReconciliationReport: React.FC<ReconciliationReportProps> = ({
  result,
  onGoToInputs,
  onSaveSummary,
  onManualMatch,
}) => {
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [sectionPages, setSectionPages] = useState<Record<string, number>>({});
  const [saveTitle, setSaveTitle] = useState('');
  const [saveBank, setSaveBank] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Manual matching selection state
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [selectedAuxIds, setSelectedAuxIds] = useState<string[]>([]);

  // Expandable grouped match detail state
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});
  const toggleGroupDetails = (id: string) => {
    setExpandedGroupIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const expensesConsolidated = useMemo(() => {
    if (!result) return [];
    const map = new Map<string, { deb: number; cred: number; count: number }>();
    result.gastosExcluidos.forEach((g) => {
      const key = g.concepto || 'Sin concepto';
      const cur = map.get(key) || { deb: 0, cred: 0, count: 0 };
      cur.deb += g.debito;
      cur.cred += g.credito;
      cur.count += 1;
      map.set(key, cur);
    });
    return Array.from(map.entries()).map(([concepto, vals]) => ({
      concepto,
      ...vals,
    }));
  }, [result]);

  const manualSelectionStats = useMemo(() => {
    if (!result) {
      return { bankDeb: 0, bankCred: 0, auxDeb: 0, auxCred: 0, diffDeb: 0, diffCred: 0 };
    }
    const selBank = result.noBanco.filter((r) => selectedBankIds.includes(r.id));
    const selAux = result.noAuxiliar.filter((r) => selectedAuxIds.includes(r.id));
    const bankDeb = selBank.reduce((s, r) => s + r.bancoDebito, 0);
    const bankCred = selBank.reduce((s, r) => s + r.bancoCredito, 0);
    const auxDeb = selAux.reduce((s, r) => s + r.auxDebito, 0);
    const auxCred = selAux.reduce((s, r) => s + r.auxCredito, 0);

    const netBank = bankCred - bankDeb;
    const netAux = auxCred - auxDeb;
    return {
      bankDeb,
      bankCred,
      auxDeb,
      auxCred,
      diffNet: Math.round(Math.abs(netBank - netAux) * 100) / 100,
    };
  }, [result, selectedBankIds, selectedAuxIds]);

  if (!result) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl py-16 px-6 text-center">
        <h3 className="text-base font-semibold text-slate-900">
          Todavía no se ha ejecutado una conciliación
        </h3>
        <p className="mt-2 text-sm text-slate-500 max-w-md mx-auto">
          Carga o pega tus datos en las hojas Extracto Bancario y Auxiliar Contable,
          ajusta el rango de tolerancia ($0,10 a $0,50 pesos) y ejecuta la conciliación.
        </p>
        <button
          type="button"
          onClick={onGoToInputs}
          className="mt-5 px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
        >
          Ir a Extracto Bancario
        </button>
      </div>
    );
  }

  const totalConciliados =
    result.conciliadosExactos.length +
    result.conciliadosDiferenciaValor.length +
    result.conciliadosDiferenciaFecha.length +
    result.conciliadosAgrupados.length +
    result.conciliadosManuales.length;
  const universe =
    totalConciliados + result.noBanco.length + result.noAuxiliar.length;
  const pct = universe > 0 ? ((totalConciliados / universe) * 100).toFixed(1) : '0.0';

  const matchesSearch = (r: ReconciledRecord) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    if (
      r.bancoConcepto.toLowerCase().includes(q) ||
      r.auxConcepto.toLowerCase().includes(q) ||
      r.auxDoc.toLowerCase().includes(q) ||
      r.auxTercero.toLowerCase().includes(q) ||
      r.observacion.toLowerCase().includes(q)
    ) {
      return true;
    }
    if (r.groupDetails) {
      return (
        r.groupDetails.bankItems.some((b) =>
          b.concepto.toLowerCase().includes(q)
        ) ||
        r.groupDetails.auxItems.some(
          (a) =>
            a.concepto.toLowerCase().includes(q) ||
            (a.doc || '').toLowerCase().includes(q) ||
            (a.tercero || '').toLowerCase().includes(q)
        )
      );
    }
    return false;
  };

  const toggleSelect = (id: string, kind: 'no_bank' | 'no_aux') => {
    if (kind === 'no_bank') {
      setSelectedBankIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      );
    } else {
      setSelectedAuxIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      );
    }
  };

  const handleConfirmManualMatch = () => {
    if (selectedBankIds.length === 0 || selectedAuxIds.length === 0) return;
    onManualMatch(selectedBankIds, selectedAuxIds);
    setSelectedBankIds([]);
    setSelectedAuxIds([]);
  };

  const sections: {
    key: Exclude<StatusFilter, 'all'>;
    title: string;
    records: ReconciledRecord[];
    rowBg: string;
    labelColor: string;
    selectable?: 'no_bank' | 'no_aux';
  }[] = [
    {
      key: 'exact',
      title: 'Conciliados exactos (Fecha y valor exacto)',
      records: result.conciliadosExactos.filter(matchesSearch),
      rowBg: 'bg-emerald-50/70 hover:bg-emerald-50',
      labelColor: 'text-emerald-800',
    },
    {
      key: 'diff_val',
      title: `Conciliados por tolerancia de valor ($${result.config.minTolerance.toFixed(2)} – $${result.config.maxTolerance.toFixed(2)} COP)`,
      records: result.conciliadosDiferenciaValor.filter(matchesSearch),
      rowBg: 'bg-amber-50/80 hover:bg-amber-50',
      labelColor: 'text-amber-800',
    },
    {
      key: 'grouped',
      title: 'Conciliados agrupados (1 a varios / varios a 1)',
      records: result.conciliadosAgrupados.filter(matchesSearch),
      rowBg: 'bg-indigo-50/70 hover:bg-indigo-50',
      labelColor: 'text-indigo-800',
    },
    {
      key: 'manual',
      title: 'Conciliados manualmente',
      records: result.conciliadosManuales.filter(matchesSearch),
      rowBg: 'bg-teal-50/70 hover:bg-teal-50',
      labelColor: 'text-teal-800',
    },
    {
      key: 'diff_date',
      title: `Conciliados con diferencia de fecha (±${result.config.dateToleranceDays} días)`,
      records: result.conciliadosDiferenciaFecha.filter(matchesSearch),
      rowBg: 'bg-sky-50/70 hover:bg-sky-50',
      labelColor: 'text-sky-800',
    },
    {
      key: 'no_bank',
      title: 'No conciliados — Origen Banco (selecciona para cruce manual)',
      records: result.noBanco.filter(matchesSearch),
      rowBg: 'bg-red-50/75 hover:bg-red-50',
      labelColor: 'text-red-800',
      selectable: 'no_bank',
    },
    {
      key: 'no_aux',
      title: 'No conciliados — Origen Auxiliar Contable (selecciona para cruce manual)',
      records: result.noAuxiliar.filter(matchesSearch),
      rowBg: 'bg-orange-50/75 hover:bg-orange-50',
      labelColor: 'text-orange-800',
      selectable: 'no_aux',
    },
  ];

  const visibleSections = sections.filter(
    (s) => (filter === 'all' || filter === s.key) && s.records.length > 0
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const title =
      saveTitle.trim() ||
      `Conciliación ${new Date().toLocaleDateString('es-CO')}`;
    setSaving(true);
    try {
      await onSaveSummary(title, saveBank.trim());
      setSavedNotice(true);
      setSaveTitle('');
      setSaveBank('');
      setTimeout(() => setSavedNotice(false), 3500);
    } finally {
      setSaving(false);
    }
  };

  const bs = result.balanceSummary;
  const hasBalanceInfo = bs.bankFinal !== null || bs.auxFinal !== null;

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Conciliados exactos</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {result.conciliadosExactos.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">
            Dif. valor (${result.config.minTolerance.toFixed(2)}–${result.config.maxTolerance.toFixed(2)})
          </div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
            {result.conciliadosDiferenciaValor.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Agrupados / Manual</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-indigo-700">
            {result.conciliadosAgrupados.length + result.conciliadosManuales.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">No conc. (Banco)</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-red-700">
            {result.noBanco.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">No conc. (Auxiliar)</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-orange-700">
            {result.noAuxiliar.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Efectividad</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-blue-700">
            {pct}%
          </div>
        </div>
      </div>

      {/* Cuadre de Saldos (if provided) */}
      {hasBalanceInfo && (
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h4 className="text-xs font-semibold text-slate-800">
              Cuadre de conciliación bancaria (Ajuste de Contabilidad a Banco)
            </h4>
            <span className="text-[11px] text-slate-500">
              Calculado con partidas no conciliadas · Modo{' '}
              {result.config.matchMode === 'contable' ? 'Invertido' : 'Directo'}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono tabular-nums text-xs">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-slate-500">Saldo Final Auxiliar</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                {bs.auxFinal !== null ? `$${formatCOP(bs.auxFinal)}` : '—'}
              </div>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-slate-500">Ajuste neto libros</div>
              <div className="mt-1 text-sm font-semibold text-blue-700">
                ${formatCOP(bs.netAdjustmentToBooks)}
              </div>
            </div>
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
              <div className="text-blue-800">Contabilidad Ajustada</div>
              <div className="mt-1 text-sm font-bold text-blue-900">
                {bs.reconciledBookBalance !== null
                  ? `$${formatCOP(bs.reconciledBookBalance)}`
                  : '—'}
              </div>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-slate-500">Saldo Final Banco</div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                {bs.bankFinal !== null ? `$${formatCOP(bs.bankFinal)}` : '—'}
              </div>
            </div>
            <div
              className={`p-3 border rounded-lg ${
                bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.01
                  ? 'bg-emerald-50 border-emerald-200'
                  : bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.5
                  ? 'bg-amber-50 border-amber-200'
                  : 'bg-red-50 border-red-200'
              }`}
            >
              <div
                className={
                  bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.01
                    ? 'text-emerald-800'
                    : bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.5
                    ? 'text-amber-800'
                    : 'text-red-800'
                }
              >
                Diferencia final
              </div>
              <div
                className={`mt-1 text-sm font-bold ${
                  bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.01
                    ? 'text-emerald-900'
                    : bs.finalDiff !== null && Math.abs(bs.finalDiff) <= 0.5
                    ? 'text-amber-900'
                    : 'text-red-900'
                }`}
              >
                {bs.finalDiff !== null ? `$${formatCOP(bs.finalDiff)}` : '—'}
              </div>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="text-slate-500">Gastos excluidos (Neto)</div>
              <div className="mt-1 text-sm font-semibold text-teal-700">
                ${formatCOP(bs.excludedExpenseCredits - bs.excludedExpenseDebits)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Matching Floating / Inline Bar */}
      {(selectedBankIds.length > 0 || selectedAuxIds.length > 0) && (
        <div className="bg-slate-900 text-white rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
            <span>
              Banco selecc.: <strong>{selectedBankIds.length}</strong> (Déb $
              {formatCOP(manualSelectionStats.bankDeb)} · Créd $
              {formatCOP(manualSelectionStats.bankCred)})
            </span>
            <span>
              Auxiliar selecc.: <strong>{selectedAuxIds.length}</strong> (Déb $
              {formatCOP(manualSelectionStats.auxDeb)} · Créd $
              {formatCOP(manualSelectionStats.auxCred)})
            </span>
            <span className="text-amber-300">
              Diferencia neta: ${formatCOP(manualSelectionStats.diffNet ?? 0)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedBankIds([]);
                setSelectedAuxIds([]);
              }}
              className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-slate-800 rounded-lg cursor-pointer"
            >
              Limpiar selección
            </button>
            <button
              type="button"
              disabled={selectedBankIds.length === 0 || selectedAuxIds.length === 0}
              onClick={handleConfirmManualMatch}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 rounded-lg cursor-pointer"
            >
              <GitMerge className="w-3.5 h-3.5" />
              Conciliar selección
            </button>
          </div>
        </div>
      )}

      {/* Action & Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(
            [
              ['all', 'Todos'],
              ['exact', 'Exactos'],
              ['diff_val', 'Dif. valor'],
              ['grouped', 'Agrupados'],
              ['manual', 'Manuales'],
              ['no_bank', 'Solo Banco'],
              ['no_aux', 'Solo Auxiliar'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filter === key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar concepto, doc o tercero..."
              className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 outline-none focus:border-blue-600 w-60"
            />
          </div>

          <button
            type="button"
            onClick={() => exportReconciliationToExcel(result)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Descargar Excel (.xlsx)
          </button>
        </div>
      </div>

      {/* Save summary bar */}
      <form
        onSubmit={handleSave}
        className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <input
            type="text"
            value={saveTitle}
            onChange={(e) => setSaveTitle(e.target.value)}
            placeholder="Nombre para guardar (ej. Bancolombia Nov 2026)"
            maxLength={120}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 outline-none focus:border-blue-600 flex-1 min-w-[210px]"
          />
          <input
            type="text"
            value={saveBank}
            onChange={(e) => setSaveBank(e.target.value)}
            placeholder="Banco (opcional)"
            maxLength={80}
            className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 outline-none focus:border-blue-600 w-44"
          />
        </div>
        <div className="flex items-center gap-3">
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Guardado en historial
            </span>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Guardando...' : 'Guardar en historial'}
          </button>
        </div>
      </form>

      {/* Sections */}
      {visibleSections.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
          No hay registros que coincidan con el filtro seleccionado.
        </div>
      ) : (
        visibleSections.map((sec) => {
          const totalPages = Math.max(
            1,
            Math.ceil(sec.records.length / REPORT_PAGE_SIZE)
          );
          const curPage = Math.min(sectionPages[sec.key] || 0, totalPages - 1);
          const start = curPage * REPORT_PAGE_SIZE;
          const pagedRecords = sec.records.slice(start, start + REPORT_PAGE_SIZE);

          return (
            <div
              key={sec.key}
              className="bg-white border border-slate-200 rounded-xl overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-slate-900 text-white flex items-center justify-between">
                <span className="text-xs font-semibold">{sec.title}</span>
                <span className="text-xs font-mono tabular-nums text-slate-300">
                  {sec.records.length.toLocaleString('es-CO')} registros
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse font-mono text-xs tabular-nums">
                  <thead className="bg-slate-100 border-b border-slate-200 text-[11px] text-slate-600">
                    <tr>
                      {sec.selectable && (
                        <th className="px-2.5 py-2 text-center whitespace-nowrap">Sel</th>
                      )}
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Fecha Banco</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Concepto Banco</th>
                      <th className="px-2.5 py-2 text-right whitespace-nowrap">Débito Banco</th>
                      <th className="px-2.5 py-2 text-right whitespace-nowrap">Crédito Banco</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Fecha Aux</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Concepto Aux</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Doc</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Tercero</th>
                      <th className="px-2.5 py-2 text-right whitespace-nowrap">Débito Aux</th>
                      <th className="px-2.5 py-2 text-right whitespace-nowrap">Crédito Aux</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Estado</th>
                      <th className="px-2.5 py-2 text-left whitespace-nowrap">Observación</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedRecords.map((r) => {
                      const isChecked =
                        sec.selectable === 'no_bank'
                          ? selectedBankIds.includes(r.id)
                          : sec.selectable === 'no_aux'
                          ? selectedAuxIds.includes(r.id)
                          : false;
                      const hasDetails = Boolean(
                        r.groupDetails &&
                          (r.groupDetails.bankItems.length > 0 ||
                            r.groupDetails.auxItems.length > 0)
                      );
                      const isExpanded = Boolean(expandedGroupIds[r.id]);
                      const colSpan = sec.selectable ? 13 : 12;

                      return (
                        <React.Fragment key={r.id}>
                          <tr
                            className={`border-b border-slate-200/80 last:border-b-0 ${sec.rowBg}`}
                          >
                            {sec.selectable && (
                              <td className="px-2.5 py-2 text-center">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggleSelect(r.id, sec.selectable!)}
                                  aria-label={`Seleccionar registro ${r.id}`}
                                  className="rounded border-slate-300 text-blue-700 cursor-pointer"
                                />
                              </td>
                            )}
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              {formatFechaUTC(r.bancoFecha)}
                            </td>
                            <td
                              className="px-2.5 py-2 max-w-[200px] truncate"
                              title={r.bancoConcepto}
                            >
                              {r.bancoConcepto}
                            </td>
                            <td className="px-2.5 py-2 text-right whitespace-nowrap">
                              {r.bancoDebito ? formatCOP(r.bancoDebito) : ''}
                            </td>
                            <td className="px-2.5 py-2 text-right whitespace-nowrap">
                              {r.bancoCredito ? formatCOP(r.bancoCredito) : ''}
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">
                              {formatFechaUTC(r.auxFecha)}
                            </td>
                            <td
                              className="px-2.5 py-2 max-w-[200px] truncate"
                              title={r.auxConcepto}
                            >
                              {r.auxConcepto}
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap">{r.auxDoc}</td>
                            <td
                              className="px-2.5 py-2 max-w-[160px] truncate"
                              title={r.auxTercero}
                            >
                              {r.auxTercero}
                            </td>
                            <td className="px-2.5 py-2 text-right whitespace-nowrap">
                              {r.auxDebito ? formatCOP(r.auxDebito) : ''}
                            </td>
                            <td className="px-2.5 py-2 text-right whitespace-nowrap">
                              {r.auxCredito ? formatCOP(r.auxCredito) : ''}
                            </td>
                            <td
                              className={`px-2.5 py-2 font-semibold whitespace-nowrap ${sec.labelColor}`}
                            >
                              {r.estado}
                            </td>
                            <td className="px-2.5 py-2 whitespace-nowrap text-slate-700">
                              <div className="flex items-center justify-between gap-2.5">
                                <span>{r.observacion}</span>
                                {hasDetails && (
                                  <button
                                    type="button"
                                    onClick={() => toggleGroupDetails(r.id)}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-sans font-semibold text-indigo-800 bg-white hover:bg-indigo-100 border border-indigo-200 rounded transition-colors cursor-pointer shrink-0"
                                  >
                                    {isExpanded ? (
                                      <>
                                        Ocultar
                                        <ChevronUp className="w-3 h-3" />
                                      </>
                                    ) : (
                                      <>
                                        Ver detalle
                                        <ChevronDown className="w-3 h-3" />
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {hasDetails && isExpanded && r.groupDetails && (
                            <tr className="bg-slate-50 border-b border-indigo-200">
                              <td colSpan={colSpan} className="p-3.5 font-sans">
                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                                  {/* Bank items */}
                                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                                    <div className="px-3 py-1.5 bg-slate-800 text-white text-[11px] font-semibold flex items-center justify-between">
                                      <span>
                                        Extracto Bancario ({r.groupDetails.bankItems.length}{' '}
                                        {r.groupDetails.bankItems.length === 1
                                          ? 'movimiento'
                                          : 'movimientos'}
                                        )
                                      </span>
                                      <span className="font-mono font-normal text-slate-300">
                                        {r.bancoDebito > 0
                                          ? `Déb $${formatCOP(r.bancoDebito)}`
                                          : ''}
                                        {r.bancoDebito > 0 && r.bancoCredito > 0 ? ' · ' : ''}
                                        {r.bancoCredito > 0
                                          ? `Créd $${formatCOP(r.bancoCredito)}`
                                          : ''}
                                      </span>
                                    </div>
                                    <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                                      <thead className="bg-slate-100 border-b border-slate-200 text-slate-600">
                                        <tr>
                                          <th className="px-2.5 py-1.5 text-left">Fecha</th>
                                          <th className="px-2.5 py-1.5 text-left">Concepto</th>
                                          <th className="px-2.5 py-1.5 text-right">Débito</th>
                                          <th className="px-2.5 py-1.5 text-right">Crédito</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {r.groupDetails.bankItems.map((bi, biIdx) => (
                                          <tr
                                            key={biIdx}
                                            className="border-b border-slate-100 last:border-b-0"
                                          >
                                            <td className="px-2.5 py-1.5 whitespace-nowrap text-slate-700">
                                              {formatFechaUTC(bi.fecha)}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-slate-900 break-words">
                                              {bi.concepto || '—'}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap text-slate-800">
                                              {bi.debito ? formatCOP(bi.debito) : ''}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap text-slate-800">
                                              {bi.credito ? formatCOP(bi.credito) : ''}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>

                                  {/* Auxiliar items */}
                                  <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                                    <div className="px-3 py-1.5 bg-indigo-900 text-white text-[11px] font-semibold flex items-center justify-between">
                                      <span>
                                        Auxiliar Contable ({r.groupDetails.auxItems.length}{' '}
                                        {r.groupDetails.auxItems.length === 1
                                          ? 'registro'
                                          : 'registros'}
                                        )
                                      </span>
                                      <span className="font-mono font-normal text-indigo-200">
                                        {r.auxDebito > 0
                                          ? `Déb $${formatCOP(r.auxDebito)}`
                                          : ''}
                                        {r.auxDebito > 0 && r.auxCredito > 0 ? ' · ' : ''}
                                        {r.auxCredito > 0
                                          ? `Créd $${formatCOP(r.auxCredito)}`
                                          : ''}
                                      </span>
                                    </div>
                                    <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                                      <thead className="bg-slate-100 border-b border-slate-200 text-slate-600">
                                        <tr>
                                          <th className="px-2.5 py-1.5 text-left">Fecha</th>
                                          <th className="px-2.5 py-1.5 text-left">Concepto / Tercero</th>
                                          <th className="px-2.5 py-1.5 text-left">Doc</th>
                                          <th className="px-2.5 py-1.5 text-right">Débito</th>
                                          <th className="px-2.5 py-1.5 text-right">Crédito</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {r.groupDetails.auxItems.map((ai, aiIdx) => (
                                          <tr
                                            key={aiIdx}
                                            className="border-b border-slate-100 last:border-b-0"
                                          >
                                            <td className="px-2.5 py-1.5 whitespace-nowrap text-slate-700">
                                              {formatFechaUTC(ai.fecha)}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-slate-900 break-words">
                                              <div>{ai.concepto || '—'}</div>
                                              {ai.tercero && (
                                                <div className="text-[10px] text-slate-500">
                                                  {ai.tercero}
                                                </div>
                                              )}
                                            </td>
                                            <td className="px-2.5 py-1.5 whitespace-nowrap text-slate-700">
                                              {ai.doc || '—'}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap text-slate-800">
                                              {ai.debito ? formatCOP(ai.debito) : ''}
                                            </td>
                                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap text-slate-800">
                                              {ai.credito ? formatCOP(ai.credito) : ''}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                                <div className="mt-2 flex items-center justify-end gap-4 text-[11px] font-mono tabular-nums text-slate-600">
                                  <span>
                                    Diferencia de valor:{' '}
                                    <strong className="text-slate-900">
                                      ${formatCOP(r.diferenciaValor)}
                                    </strong>
                                  </span>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-2 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                  <span className="font-mono tabular-nums">
                    Mostrando {(start + 1).toLocaleString('es-CO')} –{' '}
                    {Math.min(start + REPORT_PAGE_SIZE, sec.records.length).toLocaleString(
                      'es-CO'
                    )}{' '}
                    de {sec.records.length.toLocaleString('es-CO')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={curPage === 0}
                      onClick={() =>
                        setSectionPages((prev) => ({
                          ...prev,
                          [sec.key]: Math.max(0, curPage - 1),
                        }))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Anterior
                    </button>
                    <span className="px-2 font-mono tabular-nums">
                      {curPage + 1} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={curPage >= totalPages - 1}
                      onClick={() =>
                        setSectionPages((prev) => ({
                          ...prev,
                          [sec.key]: Math.min(totalPages - 1, curPage + 1),
                        }))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      Siguiente
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}

      {/* Confirmation Totals */}
      <div className="bg-white border border-slate-200 rounded-xl p-4">
        <h4 className="text-xs font-semibold text-slate-700 mb-3">
          Totales de confirmación
        </h4>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 font-mono tabular-nums text-xs">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-slate-500">Total Débito Banco</div>
            <div className="mt-1 text-base font-semibold text-slate-900">
              ${formatCOP(result.totales.bancoDebito)}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-slate-500">Total Crédito Banco</div>
            <div className="mt-1 text-base font-semibold text-slate-900">
              ${formatCOP(result.totales.bancoCredito)}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-slate-500">Total Débito Auxiliar</div>
            <div className="mt-1 text-base font-semibold text-slate-900">
              ${formatCOP(result.totales.auxDebito)}
            </div>
          </div>
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-slate-500">Total Crédito Auxiliar</div>
            <div className="mt-1 text-base font-semibold text-slate-900">
              ${formatCOP(result.totales.auxCredito)}
            </div>
          </div>
        </div>
      </div>

      {/* Excluded Bank Expenses */}
      {result.gastosExcluidos.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-teal-900 text-white text-xs font-semibold">
              Gastos bancarios excluidos ({result.gastosExcluidos.length})
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full border-collapse font-mono text-xs tabular-nums">
                <thead className="bg-slate-100 border-b border-slate-200 text-[11px] text-slate-600">
                  <tr>
                    <th className="px-3 py-2 text-left">Fecha</th>
                    <th className="px-3 py-2 text-left">Concepto</th>
                    <th className="px-3 py-2 text-right">Débito</th>
                    <th className="px-3 py-2 text-right">Crédito</th>
                  </tr>
                </thead>
                <tbody>
                  {result.gastosExcluidos.map((g, i) => (
                    <tr key={i} className="border-b border-slate-100">
                      <td className="px-3 py-2 whitespace-nowrap">
                        {formatFechaUTC(g.fecha)}
                      </td>
                      <td className="px-3 py-2">{g.concepto}</td>
                      <td className="px-3 py-2 text-right">
                        {g.debito ? formatCOP(g.debito) : ''}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {g.credito ? formatCOP(g.credito) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-teal-950 text-white text-xs font-semibold">
              Consolidado de gastos por concepto
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full border-collapse font-mono text-xs tabular-nums">
                <thead className="bg-slate-100 border-b border-slate-200 text-[11px] text-slate-600">
                  <tr>
                    <th className="px-3 py-2 text-left">Concepto</th>
                    <th className="px-3 py-2 text-right">Total Débito</th>
                    <th className="px-3 py-2 text-right">Total Crédito</th>
                    <th className="px-3 py-2 text-right">Registros</th>
                  </tr>
                </thead>
                <tbody>
                  {expensesConsolidated.map((item) => (
                    <tr key={item.concepto} className="border-b border-slate-100">
                      <td className="px-3 py-2">{item.concepto}</td>
                      <td className="px-3 py-2 text-right">{formatCOP(item.deb)}</td>
                      <td className="px-3 py-2 text-right">{formatCOP(item.cred)}</td>
                      <td className="px-3 py-2 text-right">{item.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
