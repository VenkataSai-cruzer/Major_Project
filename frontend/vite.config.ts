import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

/**
 * Three applications share one backend and one database:
 *   index.html   -> portal directory + candidate application
 *   admin.html   -> administrator application
 *   teacher.html -> teacher application (installed on the laboratory server)
 *
 * In production the Express server picks the shell by URL prefix. This plugin
 * gives the dev server the same behaviour so deep links work while developing.
 */
function portalShells(): Plugin {
  const shells: Array<[RegExp, string]> = [
    [/^\/admin(\/|\?|$)/, '/admin.html'],
    [/^\/(teacher|staff|projector)(\/|\?|$)/, '/teacher.html'],
  ];

  return {
    name: 'proctify-portal-shells',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url || '/';
        if (
          url.startsWith('/@') ||
          url.startsWith('/src') ||
          url.startsWith('/node_modules') ||
          url.startsWith('/api') ||
          url.startsWith('/socket.io') ||
          url.startsWith('/uploads')
        ) {
          next();
          return;
        }
        const match = shells.find(([pattern]) => pattern.test(url));
        if (match) req.url = match[1];
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), portalShells()],
  build: {
    rollupOptions: {
      input: {
        index: path.resolve(__dirname, 'index.html'),
        admin: path.resolve(__dirname, 'admin.html'),
        teacher: path.resolve(__dirname, 'teacher.html'),
      },
    },
  },
  server: {
    host: '0.0.0.0', // Allow LAN access
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
