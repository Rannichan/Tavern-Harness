import assert from 'node:assert/strict';
import test from 'node:test';
import { localNetworkPermissionProbe } from '../electron/local-network-permission.mjs';

test('local network permission probe is an mDNS service discovery query', () => {
  const probe = localNetworkPermissionProbe();

  assert.equal(probe.readUInt16BE(4), 1);
  assert.ok(probe.includes(Buffer.from('_services')));
  assert.ok(probe.includes(Buffer.from('_dns-sd')));
  assert.ok(probe.includes(Buffer.from('_udp')));
  assert.ok(probe.includes(Buffer.from('local')));
  assert.deepEqual(probe.subarray(-4), Buffer.from([0, 12, 0, 1]));
});
