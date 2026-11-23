/**
 * Minimal, correct IPv4/IPv6 CIDR utilities.
 *
 * Phase 2B needs two operations that the previous network helpers did not
 * perform correctly: matching a client IP against a CIDR, and proving that an
 * administrator-supplied CIDR is contained inside the environment boundary.
 *
 * Addresses are compared as BigInts so both families share one implementation.
 */

export type IpVersion = 4 | 6;

export interface ParsedCidr {
  version: IpVersion;
  /** Network address as an unsigned integer. */
  network: bigint;
  /** Prefix length in bits. */
  prefix: number;
  /** Address width: 32 for IPv4, 128 for IPv6. */
  bits: 32 | 128;
}

/** Strip ports, brackets, IPv6 zone ids and IPv4-mapped IPv6 prefixes. */
export function normalizeIp(input: string): string {
  let value = String(input ?? '').trim();
  if (!value) return '';

  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);

  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);

  // Node reports IPv4 clients as ::ffff:127.0.0.1 when the socket is IPv6.
  const lower = value.toLowerCase();
  if (lower.startsWith('::ffff:') && lower.includes('.')) {
    return value.slice(7);
  }

  return value;
}

function parseIpv4(input: string): bigint | null {
  const parts = input.split('.');
  if (parts.length !== 4) return null;

  let result = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = (result << 8n) + BigInt(octet);
  }
  return result;
}

function parseIpv6(input: string): bigint | null {
  let value = input.toLowerCase();

  // Convert an embedded IPv4 tail (e.g. 2001:db8::192.168.1.1) to two hex groups.
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    if (lastColon === -1) return null;
    const embedded = parseIpv4(value.slice(lastColon + 1));
    if (embedded === null) return null;
    const high = ((embedded >> 16n) & 0xffffn).toString(16);
    const low = (embedded & 0xffffn).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;

  let groups: string[];
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  } else {
    groups = value.split(':');
    if (groups.length !== 8) return null;
  }

  let result = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    result = (result << 16n) + BigInt(parseInt(group, 16));
  }
  return result;
}

/** Parse a bare address. Returns null for malformed input. */
export function parseIp(input: string): { version: IpVersion; value: bigint } | null {
  const value = normalizeIp(input);
  if (!value) return null;

  if (value.includes('.')) {
    const parsed = parseIpv4(value);
    return parsed === null ? null : { version: 4, value: parsed };
  }

  if (value.includes(':')) {
    const parsed = parseIpv6(value);
    return parsed === null ? null : { version: 6, value: parsed };
  }

  return null;
}

/** Parse `a.b.c.d/n` or `x:x:x:x::/n`. */
export function parseCidr(input: string): ParsedCidr | null {
  const parts = String(input ?? '').trim().split('/');
  if (parts.length !== 2) return null;

  const address = parseIp(parts[0]);
  if (!address) return null;

  if (!/^\d{1,3}$/.test(parts[1].trim())) return null;
  const prefix = Number(parts[1].trim());
  const bits = address.version === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return null;

  const hostBits = BigInt(bits - prefix);
  const network = (address.value >> hostBits) << hostBits;

  return { version: address.version, network, prefix, bits };
}

/** True when the address belongs to the CIDR. Cross-family comparisons are false. */
export function ipMatchesCidr(ip: string, cidr: string): boolean {
  const address = parseIp(ip);
  const range = parseCidr(cidr);
  if (!address || !range || address.version !== range.version) return false;

  const shift = BigInt(range.bits - range.prefix);
  return (address.value >> shift) === (range.network >> shift);
}

/** True when `inner` is fully contained inside `outer`. */
export function cidrContainsCidr(outer: string, inner: string): boolean {
  const a = parseCidr(outer);
  const b = parseCidr(inner);
  if (!a || !b || a.version !== b.version) return false;
  if (b.prefix < a.prefix) return false;

  const shift = BigInt(a.bits - a.prefix);
  return (b.network >> shift) === (a.network >> shift);
}

/** Stable identity for de-duplicating equivalent CIDRs. */
export function cidrKey(cidr: string): string | null {
  const parsed = parseCidr(cidr);
  return parsed ? `${parsed.version}:${parsed.network}:${parsed.prefix}` : null;
}
