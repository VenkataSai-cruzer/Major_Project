import express, { NextFunction, Request, Response } from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import multer from 'multer';

import { config } from './config/env';

// Initialise the database (and migrations) before routes bind to it.
import './db/database';

import authRoutes from './routes/auth';
import examRoutes from './routes/exam';
import examCandidateRoutes from './routes/examCandidates';
import examSettingsRoutes from './routes/examSettings';
import examResultsRoutes from './routes/examResults';
import questionRoutes from './routes/questions';
import studentRoutes from './routes/students';
import adminRoutes from './routes/admin';
import uploadRoutes from './routes/upload';
import certificateRoutes from './routes/certificate';
import deviceEnrollRoutes from './routes/deviceEnroll';
import lobbyRoutes from './routes/lobby';
import agentRoutes from './routes/agent';
import backupRoutes, { backupStatusRouter } from './routes/backup';
import setupRoutes from './routes/setup';
import infrastructureRoutes from './infrastructure/router';
import { authenticate, requireTeacher } from './middleware/auth';
import { setupSocketHandlers } from './socket/handlers';
import { simpleHealth, recordAnswerLatency } from './services/healthSimple';
import { registerSocketServer } from './socket/state';

/**
 * Origin guard for state-changing (non-safe) requests. In production this is a
 * defense-in-depth CSRF control layered on top of SameSite=Lax cookies: a browser
 * that does send cookies from an unexpected origin is rejected. Requests without an
 * Origin header (same-origin navigations, non-browser API clients) are permitted.
 */
export function createOriginGuard(isProduction: boolean, allowedOrigins: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isProduction) return next();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) {
      res.status(403).json({ error: 'Request origin is not allowed.', code: 'ORIGIN_NOT_ALLOWED' });
      return;
    }
    next();
  };
}

function corsOrigin(origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void): void {
  // Same-origin and non-browser requests carry no Origin header.
  if (!origin) {
    callback(null, true);
    return;
  }
  if (!config.isProduction) {
    // Development/LAN pilot: the Vite host and lab IPs are not known up front.
    callback(null, true);
    return;
  }
  callback(config.allowedOrigins.includes(origin) ? null : new Error('Origin not allowed'), config.allowedOrigins.includes(origin));
}

