/** 生成 macOS 更新 helper 脚本（纯函数，便于测试引号转义）。 */

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

/**
 * helper 由当前应用以 detached 方式启动，等待主进程退出后再原子替换 .app。
 * 替换失败会恢复旧版本并重新打开它，避免更新失败后把用户留在没有应用的状态。
 */
export function buildMacInstallScript({
  pid,
  stagedApp,
  destination,
  workDir,
  dittoCommand = '/usr/bin/ditto',
  openCommand = '/usr/bin/open',
}) {
  const ditto = shellQuote(dittoCommand);
  const open = shellQuote(openCommand);
  return [
    '#!/bin/sh',
    `pid=${shellQuote(pid)}`,
    'while kill -0 "$pid" 2>/dev/null; do sleep 0.5; done',
    `staged=${shellQuote(stagedApp)}`,
    `destination=${shellQuote(destination)}`,
    `workdir=${shellQuote(workDir)}`,
    'backup="${destination}.tavern-harness-backup.$$"',
    'if [ -e "$destination" ]; then',
    '  if ! mv "$destination" "$backup"; then',
    `    ${open} "$destination" 2>/dev/null || true`,
    '    exit 1',
    '  fi',
    'fi',
    `if ${ditto} "$staged" "$destination"; then`,
    '  rm -rf "$backup" "$workdir"',
    `  ${open} "$destination"`,
    'else',
    '  rm -rf "$destination"',
    '  if [ -e "$backup" ]; then mv "$backup" "$destination"; fi',
    `  ${open} "$destination" 2>/dev/null || true`,
    '  rm -rf "$workdir"',
    'fi',
    '',
  ].join('\n');
}
