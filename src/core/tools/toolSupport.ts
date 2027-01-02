import type { GeneratedToolExecution, ToolRecord } from '../../types/models';

/**
 * 工具是否需要创建系统子进程（内置 run_shell_script 或声明式 shell 工具）。
 * iOS 真机的 App 沙箱不允许创建子进程；这样的工具只能在 Android / 桌面端使用。
 */
export function isShellToolRecord(tool: Pick<ToolRecord, 'name' | 'executionJson'>): boolean {
  if (tool.name === 'run_shell_script') return true;
  if (!tool.executionJson) return false;
  try {
    return (JSON.parse(tool.executionJson) as Partial<GeneratedToolExecution>).type === 'shell';
  } catch {
    return false;
  }
}
