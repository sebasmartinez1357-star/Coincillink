import React, { useEffect, useRef, useState } from 'react';
import {
  Upload,
  Plus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Save,
  Loader2,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { ImportTemplate } from '../types/reconciliation';
import {
  applyColumnMapping,
  ColumnMappingInput,
  parseSpreadsheetFile,
  RawSpreadsheetData,
  readRawSpreadsheet,
} from '../utils/excelHelper';
import { extractPdfStatement, PdfExtractionResult } from '../utils/pdfHelper';
import { ColumnMappingModal } from './ColumnMappingModal';

interface EditableGridProps {
  title: string;
  hint: string;
  headers: string[];
  numericColumns?: number[];
  rows: string[][];
  onChange: (nextRows: string[][]) => void;
  addStep?: number;
  defaultRowCount?: number;
  sheetKind?: 'extracto' | 'auxiliar' | 'diccionario';
  savedTemplates?: ImportTemplate[];
  onSaveTemplate?: (
    name: string,
    mapping: Omit<ImportTemplate, 'id' | 'ownerUid' | 'createdAt'>
  ) => Promise<void>;
  onDeleteTemplate?: (templateId: string) => Promise<void>;
  onSaveDictionary?: () => Promise<void>;
  savingDictionary?: boolean;
  dictionarySavedMsg?: string;
  onApplyBalances?: (balances: { initial: string; final: string }) => void;
}

const PAGE_SIZE = 100;

export const EditableGrid: React.FC<EditableGridProps> = ({
  title,
  hint,
  headers,
  numericColumns = [],
  rows,
  onChange,
  addStep = 20,
  defaultRowCount = 30,
  sheetKind,
  savedTemplates = [],
  onSaveTemplate,
  onDeleteTemplate,
  onSaveDictionary,
  savingDictionary = false,
  dictionarySavedMsg = '',
  onApplyBalances,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cellRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [importError, setImportError] = useState<string>('');
  const [importing, setImporting] = useState(false);
  const [importingPdf, setImportingPdf] = useState(false);
  const [page, setPage] = useState(0);
  const [rawPreview, setRawPreview] = useState<RawSpreadsheetData | null>(null);
  const [modalOverride, setModalOverride] = useState<{
    initialMapping?: Partial<ColumnMappingInput>;
    initialDefaultYear?: number | null;
    reviewNotice?: string;
    detectedMeta?: {
      bankName?: string;
      period?: string;
      confidence?: 'high' | 'medium' | 'low';
    };
  } | null>(null);
  const [lastPdfResult, setLastPdfResult] = useState<PdfExtractionResult | null>(null);
  const [balancesApplied, setBalancesApplied] = useState(false);
  const [loadedPdfCount, setLoadedPdfCount] = useState<number | null>(null);

  const filledCount = rows.filter((r) => r.some((c) => c.trim() !== '')).length;
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));

  useEffect(() => {
    if (page >= totalPages) {
      setPage(Math.max(0, totalPages - 1));
    }
  }, [page, totalPages]);

  const startIdx = page * PAGE_SIZE;
  const visibleRows = rows.slice(startIdx, startIdx + PAGE_SIZE);

  const ensureRows = (targetLen: number, base: string[][]): string[][] => {
    if (base.length >= targetLen) return [...base];
    const copy = [...base];
    while (copy.length < targetLen) {
      copy.push(Array.from({ length: headers.length }, () => ''));
    }
    return copy;
  };

  const handleCellChange = (rIdx: number, cIdx: number, val: string) => {
    const copy = [...rows];
    const rowCopy = [...copy[rIdx]];
    rowCopy[cIdx] = val;
    copy[rIdx] = rowCopy;
    onChange(copy);
  };

  const handlePaste = (
    e: React.ClipboardEvent<HTMLInputElement>,
    startR: number,
    startC: number
  ) => {
    const text = e.clipboardData.getData('text');
    if (!text.includes('\t') && !text.includes('\n')) return;

    e.preventDefault();
    const lines = text
      .replace(/\r/g, '')
      .split('\n')
      .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));

    if (lines.length === 0) return;

    const neededRows = startR + lines.length;
    const next = ensureRows(neededRows, rows);

    lines.forEach((line, ri) => {
      const cells = line.split('\t');
      const targetRowIdx = startR + ri;
      const rowCopy = [...next[targetRowIdx]];
      cells.forEach((val, ci) => {
        const targetC = startC + ci;
        if (targetC < headers.length) {
          rowCopy[targetC] = val.trim();
        }
      });
      next[targetRowIdx] = rowCopy;
    });

    onChange(next);
  };

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rIdx: number,
    cIdx: number
  ) => {
    let nr = rIdx;
    let nc = cIdx;

    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      nr = rIdx + 1;
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      nr = Math.max(0, rIdx - 1);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) {
        if (cIdx > 0) nc = cIdx - 1;
        else if (rIdx > 0) {
          nr = rIdx - 1;
          nc = headers.length - 1;
        }
      } else {
        if (cIdx < headers.length - 1) nc = cIdx + 1;
        else {
          nr = rIdx + 1;
          nc = 0;
        }
      }
    } else {
      return;
    }

    const targetPage = Math.floor(nr / PAGE_SIZE);
    if (nr >= rows.length) {
      const expanded = ensureRows(nr + 1, rows);
      onChange(expanded);
    }
    if (targetPage !== page) {
      setPage(targetPage);
    }
    setTimeout(() => {
      cellRefs.current[`${nr}-${nc}`]?.focus();
    }, 0);
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError('');
    setBalancesApplied(false);
    const isPdf =
      file.name.toLowerCase().endsWith('.pdf') ||
      file.type === 'application/pdf';

    setImporting(true);
    setImportingPdf(isPdf);
    try {
      if (isPdf && (sheetKind === 'extracto' || sheetKind === 'auxiliar')) {
        const pdfRes = await extractPdfStatement(file, sheetKind);
        setLastPdfResult(pdfRes);

        const mapped = applyColumnMapping(
          pdfRes.rawData.rawRows,
          pdfRes.suggestedMapping
        );

        if (
          !pdfRes.needsManualReview &&
          pdfRes.confidence === 'high' &&
          mapped.length > 0
        ) {
          const padded = ensureRows(
            Math.max(mapped.length + 5, defaultRowCount),
            mapped
          );
          onChange(padded);
          setLoadedPdfCount(mapped.length);
          setPage(0);
        } else {
          // Ambiguous layout or missing column: ask the user where to place each column
          setLoadedPdfCount(null);
          setModalOverride({
            initialMapping: pdfRes.suggestedMapping,
            initialDefaultYear: pdfRes.yearDetected,
            reviewNotice:
              pdfRes.reviewReason ||
              'Confirma dónde ubicar cada columna del PDF antes de cargar los movimientos.',
            detectedMeta: {
              bankName: pdfRes.bankName,
              period: pdfRes.period,
              confidence: pdfRes.confidence,
            },
          });
          setRawPreview(pdfRes.rawData);
        }
      } else if (sheetKind === 'extracto' || sheetKind === 'auxiliar') {
        setLastPdfResult(null);
        setLoadedPdfCount(null);
        setModalOverride(null);
        const raw = await readRawSpreadsheet(file);
        if (raw.rawRows.length === 0) {
          setImportError('El archivo no contiene filas válidas para importar.');
        } else {
          setRawPreview(raw);
        }
      } else {
        const parsed = await parseSpreadsheetFile(file, headers.length);
        if (parsed.length === 0) {
          setImportError('El archivo no contiene filas válidas para importar.');
        } else {
          const padded = ensureRows(Math.max(parsed.length + 5, defaultRowCount), parsed);
          onChange(padded);
          setPage(0);
        }
      }
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'No se pudo leer el archivo seleccionado.'
      );
    } finally {
      setImporting(false);
      setImportingPdf(false);
      e.target.value = '';
    }
  };

  const handleOpenPdfAdjustModal = () => {
    if (!lastPdfResult) return;
    setModalOverride({
      initialMapping: lastPdfResult.suggestedMapping,
      initialDefaultYear: lastPdfResult.yearDetected,
      reviewNotice: lastPdfResult.needsManualReview
        ? lastPdfResult.reviewReason
        : undefined,
      detectedMeta: {
        bankName: lastPdfResult.bankName,
        period: lastPdfResult.period,
        confidence: lastPdfResult.confidence,
      },
    });
    setRawPreview(lastPdfResult.rawData);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
        <div>
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {filledCount.toLocaleString('es-CO')} con datos ·{' '}
              {rows.length.toLocaleString('es-CO')} filas totales
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">{hint}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {sheetKind === 'diccionario' && onSaveDictionary && (
            <div className="flex items-center gap-2">
              {dictionarySavedMsg && (
                <span className="text-xs font-medium text-emerald-700">
                  {dictionarySavedMsg}
                </span>
              )}
              <button
                type="button"
                disabled={savingDictionary}
                onClick={onSaveDictionary}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingDictionary ? 'Guardando...' : 'Guardar diccionario en nube'}
              </button>
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept={
              sheetKind === 'extracto' || sheetKind === 'auxiliar'
                ? '.xlsx,.csv,.tsv,.txt,.pdf'
                : '.xlsx,.csv,.tsv,.txt'
            }
            onChange={handleFileImport}
            className="hidden"
          />
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {importingPdf ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            {importingPdf
              ? 'Analizando PDF...'
              : importing
              ? 'Leyendo...'
              : sheetKind === 'extracto' || sheetKind === 'auxiliar'
              ? 'Importar Excel / CSV / PDF'
              : 'Importar Excel / CSV'}
          </button>
          <button
            type="button"
            onClick={() => onChange(ensureRows(rows.length + addStep, rows))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {addStep} filas
          </button>
          <button
            type="button"
            onClick={() => {
              onChange(
                Array.from({ length: defaultRowCount }, () =>
                  Array.from({ length: headers.length }, () => '')
                )
              );
              setPage(0);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white hover:bg-red-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Vaciar
          </button>
        </div>
      </div>

      {importingPdf && (
        <div className="px-4 py-2.5 bg-blue-50 border-b border-blue-200 text-xs text-blue-900 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>
            Extrayendo movimientos del PDF en modo rápido (o por lotes paralelos si es escaneado)...
          </span>
        </div>
      )}

      {lastPdfResult && loadedPdfCount !== null && !importingPdf && (
        <div className="px-4 py-2.5 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-semibold">
              PDF procesado
              {lastPdfResult.elapsedMs !== undefined
                ? ` en ${(lastPdfResult.elapsedMs / 1000).toFixed(1).replace('.', ',')} s`
                : ''}
              :
            </span>
            <span>
              {loadedPdfCount.toLocaleString('es-CO')} movimientos
              {lastPdfResult.pagesCount
                ? ` · ${lastPdfResult.pagesCount} ${lastPdfResult.pagesCount === 1 ? 'pág.' : 'págs.'}`
                : ''}
              {lastPdfResult.mode === 'fast-text'
                ? ' · extracción directa'
                : lastPdfResult.mode === 'scanned-ocr'
                ? ' · lectura por lotes'
                : ''}
              {lastPdfResult.bankName ? ` · ${lastPdfResult.bankName}` : ''}
              {lastPdfResult.period ? ` · ${lastPdfResult.period}` : ''}
              {lastPdfResult.yearDetected
                ? ` · Año ${lastPdfResult.yearDetected}`
                : ''}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onApplyBalances &&
              (lastPdfResult.balances.initial ||
                lastPdfResult.balances.final) &&
              !balancesApplied && (
                <button
                  type="button"
                  onClick={() => {
                    onApplyBalances(lastPdfResult.balances);
                    setBalancesApplied(true);
                  }}
                  className="px-2.5 py-1 text-[11px] font-semibold text-emerald-900 bg-white hover:bg-emerald-100 border border-emerald-300 rounded-md transition-colors cursor-pointer"
                >
                  Aplicar saldos detectados
                </button>
              )}
            {balancesApplied && (
              <span className="text-[11px] font-semibold text-emerald-800">
                Saldos aplicados
              </span>
            )}
            <button
              type="button"
              onClick={handleOpenPdfAdjustModal}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-emerald-300 rounded-md transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-3 h-3" />
              Ajustar columnas
            </button>
            <button
              type="button"
              onClick={() => {
                setLastPdfResult(null);
                setLoadedPdfCount(null);
              }}
              title="Cerrar aviso"
              className="p-1 text-emerald-700 hover:bg-emerald-100 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {importError && (
        <div className="px-4 py-2 bg-red-50 border-b border-red-200 text-xs text-red-700">
          {importError}
        </div>
      )}

      <div className="overflow-auto max-h-[calc(100vh-355px)]">
        <table className="w-full border-collapse font-mono text-xs tabular-nums">
          <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200">
            <tr>
              <th className="w-14 px-2 py-2.5 text-center text-[11px] font-semibold text-slate-500 border-r border-slate-200 select-none">
                #
              </th>
              {headers.map((header, idx) => (
                <th
                  key={header}
                  className={`px-3 py-2.5 text-[11px] font-semibold text-slate-600 border-r border-slate-200 last:border-r-0 whitespace-nowrap ${
                    numericColumns.includes(idx) ? 'text-right' : 'text-left'
                  }`}
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, localIdx) => {
              const rIdx = startIdx + localIdx;
              return (
                <tr
                  key={rIdx}
                  className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50/80"
                >
                  <td className="px-2 py-1 text-center text-[11px] text-slate-400 bg-slate-50/70 border-r border-slate-200 select-none">
                    {rIdx + 1}
                  </td>
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="p-0 border-r border-slate-200 last:border-r-0 min-w-[125px]"
                    >
                      <input
                        ref={(el) => {
                          cellRefs.current[`${rIdx}-${cIdx}`] = el;
                        }}
                        type="text"
                        value={cell}
                        onChange={(e) => handleCellChange(rIdx, cIdx, e.target.value)}
                        onPaste={(e) => handlePaste(e, rIdx, cIdx)}
                        onKeyDown={(e) => handleKeyDown(e, rIdx, cIdx)}
                        aria-label={`${title} fila ${rIdx + 1} ${headers[cIdx]}`}
                        className={`w-full h-9 px-2.5 bg-transparent text-slate-800 outline-none focus:bg-blue-50/70 focus:ring-1 focus:ring-inset focus:ring-blue-600 ${
                          numericColumns.includes(cIdx) ? 'text-right' : 'text-left'
                        }`}
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
          <span className="font-mono tabular-nums">
            Mostrando filas {(startIdx + 1).toLocaleString('es-CO')} –{' '}
            {Math.min(startIdx + PAGE_SIZE, rows.length).toLocaleString('es-CO')} de{' '}
            {rows.length.toLocaleString('es-CO')}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Anterior
            </button>
            <span className="px-2 font-mono tabular-nums">
              {page + 1} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              Siguiente
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {rawPreview &&
        (sheetKind === 'extracto' || sheetKind === 'auxiliar') &&
        onSaveTemplate &&
        onDeleteTemplate && (
          <ColumnMappingModal
            targetSheet={sheetKind}
            rawData={rawPreview}
            savedTemplates={savedTemplates}
            initialMappingOverride={modalOverride?.initialMapping}
            initialDefaultYear={modalOverride?.initialDefaultYear}
            reviewNotice={modalOverride?.reviewNotice}
            detectedMeta={modalOverride?.detectedMeta}
            onClose={() => {
              setRawPreview(null);
              setModalOverride(null);
            }}
            onSaveTemplate={onSaveTemplate}
            onDeleteTemplate={onDeleteTemplate}
            onConfirm={(mapped) => {
              const padded = ensureRows(
                Math.max(mapped.length + 5, defaultRowCount),
                mapped
              );
              onChange(padded);
              if (lastPdfResult && rawPreview === lastPdfResult.rawData) {
                setLoadedPdfCount(mapped.length);
              }
              setPage(0);
              setRawPreview(null);
              setModalOverride(null);
            }}
          />
        )}
    </div>
  );
};
