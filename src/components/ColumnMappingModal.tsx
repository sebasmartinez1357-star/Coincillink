import React, { useMemo, useState } from 'react';
import { X, Save, Trash2 } from 'lucide-react';
import { ImportTemplate } from '../types/reconciliation';
import {
  applyColumnMapping,
  ColumnMappingInput,
  RawSpreadsheetData,
} from '../utils/excelHelper';
import { hasYearInDateString, parseFlexibleDate } from '../utils/reconcileEngine';

interface ColumnMappingModalProps {
  targetSheet: 'extracto' | 'auxiliar';
  rawData: RawSpreadsheetData;
  savedTemplates: ImportTemplate[];
  initialMappingOverride?: Partial<ColumnMappingInput>;
  initialDefaultYear?: number | null;
  reviewNotice?: string;
  detectedMeta?: {
    bankName?: string;
    period?: string;
    confidence?: 'high' | 'medium' | 'low';
  };
  onClose: () => void;
  onConfirm: (mappedRows: string[][]) => void;
  onSaveTemplate: (
    name: string,
    mapping: Omit<ImportTemplate, 'id' | 'ownerUid' | 'createdAt'>
  ) => Promise<void>;
  onDeleteTemplate: (templateId: string) => Promise<void>;
}

function normalizeHeader(s: string): string {
  return s
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function autoDetectMapping(
  rawRows: string[][],
  targetSheet: 'extracto' | 'auxiliar'
) {
  let headerRowIdx = -1;
  const maxScan = Math.min(rawRows.length, 25);

  for (let r = 0; r < maxScan; r++) {
    const normalizedCells = rawRows[r].map((c) => normalizeHeader(c));
    const hasFecha = normalizedCells.some((c) => c === 'FECHA' || c.includes('FECHA'));
    const hasDesc = normalizedCells.some(
      (c) =>
        c.includes('CONCEPTO') ||
        c.includes('DESCRIPCION') ||
        c.includes('DETALLE') ||
        c.includes('MOVIMIENTO')
    );
    const hasVal = normalizedCells.some(
      (c) =>
        c.includes('DEBITO') ||
        c.includes('CREDITO') ||
        c.includes('VALOR') ||
        c.includes('MONTO') ||
        c.includes('IMPORTE')
    );
    if (hasFecha && (hasDesc || hasVal)) {
      headerRowIdx = r;
      break;
    }
  }

  if (headerRowIdx === -1) {
    return {
      skipRows: 0,
      dateCol: 0,
      conceptCol: 1,
      docCol: targetSheet === 'auxiliar' ? 2 : -1,
      thirdPartyCol: targetSheet === 'auxiliar' ? 3 : -1,
      amountMode: 'split' as const,
      debitCol: targetSheet === 'auxiliar' ? 4 : 2,
      creditCol: targetSheet === 'auxiliar' ? 5 : 3,
      signedCol: 2,
    };
  }

  const hdrs = rawRows[headerRowIdx].map((c) => normalizeHeader(c));
  const findCol = (preds: ((h: string) => boolean)[]) => {
    for (const pred of preds) {
      const idx = hdrs.findIndex(pred);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const dateCol = findCol([(h) => h === 'FECHA', (h) => h.includes('FECHA')]);
  const conceptCol = findCol([
    (h) => h === 'CONCEPTO',
    (h) => h.includes('DESCRIPCION'),
    (h) => h.includes('CONCEPTO'),
    (h) => h.includes('DETALLE'),
  ]);
  const docCol =
    targetSheet === 'auxiliar'
      ? findCol([
          (h) => h.includes('DOC'),
          (h) => h.includes('COMPROBANTE'),
          (h) => h.includes('NUMERO'),
        ])
      : -1;
  const thirdPartyCol =
    targetSheet === 'auxiliar'
      ? findCol([(h) => h.includes('TERCERO'), (h) => h.includes('BENEFICIARIO')])
      : -1;
  const debitCol = findCol([
    (h) => h.includes('DEBITO'),
    (h) => h.includes('CARGO'),
    (h) => h.includes('EGRESO'),
  ]);
  const creditCol = findCol([
    (h) => h.includes('CREDITO'),
    (h) => h.includes('ABONO'),
    (h) => h.includes('INGRESO'),
  ]);
  const signedCol = findCol([
    (h) => h === 'VALOR',
    (h) => h.includes('VALOR'),
    (h) => h.includes('MONTO'),
    (h) => h.includes('IMPORTE'),
  ]);

  const useSigned = debitCol === -1 && creditCol === -1 && signedCol !== -1;

  return {
    skipRows: headerRowIdx + 1,
    dateCol: dateCol !== -1 ? dateCol : 0,
    conceptCol: conceptCol !== -1 ? conceptCol : 1,
    docCol: docCol !== -1 ? docCol : targetSheet === 'auxiliar' ? 2 : -1,
    thirdPartyCol:
      thirdPartyCol !== -1 ? thirdPartyCol : targetSheet === 'auxiliar' ? 3 : -1,
    amountMode: useSigned ? ('signed' as const) : ('split' as const),
    debitCol: debitCol !== -1 ? debitCol : targetSheet === 'auxiliar' ? 4 : 2,
    creditCol: creditCol !== -1 ? creditCol : targetSheet === 'auxiliar' ? 5 : 3,
    signedCol: signedCol !== -1 ? signedCol : 2,
  };
}

export const ColumnMappingModal: React.FC<ColumnMappingModalProps> = ({
  targetSheet,
  rawData,
  savedTemplates,
  initialMappingOverride,
  initialDefaultYear,
  reviewNotice,
  detectedMeta,
  onClose,
  onConfirm,
  onSaveTemplate,
  onDeleteTemplate,
}) => {
  const initial = useMemo(() => {
    const auto = autoDetectMapping(rawData.rawRows, targetSheet);
    if (!initialMappingOverride) return auto;
    return {
      skipRows: initialMappingOverride.skipRows ?? auto.skipRows,
      dateCol: initialMappingOverride.dateCol ?? auto.dateCol,
      conceptCol: initialMappingOverride.conceptCol ?? auto.conceptCol,
      docCol: initialMappingOverride.docCol ?? auto.docCol,
      thirdPartyCol: initialMappingOverride.thirdPartyCol ?? auto.thirdPartyCol,
      amountMode: initialMappingOverride.amountMode ?? auto.amountMode,
      debitCol: initialMappingOverride.debitCol ?? auto.debitCol,
      creditCol: initialMappingOverride.creditCol ?? auto.creditCol,
      signedCol: initialMappingOverride.signedCol ?? auto.signedCol,
      invertSigned: initialMappingOverride.invertSigned ?? false,
    };
  }, [rawData.rawRows, targetSheet, initialMappingOverride]);

  const [dateCol, setDateCol] = useState(initial.dateCol);
  const [conceptCol, setConceptCol] = useState(initial.conceptCol);
  const [docCol, setDocCol] = useState(initial.docCol);
  const [thirdPartyCol, setThirdPartyCol] = useState(initial.thirdPartyCol);
  const [amountMode, setAmountMode] = useState<'split' | 'signed'>(
    initial.amountMode
  );
  const [debitCol, setDebitCol] = useState(initial.debitCol);
  const [creditCol, setCreditCol] = useState(initial.creditCol);
  const [signedCol, setSignedCol] = useState(initial.signedCol);
  const [invertSigned, setInvertSigned] = useState(
    'invertSigned' in initial ? Boolean(initial.invertSigned) : false
  );
  const [skipRows, setSkipRows] = useState(initial.skipRows);
  const [defaultYear, setDefaultYear] = useState(
    () => initialDefaultYear ?? new Date().getFullYear()
  );

  const [templateName, setTemplateName] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateMsg, setTemplateMsg] = useState('');

  const columnOptions = useMemo(() => {
    const headerIdx = skipRows > 0 ? skipRows - 1 : 0;
    const headerRow = rawData.rawRows[headerIdx] || rawData.rawRows[0] || [];
    return Array.from({ length: rawData.maxCols }, (_, idx) => {
      const letter = String.fromCharCode(65 + (idx % 26));
      const sample = (headerRow[idx] || '').slice(0, 24);
      return {
        idx,
        label: `Col ${letter}${sample ? ` (${sample})` : ''}`,
      };
    });
  }, [rawData, skipRows]);

  const missingYearDetected = useMemo(() => {
    if (dateCol < 0) return false;
    const sample = rawData.rawRows.slice(skipRows, skipRows + 25);
    return sample.some((row) => {
      const raw = (row[dateCol] ?? '').trim();
      return Boolean(raw) && !hasYearInDateString(raw) && parseFlexibleDate(raw, defaultYear) !== null;
    });
  }, [rawData.rawRows, skipRows, dateCol, defaultYear]);

  const currentMapping: ColumnMappingInput = {
    targetSheet,
    dateCol,
    conceptCol,
    docCol,
    thirdPartyCol,
    amountMode,
    debitCol,
    creditCol,
    signedCol,
    invertSigned,
    skipRows,
    defaultYear,
  };

  const previewRows = useMemo(() => {
    const sample = rawData.rawRows.slice(0, skipRows + 8);
    return applyColumnMapping(sample, currentMapping).slice(0, 5);
  }, [rawData.rawRows, currentMapping, skipRows]);

  const matchingTemplates = savedTemplates.filter(
    (t) => t.targetSheet === targetSheet
  );

  const applyTemplatePreset = (tpl: ImportTemplate) => {
    setDateCol(tpl.dateCol);
    setConceptCol(tpl.conceptCol);
    setDocCol(tpl.docCol ?? -1);
    setThirdPartyCol(tpl.thirdPartyCol ?? -1);
    setAmountMode(tpl.amountMode);
    setDebitCol(tpl.debitCol ?? -1);
    setCreditCol(tpl.creditCol ?? -1);
    setSignedCol(tpl.signedCol ?? 2);
    setSkipRows(tpl.skipRows);
    setTemplateMsg(`Plantilla "${tpl.name}" aplicada.`);
  };

  const handleSaveNewTemplate = async () => {
    const clean = templateName.trim();
    if (!clean) {
      setTemplateMsg('Escribe un nombre para la plantilla (ej. Bancolombia).');
      return;
    }
    setSavingTemplate(true);
    setTemplateMsg('');
    try {
      await onSaveTemplate(clean, {
        name: clean,
        targetSheet,
        dateCol,
        conceptCol,
        docCol,
        thirdPartyCol,
        amountMode,
        debitCol,
        creditCol,
        signedCol,
        skipRows,
      });
      setTemplateName('');
      setTemplateMsg(`Plantilla "${clean}" guardada en tu cuenta.`);
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleImport = () => {
    const mapped = applyColumnMapping(rawData.rawRows, currentMapping);
    onConfirm(mapped);
  };

  const previewHeaders =
    targetSheet === 'extracto'
      ? ['Fecha', 'Concepto', 'Débito', 'Crédito']
      : ['Fecha', 'Concepto', 'Doc', 'Tercero', 'Débito', 'Crédito'];

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {reviewNotice
                ? 'Confirmar dónde ubicar cada columna del PDF'
                : 'Mapear columnas de importación'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">
              {rawData.fileName}
              {detectedMeta?.bankName ? ` · ${detectedMeta.bankName}` : ''}
              {detectedMeta?.period ? ` · ${detectedMeta.period}` : ''} ·{' '}
              {Math.max(0, rawData.rawRows.length - skipRows).toLocaleString('es-CO')} movimientos detectados
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {reviewNotice && (
            <div className="px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 leading-relaxed">
              <strong className="font-semibold">Revisión sugerida:</strong>{' '}
              {reviewNotice}
            </div>
          )}

          {matchingTemplates.length > 0 && (
            <div>
              <div className="text-xs font-semibold text-slate-700 mb-2">
                Plantillas guardadas para{' '}
                {targetSheet === 'extracto' ? 'Extracto' : 'Auxiliar'}
              </div>
              <div className="flex flex-wrap gap-2">
                {matchingTemplates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="inline-flex items-center border border-slate-200 bg-slate-50 rounded-lg overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => applyTemplatePreset(tpl)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer"
                    >
                      {tpl.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteTemplate(tpl.id)}
                      title="Eliminar plantilla"
                      className="px-2 py-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 border-l border-slate-200 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Column Mapping Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Columna Fecha
              </label>
              <select
                value={dateCol}
                onChange={(e) => setDateCol(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value={-1}>— Seleccionar columna —</option>
                {columnOptions.map((c) => (
                  <option key={c.idx} value={c.idx}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Columna Concepto / Descripción
              </label>
              <select
                value={conceptCol}
                onChange={(e) => setConceptCol(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value={-1}>Sin columna</option>
                {columnOptions.map((c) => (
                  <option key={c.idx} value={c.idx}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Omitir filas iniciales (encabezado)
              </label>
              <input
                type="number"
                min={0}
                max={30}
                value={skipRows}
                onChange={(e) =>
                  setSkipRows(Math.max(0, Math.min(30, Number(e.target.value) || 0)))
                }
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg font-mono"
              />
            </div>

            {targetSheet === 'auxiliar' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Columna Doc Contable
                  </label>
                  <select
                    value={docCol}
                    onChange={(e) => setDocCol(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value={-1}>Sin columna</option>
                    {columnOptions.map((c) => (
                      <option key={c.idx} value={c.idx}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Columna Tercero
                  </label>
                  <select
                    value={thirdPartyCol}
                    onChange={(e) => setThirdPartyCol(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value={-1}>Sin columna</option>
                    {columnOptions.map((c) => (
                      <option key={c.idx} value={c.idx}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Formato de valores
              </label>
              <select
                value={amountMode}
                onChange={(e) =>
                  setAmountMode(e.target.value as 'split' | 'signed')
                }
                className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="split">Columnas separadas (Débito y Crédito)</option>
                <option value="signed">Una sola columna Valor (+/-)</option>
              </select>
            </div>

            {amountMode === 'split' ? (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Columna Débito
                  </label>
                  <select
                    value={debitCol}
                    onChange={(e) => setDebitCol(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value={-1}>Sin columna</option>
                    {columnOptions.map((c) => (
                      <option key={c.idx} value={c.idx}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Columna Crédito
                  </label>
                  <select
                    value={creditCol}
                    onChange={(e) => setCreditCol(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value={-1}>Sin columna</option>
                    {columnOptions.map((c) => (
                      <option key={c.idx} value={c.idx}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Columna Valor (+/-)
                  </label>
                  <select
                    value={signedCol}
                    onChange={(e) => setSignedCol(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value={-1}>— Seleccionar columna —</option>
                    {columnOptions.map((c) => (
                      <option key={c.idx} value={c.idx}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="inline-flex items-center gap-2 pt-5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={invertSigned}
                    onChange={(e) => setInvertSigned(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Invertir signo (+ a Débito, - a Crédito)
                </label>
              </>
            )}
          </div>

          {/* Preview */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <div className="text-xs font-semibold text-slate-700">
                Vista previa (primeras 5 filas resultantes)
              </div>
              {missingYearDetected && (
                <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
                  <span className="text-[11px] font-medium text-amber-800">
                    Fechas sin año detectadas — completar con año:
                  </span>
                  <input
                    type="number"
                    min={1990}
                    max={2100}
                    value={defaultYear}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) setDefaultYear(val);
                    }}
                    className="w-20 px-2 py-0.5 text-xs font-mono font-semibold text-slate-900 bg-white border border-amber-300 rounded outline-none focus:border-blue-600"
                  />
                </div>
              )}
            </div>
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full border-collapse font-mono text-xs tabular-nums">
                <thead className="bg-slate-100 border-b border-slate-200 text-[11px] text-slate-600">
                  <tr>
                    {previewHeaders.map((h) => (
                      <th key={h} className="px-3 py-2 text-left whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previewRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={previewHeaders.length}
                        className="px-3 py-4 text-center text-slate-500"
                      >
                        Sin filas detectadas con esta configuración.
                      </td>
                    </tr>
                  ) : (
                    previewRows.map((row, rIdx) => (
                      <tr key={rIdx} className="border-b border-slate-100 last:border-b-0">
                        {row.map((val, cIdx) => (
                          <td
                            key={cIdx}
                            title={val}
                            className="px-3 py-1.5 text-slate-800 whitespace-nowrap max-w-[260px] truncate"
                          >
                            {val || '—'}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Save template */}
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                maxLength={80}
                placeholder="Guardar plantilla (ej. Bancolombia)"
                className="px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-blue-600 w-56"
              />
              <button
                type="button"
                disabled={savingTemplate}
                onClick={handleSaveNewTemplate}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingTemplate ? 'Guardando...' : 'Guardar plantilla'}
              </button>
            </div>
            {templateMsg && (
              <span className="text-xs font-medium text-blue-700">{templateMsg}</span>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={
              dateCol < 0 ||
              (amountMode === 'split'
                ? debitCol < 0 && creditCol < 0
                : signedCol < 0)
            }
            onClick={handleImport}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-40 rounded-lg cursor-pointer"
          >
            Importar al listado
          </button>
        </div>
      </div>
    </div>
  );
};
