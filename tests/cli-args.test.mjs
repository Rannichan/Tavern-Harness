import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCliArgs } from '../bin/cli-args.mjs';

test('CLI 参数默认值保持兼容', () => {
  const options = parseCliArgs([]);
  assert.equal(options.open, true);
  assert.equal(options.host, '0.0.0.0');
  assert.equal(options.port, undefined);
  assert.equal(options.workspace, undefined);
});

test('--host=value 解析为字符串而不是参数数组', () => {
  const options = parseCliArgs([
    '--no-open',
    '--host=127.0.0.1',
    '--port=5273',
    '--workspace=/tmp/tavern harness',
  ]);
  assert.equal(options.open, false);
  assert.equal(typeof options.host, 'string');
  assert.equal(options.host, '127.0.0.1');
  assert.equal(options.port, 5273);
  assert.equal(options.workspace, '/tmp/tavern harness');
});

test('空格分隔的参数形式仍然可用，--open 可以覆盖 --no-open', () => {
  const options = parseCliArgs(['--no-open', '--host', '::1', '--port', '6000', '--workspace', '/tmp/ws', '--open']);
  assert.equal(options.open, true);
  assert.equal(options.host, '::1');
  assert.equal(options.port, 6000);
  assert.equal(options.workspace, '/tmp/ws');
});

test('未知参数被忽略', () => {
  const options = parseCliArgs(['--unknown', '--host=127.0.0.1']);
  assert.equal(options.host, '127.0.0.1');
  assert.equal(options.open, true);
});
