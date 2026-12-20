import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { UserPlus, RefreshCw, PauseCircle, PlayCircle, Trash2, Search } from 'lucide-react';
import { auth, db, emailToDocId, handleFirestoreError, OperationType } from '../firebase';
import { ClientLicense, LicensePlanType } from '../types/reconciliation';

const EMAIL_REGEX = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

const PLAN_DAYS: Record<Exclude<LicensePlanType, 'personalizado'>, number> = {
  mensual: 30,
  trimestral: 90,
  semestral: 180,
  anual: 365,
};

const PLAN_LABELS: Record<LicensePlanType, string> = {
  mensual: 'Mensual (30 días)',
  trimestral: 'Trimestral (90 días)',
  semestral: 'Semestral (180 días)',
  anual: 'Anual (365 días)',
  personalizado: 'Fecha personalizada',
};

type LicenseFilter = 'all' | 'active' | 'expiring' | 'expired' | 'suspended';

function computeExpirationDate(plan: LicensePlanType, customDateStr: string): Date {
  if (plan === 'personalizado' && customDateStr) {
    const [y, m, d] = customDateStr.split('-').map(Number);
    return new Date(y, m - 1, d, 23, 59, 59, 999);
  }
  const days = PLAN_DAYS[plan === 'personalizado' ? 'anual' : plan];
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  dt.setHours(23, 59, 59, 999);
  return dt;
}

function getDefaultCustomDate(): string {
  const dt = new Date();
  dt.setFullYear(dt.getFullYear() + 1);
  return dt.toISOString().slice(0, 10);
}

