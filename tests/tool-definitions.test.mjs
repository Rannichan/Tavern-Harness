import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_TOOLS } from '../src/core/toolDefinitions.ts';

test('run_shell_script states the workspace-only filesystem boundary', () => {
  const tool = BUILTIN_TOOLS.find((candidate) => candidate.function.name === 'run_shell_script');
  const description = tool?.function.parameters.properties.script.description;
  assert.match(description, /All filesystem reads and writes must use paths inside the current session workspace/);
  assert.match(description, /Absolute paths, "~", parent traversal/);
  assert.match(description, /Do not search the host filesystem/);
});