export function createApp(): express.Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.isProduction ? 1 : false);

  app.use(cors({ origin: corsOrigin, credentials: true, methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Production CSRF hardening: reject state-changing browser requests from unknown origins.
  app.use(createOriginGuard(config.isProduction, config.allowedOrigins));

  // Answer-save timing for the simple health view (teacher/admin).
  app.use((req, res, next) => {
    if (req.method === 'POST' && /^\/api\/exam\/session\/[^/]+\/answer$/.test(req.path)) {
      const started = Date.now();
      res.on('finish', () => { if (res.statusCode < 300) recordAnswerLatency(Date.now() - started); });
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());
  // Source PDFs are examination material: staff-only, never publicly served.
  app.use('/uploads', authenticate, requireTeacher, express.static(path.join(__dirname, '../uploads')));

  // First-run setup wizard (installer): locks forever once an admin exists.
  app.use('/api/setup', setupRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  // Examination management routes are registered before the general exam router:
  // they own candidate assignment, schedule/instructions and results paths.
  app.use('/api/exam', examCandidateRoutes);
  app.use('/api/exam', examSettingsRoutes);
  app.use('/api/exam', examResultsRoutes);
  app.use('/api/exam', examRoutes);
  app.use('/api/questions', questionRoutes);
  app.use('/api/students', studentRoutes);
  app.use('/api/upload', uploadRoutes);
  app.use('/api/certificate', certificateRoutes);
  // Phase 3 lab-PC enrollment (public one-time code) + device status.
  app.use('/api', deviceEnrollRoutes);
  app.use('/api/lobby', lobbyRoutes);
  // SecureAssess Lab Agent: enroll/heartbeat/commands/update + browser handoff.
  app.use('/api', agentRoutes);
  // Admin-only infrastructure plane. Authentication and role checks are applied
  // inside the router, so teachers and students receive 403 from the backend.
  app.use('/api/infrastructure', infrastructureRoutes);
  // Phase 4 backup/recovery: teacher-visible status + admin console actions.
  app.use('/api/backup', backupStatusRouter);
  app.use('/api/admin/backup', backupRoutes);

  // Health + version: admin opens /api/health after an update to confirm the
  // new build is live on the lab server (all 70 PCs then get it on refresh).
  app.get('/api/health', (_req, res) => {
    let dbOk = false;
    try {
      const database = require('./db/database').default;
      dbOk = !!database.prepare('SELECT 1 AS ok').get();
    } catch { dbOk = false; }
    res.json({
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk ? 'sqlite-ok' : 'sqlite-error',
      version: process.env.APP_VERSION || '0.1.0-beta',
      commit: process.env.GIT_COMMIT || null,
      nodeEnv: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.round(process.uptime()),
      backup: (() => { try { const b = require('./services/backup').getBackupStatus();
        return { healthy: b.healthy, lastBackupAt: b.lastBackupAt, lastBackupAgeSeconds: b.lastBackupAgeSeconds };
      } catch { return null; } })(),
      timestamp: new Date().toISOString(),
    });
  });

  // Simple health in plain words for teacher/admin home screens.
  app.get('/api/health/simple', authenticate, requireTeacher, (_req, res) => {
    res.json(simpleHealth());
  });

  // Update manifest: what version this lab server runs. Installers and the
  // release pipeline use the same shape (installer/update-manifest.schema.json).
  // Student agents already auto-update from this server; a server update is
  // applied by running the newer Server installer (data is preserved) and is
  // never applied during a live exam.
  app.get('/api/version', (_req, res) => {
    let agentVersion: string | null = null;
    try {
      agentVersion = require('./services/agent').readAgentPackage()?.version ?? null;
    } catch { agentVersion = null; }
    res.json({
      product: 'SecureAssess',
      version: process.env.APP_VERSION || '0.1.0-beta',
      agentVersion,
      commit: process.env.GIT_COMMIT || null,
    });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.', code: 'NOT_FOUND' });
  });

  // Single-machine laboratory hosting: when the frontend has been built, this
  // process serves it from the same origin as the API. One laboratory computer
  // then runs the whole examination with no separate web server and no internet
  // access. When the build is absent (development uses the Vite server) nothing
  // is mounted here and behaviour is unchanged.
  const clientDist = path.join(__dirname, '../../frontend/dist');

  // Three application shells are built from one codebase and share this server
  // and its database: the administrator app, the teacher app and the candidate
  // app. The URL prefix decides which shell is delivered.
  const shellFor = (routePath: string): string => {
    if (/^\/admin(\/|$)/.test(routePath)) return 'admin.html';
    if (/^\/(teacher|staff|projector)(\/|$)/.test(routePath)) return 'teacher.html';
    return 'index.html';
  };

  if (fs.existsSync(path.join(clientDist, 'index.html'))) {
    // Auto-update for 70 lab PCs: HTML shells are never cached (refresh =
    // new version from the lab server); hashed asset files may cache forever
    // because their filename changes with every build.
    app.use(
      express.static(clientDist, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
          else if (/\.[a-f0-9]{8,}\./.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          else res.setHeader('Cache-Control', 'no-cache');
        },
      })
    );
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      // API, uploads and socket traffic are never answered with the SPA shell.
      if (
        req.path.startsWith('/api') ||
        req.path.startsWith('/uploads') ||
        req.path.startsWith('/socket.io')
      ) {
        next();
        return;
      }
      const shell = path.join(clientDist, shellFor(req.path));
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(fs.existsSync(shell) ? shell : path.join(clientDist, 'index.html'));
    });
  }

  // Never leak stack traces or internal details to clients.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof multer.MulterError) {
      res.status(400).json({ error: 'File upload rejected.', code: 'UPLOAD_ERROR' });
      return;
    }
    const message = error instanceof Error ? error.message : '';
    if (message.includes('Origin not allowed')) {
      res.status(403).json({ error: 'Request origin is not allowed.', code: 'ORIGIN_NOT_ALLOWED' });
      return;
    }
    if (message.includes('entity too large') || message.includes('request entity too large')) {
      res.status(413).json({ error: 'Request body is too large.', code: 'PAYLOAD_TOO_LARGE' });
      return;
    }
    console.error('Unhandled request error:', message || 'unknown error');
    if (!res.headersSent) res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
  });

  return app;
}

export function createServer(): { app: express.Express; server: http.Server; io: SocketIOServer } {
  const app = createApp();
  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
    cors: { origin: corsOrigin, methods: ['GET', 'POST'], credentials: true },
    maxHttpBufferSize: 1e6,
  });

  setupSocketHandlers(io);
  registerSocketServer(io);

  return { app, server, io };
}