export const AdminLicensesPanel: React.FC = () => {
  const [licenses, setLicenses] = useState<ClientLicense[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<LicenseFilter>('all');
  const [search, setSearch] = useState('');

  // Form state
  const [email, setEmail] = useState('');
  const [clientName, setClientName] = useState('');
  const [planType, setPlanType] = useState<LicensePlanType>('anual');
  const [customDate, setCustomDate] = useState(getDefaultCustomDate);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  useEffect(() => {
    const q = query(collection(db, 'licenses'));
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const items: ClientLicense[] = snapshot.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ClientLicense, 'id'>),
          }))
          .sort((a, b) => {
            const ta = a.updatedAt?.toMillis ? a.updatedAt.toMillis() : 0;
            const tb = b.updatedAt?.toMillis ? b.updatedAt.toMillis() : 0;
            return tb - ta;
          });
        setLicenses(items);
        setLoading(false);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'licenses');
      }
    );
    return () => unsub();
  }, []);

  const nowMs = Date.now();

  const classifyLicense = (lic: ClientLicense) => {
    if (lic.status === 'suspended') return 'suspended';
    const expMs = lic.expiresAt?.toMillis ? lic.expiresAt.toMillis() : 0;
    if (expMs <= nowMs) return 'expired';
    const daysLeft = Math.ceil((expMs - nowMs) / 86400000);
    if (daysLeft <= 15) return 'expiring';
    return 'active';
  };

  const counts = useMemo(() => {
    let active = 0;
    let expiring = 0;
    let expired = 0;
    let suspended = 0;
    licenses.forEach((lic) => {
      const st = classifyLicense(lic);
      if (st === 'active') active++;
      else if (st === 'expiring') {
        active++;
        expiring++;
      } else if (st === 'expired') expired++;
      else if (st === 'suspended') suspended++;
    });
    return { total: licenses.length, active, expiring, expired, suspended };
  }, [licenses]);

  const filteredLicenses = useMemo(() => {
    return licenses.filter((lic) => {
      const st = classifyLicense(lic);
      if (filter === 'active' && st !== 'active' && st !== 'expiring') return false;
      if (filter === 'expiring' && st !== 'expiring') return false;
      if (filter === 'expired' && st !== 'expired') return false;
      if (filter === 'suspended' && st !== 'suspended') return false;

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          lic.email.toLowerCase().includes(q) ||
          lic.clientName.toLowerCase().includes(q) ||
          (lic.notes || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [licenses, filter, search]);

  const handleGrantLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    const normalizedEmail = email.trim().toLowerCase();
    const cleanName = clientName.trim().slice(0, 120);
    const cleanNotes = notes.trim().slice(0, 500);

    if (!EMAIL_REGEX.test(normalizedEmail) || normalizedEmail.length > 254) {
      setFormError('Ingresa un correo electrónico válido (ej. cliente@empresa.com).');
      return;
    }
    if (cleanName.length === 0) {
      setFormError('Ingresa el nombre del cliente o empresa.');
      return;
    }
    if (!auth.currentUser?.uid) {
      setFormError('Sesión de administrador no disponible.');
      return;
    }

    const expDate = computeExpirationDate(planType, customDate);
    if (isNaN(expDate.getTime()) || expDate.getTime() <= Date.now()) {
      setFormError('La fecha de vencimiento debe ser posterior al momento actual.');
      return;
    }

    setSubmitting(true);
    try {
      const docId = await emailToDocId(normalizedEmail);
      const existing = licenses.find((l) => l.id === docId);
      const docRef = doc(db, 'licenses', docId);

      if (existing) {
        const payload: Record<string, unknown> = {
          email: normalizedEmail,
          clientName: cleanName,
          planType,
          status: 'active',
          startsAt: Timestamp.now(),
          expiresAt: Timestamp.fromDate(expDate),
          updatedAt: serverTimestamp(),
        };
        if (cleanNotes) payload.notes = cleanNotes;
        else if (existing.notes) payload.notes = '';

        await updateDoc(docRef, payload);
        setFormSuccess(`Licencia actualizada para ${normalizedEmail} hasta ${expDate.toLocaleDateString('es-CO')}.`);
      } else {
        const payload: Record<string, unknown> = {
          email: normalizedEmail,
          clientName: cleanName,
          planType,
          status: 'active',
          startsAt: Timestamp.now(),
          expiresAt: Timestamp.fromDate(expDate),
          createdBy: auth.currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (cleanNotes) payload.notes = cleanNotes;

        await setDoc(docRef, payload);
        setFormSuccess(`Acceso otorgado a ${normalizedEmail} hasta ${expDate.toLocaleDateString('es-CO')}.`);
      }

      setEmail('');
      setClientName('');
      setNotes('');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'licenses');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExtend = async (lic: ClientLicense, daysToAdd: number) => {
    const baseMs = Math.max(
      Date.now(),
      lic.expiresAt?.toMillis ? lic.expiresAt.toMillis() : Date.now()
    );
    const nextDate = new Date(baseMs + daysToAdd * 86400000);
    try {
      await updateDoc(doc(db, 'licenses', lic.id), {
        status: 'active',
        planType: daysToAdd >= 365 ? 'anual' : lic.planType,
        expiresAt: Timestamp.fromDate(nextDate),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `licenses/${lic.id}`);
    }
  };

  const handleToggleSuspend = async (lic: ClientLicense) => {
    const nextStatus = lic.status === 'active' ? 'suspended' : 'active';
    try {
      await updateDoc(doc(db, 'licenses', lic.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `licenses/${lic.id}`);
    }
  };

  const handleDelete = async (lic: ClientLicense) => {
    try {
      await deleteDoc(doc(db, 'licenses', lic.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `licenses/${lic.id}`);
    }
  };

  return (
    <div className="space-y-5">
      {/* KPI strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Total licencias</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {counts.total}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Licencias activas</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {counts.active}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Por vencer (≤ 15 días)</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
            {counts.expiring}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Vencidas / Suspendidas</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-red-700">
            {counts.expired + counts.suspended}
          </div>
        </div>
      </div>

      {/* Grant new license form */}
      <form
        onSubmit={handleGrantLicense}
        className="bg-white border border-slate-200 rounded-xl p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Otorgar o renovar acceso por correo
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              El cliente podrá ingresar inmediatamente con su cuenta de Google asociada al correo registrado.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Correo del cliente
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="cliente@empresa.com"
              className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Nombre / Razón social
            </label>
            <input
              type="text"
              required
              maxLength={120}
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              placeholder="Ej. Inversiones del Valle SAS"
              className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Duración de licencia
            </label>
            <select
              value={planType}
              onChange={(e) => setPlanType(e.target.value as LicensePlanType)}
              className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
            >
              {Object.entries(PLAN_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          {planType === 'personalizado' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Fecha de vencimiento
              </label>
              <input
                type="date"
                required
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600 font-mono"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Notas o referencia de pago (opcional)
              </label>
              <input
                type="text"
                maxLength={500}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ej. Factura #1042 - Plan Anual"
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
              />
            </div>
          )}
        </div>

        {planType === 'personalizado' && (
          <div className="mt-3">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Notas o referencia de pago (opcional)
            </label>
            <input
              type="text"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej. Acuerdo personalizado 45 días"
              className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
            />
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            {formError && <p className="text-xs font-medium text-red-700">{formError}</p>}
            {formSuccess && (
              <p className="text-xs font-medium text-emerald-700">{formSuccess}</p>
            )}
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-4 h-4" />
            {submitting ? 'Guardando...' : 'Otorgar acceso'}
          </button>
        </div>
      </form>

      {/* License directory */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['all', 'Todas'],
                ['active', 'Activas'],
                ['expiring', 'Por vencer'],
                ['expired', 'Vencidas'],
                ['suspended', 'Suspendidas'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === k
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por correo o cliente..."
              className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 outline-none focus:border-blue-600 w-64"
            />
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Cargando licencias registradas...
          </div>
        ) : filteredLicenses.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            No hay licencias que coincidan con los criterios actuales.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left font-semibold">Cliente / Correo</th>
                  <th className="px-4 py-2.5 text-left font-semibold">Plan</th>
                  <th className="px-4 py-2.5 text-left font-semibold">Vencimiento</th>
                  <th className="px-4 py-2.5 text-left font-semibold">Estado</th>
                  <th className="px-4 py-2.5 text-left font-semibold">Notas</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filteredLicenses.map((lic) => {
                  const st = classifyLicense(lic);
                  const expDate = lic.expiresAt?.toDate ? lic.expiresAt.toDate() : null;
                  const daysLeft = expDate
                    ? Math.ceil((expDate.getTime() - nowMs) / 86400000)
                    : 0;

                  const statusText =
                    st === 'suspended'
                      ? 'Suspendida'
                      : st === 'expired'
                      ? 'Vencida'
                      : st === 'expiring'
                      ? `Por vencer (${daysLeft} d)`
                      : `Activa (${daysLeft} d)`;

                  const statusClass =
                    st === 'suspended' || st === 'expired'
                      ? 'text-red-700'
                      : st === 'expiring'
                      ? 'text-amber-700'
                      : 'text-emerald-700';

                  return (
                    <tr
                      key={lic.id}
                      className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50/70"
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{lic.clientName}</div>
                        <div className="font-mono text-slate-500 mt-0.5">{lic.email}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                        {PLAN_LABELS[lic.planType] || lic.planType}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {expDate ? expDate.toLocaleDateString('es-CO') : '—'}
                      </td>
                      <td className={`px-4 py-3 font-semibold whitespace-nowrap ${statusClass}`}>
                        {statusText}
                      </td>
                      <td className="px-4 py-3 text-slate-500 max-w-[200px] truncate" title={lic.notes || ''}>
                        {lic.notes || '—'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleExtend(lic, 30)}
                            title="Extender 30 días"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                          >
                            <RefreshCw className="w-3 h-3" />
                            +1 Mes
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExtend(lic, 365)}
                            title="Extender 365 días (1 Año)"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors"
                          >
                            +1 Año
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleSuspend(lic)}
                            title={lic.status === 'active' ? 'Suspender acceso' : 'Reactivar acceso'}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
                          >
                            {lic.status === 'active' ? (
                              <PauseCircle className="w-3.5 h-3.5 text-amber-700" />
                            ) : (
                              <PlayCircle className="w-3.5 h-3.5 text-emerald-700" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(lic)}
                            title="Eliminar licencia"
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 rounded-md transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
