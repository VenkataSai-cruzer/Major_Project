import type { Server } from 'socket.io';

let ioInstance: Server | null = null;

export function registerSocketServer(io: Server): void {
  ioInstance = io;
}

/** Force-disconnect every live socket belonging to a user (used on suspend/reject). */
export function disconnectUserSockets(userId: string): void {
  if (!ioInstance) return;
  for (const socket of ioInstance.sockets.sockets.values()) {
    const user = (socket.data as { user?: { id?: string } } | undefined)?.user;
    if (user?.id === userId) {
      socket.disconnect(true);
    }
  }
}

export function getSocketServer(): Server | null {
  return ioInstance;
}
