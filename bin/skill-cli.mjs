import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import {
  consumeInspection,
  inspectSkillSource,
  prepareSkillInstall,
  removeInstalledSkill,
  rollbackPreparedInstall,
} from '../server/skills/installer.mjs';

const HIGH_RISK_CAPABILITIES = new Set([
  'workspace.write', 'shell.execute', 'network.public', 'tavern.character.write',
  'tavern.lorebook.write', 'tavern.session.create', 'image.generate',
]);

export function parseSkillCliArgs(args) {
  if (args[0] !== 'skill') return null;
  const command = args[1];
  if (!['inspect', 'add', 'list', 'remove'].includes(command)) throw new Error('Usage: tavern-harness skill <inspect|add|list|remove> [source|qualifiedName]');
  const operands = args.slice(2).filter((arg) => !arg.startsWith('--'));
  const flags = new Set(args.slice(2).filter((arg) => arg.startsWith('--')));
  if ([...flags].some((flag) => !['--yes', '--json'].includes(flag))) throw new Error('Unknown Skill CLI option');
  if ((command === 'inspect' || command === 'add' || command === 'remove') && operands.length !== 1) {
    throw new Error(`skill ${command} requires exactly one argument`);
  }
  if (command === 'list' && operands.length !== 0) throw new Error('skill list does not accept arguments');
  if (command !== 'add' && flags.has('--yes')) throw new Error('--yes is valid only for skill add');
  return { command, value: operands[0] ?? null, yes: flags.has('--yes'), json: flags.has('--json') };
}

export function highRiskCapabilities(permissions) {
  return permissions.filter((permission) => HIGH_RISK_CAPABILITIES.has(permission));
}

export function canApproveNonInteractive(inspection) {
  return highRiskCapabilities(inspection.permissions).length === 0;
}

function dataDirectory() {
  return resolve(process.env.TAVERN_HARNESS_DATA_DIR || join(homedir(), '.tavern-harness'));
}

function openRegistry(dataDir) {
  const database = new DatabaseSync(join(dataDir, 'tavern-harness.sqlite'));
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS app_records (
      collection TEXT NOT NULL,
      record_key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (collection, record_key)
    );
    CREATE TABLE IF NOT EXISTS record_sequences (
      collection TEXT PRIMARY KEY,
      next_id INTEGER NOT NULL
    );
  `);
  return database;
}

function listSkills(database) {
  return database.prepare("SELECT record_key, value_json FROM app_records WHERE collection = 'skills' ORDER BY record_key")
    .all().map((row) => ({ key: row.record_key, value: JSON.parse(row.value_json) }));
}

function allocateId(database, collection) {
  const row = database.prepare('SELECT next_id FROM record_sequences WHERE collection = ?').get(collection);
  const fallback = Number(database.prepare('SELECT MAX(CAST(record_key AS INTEGER)) AS max_id FROM app_records WHERE collection = ?').get(collection)?.max_id ?? 0) + 1;
  const id = Math.max(Number(row?.next_id ?? 1), fallback);
  database.prepare(`INSERT INTO record_sequences(collection, next_id) VALUES (?, ?)
    ON CONFLICT(collection) DO UPDATE SET next_id = excluded.next_id`).run(collection, id + 1);
  return id;
}

function saveRecord(database, collection, key, value) {
  database.prepare(`INSERT INTO app_records(collection, record_key, value_json, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(collection, record_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(collection, String(key), JSON.stringify(value), Date.now());
}

export function formatInspection(inspection) {
  return [
    `Skill: ${inspection.qualifiedName}`,
    `Version: ${inspection.metadata.version}`,
    `Source: ${inspection.sourceUri ?? 'local'}`,
    `Revision: ${inspection.sourceRevision ?? '-'}`,
    `Hash: ${inspection.integrityHash}`,
    `Permissions: ${inspection.permissions.join(', ') || 'none'}`,
    `Files: ${inspection.files.length} (${inspection.totalSize} bytes)`,
    ...(inspection.warnings.length ? [`Warnings: ${inspection.warnings.join(' ')}`] : []),
  ].join('\n');
}

async function inspectSource(source) {
  return inspectSkillSource({ type: 'github', source });
}

async function install(database, dataDir, inspection) {
  if (listSkills(database).some(({ value }) => value.qualifiedName === inspection.qualifiedName)) throw new Error('A Skill with this qualifiedName is already installed');
  const consumed = consumeInspection(inspection.inspectionId, inspection.integrityHash);
  const prepared = await prepareSkillInstall(dataDir, consumed);
  try {
    database.exec('BEGIN IMMEDIATE');
    const id = allocateId(database, 'skills');
    const record = { ...prepared.record, id };
    saveRecord(database, 'skills', id, record);
    for (const binding of prepared.toolBindings) {
      const bindingId = allocateId(database, 'skillTools');
      saveRecord(database, 'skillTools', bindingId, { id: bindingId, skillId: id, ...binding });
    }
    database.exec('COMMIT');
    return record;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* transaction may not have started */ }
    await rollbackPreparedInstall(prepared.finalPath);
    throw error;
  }
}

async function promptApproval(input, output) {
  const readline = createInterface({ input, output });
  try {
    const answer = await readline.question('Install this Skill? [y/N] ');
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    readline.close();
  }
}

export async function runSkillCli(options, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const input = io.stdin ?? process.stdin;
  const dataDir = dataDirectory();
  await mkdir(dataDir, { recursive: true });
  const database = openRegistry(dataDir);
  try {
    if (options.command === 'inspect') {
      const inspection = await inspectSource(options.value);
      stdout.write(`${options.json ? JSON.stringify(inspection, null, 2) : formatInspection(inspection)}\n`);
      return 0;
    }
    if (options.command === 'list') {
      const skills = listSkills(database).map(({ value }) => value);
      stdout.write(`${options.json ? JSON.stringify(skills, null, 2) : skills.map((skill) => `${skill.qualifiedName}\t${skill.version}\t${skill.enabled ? skill.activationMode : 'disabled'}`).join('\n')}\n`);
      return 0;
    }
    if (options.command === 'remove') {
      const found = listSkills(database).find(({ value }) => value.qualifiedName === options.value);
      if (!found) throw new Error('Skill not found');
      await removeInstalledSkill(dataDir, found.value);
      database.exec('BEGIN IMMEDIATE');
      try {
        database.prepare("DELETE FROM app_records WHERE collection = 'skillTools' AND json_extract(value_json, '$.skillId') = ?").run(found.value.id);
        database.prepare("DELETE FROM app_records WHERE collection = 'skills' AND record_key = ?").run(found.key);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
      stdout.write(`Removed ${found.value.qualifiedName}\n`);
      return 0;
    }

    const inspection = await inspectSource(options.value);
    stdout.write(`${formatInspection(inspection)}\n`);
    let approved = false;
    if (options.yes) {
      const highRisk = highRiskCapabilities(inspection.permissions);
      if (highRisk.length > 0) throw new Error(`--yes cannot approve high-risk capabilities: ${highRisk.join(', ')}`);
      approved = true;
    } else if (input.isTTY && stdout.isTTY) {
      approved = await promptApproval(input, stdout);
    }
    if (!approved) {
      stderr.write('Installation cancelled; no changes were made.\n');
      return 2;
    }
    const record = await install(database, dataDir, inspection);
    stdout.write(`Installed ${record.qualifiedName}; it remains disabled.\n`);
    return 0;
  } finally {
    database.close();
  }
}
