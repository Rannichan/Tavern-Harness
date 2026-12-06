import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const LC_UUID = 0x1b;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;

function uuidBytes() {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes;
}

function patchThinUuid(binary, offset, size) {
  if (size < 32 || binary.readUInt32LE(offset) !== MH_MAGIC_64) {
    throw new Error('Unsupported Mach-O executable');
  }
  const commandCount = binary.readUInt32LE(offset + 16);
  let commandOffset = offset + 32;
  const end = offset + size;
  for (let index = 0; index < commandCount; index++) {
    if (commandOffset + 8 > end) throw new Error('Invalid Mach-O load commands');
    const command = binary.readUInt32LE(commandOffset);
    const commandSize = binary.readUInt32LE(commandOffset + 4);
    if (commandSize < 8 || commandOffset + commandSize > end) throw new Error('Invalid Mach-O load command');
    if (command === LC_UUID) {
      if (commandSize < 24) throw new Error('Invalid LC_UUID command');
      uuidBytes().copy(binary, commandOffset + 8);
      return;
    }
    commandOffset += commandSize;
  }
  throw new Error('Mach-O executable has no LC_UUID command');
}

export function assignUniqueMachOUuids(binary) {
  const magic = binary.readUInt32BE(0);
  if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) {
    patchThinUuid(binary, 0, binary.length);
    return binary;
  }

  const is64Bit = magic === FAT_MAGIC_64;
  const architectureCount = binary.readUInt32BE(4);
  const entrySize = is64Bit ? 32 : 20;
  for (let index = 0; index < architectureCount; index++) {
    const entry = 8 + index * entrySize;
    const offset = Number(is64Bit ? binary.readBigUInt64BE(entry + 8) : binary.readUInt32BE(entry + 8));
    const size = Number(is64Bit ? binary.readBigUInt64BE(entry + 16) : binary.readUInt32BE(entry + 12));
    patchThinUuid(binary, offset, size);
  }
  return binary;
}

export default async function ensureMacosUuid(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const executable = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'MacOS', context.packager.appInfo.productFilename);
  const binary = await readFile(executable);
  assignUniqueMachOUuids(binary);
  await writeFile(executable, binary);
}
