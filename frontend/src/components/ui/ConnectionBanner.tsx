import { useEffect, useRef, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { getSocket } from '../../lib/socket';

/**
 * Visible socket state for live screens (student exam, teacher dashboard,
 * waiting room). A dropped connection must never look like a frozen page:
 * show a banner, keep auto-reconnecting, and offer a manual Reconnect.
 *
 * The banner only appears after a real disconnect/error (or if the first
 * connection has not landed within a short grace period), so it does not
 * flash on every normal page load.
 */
export default function ConnectionBanner() {
  const [offline, setOffline] = useState(false);
  const everConnected = useRef(false);

  useEffect(() => {
    const socket = getSocket();
    if (socket.connected) {
      everConnected.current = true;
      setOffline(false);
    }
    const grace = setTimeout(() => {
      if (!socket.connected) setOffline(true);
    }, 3000);

    const onConnect = () => {
      everConnected.current = true;
      setOffline(false);
    };
    const onDisconnect = () => setOffline(true);
    const onConnectError = () => setOffline(true);
    const onReconnectFailed = () => setOffline(true);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.io.on('reconnect_failed', onReconnectFailed);
    return () => {
      clearTimeout(grace);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.io.off('reconnect_failed', onReconnectFailed);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="alert"
      className="fixed top-3 left-1/2 z-[60] -translate-x-1/2 pointer-events-none px-3 w-full max-w-xl"
    >
      <div className="flex items-center justify-center gap-3 rounded-xl border border-red-500/40 bg-red-950/95 px-4 py-2.5 text-sm text-red-700 shadow-lg">
        <WifiOff size={15} className="shrink-0 text-red-700" />
        <span>
          Connection lost. Trying to reconnect
          {everConnected.current ? ' — your saved answers are safe on the server.' : '…'}
        </span>
        <button
          onClick={() => getSocket().connect()}
          className="pointer-events-auto shrink-0 rounded-lg bg-red-500/25 px-3 py-1 font-semibold text-slate-900 transition-colors hover:bg-red-500/40"
        >
          Reconnect
        </button>
      </div>
    </div>
  );
}
