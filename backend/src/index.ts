import { config } from './config/env';
import { createServer } from './app';
import { DB_FILE } from './db/database';

const { server } = createServer();

server.listen(config.port, () => {
  console.log(`\n🚀 Proctify backend running on http://localhost:${config.port}`);
  console.log(`💾 Database: SQLite (${DB_FILE})`);
  console.log(`📡 WebSocket: ready`);
  if (!config.isProduction && !config.cookieSecure) {
    console.log('🔓 Development mode: auth cookies are not Secure (HTTP). Use HTTPS in the lab deployment.');
  }
});

function shutdown(signal: string): void {
  console.log(`\n${signal} received. Closing server...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
