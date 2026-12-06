import assert from 'node:assert/strict';
import test from 'node:test';
import { assignUniqueMachOUuids } from '../scripts/ensure-macos-uuid.mjs';

function machOWithUuid(uuidByte = 0) {
  const binary = Buffer.alloc(56);
  binary.writeUInt32LE(0xfeedfacf, 0);
  binary.writeUInt32LE(1, 16);
  binary.writeUInt32LE(24, 20);
  binary.writeUInt32LE(0x1b, 32);
  binary.writeUInt32LE(24, 36);
  binary.fill(uuidByte, 40, 56);
  return binary;
}

test('assignUniqueMachOUuids replaces the Electron launcher LC_UUID', () => {
  const first = machOWithUuid(7);
  const second = machOWithUuid(7);

  assignUniqueMachOUuids(first);
  assignUniqueMachOUuids(second);

  assert.notDeepEqual(first.subarray(40, 56), Buffer.alloc(16, 7));
  assert.notDeepEqual(first.subarray(40, 56), second.subarray(40, 56));
  assert.equal(first[46] & 0xf0, 0x40);
  assert.equal(first[48] & 0xc0, 0x80);
});

test('assignUniqueMachOUuids rejects malformed executables', () => {
  assert.throws(() => assignUniqueMachOUuids(Buffer.alloc(32)), /Unsupported Mach-O/);
});
