import { io, Socket } from 'socket.io-client';
import { refreshSession } from './api';

let socket: Socket | null = null;
let refreshing = false;

export function getSocket(): Socket {
  if (!socket) {
    // Cookies carry authentication; no token is passed through handshake auth.
    socket = io('/', {
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      // Never give up silently in a lab: keep retrying (ConnectionBanner
      // shows the state and offers a manual Reconnect meanwhile).
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000,
    });

    socket.on('connect_error', async (error: Error) => {
      const code = error?.message || '';
      if (refreshing) return;
      if (code === 'UNAUTHENTICATED' || code === 'SESSION_INVALIDATED') {
        refreshing = true;
        try {
          const refreshed = await refreshSession();
          if (refreshed) socket?.connect();
        } finally {
          refreshing = false;
        }
      }
    });
  }
  return socket;
}

export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}
