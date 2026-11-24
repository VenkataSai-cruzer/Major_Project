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
import infrastructureRoutes from './infrastructure/router';
import { authenticate, requireTeacher } from './middleware/auth';
import { setupSocketHandlers } from './socket/handlers';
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

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use(cookieParser());
  // Source PDFs are examination material: staff-only, never publicly served.
  app.use('/uploads', authenticate, requireTeacher, express.static(path.join(__dirname, '../uploads')));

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
  // Admin-only infrastructure plane. Authentication and role checks are applied
  // inside the router, so teachers and students receive 403 from the backend.
  app.use('/api/infrastructure', infrastructureRoutes);

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', db: 'sqlite', timestamp: new Date().toISOString() });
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
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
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