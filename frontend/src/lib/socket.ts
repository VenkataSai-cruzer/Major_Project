import { io, Socket } from 'socket.io-client';
import { refreshSession } from './api';
import { deviceHeaders, getEnrolledDevice } from './device';
import { sebSocketAuth } from './seb';

let socket: Socket | null = null;
let refreshing = false;

export function getSocket(): Socket {
  if (!socket) {
    // Cookies carry authentication; no user token is passed through
    // handshake auth. The lab-computer enrollment is passed two ways
    // because the transports differ:
    //  - polling can set real headers (extraHeaders, fixed at creation —
    //    enrollment normally happens before sign-in, i.e. before this
    //    socket exists);
    //  - websocket cannot set headers, so the device id/credential also
    //    travel in the handshake auth payload, read fresh on every
    //    (re)connect so a re-enrolled PC is picked up automatically.
    socket = io('/', {
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      // Never give up silently in a lab: keep retrying (ConnectionBanner
      // shows the state and offers a manual Reconnect meanwhile).
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000,
      extraHeaders: deviceHeaders(),
      auth: (callback) => {
        const device = getEnrolledDevice();
        callback({
          ...(device
            ? { deviceId: device.deviceId, deviceCredential: device.credential }
            : {}),
          // Phase 5: SEB proof for SEB-required exams ({} in Chrome).
          ...sebSocketAuth(),
        });
      },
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
      // Device/network refusal codes (EXAM_DEVICE_*, EXAM_UNAUTHORIZED_NETWORK,
      // EXAM_WORKSTATION_REQUIRED) are handled by the student pages, which
      // turn them into a clear full screen with a Retry button.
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
