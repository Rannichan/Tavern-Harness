import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_TOOLS } from '../src/core/toolDefinitions.ts';

test('run_shell_script states the workspace-only filesystem boundary', () => {
  const tool = BUILTIN_TOOLS.find((candidate) => candidate.function.name === 'run_shell_script');
  const description = tool?.function.parameters.properties.script.description;
  assert.match(description, /\$WORKSPACE is the persistent workspace root/);
  assert.match(description, /\$TMPDIR is a writable temporary directory for this execution/);
  assert.match(description, /\$SKILLS_DIR contains mounted read-only Skills/);
  assert.match(description, /Absolute paths starting with one of these variables, or workspace-relative paths that remain within the allowed roots, are accepted/);
  assert.match(description, /Unsupported: parameter expansion other than these documented variables, variable assignments/);
});

test('create_tool shell execution states the sandbox path variables', () => {
  const tool = BUILTIN_TOOLS.find((candidate) => candidate.function.name === 'create_tool');
  const execution = tool?.function.parameters.properties.execution;
  const scriptDescription = execution?.properties.script.description;
  const executionDescription = execution?.description;

  for (const description of [scriptDescription, executionDescription]) {
    assert.match(description, /\$WORKSPACE/);
    assert.match(description, /\$TMPDIR/);
    assert.doesNotMatch(description, /\$SKILLS_DIR/);
    assert.match(description, /Absolute paths starting with one of these variables, or workspace-relative paths that remain within the allowed roots, are accepted/);
    assert.match(description, /Unsupported: parameter expansion other than these documented variables, variable assignments/);
  }
});
