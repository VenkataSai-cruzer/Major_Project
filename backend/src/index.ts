import { config } from './config/env';
import { createServer } from './app';
import { DB_FILE } from './db/database';
import { startEquipmentMonitor, stopEquipmentMonitor } from './infrastructure/services/equipment';
import { startCctvMonitor, stopCctvMonitor } from './infrastructure/services/cctv';
import { startExamDeadlineSweeper, stopExamDeadlineSweeper } from './services/examTiming';
import { SOCKET_EVENTS } from './lib/socketEvents';
import { startBackupScheduler, stopBackupScheduler } from './services/backup';

const { server, io } = createServer();

server.listen(config.port, () => {
  console.log(`\n🚀 Proctify backend running on http://localhost:${config.port}`);
  console.log(`💾 Database: SQLite (${DB_FILE})`);
  console.log(`📡 WebSocket: ready`);
  if (!config.isProduction && !config.cookieSecure) {
    console.log('🔓 Development mode: auth cookies are not Secure (HTTP). Use HTTPS in the lab deployment.');
  }

  // Read-only infrastructure polling. Isolated from examination handling.
  // Phase 4: auto backup during exams + recovery point on every start.
  startBackupScheduler();
  startEquipmentMonitor();
  startCctvMonitor();

  // Server-authoritative examination deadlines. Sweeps expired sessions and
  // notifies the teacher room and the student's socket when the server submits.
  startExamDeadlineSweeper((expired) => {
    for (const session of expired) {
      io.to('teachers').emit('teacher:exam_complete', {
        studentId: session.studentId,
        sessionId: session.sessionId,
        reason: 'timeout',
      });
      if (session.socketId) {
        io.to(session.socketId).emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'timeout' });
      }
    }
  });
});

function shutdown(signal: string): void {
  console.log(`\n${signal} received. Closing server...`);
  stopBackupScheduler();
  stopEquipmentMonitor();
  stopCctvMonitor();
  stopExamDeadlineSweeper();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
