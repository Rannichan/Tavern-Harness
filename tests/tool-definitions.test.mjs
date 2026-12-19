import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_TOOLS } from '../src/core/toolDefinitions.ts';

test('run_shell_script states the workspace-only filesystem boundary', () => {
  const tool = BUILTIN_TOOLS.find((candidate) => candidate.function.name === 'run_shell_script');
  const description = tool?.function.parameters.properties.script.description;
  assert.match(description, /\$WORKSPACE is the persistent workspace root/);
  assert.match(description, /\$TMPDIR is a writable temporary directory for this execution/);
  assert.match(description, /\$SKILLS_DIR contains mounted read-only Skills/);
  assert.match(description, /Every filesystem path must start with one of these variables/);
  assert.match(description, /Other variable expansion is unsupported/);
});
