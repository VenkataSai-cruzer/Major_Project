import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cidrContainsCidr,
  cidrKey,
  ipMatchesCidr,
  normalizeIp,
  parseCidr,
} from '../src/utils/cidr';

describe('CIDR utilities', () => {
  it('normalizes IPv4-mapped IPv6, brackets and zone ids', () => {
    assert.equal(normalizeIp('::ffff:127.0.0.1'), '127.0.0.1');
    assert.equal(normalizeIp('::ffff:10.20.5.7'), '10.20.5.7');
    assert.equal(normalizeIp('[::1]'), '::1');
    assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
    assert.equal(normalizeIp('  10.0.0.1 '), '10.0.0.1');
  });

  it('matches IPv4 addresses against CIDRs', () => {
    assert.equal(ipMatchesCidr('10.20.5.7', '10.20.0.0/16'), true);
    assert.equal(ipMatchesCidr('10.21.5.7', '10.20.0.0/16'), false);
    assert.equal(ipMatchesCidr('::ffff:10.20.5.7', '10.20.5.0/24'), true);
  });

  it('matches IPv6 addresses against CIDRs', () => {
    assert.equal(ipMatchesCidr('fd00::1', 'fd00::/8'), true);
    assert.equal(ipMatchesCidr('fd00::1', 'fd00::/16'), true);
    assert.equal(ipMatchesCidr('fe80::1', 'fd00::/8'), false);
    assert.equal(ipMatchesCidr('2001:db8:1::5', '2001:db8::/32'), true);
  });

  it('never matches across address families', () => {
    assert.equal(ipMatchesCidr('10.20.5.7', 'fd00::/8'), false);
    assert.equal(ipMatchesCidr('fd00::1', '10.20.0.0/16'), false);
    assert.equal(cidrContainsCidr('10.20.0.0/16', 'fd00::/8'), false);
  });

  it('rejects malformed addresses and prefixes', () => {
    assert.equal(parseCidr('10.20.0.0'), null);
    assert.equal(parseCidr('10.20.0.0/33'), null);
    assert.equal(parseCidr('10.20.0.256/24'), null);
    assert.equal(parseCidr('not-a-cidr'), null);
    assert.equal(parseCidr('fd00::/129'), null);
    assert.equal(parseCidr('fd00:::1/64'), null);
  });

  it('proves subnet containment inside a boundary', () => {
    assert.equal(cidrContainsCidr('10.20.0.0/16', '10.20.5.0/24'), true);
    assert.equal(cidrContainsCidr('10.20.0.0/16', '10.20.0.0/16'), true);
    assert.equal(cidrContainsCidr('fd00::/8', 'fd00:1::/32'), true);
  });

  it('rejects subnets that escape the boundary', () => {
    assert.equal(cidrContainsCidr('10.20.5.0/24', '10.20.0.0/16'), false);
    assert.equal(cidrContainsCidr('10.20.0.0/16', '10.21.5.0/24'), false);
    assert.equal(cidrContainsCidr('fd00::/16', 'fd00:1::/8'), false);
  });

  it('de-duplicates equivalent CIDRs by network and prefix', () => {
    assert.equal(cidrKey('10.20.5.0/24'), cidrKey('10.20.5.42/24'));
    assert.notEqual(cidrKey('10.20.5.0/24'), cidrKey('10.20.6.0/24'));
    assert.equal(cidrKey('invalid'), null);
  });
});
