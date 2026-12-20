import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { extractBankPdfHybrid } from './pdfExtractor.ts';
import { runReconciliationOnServer } from './serverReconcileEngine.ts';
import type { ReconciliationConfig } from './src/types/reconciliation.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Maximum binary PDF size: 25 MB (~34 MB base64) to support 500+ page statements
const MAX_PDF_BASE64_LENGTH = 36_000_000;
const MAX_ROWS_PER_SHEET = 25_000;
const ALLOWED_DATE_TOLERANCES = new Set([0, 1, 2, 3, 10]);

// Initialize Firebase Admin (projectId only — no IAM required for verifyIdToken)
let firebaseProjectId = '';
try {
  const cfgPath = path.join(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const rawCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
      projectId?: string;
    };
    firebaseProjectId = typeof rawCfg.projectId === 'string' ? rawCfg.projectId : '';
  }
} catch {
  firebaseProjectId = '';
}

const adminApp = getApps().length
  ? getApp()
  : initializeApp(firebaseProjectId ? { projectId: firebaseProjectId } : undefined);
const adminAuth = getAuth(adminApp);

interface AuthenticatedRequest extends Request {
  authUser?: {
    uid: string;
    email: string;
  };
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

// Strict Origin / CORS allowlist (never wildcard "*")
function getAllowedOrigin(req: Request): string | null {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== 'string') return null;

  let originHost = '';
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    originHost = parsed.host.toLowerCase();
  } catch {
    return null;
  }

  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
      : '';
  const reqHost = (req.headers.host || '').toLowerCase();

  if ((forwardedHost && originHost === forwardedHost) || (reqHost && originHost === reqHost)) {
    return origin;
  }

  const configuredAppUrl = process.env.APP_URL;
  if (configuredAppUrl && configuredAppUrl !== 'MY_APP_URL') {
    try {
      const parsedApp = new URL(configuredAppUrl);
      if (parsedApp.origin.toLowerCase() === origin.toLowerCase()) {
        return origin;
      }
    } catch {
      // Ignore malformed env var
    }
  }

  if (
    !isProduction &&
    (originHost === 'localhost:3000' || originHost === '127.0.0.1:3000')
  ) {
    return origin;
  }

  return null;
}

// Sliding-window in-memory rate limiter (bounded with periodic sweep)
interface RateBucket {
  hits: number[];
}

function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  keyFn: (req: AuthenticatedRequest) => string;
}) {
  const buckets = new Map<string, RateBucket>();

  setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [k, bucket] of buckets.entries()) {
      const active = bucket.hits.filter((t) => t > cutoff);
      if (active.length === 0) buckets.delete(k);
      else bucket.hits = active;
    }
  }, Math.max(options.windowMs, 60_000)).unref();

  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const key = `${options.keyPrefix}:${options.keyFn(req)}`;
    const bucket = buckets.get(key) || { hits: [] };
    bucket.hits = bucket.hits.filter((t) => t > cutoff);

    if (bucket.hits.length >= options.maxRequests) {
      const oldest = bucket.hits[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: `Demasiadas solicitudes en poco tiempo. Espera ${retryAfterSec} segundos antes de volver a intentarlo.`,
      });
    }

    bucket.hits.push(now);
    buckets.set(key, bucket);
    next();
  };
}

// Strict Firebase ID Token (JWT) verification middleware
async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Se requiere iniciar sesión para acceder a este servicio.',
    });
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) {
    return res.status(401).json({
      error: 'Token de sesión inválido. Vuelve a iniciar sesión.',
    });
  }

  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!decoded.email_verified) {
      return res.status(403).json({
        error: 'Tu correo electrónico debe estar verificado para usar este servicio.',
      });
    }
    req.authUser = {
      uid: decoded.uid,
      email: (decoded.email || '').toLowerCase(),
    };
    next();
  } catch {
    return res.status(401).json({
      error: 'Tu sesión expiró o no es válida. Vuelve a iniciar sesión.',
    });
  }
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function isPdfBuffer(base64: string): boolean {
  try {
    const header = Buffer.from(base64.slice(0, 16), 'base64').toString('ascii');
    return header.startsWith('%PDF-');
  } catch {
    return false;
  }
}

