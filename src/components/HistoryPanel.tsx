import React, { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { Trash2 } from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { SavedReconciliation } from '../types/reconciliation';
import { formatCOP } from '../utils/reconcileEngine';

export const HistoryPanel: React.FC = () => {
  const [items, setItems] = useState<SavedReconciliation[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    const q = query(
      collection(db, 'reconciliations'),
      where('ownerUid', '==', uid)
    );

    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const rows: SavedReconciliation[] = snapshot.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SavedReconciliation, 'id'>),
          }))
          .sort((a, b) => {
            const ta = a.createdAt?.toMillis ? a.createdAt.toMillis() : 0;
            const tb = b.createdAt?.toMillis ? b.createdAt.toMillis() : 0;
            return tb - ta;
          });
        setItems(rows);
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'reconciliations');
      }
    );

    return () => unsub();
  }, []);

  const handleDelete = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'reconciliations', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `reconciliations/${id}`);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
        Cargando historial de conciliaciones...
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
        <h3 className="text-sm font-semibold text-slate-900">
          Sin conciliaciones guardadas
        </h3>
        <p className="mt-1.5 text-xs text-slate-500 max-w-md mx-auto">
          Cuando ejecutes una conciliación, puedes guardarla desde la pestaña de resultados para llevar un registro de tus cierres bancarios.
        </p>
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-900">
          Historial de conciliaciones guardadas
        </h3>
        <span className="text-xs font-mono tabular-nums text-slate-500">
          {items.length} registros
        </span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead className="bg-slate-100 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="px-4 py-2.5 text-left font-semibold">Nombre / Banco</th>
              <th className="px-4 py-2.5 text-left font-semibold">Fecha</th>
              <th className="px-4 py-2.5 text-right font-semibold">Tolerancia</th>
              <th className="px-4 py-2.5 text-right font-semibold">Conciliados</th>
              <th className="px-4 py-2.5 text-right font-semibold">Dif. Valor</th>
              <th className="px-4 py-2.5 text-right font-semibold">Sin Cruce</th>
              <th className="px-4 py-2.5 text-right font-semibold">Total Débito Banco</th>
              <th className="px-4 py-2.5 text-right font-semibold">Acción</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const dt = item.createdAt?.toDate ? item.createdAt.toDate() : null;
              return (
                <tr
                  key={item.id}
                  className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50/70"
                >
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{item.title}</div>
                    {item.bankName && (
                      <div className="text-slate-500 mt-0.5">{item.bankName}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {dt ? dt.toLocaleString('es-CO') : '—'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    ${item.minTolerance.toFixed(2)} – ${item.maxTolerance.toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                    {item.conciliadosCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-amber-700">
                    {item.diferenciaValorCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-red-700">
                    {item.noBancoCount + item.noAuxiliarCount}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                    ${formatCOP(item.totalBancoDebito)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      title="Eliminar registro"
                      className="p-1.5 text-red-700 hover:bg-red-50 rounded-md transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
