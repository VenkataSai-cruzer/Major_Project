/**
 * Read-only monitoring adapters for laboratory network equipment.
 *
 * Only unauthenticated TCP management-port reachability is implemented. It makes
 * no configuration changes and collects no SNMP health data: SNMP support would
 * require verified vendor behaviour and credentials, so it is deliberately not
 * claimed here. A future verified adapter (SNMP per vendor) can be added behind
 * this interface without changing storage, routes or the UI contract.
 *
 * The mock adapter exists for tests and is refused in production by loadConfig.
 */
import net from 'net';
import { config } from '../../config/env';

export interface EquipmentProbeTarget {
  host: string;
  port: number;
  timeoutMs: number;
}

export interface EquipmentProbeResult {
  reachable: boolean;
  latencyMs: number | null;
  errorCode: string | null;
  source: 'tcp' | 'mock';
}

export interface EquipmentMonitorAdapter {
  readonly source: 'tcp' | 'mock';
  probe(target: EquipmentProbeTarget): Promise<EquipmentProbeResult>;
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

/** Unauthenticated TCP connect to the configured management port. */
export const tcpReachabilityAdapter: EquipmentMonitorAdapter = {
  source: 'tcp',
  probe(target) {
    return new Promise<EquipmentProbeResult>((resolve) => {
      const startedAt = Date.now();
      const socket = new net.Socket();
      let settled = false;

      const finish = (result: EquipmentProbeResult): void => {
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
export const mockReachabilityAdapter: EquipmentMonitorAdapter = {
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

export function resolveEquipmentAdapter(): EquipmentMonitorAdapter {
  return config.equipmentMonitorAdapter === 'mock' ? mockReachabilityAdapter : tcpReachabilityAdapter;
}
