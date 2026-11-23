/**
 * Read-only connectivity adapters for CCTV cameras and NVR/DVR devices.
 *
 * Only unauthenticated TCP management/connectivity probing is implemented. It
 * makes no configuration changes and performs no video streaming, snapshot,
 * recording or ONVIF/RTSP session: those would require verified vendor support
 * and careful secret handling, so they are deliberately not claimed here.
 *
 * The interface is the clean seam for a future verified ONVIF/RTSP connectivity
 * adapter. The mock adapter exists for tests and is refused in production.
 */
import net from 'net';
import { config } from '../../config/env';

export interface CctvProbeTarget {
  host: string;
  port: number;
  timeoutMs: number;
  protocol?: string;
  capabilities?: string;
}

export interface CctvProbeResult {
  reachable: boolean;
  latencyMs: number | null;
  errorCode: string | null;
  source: 'tcp' | 'mock';
}

export interface CctvMonitorAdapter {
  readonly source: 'tcp' | 'mock';
  probe(target: CctvProbeTarget): Promise<CctvProbeResult>;
}

function mapSocketError(code: string | undefined): string {
  switch (code) {
    case 'ECONNREFUSED':
      return 'CONNECTION_REFUSED';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'DNS_ERROR';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'UNREACHABLE';
    case 'ETIMEDOUT':
      return 'TIMEOUT';
    default:
      return 'PROBE_FAILED';
  }
}

/** Unauthenticated TCP connect to the configured management/connectivity port. */
export const tcpCctvAdapter: CctvMonitorAdapter = {
  source: 'tcp',
  probe(target) {
    return new Promise<CctvProbeResult>((resolve) => {
      const startedAt = Date.now();
      const socket = new net.Socket();
      let settled = false;

      const finish = (result: CctvProbeResult): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(result);
      };

      socket.setTimeout(target.timeoutMs);
      socket.once('connect', () =>
        finish({
          reachable: true,
          latencyMs: Date.now() - startedAt,
          errorCode: null,
          source: 'tcp',
        })
      );
      socket.once('timeout', () =>
        finish({ reachable: false, latencyMs: null, errorCode: 'TIMEOUT', source: 'tcp' })
      );
      socket.once('error', (error: NodeJS.ErrnoException) =>
        finish({
          reachable: false,
          latencyMs: null,
          errorCode: mapSocketError(error.code),
          source: 'tcp',
        })
      );

      socket.connect(target.port, target.host);
    });
  },
};

/** Deterministic simulated results for tests. Never used in production. */
export const mockCctvAdapter: CctvMonitorAdapter = {
  source: 'mock',
  async probe(target) {
    const host = target.host.toLowerCase();

    if (host.includes('timeout')) {
      await new Promise((resolve) => setTimeout(resolve, target.timeoutMs));
      return { reachable: false, latencyMs: null, errorCode: 'TIMEOUT', source: 'mock' };
    }

    if (host.includes('offline') || host.includes('unreachable')) {
      return { reachable: false, latencyMs: null, errorCode: 'CONNECTION_REFUSED', source: 'mock' };
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
    return { reachable: true, latencyMs: 5, errorCode: null, source: 'mock' };
  },
};

export function resolveCctvAdapter(): CctvMonitorAdapter {
  return config.cctvMonitorAdapter === 'mock' ? mockCctvAdapter : tcpCctvAdapter;
}
