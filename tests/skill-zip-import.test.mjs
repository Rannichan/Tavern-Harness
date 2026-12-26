import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { strToU8, zipSync } from 'fflate';

const vite = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true },
});
after(() => vite.close());

const {
  SkillZipError,
  extractSkillZipBytes,
  folderSkillPackageInputs,
  packageSourceFiles,
  skillZipFromSelection,
  zipSkillPackageInputs,
} = await vite.ssrLoadModule('/src/core/skills/skillPackageImport.ts');
const { inspectSkillPackage } = await vite.ssrLoadModule('/src/core/skills/index.ts');

const markdown = `---
name: zip-demo
version: 1.0.0
description: ZIP import demo
---

# ZIP import demo
`;

function decodeSources(sources) {
  return sources.map(({ path, contentBase64 }) => {
    const content = Buffer.from(contentBase64, 'base64');
    return { path, size: content.byteLength, content };
  });
}

test('extracts a Skill ZIP and reuses the packageSourceFiles flow', async () => {
  const archive = zipSync({
    'zip-demo/SKILL.md': strToU8(markdown),
    'zip-demo/scripts/hello.js': strToU8('console.log("hello");'),
    'zip-demo/assets/blob.bin': Uint8Array.from([0, 255, 1, 2]),
    'outside.txt': strToU8('not part of the Skill'),
  });

  const sources = await packageSourceFiles(await zipSkillPackageInputs(new Blob([archive])));
  assert.deepEqual(sources.map(({ path }) => path).sort(), [
    'SKILL.md',
    'assets/blob.bin',
    'scripts/hello.js',
  ]);
  const byPath = new Map(sources.map((source) => [source.path, Buffer.from(source.contentBase64, 'base64')]));
  assert.equal(byPath.get('SKILL.md').toString('utf8'), markdown);
  assert.equal(byPath.get('scripts/hello.js').toString('utf8'), 'console.log("hello");');
  assert.deepEqual([...byPath.get('assets/blob.bin')], [0, 255, 1, 2]);

  const inspection = inspectSkillPackage(decodeSources(sources));
  assert.equal(inspection.metadata.name, 'zip-demo');
  assert.equal(inspection.files.length, 3);
});

test('accepts a ZIP whose SKILL.md is at the archive root', async () => {
  const archive = zipSync({
    'SKILL.md': strToU8(markdown),
    'references/guide.md': strToU8('guide'),
  });

  const sources = await packageSourceFiles(await zipSkillPackageInputs(new Blob([archive])));
  assert.deepEqual(sources.map(({ path }) => path).sort(), ['SKILL.md', 'references/guide.md']);
});

test('rejects a ZIP without SKILL.md after extraction', async () => {
  const archive = zipSync({ 'zip-demo/readme.md': strToU8('no entry') });
  await assert.rejects(
    packageSourceFiles(await zipSkillPackageInputs(new Blob([archive]))),
    /Skill package must contain SKILL\.md/,
  );
});

test('reports malformed, empty, oversized and unsafe ZIPs with stable error codes', async () => {
  const stillZip = (error, code) => error instanceof SkillZipError && error.code === code;

  assert.throws(() => extractSkillZipBytes(strToU8('not a zip')), (error) => stillZip(error, 'INVALID_ARCHIVE'));
  assert.throws(() => extractSkillZipBytes(zipSync({})), (error) => stillZip(error, 'EMPTY_ARCHIVE'));
  assert.throws(
    () => extractSkillZipBytes(zipSync({
      '../escape.txt': strToU8('escape'),
      'SKILL.md': strToU8(markdown),
    })),
    (error) => stillZip(error, 'UNSAFE_PATH'),
  );
  await assert.rejects(
    zipSkillPackageInputs({ size: 20 * 1024 * 1024 + 1, arrayBuffer: async () => new ArrayBuffer(0) }),
    (error) => stillZip(error, 'ARCHIVE_TOO_LARGE'),
  );
});

test('folder selection inputs still map webkitRelativePath without the zip path', async () => {
  const folder = 'folder-skill';
  const files = [
    Object.defineProperty(new File([markdown], 'SKILL.md'), 'webkitRelativePath', { value: `${folder}/SKILL.md` }),
    Object.defineProperty(new File(['guide'], 'guide.md'), 'webkitRelativePath', { value: `${folder}/references/guide.md` }),
  ];
  const sources = await packageSourceFiles(folderSkillPackageInputs(files));
  assert.deepEqual(sources.map(({ path }) => path).sort(), ['SKILL.md', 'references/guide.md']);
});

test('routes a selection to ZIP import only when it is one standalone .zip file', () => {
  const zip = new File(['zip bytes'], 'demo-skill.zip');
  assert.equal(skillZipFromSelection([zip]), zip);
  assert.equal(skillZipFromSelection([new File(['x'], 'SKILL.md')]), null);
  assert.equal(skillZipFromSelection([zip, new File(['x'], 'SKILL.md')]), null);
  const zipInsideFolder = Object.defineProperty(new File(['zip bytes'], 'demo-skill.zip'), 'webkitRelativePath', {
    value: 'demo-skill/demo-skill.zip',
  });
  assert.equal(skillZipFromSelection([zipInsideFolder]), null);
});
