import React, { useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {
  Play,
  LogOut,
  Sparkles,
  ShieldCheck,
  Mail,
  Lock,
  X,
  RefreshCw,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  testConnection,
} from './firebase';
import {
  BalanceInputs,
  ClientLicense,
  ImportTemplate,
  MatchMode,
  ReconciledRecord,
  ReconciliationConfig,
  ReconciliationResult,
} from './types/reconciliation';
import {
  computeBalanceSummary,
  DEFAULT_EXPENSE_KEYWORDS,
  parseFlexibleAmount,
} from './utils/reconcileEngine';
import { runReconciliationApi } from './utils/reconcileClient';
import { EditableGrid } from './components/EditableGrid';
import { ReconciliationReport } from './components/ReconciliationReport';
import { AdminLicensesPanel } from './components/AdminLicensesPanel';
import { HistoryPanel } from './components/HistoryPanel';

type MainView = 'conciliador' | 'historial' | 'licencias';
type SheetTab = 'extracto' | 'auxiliar' | 'diccionario' | 'resultado';

function createEmptyRows(rows: number, cols: number): string[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ''));
}

function createDictionaryFromKeywords(keywords: string[]): string[][] {
  const rows = createEmptyRows(Math.max(15, keywords.length + 3), 1);
  keywords.forEach((kw, idx) => {
    rows[idx][0] = kw;
  });
  return rows;
}

const SESSION_STORAGE_KEY = 'coincillink_sid';

function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sid_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
}

function getDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Navegador web';
  const ua = navigator.userAgent || '';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua) && !/Edg\//.test(ua)
    ? 'Chrome'
    : /Firefox\//.test(ua)
    ? 'Firefox'
    : /Safari\//.test(ua) && !/Chrome\//.test(ua)
    ? 'Safari'
    : 'Navegador';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Macintosh|Mac OS X/.test(ua)
    ? 'macOS'
    : /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Linux/.test(ua)
    ? 'Linux'
    : 'Web';
  return `${browser} · ${os}`.slice(0, 120);
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);
  const [signingInProvider, setSigningInProvider] = useState<'google' | 'email' | null>(null);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailAuthMode, setEmailAuthMode] = useState<'login' | 'register'>('login');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authNotice, setAuthNotice] = useState('');
  const [verificationSent, setVerificationSent] = useState(false);
  const [verificationMsg, setVerificationMsg] = useState('');
  const [verificationBusy, setVerificationBusy] = useState(false);
  const [, setEmailVerifiedTick] = useState(0);
  const [sessionKickedMsg, setSessionKickedMsg] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const activeSessionRef = useRef<string | null>(null);
  const pendingNewLoginRef = useRef(false);

  const [isAdmin, setIsAdmin] = useState(false);
  const [license, setLicense] = useState<ClientLicense | null>(null);
  const [licenseLoading, setLicenseLoading] = useState(false);

  const [mainView, setMainView] = useState<MainView>('conciliador');
  const [activeSheet, setActiveSheet] = useState<SheetTab>('extracto');

  // Spreadsheet states
  const [extractoRows, setExtractoRows] = useState<string[][]>(() =>
    createEmptyRows(30, 4)
  );
  const [auxiliarRows, setAuxiliarRows] = useState<string[][]>(() =>
    createEmptyRows(30, 6)
  );
  const [diccionarioRows, setDiccionarioRows] = useState<string[][]>(() =>
    createDictionaryFromKeywords(DEFAULT_EXPENSE_KEYWORDS)
  );

  // Cloud user settings & templates
  const [savedTemplates, setSavedTemplates] = useState<ImportTemplate[]>([]);
  const [savingDictionary, setSavingDictionary] = useState(false);
  const [dictionarySavedMsg, setDictionarySavedMsg] = useState('');

  // Reconciliation config (default $0.10 to $0.50 COP, Directo)
  const [minTolerance, setMinTolerance] = useState<number>(0.1);
  const [maxTolerance, setMaxTolerance] = useState<number>(0.5);
  const [dateToleranceDays, setDateToleranceDays] = useState<number>(0);
  const [matchMode, setMatchMode] = useState<MatchMode>('directo');
  const [excludeBankExpenses, setExcludeBankExpenses] = useState<boolean>(true);
  const [enableGroupedMatching, setEnableGroupedMatching] = useState<boolean>(true);

  const [showBalances, setShowBalances] = useState<boolean>(false);
  const [balances, setBalances] = useState<BalanceInputs>({
    bankInitial: '',
    bankFinal: '',
    auxInitial: '',
    auxFinal: '',
  });

  const [result, setResult] = useState<ReconciliationResult | null>(null);
  const [validationNotice, setValidationNotice] = useState<string>('');

  useEffect(() => {
    testConnection();
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthError('');

      if (!currentUser) {
        setIsAdmin(false);
        setLicense(null);
        setLicenseLoading(false);
        setSavedTemplates([]);
        setAuthReady(true);
        return;
      }

      const emailLower = (currentUser.email || '').toLowerCase();
      let adminFlag =
        currentUser.emailVerified && emailLower === BOOTSTRAP_ADMIN_EMAIL;

      if (!adminFlag && currentUser.emailVerified) {
        try {
          const adminSnap = await getDoc(doc(db, 'admins', currentUser.uid));
          if (adminSnap.exists()) {
            adminFlag = true;
          }
        } catch {
          // Non-admin user simply won't have admin doc
        }
      }

      setIsAdmin(adminFlag);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Real-time license check for signed-in user
  useEffect(() => {
    if (!user || !user.email || !user.emailVerified) {
      setLicense(null);
      setLicenseLoading(false);
      return;
    }

    if (isAdmin) {
      setLicenseLoading(false);
      return;
    }

    setLicenseLoading(true);
    const normalizedEmail = user.email.trim().toLowerCase();
    const q = query(
      collection(db, 'licenses'),
      where('email', '==', normalizedEmail)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        if (snap.empty) {
          setLicense(null);
        } else {
          const d = snap.docs[0];
          setLicense({
            id: d.id,
            ...(d.data() as Omit<ClientLicense, 'id'>),
          });
        }
        setLicenseLoading(false);
      },
      (err) => {
        setLicenseLoading(false);
        handleFirestoreError(err, OperationType.LIST, 'licenses');
      }
    );

    return () => unsub();
  }, [user, isAdmin]);

  // Load user's cloud dictionary & import templates when authenticated
  useEffect(() => {
    if (!user?.uid || !user.emailVerified) return;

    const settingsRef = doc(db, 'userSettings', user.uid);
    getDoc(settingsRef)
      .then((snap) => {
        if (snap.exists()) {
          const data = snap.data() as { expenseKeywords?: string[] };
          if (Array.isArray(data.expenseKeywords) && data.expenseKeywords.length > 0) {
            setDiccionarioRows(createDictionaryFromKeywords(data.expenseKeywords));
          }
        }
      })
      .catch(() => {
        // Ignore if user hasn't saved settings yet
      });

    const tplQuery = query(
      collection(db, 'userSettings', user.uid, 'templates'),
      where('ownerUid', '==', user.uid)
    );
    const unsubTpl = onSnapshot(
      tplQuery,
      (snap) => {
        const list: ImportTemplate[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ImportTemplate, 'id'>),
        }));
        setSavedTemplates(list);
      },
      (err) => {
        handleFirestoreError(
          err,
          OperationType.LIST,
          `userSettings/${user.uid}/templates`
        );
      }
    );

    return () => unsubTpl();
  }, [user?.uid, user?.emailVerified]);

  // Single simultaneous active session per user across devices/browsers
  useEffect(() => {
    if (!user?.uid || !user.emailVerified) {
      activeSessionRef.current = null;
      return;
    }

    let cancelled = false;
    let unsubSession: (() => void) | null = null;
    const sessionRef = doc(db, 'userSessions', user.uid);

    const startSessionGuard = async () => {
      const forceNew = pendingNewLoginRef.current;
      pendingNewLoginRef.current = false;

      let localSid: string | null = null;
      if (!forceNew) {
        try {
          localSid = localStorage.getItem(SESSION_STORAGE_KEY);
        } catch {
          localSid = null;
        }
      }

      if (!localSid) {
        localSid = createSessionId();
        activeSessionRef.current = localSid;
        try {
          localStorage.setItem(SESSION_STORAGE_KEY, localSid);
        } catch {
          // Ignore storage quota issues
        }
        try {
          await setDoc(sessionRef, {
            ownerUid: user.uid,
            sessionId: localSid,
            deviceLabel: getDeviceLabel(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          if (!cancelled && auth.currentUser?.uid === user.uid) {
            handleFirestoreError(err, OperationType.WRITE, `userSessions/${user.uid}`);
          }
          return;
        }
      } else {
        activeSessionRef.current = localSid;
      }

      if (cancelled) return;

      unsubSession = onSnapshot(
        sessionRef,
        (snap) => {
          if (cancelled || !snap.exists()) return;
          const data = snap.data() as { sessionId?: string };
          if (
            data.sessionId &&
            activeSessionRef.current &&
            data.sessionId !== activeSessionRef.current
          ) {
            activeSessionRef.current = null;
            try {
              localStorage.removeItem(SESSION_STORAGE_KEY);
            } catch {
              // Ignore storage errors
            }
            setResult(null);
            setMainView('conciliador');
            setActiveSheet('extracto');
            setSessionKickedMsg(
              'Tu sesión se cerró automáticamente porque se inició sesión con esta cuenta en otro dispositivo o navegador.'
            );
            signOut(auth).catch(() => {});
          }
        },
        (err) => {
          if (!cancelled && auth.currentUser?.uid === user.uid) {
            handleFirestoreError(err, OperationType.GET, `userSessions/${user.uid}`);
          }
        }
      );
    };

    startSessionGuard();

    return () => {
      cancelled = true;
      if (unsubSession) unsubSession();
    };
  }, [user?.uid, user?.emailVerified]);

  const formatAuthError = (err: unknown): string => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    switch (code) {
      case 'auth/popup-closed-by-user':
        return 'Se cerró la ventana antes de completar el inicio de sesión.';
      case 'auth/popup-blocked':
        return 'El navegador bloqueó la ventana emergente. Permite ventanas emergentes para este sitio e inténtalo de nuevo.';
      case 'auth/account-exists-with-different-credential':
        return 'Este correo ya fue registrado con otro método de acceso. Si es de Google, usa el botón "Ingresar con Google".';
      case 'auth/email-already-in-use':
        return 'Este correo ya tiene una cuenta creada. Cambia a "Iniciar sesión" o usa "Ingresar con Google" si es cuenta Google.';
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'Correo o contraseña incorrectos. Si es tu primera vez, elige "Crear cuenta".';
      case 'auth/weak-password':
        return 'La contraseña es muy débil. Usa al menos 8 caracteres.';
      case 'auth/invalid-email':
        return 'Escribe una dirección de correo electrónico válida.';
      case 'auth/too-many-requests':
        return 'Demasiados intentos en poco tiempo. Espera unos minutos e inténtalo de nuevo.';
      case 'auth/operation-not-allowed':
        return 'El acceso con correo y contraseña aún no está habilitado en la consola de Firebase Authentication.';
      case 'auth/unauthorized-domain':
        return 'Este dominio aún no está autorizado en la configuración de Firebase Authentication.';
      case 'auth/cancelled-popup-request':
        return '';
      default:
        return err instanceof Error
          ? err.message
          : 'No se pudo completar el inicio de sesión.';
    }
  };

  const resetSessionLocalMarker = () => {
    pendingNewLoginRef.current = true;
    activeSessionRef.current = null;
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  const handleGoogleSignIn = async () => {
    if (!acceptedTerms) {
      setAuthError('Debes aceptar los Términos y Condiciones para ingresar.');
      return;
    }
    setAuthError('');
    setAuthNotice('');
    setSessionKickedMsg('');
    setVerificationSent(false);
    setVerificationMsg('');
    setSigningIn(true);
    setSigningInProvider('google');
    resetSessionLocalMarker();
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      pendingNewLoginRef.current = false;
      const msg = formatAuthError(err);
      if (msg) setAuthError(msg);
    } finally {
      setSigningIn(false);
      setSigningInProvider(null);
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!acceptedTerms) {
      setAuthError('Debes aceptar los Términos y Condiciones para ingresar.');
      return;
    }
    const cleanEmail = emailInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('Escribe una dirección de correo electrónico válida.');
      return;
    }
    if (!passwordInput) {
      setAuthError('Ingresa tu contraseña.');
      return;
    }
    if (emailAuthMode === 'register') {
      if (passwordInput.length < 8) {
        setAuthError('La contraseña debe tener al menos 8 caracteres.');
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setAuthError('Las contraseñas no coinciden.');
        return;
      }
    }

    setAuthError('');
    setAuthNotice('');
    setSessionKickedMsg('');
    setVerificationSent(false);
    setVerificationMsg('');
    setSigningIn(true);
    setSigningInProvider('email');
    resetSessionLocalMarker();

    try {
      if (emailAuthMode === 'register') {
        const cred = await createUserWithEmailAndPassword(
          auth,
          cleanEmail,
          passwordInput
        );
        try {
          await sendEmailVerification(cred.user);
          setVerificationSent(true);
          setVerificationMsg(
            `Enviamos un enlace de verificación a ${cleanEmail}. Ábrelo desde tu bandeja de entrada o correo no deseado.`
          );
        } catch {
          setVerificationMsg(
            'Tu cuenta fue creada. Pulsa "Enviar enlace de verificación" para confirmar tu correo.'
          );
        }
      } else {
        await signInWithEmailAndPassword(auth, cleanEmail, passwordInput);
      }
      setPasswordInput('');
      setConfirmPasswordInput('');
    } catch (err) {
      pendingNewLoginRef.current = false;
      const msg = formatAuthError(err);
      if (msg) setAuthError(msg);
    } finally {
      setSigningIn(false);
      setSigningInProvider(null);
    }
  };

  const handlePasswordReset = async () => {
    const cleanEmail = emailInput.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('Escribe tu correo en el campo superior para enviarte el enlace de recuperación.');
      return;
    }
    setAuthError('');
    setAuthNotice('');
    setSigningIn(true);
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setAuthNotice(
        `Si el correo ${cleanEmail} está registrado con contraseña, enviamos un enlace para restablecerla.`
      );
    } catch (err) {
      const msg = formatAuthError(err);
      if (msg) setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  };

  const handleSendVerificationEmail = async () => {
    if (!user) return;
    setVerificationBusy(true);
    setVerificationMsg('');
    try {
      await sendEmailVerification(user);
      setVerificationSent(true);
      setVerificationMsg(
        `Enviamos un enlace de verificación a ${user.email}. Revisa tu bandeja de entrada o correo no deseado.`
      );
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/too-many-requests') {
        setVerificationMsg(
          'Ya enviamos un enlace recientemente. Espera un minuto antes de reenviarlo.'
        );
      } else {
        setVerificationMsg(
          err instanceof Error
            ? err.message
            : 'No se pudo enviar el correo de verificación.'
        );
      }
    } finally {
      setVerificationBusy(false);
    }
  };

  const handleCheckEmailVerified = async () => {
    if (!user) return;
    setVerificationBusy(true);
    setVerificationMsg('');
    try {
      await user.reload();
      await user.getIdToken(true);
      setEmailVerifiedTick((t) => t + 1);
      if (!auth.currentUser?.emailVerified) {
        setVerificationMsg(
          'Aún no aparece verificado. Abre el enlace del correo y vuelve a pulsar este botón.'
        );
      }
    } catch {
      setVerificationMsg(
        'No se pudo comprobar el estado de verificación. Intenta nuevamente.'
      );
    } finally {
      setVerificationBusy(false);
    }
  };

  const handleSignOut = async () => {
    activeSessionRef.current = null;
    pendingNewLoginRef.current = false;
    setVerificationSent(false);
    setVerificationMsg('');
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    await signOut(auth);
    setResult(null);
    setMainView('conciliador');
    setActiveSheet('extracto');
  };

  const ensureUserSettingsDoc = async (keywordsOverride?: string[]) => {
    if (!user?.uid) return;
    const settingsRef = doc(db, 'userSettings', user.uid);
    const snap = await getDoc(settingsRef);
    const cleanKeywords = (
      keywordsOverride ||
      diccionarioRows.map((r) => String(r[0] || '').trim()).filter(Boolean)
    )
      .slice(0, 100)
      .map((k) => k.slice(0, 80));

    if (!snap.exists()) {
      await setDoc(settingsRef, {
        ownerUid: user.uid,
        expenseKeywords: cleanKeywords,
        updatedAt: serverTimestamp(),
      });
    } else if (keywordsOverride) {
      await setDoc(
        settingsRef,
        {
          ownerUid: user.uid,
          expenseKeywords: cleanKeywords,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  };

  const handleSaveDictionary = async () => {
    if (!user?.uid) return;
    setSavingDictionary(true);
    setDictionarySavedMsg('');
    try {
      const keywords = diccionarioRows
        .map((r) => String(r[0] || '').trim())
        .filter(Boolean)
        .slice(0, 100)
        .map((k) => k.slice(0, 80));
      await ensureUserSettingsDoc(keywords);
      setDictionarySavedMsg('Guardado en tu cuenta');
      setTimeout(() => setDictionarySavedMsg(''), 3000);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `userSettings/${user.uid}`);
    } finally {
      setSavingDictionary(false);
    }
  };

  const handleSaveTemplate = async (
    name: string,
    mapping: Omit<ImportTemplate, 'id' | 'ownerUid' | 'createdAt'>
  ) => {
    if (!user?.uid) return;
    try {
      await ensureUserSettingsDoc();
      await addDoc(collection(db, 'userSettings', user.uid, 'templates'), {
        ownerUid: user.uid,
        name: name.slice(0, 80),
        targetSheet: mapping.targetSheet,
        dateCol: mapping.dateCol,
        conceptCol: mapping.conceptCol,
        docCol: mapping.docCol ?? -1,
        thirdPartyCol: mapping.thirdPartyCol ?? -1,
        amountMode: mapping.amountMode,
        debitCol: mapping.debitCol ?? -1,
        creditCol: mapping.creditCol ?? -1,
        signedCol: mapping.signedCol ?? 2,
        skipRows: mapping.skipRows,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.CREATE,
        `userSettings/${user.uid}/templates`
      );
    }
  };

  const handleDeleteTemplate = async (templateId: string) => {
    if (!user?.uid) return;
    try {
      await deleteDoc(doc(db, 'userSettings', user.uid, 'templates', templateId));
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.DELETE,
        `userSettings/${user.uid}/templates/${templateId}`
      );
    }
  };

  const handleLoadSampleData = () => {
    setValidationNotice('');
    const sampleExtracto = createEmptyRows(30, 4);
    const exData = [
      ['15/11/2026', 'TRANSF RECIBIDA CLIENTE NORTE SAS', '', '2.450.000,00'],
      ['15/11/2026', 'PAGO PROVEEDOR LOGISTICA EXPRESS', '890.450,25', ''],
      ['16/11/2026', 'CONSIGNACION FACTURA 4012', '', '1.120.300,45'],
      ['16/11/2026', 'GMF 4X1000 MOVIMIENTO CUENTA', '4.480,00', ''],
      ['17/11/2026', 'PAGO NOMINA QUINCENA', '3.500.000,10', ''],
      ['18/11/2026', 'LOTE PAGOS PROVEEDORES', '1.500.000,00', ''],
      ['18/11/2026', 'COMISION TRANSFERENCIA ACH', '7.500,00', ''],
      ['19/11/2026', 'ABONO CLIENTE SUR LTDA', '', '750.000,00'],
    ];
    exData.forEach((r, i) => (sampleExtracto[i] = r));

    const sampleAuxiliar = createEmptyRows(30, 6);
    const auxData = [
      ['15/11/2026', 'RECAUDO CLIENTE NORTE', 'RC-8801', 'CLIENTE NORTE SAS', '', '2.450.000,00'],
      ['15/11/2026', 'CE PROVEEDOR LOGISTICA', 'CE-2210', 'LOGISTICA EXPRESS', '890.450,00', ''],
      ['16/11/2026', 'ABONO FACTURA 4012', 'RC-8805', 'COMERCIALIZADORA ANDINA', '', '1.120.300,00'],
      ['17/11/2026', 'PAGO NOMINA ADMINISTRATIVA', 'CE-2215', 'EMPLEADOS VARIOS', '3.500.000,40', ''],
      ['18/11/2026', 'CE PROVEEDOR A (LOTE)', 'CE-2218', 'PROVEEDOR ALFA SAS', '900.000,00', ''],
      ['18/11/2026', 'CE PROVEEDOR B (LOTE)', 'CE-2219', 'PROVEEDOR BETA SAS', '600.000,00', ''],
      ['20/11/2026', 'PAGO SERVICIOS PUBLICOS', 'CE-2220', 'EPM EMPRESAS PUBLICAS', '315.200,00', ''],
    ];
    auxData.forEach((r, i) => (sampleAuxiliar[i] = r));

    setExtractoRows(sampleExtracto);
    setAuxiliarRows(sampleAuxiliar);
    setActiveSheet('extracto');
  };

  const handleRunReconciliation = async () => {
    setValidationNotice('');
    const hasExtracto = extractoRows.some((r) => r.some((c) => c.trim() !== ''));
    const hasAuxiliar = auxiliarRows.some((r) => r.some((c) => c.trim() !== ''));

    if (!hasExtracto || !hasAuxiliar) {
      setValidationNotice(
        'Debes ingresar al menos una fila de datos tanto en Extracto Bancario como en Auxiliar Contable.'
      );
      return;
    }

    const safeMin = Math.min(Math.max(0, minTolerance), 0.5);
    const safeMax = Math.min(Math.max(safeMin, maxTolerance), 0.5);

    const parseOptionalBalance = (val: string): number | null => {
      if (!val.trim()) return null;
      return parseFlexibleAmount(val, true);
    };

    const config: ReconciliationConfig = {
      minTolerance: safeMin,
      maxTolerance: safeMax,
      dateToleranceDays,
      matchMode,
      excludeBankExpenses,
      enableGroupedMatching,
      balances: {
        bankInitial: parseOptionalBalance(balances.bankInitial),
        bankFinal: parseOptionalBalance(balances.bankFinal),
        auxInitial: parseOptionalBalance(balances.auxInitial),
        auxFinal: parseOptionalBalance(balances.auxFinal),
      },
    };

    setReconciling(true);
    try {
      const res = await runReconciliationApi(
        extractoRows,
        auxiliarRows,
        diccionarioRows,
        config
      );
      setResult(res);
      setActiveSheet('resultado');
    } catch (err) {
      setValidationNotice(
        err instanceof Error
          ? err.message
          : 'No se pudo completar la conciliación en el servidor.'
      );
    } finally {
      setReconciling(false);
    }
  };

  const handleManualMatch = (bankIds: string[], auxIds: string[]) => {
    if (!result) return;
    const bankItems = result.noBanco.filter((r) => bankIds.includes(r.id));
    const auxItems = result.noAuxiliar.filter((r) => auxIds.includes(r.id));
    if (bankItems.length === 0 || auxItems.length === 0) return;

    const bankDeb = Math.round(bankItems.reduce((s, r) => s + r.bancoDebito, 0) * 100) / 100;
    const bankCred = Math.round(bankItems.reduce((s, r) => s + r.bancoCredito, 0) * 100) / 100;
    const auxDeb = Math.round(auxItems.reduce((s, r) => s + r.auxDebito, 0) * 100) / 100;
    const auxCred = Math.round(auxItems.reduce((s, r) => s + r.auxCredito, 0) * 100) / 100;

    const diff = Math.round(
      Math.abs((bankCred - bankDeb) - (auxCred - auxDeb)) * 100
    ) / 100;

    const manualRecord: ReconciledRecord = {
      id: `man-${Date.now()}`,
      bancoFecha: bankItems[0].bancoFecha,
      bancoConcepto:
        bankItems.length === 1
          ? bankItems[0].bancoConcepto
          : `Manual (${bankItems.length} movs): ${bankItems[0].bancoConcepto}`,
      bancoDebito: bankDeb,
      bancoCredito: bankCred,
      auxFecha: auxItems[0].auxFecha,
      auxConcepto:
        auxItems.length === 1
          ? auxItems[0].auxConcepto
          : `Manual (${auxItems.length} movs): ${auxItems[0].auxConcepto}`,
      auxDoc: auxItems.map((a) => a.auxDoc).filter(Boolean).join(', '),
      auxTercero: auxItems[0].auxTercero,
      auxDebito: auxDeb,
      auxCredito: auxCred,
      estado: 'Conciliado (Manual)',
      observacion: `Cruce manual ${bankItems.length}↔${auxItems.length} (Dif. $${diff.toFixed(2)})`,
      diferenciaValor: diff,
      diferenciaDias: 0,
      groupDetails: {
        bankItems: bankItems.map((bi) => ({
          fecha: bi.bancoFecha,
          concepto: bi.bancoConcepto,
          debito: bi.bancoDebito,
          credito: bi.bancoCredito,
        })),
        auxItems: auxItems.map((ai) => ({
          fecha: ai.auxFecha,
          concepto: ai.auxConcepto,
          doc: ai.auxDoc,
          tercero: ai.auxTercero,
          debito: ai.auxDebito,
          credito: ai.auxCredito,
        })),
      },
    };

    const nextNoBanco = result.noBanco.filter((r) => !bankIds.includes(r.id));
    const nextNoAux = result.noAuxiliar.filter((r) => !auxIds.includes(r.id));
    const nextBalanceSummary = computeBalanceSummary(
      result.config,
      nextNoBanco,
      nextNoAux,
      result.gastosExcluidos
    );

    setResult({
      ...result,
      conciliadosManuales: [...result.conciliadosManuales, manualRecord],
      noBanco: nextNoBanco,
      noAuxiliar: nextNoAux,
      balanceSummary: nextBalanceSummary,
    });
  };

  const handleSaveSummary = async (title: string, bankName: string) => {
    if (!result || !user?.uid || !user?.email) return;

    const totalConciliados =
      result.conciliadosExactos.length +
      result.conciliadosDiferenciaValor.length +
      result.conciliadosDiferenciaFecha.length +
      result.conciliadosAgrupados.length +
      result.conciliadosManuales.length;

    const payload: Record<string, unknown> = {
      ownerUid: user.uid,
      ownerEmail: user.email.toLowerCase(),
      title: title.slice(0, 120),
      minTolerance: result.config.minTolerance,
      maxTolerance: result.config.maxTolerance,
      conciliadosCount: totalConciliados,
      diferenciaValorCount: result.conciliadosDiferenciaValor.length,
      noBancoCount: result.noBanco.length,
      noAuxiliarCount: result.noAuxiliar.length,
      gastosCount: result.gastosExcluidos.length,
      totalBancoDebito: result.totales.bancoDebito,
      totalBancoCredito: result.totales.bancoCredito,
      totalAuxDebito: result.totales.auxDebito,
      totalAuxCredito: result.totales.auxCredito,
      createdAt: serverTimestamp(),
    };
    if (bankName) payload.bankName = bankName.slice(0, 80);

    try {
      await addDoc(collection(db, 'reconciliations'), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'reconciliations');
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm text-slate-500">Iniciando Coincillink...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="text-xs font-semibold text-blue-700 tracking-wide">
            Coincillink
          </div>
          <h1 className="mt-2 text-2xl font-bold text-slate-900 tracking-tight text-balance">
            Conciliación bancaria rápida y efectiva
          </h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Cruza extractos bancarios y auxiliares contables por fecha y valor con
            tolerancia configurable de $0,10 a $0,50 pesos y exportación directa a Excel.
          </p>

          {sessionKickedMsg && (
            <div className="mt-4 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 leading-relaxed">
              {sessionKickedMsg}
            </div>
          )}

          <div className="mt-6 pt-6 border-t border-slate-100 space-y-3 text-xs text-slate-600">
            <div className="flex items-start gap-2">
              <span className="font-mono font-semibold text-slate-900">01.</span>
              <span>Importa archivos .xlsx / .csv / .pdf con mapeo de columnas o pega con Ctrl+V.</span>
            </div>
            <div className="flex items-start gap-2">
              <span className="font-mono font-semibold text-slate-900">02.</span>
              <span>Detecta diferencias de $0,10 a $0,50 pesos, cruces agrupados y cuadre de saldos.</span>
            </div>
            <div className="flex items-start gap-2">
              <span className="font-mono font-semibold text-slate-900">03.</span>
              <span>Licencia personal con sesión única simultánea: ingresa con Google o con cualquier correo (Outlook o corporativo) y tu propia contraseña.</span>
            </div>
          </div>

          <div className="mt-5 p-3 bg-slate-50 border border-slate-200 rounded-lg">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 leading-relaxed cursor-pointer select-none">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(e) => {
                  setAcceptedTerms(e.target.checked);
                  if (e.target.checked) setAuthError('');
                }}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>
                Acepto los{' '}
                <button
                  type="button"
                  onClick={() => setShowTermsModal(true)}
                  className="font-semibold text-blue-700 hover:underline cursor-pointer"
                >
                  Términos y Condiciones
                </button>
                , incluida la prohibición expresa de scraping, ingeniería inversa,
                reproducción total o parcial de la interfaz y uso compartido de cuentas.
              </span>
            </label>
          </div>

          <button
            type="button"
            disabled={signingIn || !acceptedTerms}
            onClick={handleGoogleSignIn}
            className="mt-5 w-full px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
          >
            {signingInProvider === 'google'
              ? 'Conectando con Google...'
              : 'Ingresar con Google'}
          </button>

          <div className="my-4 flex items-center gap-3">
            <div className="flex-1 h-px bg-slate-200" />
            <span className="text-[11px] font-medium text-slate-400">
              o con otro correo
            </span>
            <div className="flex-1 h-px bg-slate-200" />
          </div>

          {!showEmailForm ? (
            <button
              type="button"
              onClick={() => {
                setShowEmailForm(true);
                setAuthError('');
                setAuthNotice('');
              }}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-800 bg-white hover:bg-slate-50 border border-slate-300 rounded-lg transition-colors cursor-pointer"
            >
              <Mail className="w-4 h-4 text-slate-600" />
              <span>Ingresar con correo y contraseña</span>
            </button>
          ) : (
            <form
              onSubmit={handleEmailAuthSubmit}
              className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
              noValidate
            >
              <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md text-xs font-medium">
                <button
                  type="button"
                  onClick={() => {
                    setEmailAuthMode('login');
                    setAuthError('');
                    setAuthNotice('');
                  }}
                  className={`flex-1 py-1.5 rounded transition-colors cursor-pointer ${
                    emailAuthMode === 'login'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Iniciar sesión
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEmailAuthMode('register');
                    setAuthError('');
                    setAuthNotice('');
                  }}
                  className={`flex-1 py-1.5 rounded transition-colors cursor-pointer ${
                    emailAuthMode === 'register'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Crear cuenta
                </button>
              </div>

              <div>
                <label
                  htmlFor="auth-email-input"
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Correo (Outlook, Hotmail o corporativo)
                </label>
                <input
                  id="auth-email-input"
                  type="email"
                  autoComplete="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="nombre@empresa.com"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password-input"
                  className="block text-[11px] font-semibold text-slate-600 mb-1"
                >
                  Contraseña {emailAuthMode === 'register' && '(mínimo 8 caracteres)'}
                </label>
                <div className="relative">
                  <input
                    id="auth-password-input"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={
                      emailAuthMode === 'register' ? 'new-password' : 'current-password'
                    }
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 pr-9 text-xs bg-white border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showPassword ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {emailAuthMode === 'register' && (
                <div>
                  <label
                    htmlFor="auth-confirm-password-input"
                    className="block text-[11px] font-semibold text-slate-600 mb-1"
                  >
                    Confirmar contraseña
                  </label>
                  <input
                    id="auth-confirm-password-input"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPasswordInput}
                    onChange={(e) => setConfirmPasswordInput(e.target.value)}
                    placeholder="••••••••"
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={signingIn || !acceptedTerms}
                className="w-full px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer"
              >
                {signingInProvider === 'email'
                  ? emailAuthMode === 'register'
                    ? 'Creando cuenta...'
                    : 'Ingresando...'
                  : emailAuthMode === 'register'
                  ? 'Crear cuenta y verificar correo'
                  : 'Iniciar sesión con correo'}
              </button>

              <div className="flex items-center justify-between gap-2 text-[11px]">
                {emailAuthMode === 'login' ? (
                  <button
                    type="button"
                    disabled={signingIn}
                    onClick={handlePasswordReset}
                    className="text-blue-700 hover:underline cursor-pointer"
                  >
                    ¿Olvidaste tu contraseña?
                  </button>
                ) : (
                  <span className="text-slate-500">
                    Te enviaremos un enlace de confirmación.
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowEmailForm(false);
                    setAuthError('');
                    setAuthNotice('');
                  }}
                  className="text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Ocultar
                </button>
              </div>
            </form>
          )}

          {authNotice && (
            <div className="mt-3 p-2.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 leading-relaxed">
              {authNotice}
            </div>
          )}

          {authError && (
            <p className="mt-3 text-xs text-red-700 break-words">{authError}</p>
          )}

          <p className="mt-3 flex items-center justify-center gap-1.5 text-[11px] text-slate-500 text-center">
            <Lock className="w-3 h-3 shrink-0" />
            <span>
              Recomendamos activar 2FA en Google o usar una contraseña única y segura.
            </span>
          </p>
        </div>

        {showTermsModal && (
          <div
            className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="terms-modal-title"
          >
            <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                <h2
                  id="terms-modal-title"
                  className="text-base font-bold text-slate-900"
                >
                  Términos y Condiciones de Uso — Coincillink
                </h2>
                <button
                  type="button"
                  onClick={() => setShowTermsModal(false)}
                  aria-label="Cerrar términos y condiciones"
                  className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="px-6 py-5 max-h-[65vh] overflow-y-auto space-y-4 text-xs text-slate-700 leading-relaxed">
                <section>
                  <h3 className="font-semibold text-slate-900 mb-1">
                    1. Prohibición de scraping y extracción automatizada
                  </h3>
                  <p>
                    Queda estrictamente prohibido el uso de bots, rastreadores, scripts,
                    herramientas de web scraping o llamadas automatizadas destinadas a
                    extraer datos, consultar masivamente nuestros servicios o eludir los
                    límites de uso del sistema.
                  </p>
                </section>
                <section>
                  <h3 className="font-semibold text-slate-900 mb-1">
                    2. Propiedad intelectual y prohibición de ingeniería inversa
                  </h3>
                  <p>
                    Se prohíbe expresamente la ingeniería inversa, descompilación,
                    análisis estructural no autorizado y la reproducción, copia o
                    clonación total o parcial de la interfaz visual, flujos operativos,
                    lógica de conciliación o activos de Coincillink.
                  </p>
                </section>
                <section>
                  <h3 className="font-semibold text-slate-900 mb-1">
                    3. Licencia personal y sesión única simultánea
                  </h3>
                  <p>
                    Cada licencia es individual e intransferible para la cuenta autorizada
                    (Google o correo y contraseña). Por seguridad, solo se permite una
                    sesión activa a la vez: al iniciar sesión en un nuevo dispositivo o
                    navegador, la sesión anterior se cierra automáticamente.
                  </p>
                </section>
                <section>
                  <h3 className="font-semibold text-slate-900 mb-1">
                    4. Seguridad de acceso y verificación
                  </h3>
                  <p>
                    El acceso utiliza tokens seguros de corta duración y verificación de
                    correo electrónico. El titular es responsable de mantener activa la
                    verificación en dos pasos (2FA) en su cuenta de Google o una contraseña
                    segura y única, y no compartir sus credenciales con terceros.
                  </p>
                </section>
                <section>
                  <h3 className="font-semibold text-slate-900 mb-1">
                    5. Suspensión por incumplimiento
                  </h3>
                  <p>
                    El incumplimiento de cualquiera de estas cláusulas podrá ocasionar la
                    suspensión inmediata de la licencia y las acciones legales que
                    correspondan.
                  </p>
                </section>
              </div>
              <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowTermsModal(false)}
                  className="px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAcceptedTerms(true);
                    setAuthError('');
                    setShowTermsModal(false);
                  }}
                  className="px-4 py-1.5 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer"
                >
                  Aceptar y continuar
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (!user.emailVerified) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="text-xs font-semibold text-blue-700 tracking-wide">
            Coincillink · Verificación de correo
          </div>
          <h1 className="mt-2 text-xl font-bold text-slate-900">
            Confirma tu correo para continuar
          </h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Has iniciado sesión como{' '}
            <span className="font-mono font-medium text-slate-900">
              {user.email}
            </span>
            . Por seguridad, los correos registrados con contraseña requieren una
            verificación única antes de activar el acceso y la validación de licencia.
          </p>

          {verificationMsg && (
            <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 leading-relaxed">
              {verificationMsg}
            </div>
          )}

          <div className="mt-6 space-y-2.5">
            <button
              type="button"
              disabled={verificationBusy}
              onClick={handleSendVerificationEmail}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 rounded-lg transition-colors cursor-pointer"
            >
              <Mail className="w-4 h-4" />
              {verificationSent
                ? 'Reenviar enlace de verificación'
                : 'Enviar enlace de verificación'}
            </button>

            <button
              type="button"
              disabled={verificationBusy}
              onClick={handleCheckEmailVerified}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Ya verifiqué mi correo
            </button>

            <button
              type="button"
              onClick={handleSignOut}
              className="w-full px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Cambiar cuenta
            </button>
          </div>
        </div>
      </div>
    );
  }

  const nowMs = Date.now();
  const licenseExpMs = license?.expiresAt?.toMillis
    ? license.expiresAt.toMillis()
    : 0;
  const hasValidLicense =
    isAdmin ||
    (license !== null &&
      license.status === 'active' &&
      licenseExpMs > nowMs);

  if (licenseLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm text-slate-600">
          Verificando vigencia de licencia para {user.email}...
        </div>
      </div>
    );
  }

  if (!hasValidLicense) {
    const expDateStr = licenseExpMs
      ? new Date(licenseExpMs).toLocaleDateString('es-CO')
      : null;
    const statusTitle = !license
      ? 'Cuenta sin licencia activa'
      : license.status === 'suspended'
      ? 'Licencia suspendida temporalmente'
      : `Licencia vencida el ${expDateStr}`;

    const mailtoHref = `mailto:${BOOTSTRAP_ADMIN_EMAIL}?subject=${encodeURIComponent(
      `Solicitud de licencia Coincillink (${user.email})`
    )}&body=${encodeURIComponent(
      `Hola, solicito activación o renovación de licencia para el correo: ${user.email}`
    )}`;

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="text-xs font-semibold text-slate-500">
            Coincillink · Control de Licencias
          </div>
          <h1 className="mt-2 text-xl font-bold text-slate-900">
            {statusTitle}
          </h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            Has iniciado sesión como{' '}
            <span className="font-mono font-medium text-slate-900">
              {user.email}
            </span>
            . Para utilizar la plataforma de conciliación bancaria necesitas una
            licencia vigente asignada por el administrador.
          </p>
          <div className="mt-5 p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 leading-relaxed">
            Solicita la activación anual o temporal enviando este mismo correo al
            administrador ({BOOTSTRAP_ADMIN_EMAIL}).
          </div>
          <div className="mt-6 flex items-center gap-3">
            <a
              href={mailtoHref}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap"
            >
              <Mail className="w-4 h-4" />
              Solicitar acceso
            </a>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-4 py-2 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              Cambiar cuenta
            </button>
          </div>
        </div>
      </div>
    );
  }

  const extractoFilled = extractoRows.filter((r) =>
    r.some((c) => c.trim() !== '')
  ).length;
  const auxiliarFilled = auxiliarRows.filter((r) =>
    r.some((c) => c.trim() !== '')
  ).length;
  const diccionarioFilled = diccionarioRows.filter((r) =>
    r.some((c) => c.trim() !== '')
  ).length;

  const daysRemaining = licenseExpMs
    ? Math.max(0, Math.ceil((licenseExpMs - nowMs) / 86400000))
    : 0;
  const renewalMailHref = `mailto:${BOOTSTRAP_ADMIN_EMAIL}?subject=${encodeURIComponent(
    `Renovación de licencia Coincillink (${user.email})`
  )}&body=${encodeURIComponent(
    `Hola, deseo renovar mi licencia para el correo ${user.email}.`
  )}`;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar Contract: Brand — Nav Links — Account/Action */}
      <header className="bg-white border-b border-slate-200 px-6 h-14 flex items-center justify-between gap-8 shrink-0">
        <div className="flex items-center gap-8">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Coincillink
          </span>

          <nav className="flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setMainView('conciliador')}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mainView === 'conciliador'
                  ? 'border-blue-700 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              Conciliador
            </button>
            <button
              type="button"
              onClick={() => setMainView('historial')}
              className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mainView === 'historial'
                  ? 'border-blue-700 text-slate-900'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              Historial
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setMainView('licencias')}
                className={`py-4 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mainView === 'licencias'
                    ? 'border-blue-700 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                Licencias
              </button>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <div className="hidden md:flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap">
            <span className="font-mono text-slate-700">{user.email}</span>
            <span aria-hidden="true">·</span>
            {isAdmin ? (
              <span className="inline-flex items-center gap-1 font-medium text-blue-700">
                <ShieldCheck className="w-3.5 h-3.5" />
                Administrador
              </span>
            ) : (
              <span className="font-mono tabular-nums text-emerald-700">
                Licencia {daysRemaining} d restantes
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Salir
          </button>
        </div>
      </header>

      {/* Renewal warning banner for clients within 15 days of expiration */}
      {!isAdmin && daysRemaining <= 15 && (
        <div className="bg-amber-50 border-b border-amber-200 px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
          <span>
            Tu licencia vence en <strong>{daysRemaining} días</strong> (
            {new Date(licenseExpMs).toLocaleDateString('es-CO')}). Solicita la
            renovación para evitar interrupciones en tu operación.
          </span>
          <a
            href={renewalMailHref}
            className="inline-flex items-center gap-1.5 px-3 py-1 font-semibold text-amber-950 bg-amber-200/80 hover:bg-amber-200 rounded-md whitespace-nowrap"
          >
            <Mail className="w-3.5 h-3.5" />
            Solicitar renovación
          </a>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-5">
        {mainView === 'conciliador' && (
          <div className="space-y-4">
            {/* Reconciliation Parameters Toolbar */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-wrap items-end gap-4">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Rango diferencia ($ COP)
                    </label>
                    <div className="flex items-center gap-1.5 font-mono text-xs">
                      <select
                        aria-label="Diferencia mínima en pesos"
                        value={minTolerance}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setMinTolerance(val);
                          if (val > maxTolerance) setMaxTolerance(val);
                        }}
                        className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600 tabular-nums"
                      >
                        <option value={0}>$0.00</option>
                        <option value={0.1}>$0.10</option>
                        <option value={0.2}>$0.20</option>
                        <option value={0.3}>$0.30</option>
                        <option value={0.4}>$0.40</option>
                      </select>
                      <span className="text-slate-400">a</span>
                      <select
                        aria-label="Diferencia máxima en pesos"
                        value={maxTolerance}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setMaxTolerance(val);
                          if (val < minTolerance) setMinTolerance(val);
                        }}
                        className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600 tabular-nums"
                      >
                        <option value={0.1}>$0.10</option>
                        <option value={0.2}>$0.20</option>
                        <option value={0.3}>$0.30</option>
                        <option value={0.4}>$0.40</option>
                        <option value={0.5}>$0.50</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Comparación de fecha
                    </label>
                    <select
                      aria-label="Tolerancia de fecha"
                      value={dateToleranceDays}
                      onChange={(e) => setDateToleranceDays(Number(e.target.value))}
                      className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
                    >
                      <option value={0}>Fecha exacta (0 días)</option>
                      <option value={1}>Exacta o ±1 día</option>
                      <option value={2}>Exacta o ±2 días</option>
                      <option value={3}>Exacta o ±3 días</option>
                      <option value={10}>Exacta o ±10 días</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Modo de cruce
                    </label>
                    <select
                      aria-label="Modo de cruce"
                      value={matchMode}
                      onChange={(e) => setMatchMode(e.target.value as MatchMode)}
                      className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 outline-none focus:border-blue-600"
                    >
                      <option value="directo">
                        Directo (Débito ↔ Débito y Crédito ↔ Crédito)
                      </option>
                      <option value="contable">
                        Invertido (Débito Banco ↔ Crédito Aux)
                      </option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pb-1.5">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={excludeBankExpenses}
                        onChange={(e) => setExcludeBankExpenses(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      Excluir gastos
                    </label>

                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={enableGroupedMatching}
                        onChange={(e) => setEnableGroupedMatching(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      Cruces agrupados (1↔N)
                    </label>

                    <button
                      type="button"
                      onClick={() => setShowBalances((v) => !v)}
                      className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                    >
                      {showBalances ? 'Ocultar saldos' : '+ Saldos de cuadre'}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleLoadSampleData}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Cargar ejemplo
                  </button>
                  <button
                    type="button"
                    disabled={reconciling}
                    onClick={handleRunReconciliation}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 disabled:cursor-wait rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {reconciling ? 'Conciliando...' : 'Ejecutar conciliación'}
                  </button>
                </div>
              </div>

              {showBalances && (
                <div className="pt-3 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Saldo inicial extracto
                    </label>
                    <input
                      type="text"
                      value={balances.bankInitial}
                      onChange={(e) =>
                        setBalances((b) => ({ ...b, bankInitial: e.target.value }))
                      }
                      placeholder="Ej. 10.000.000,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Saldo final extracto
                    </label>
                    <input
                      type="text"
                      value={balances.bankFinal}
                      onChange={(e) =>
                        setBalances((b) => ({ ...b, bankFinal: e.target.value }))
                      }
                      placeholder="Ej. 12.450.000,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Saldo inicial auxiliar
                    </label>
                    <input
                      type="text"
                      value={balances.auxInitial}
                      onChange={(e) =>
                        setBalances((b) => ({ ...b, auxInitial: e.target.value }))
                      }
                      placeholder="Ej. 10.000.000,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Saldo final auxiliar
                    </label>
                    <input
                      type="text"
                      value={balances.auxFinal}
                      onChange={(e) =>
                        setBalances((b) => ({ ...b, auxFinal: e.target.value }))
                      }
                      placeholder="Ej. 12.134.800,00"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
              )}
            </div>

            {validationNotice && (
              <div className="px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs font-medium text-amber-800">
                {validationNotice}
              </div>
            )}

            {/* Sub-navigation Tabs */}
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
              <button
                type="button"
                onClick={() => setActiveSheet('extracto')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSheet === 'extracto'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Extracto Bancario · {extractoFilled.toLocaleString('es-CO')}
              </button>
              <button
                type="button"
                onClick={() => setActiveSheet('auxiliar')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSheet === 'auxiliar'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Auxiliar Contable · {auxiliarFilled.toLocaleString('es-CO')}
              </button>
              <button
                type="button"
                onClick={() => setActiveSheet('diccionario')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSheet === 'diccionario'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Gastos Bancarios · {diccionarioFilled}
              </button>
              <button
                type="button"
                onClick={() => setActiveSheet('resultado')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSheet === 'resultado'
                    ? 'bg-blue-700 text-white shadow-sm'
                    : 'text-blue-700 hover:bg-blue-50'
                }`}
              >
                Resultado Conciliación
              </button>
            </div>

            {/* Active Sheet Panel */}
            {activeSheet === 'extracto' && (
              <EditableGrid
                title="Extracto Bancario"
                hint="Columnas: Fecha · Concepto · Débito · Crédito. Pega con Ctrl+V o importa archivos .xlsx, .csv o .pdf con clasificación automática y mapeo."
                headers={['Fecha', 'Concepto', 'Débito', 'Crédito']}
                numericColumns={[2, 3]}
                rows={extractoRows}
                onChange={setExtractoRows}
                addStep={20}
                defaultRowCount={30}
                sheetKind="extracto"
                savedTemplates={savedTemplates}
                onSaveTemplate={handleSaveTemplate}
                onDeleteTemplate={handleDeleteTemplate}
                onApplyBalances={(detected) => {
                  setBalances((prev) => ({
                    ...prev,
                    bankInitial: detected.initial || prev.bankInitial,
                    bankFinal: detected.final || prev.bankFinal,
                  }));
                  setShowBalances(true);
                }}
              />
            )}

            {activeSheet === 'auxiliar' && (
              <EditableGrid
                title="Auxiliar Contable"
                hint="Columnas: Fecha · Concepto · Doc Contable · Tercero · Débito · Crédito. Pega con Ctrl+V o importa archivos .xlsx, .csv o .pdf con mapeo."
                headers={[
                  'Fecha',
                  'Concepto',
                  'Doc Contable',
                  'Tercero',
                  'Débito',
                  'Crédito',
                ]}
                numericColumns={[4, 5]}
                rows={auxiliarRows}
                onChange={setAuxiliarRows}
                addStep={20}
                defaultRowCount={30}
                sheetKind="auxiliar"
                savedTemplates={savedTemplates}
                onSaveTemplate={handleSaveTemplate}
                onDeleteTemplate={handleDeleteTemplate}
                onApplyBalances={(detected) => {
                  setBalances((prev) => ({
                    ...prev,
                    auxInitial: detected.initial || prev.auxInitial,
                    auxFinal: detected.final || prev.auxFinal,
                  }));
                  setShowBalances(true);
                }}
              />
            )}

            {activeSheet === 'diccionario' && (
              <EditableGrid
                title="Diccionario de Gastos Bancarios"
                hint="Palabras clave para identificar y separar gastos bancarios del extracto. Puedes guardar tu lista personalizada en la nube."
                headers={['Concepto a excluir']}
                rows={diccionarioRows}
                onChange={setDiccionarioRows}
                addStep={10}
                defaultRowCount={15}
                sheetKind="diccionario"
                onSaveDictionary={handleSaveDictionary}
                savingDictionary={savingDictionary}
                dictionarySavedMsg={dictionarySavedMsg}
              />
            )}

            {activeSheet === 'resultado' && (
              <ReconciliationReport
                result={result}
                onGoToInputs={() => setActiveSheet('extracto')}
                onSaveSummary={handleSaveSummary}
                onManualMatch={handleManualMatch}
              />
            )}
          </div>
        )}

        {mainView === 'historial' && <HistoryPanel />}

        {mainView === 'licencias' && isAdmin && <AdminLicensesPanel />}
      </main>
    </div>
  );
}