function sanitizeRowsMatrix(raw: unknown, maxCols: number): string[][] {
  if (!Array.isArray(raw)) return [];
  const limit = Math.min(raw.length, MAX_ROWS_PER_SHEET);
  const out: string[][] = [];
  for (let i = 0; i < limit; i++) {
    const row = raw[i];
    if (!Array.isArray(row)) continue;
    const cols: string[] = [];
    for (let c = 0; c < maxCols; c++) {
      const val = row[c];
      cols.push(val === null || val === undefined ? '' : String(val).slice(0, 500));
    }
    out.push(cols);
  }
  return out;
}

function sanitizeOptionalNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100) / 100;
  }
  return null;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers (no X-Frame-Options so embedded preview works smoothly)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.path.startsWith('/api/')) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  // Disallow search/bot crawling of API endpoints
  app.get('/robots.txt', (_req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /api/\n');
  });

  // Strict CORS check for all API routes (never wildcard "*")
  app.use('/api', (req, res, next) => {
    const originHeader = req.headers.origin;
    if (originHeader) {
      const allowed = getAllowedOrigin(req);
      if (!allowed) {
        return res.status(403).json({
          error: 'Origen no autorizado para acceder a esta API.',
        });
      }
      res.setHeader('Access-Control-Allow-Origin', allowed);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  });

  // Global per-IP rate limit on /api/*
  const globalApiLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 60,
    keyPrefix: 'api-ip',
    keyFn: (req) => getClientIp(req),
  });

  const pdfRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 8,
    keyPrefix: 'pdf',
    keyFn: (req) => req.authUser?.uid || getClientIp(req),
  });

  const reconcileRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 25,
    keyPrefix: 'reconcile',
    keyFn: (req) => req.authUser?.uid || getClientIp(req),
  });

  app.use('/api', globalApiLimiter);

  // Server-side reconciliation engine (authenticated + rate-limited)
  app.post(
    '/api/reconcile',
    express.json({ limit: '20mb' }),
    requireAuth,
    reconcileRateLimiter,
    (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as {
          extractoRows?: unknown;
          auxiliarRows?: unknown;
          diccionarioRows?: unknown;
          config?: unknown;
        };

        const extractoRows = sanitizeRowsMatrix(body.extractoRows, 4);
        const auxiliarRows = sanitizeRowsMatrix(body.auxiliarRows, 6);
        const diccionarioRows = sanitizeRowsMatrix(body.diccionarioRows, 1).slice(0, 200);

        const hasExtracto = extractoRows.some((r) => r.some((c) => c.trim() !== ''));
        const hasAuxiliar = auxiliarRows.some((r) => r.some((c) => c.trim() !== ''));

        if (!hasExtracto || !hasAuxiliar) {
          return res.status(400).json({
            error:
              'Debes ingresar al menos una fila de datos tanto en Extracto Bancario como en Auxiliar Contable.',
          });
        }

        const rawCfg = (body.config && typeof body.config === 'object'
          ? body.config
          : {}) as Record<string, unknown>;

        const rawMin = typeof rawCfg.minTolerance === 'number' ? rawCfg.minTolerance : 0.1;
        const rawMax = typeof rawCfg.maxTolerance === 'number' ? rawCfg.maxTolerance : 0.5;
        const minTolerance = Math.min(Math.max(0, rawMin), 0.5);
        const maxTolerance = Math.min(Math.max(minTolerance, rawMax), 0.5);
        const rawDateTol =
          typeof rawCfg.dateToleranceDays === 'number' ? rawCfg.dateToleranceDays : 0;
        const dateToleranceDays = ALLOWED_DATE_TOLERANCES.has(rawDateTol)
          ? rawDateTol
          : 0;
        const matchMode = rawCfg.matchMode === 'contable' ? 'contable' : 'directo';
        const excludeBankExpenses = Boolean(rawCfg.excludeBankExpenses);
        const enableGroupedMatching = Boolean(rawCfg.enableGroupedMatching);

        const rawBal = (rawCfg.balances && typeof rawCfg.balances === 'object'
          ? rawCfg.balances
          : {}) as Record<string, unknown>;

        const config: ReconciliationConfig = {
          minTolerance,
          maxTolerance,
          dateToleranceDays,
          matchMode,
          excludeBankExpenses,
          enableGroupedMatching,
          balances: {
            bankInitial: sanitizeOptionalNumber(rawBal.bankInitial),
            bankFinal: sanitizeOptionalNumber(rawBal.bankFinal),
            auxInitial: sanitizeOptionalNumber(rawBal.auxInitial),
            auxFinal: sanitizeOptionalNumber(rawBal.auxFinal),
          },
        };

        const result = runReconciliationOnServer(
          extractoRows,
          auxiliarRows,
          diccionarioRows,
          config
        );
        return res.json(result);
      } catch (err) {
        console.error('Unexpected /api/reconcile error:', err);
        return res.status(500).json({
          error: 'Ocurrió un error al ejecutar la conciliación en el servidor.',
        });
      }
    }
  );

  // Server-side hybrid PDF extraction (authenticated + rate-limited)
  app.post(
    '/api/extract-pdf',
    express.json({ limit: '40mb' }),
    requireAuth,
    pdfRateLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = req.body as {
          fileName?: unknown;
          fileBase64?: unknown;
          targetSheet?: unknown;
        };

        const fileName =
          typeof body.fileName === 'string'
            ? body.fileName.trim().slice(0, 160)
            : 'extracto.pdf';
        const rawBase64 =
          typeof body.fileBase64 === 'string' ? body.fileBase64.trim() : '';
        const targetSheet =
          body.targetSheet === 'auxiliar' ? 'auxiliar' : 'extracto';

        if (!rawBase64) {
          return res
            .status(400)
            .json({ error: 'No se recibió el contenido del archivo PDF.' });
        }
        if (rawBase64.length > MAX_PDF_BASE64_LENGTH) {
          return res.status(413).json({
            error:
              'El archivo PDF supera el límite permitido (máximo 25 MB). Divide el extracto o expórtalo a Excel/CSV.',
          });
        }
        if (!isPdfBuffer(rawBase64)) {
          return res.status(400).json({
            error: 'El archivo seleccionado no es un documento PDF válido.',
          });
        }

        const ai = createGeminiClient();
        if (!ai) {
          return res.status(503).json({
            error:
              'El servicio de lectura automática de PDF no tiene clave de API configurada. Verifica GEMINI_API_KEY en Settings > Secrets.',
          });
        }

        const pdfBytes = new Uint8Array(Buffer.from(rawBase64, 'base64'));

        let result;
        try {
          result = await extractBankPdfHybrid(ai, pdfBytes, fileName, targetSheet);
        } catch (apiErr: unknown) {
          const msg = apiErr instanceof Error ? apiErr.message : String(apiErr);
          console.error('Hybrid PDF extraction error:', msg);
          if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
            return res.status(429).json({
              error:
                'Se alcanzó temporalmente el límite de solicitudes del servicio de lectura de PDF. Intenta de nuevo en unos segundos.',
            });
          }
          if (
            msg.includes('API_KEY_INVALID') ||
            msg.includes('PERMISSION_DENIED') ||
            msg.includes('403')
          ) {
            return res.status(502).json({
              error:
                'No se pudo autenticar el servicio de lectura de PDF. Verifica la clave en Settings > Secrets.',
            });
          }
          if (
            msg.toLowerCase().includes('encrypted') ||
            msg.toLowerCase().includes('password')
          ) {
            return res.status(422).json({
              error:
                'El PDF está protegido con contraseña. Desbloquéalo antes de importarlo.',
            });
          }
          return res.status(502).json({
            error:
              'No se pudo analizar el PDF automáticamente. Verifica que sea un extracto bancario válido o impórtalo en Excel/CSV.',
          });
        }

        if (result.rawRows.length === 0) {
          return res.status(422).json({
            error:
              'No se encontraron movimientos bancarios en el PDF seleccionado. Verifica que no esté protegido con contraseña o vacío.',
          });
        }

        return res.json(result);
      } catch (err) {
        console.error('Unexpected /api/extract-pdf error:', err);
        return res.status(500).json({
          error: 'Ocurrió un error interno al procesar el archivo PDF.',
        });
      }
    }
  );

  // Unknown API route returns clean JSON 404
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Recurso no encontrado.' });
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.use((_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Coincillink server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
