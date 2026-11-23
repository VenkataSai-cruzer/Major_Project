import os from 'os';
import { config } from '../../config/env';
import { resolveEffectiveNetworkPolicy } from '../../services/networkPolicy';

export interface ObservedInterface {
  name: string;
  family: string;
  address: string;
  netmask: string;
  cidr: string | null;
  mac: string;
  internal: boolean;
}

export interface NetworkDiagnostics {
  configured: {
    environmentBoundary: string[];
    trustedProxies: string[];
    effectiveCIDRs: string[];
    policySource: 'profile' | 'environment';
    profileId: string | null;
    profileName: string | null;
    profileInvalid: boolean;
  };
  observed: ObservedInterface[];
  note: string;
}

/**
 * Read-only diagnostics. Observed values come from the operating system and are
 * deliberately reported separately from PROCTIFY's configured policy.
 */
export function getNetworkDiagnostics(): NetworkDiagnostics {
  const policy = resolveEffectiveNetworkPolicy();
  const interfaces = os.networkInterfaces();

  const observed: ObservedInterface[] = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      observed.push({
        name,
        family: String(address.family),
        address: address.address,
        netmask: address.netmask,
        cidr: address.cidr ?? null,
        mac: address.mac,
        internal: address.internal,
      });
    }
  }

  return {
    configured: {
      environmentBoundary: config.labSubnetCIDRs,
      trustedProxies: config.trustedProxies,
      effectiveCIDRs: policy.cidrs,
      policySource: policy.source,
      profileId: policy.profileId,
      profileName: policy.profileName,
      profileInvalid: policy.profileInvalid,
    },
    observed,
    note: 'Configured values define PROCTIFY application policy only. They do not change the operating-system network adapter, router, switch, DHCP, VLAN or firewall.',
  };
}
