import type { GeneratedToolExecution, ToolConfirmationRequest } from '../../types/models';
import { sanitizeRelativePath } from './generatedWorkspace';
import { translate } from '../i18n';
import { normalizeDisplaySubmissionOptions, type PostSubmitBehavior } from '../displaySubmission';

// ============================================================
// 生成式工具执行引擎（JavaScript 沙箱为 Web Worker + CSP）
// ============================================================

const MAX_OUTPUT_CHARS = 20_000;
const MAX_JAVASCRIPT_CODE_CHARS = 100_000;
/** 单文件读写字符上限（与沙箱服务 file_read/file_write 对齐） */
const MAX_READ_CHARS = 100_000;
/** 会话工作目录由服务端共享数据中的会话 id 确定，因此所有浏览器访问同一目录。 */
export function createSessionWorkspaceDir(sessionId: number): string {
  return `session-${sessionId}`;
}

/** 工作目录是否由 Tavern Harness 服务端会话管理。 */
export function isCurrentInstanceWorkspaceDir(dir: string | null | undefined): boolean {
  return typeof dir === 'string' && /^session-\d+$/.test(dir);
}

/** 会话工作目录名是否合规（仅允许相对目录、不允许 .. / 绝对路径 / 危险字符） */
function isValidWorkspaceDirName(dir: string): boolean {
  const s = dir.replace(/\\/g, '/').trim();
  return Boolean(s && s !== '.' && s !== '..' && /^[a-z0-9_.-]+$/i.test(s));
}

/**
 * 创建会话时预建其专属工作目录（磁盘沙箱可用时）。
 * 幂等、尽量不抛错：沙箱未启动 / 请求失败时静默跳过，目录会在首次工具调用时再建。
 */
export async function ensureSessionWorkspaceDir(dir: string | null | undefined): Promise<void> {
  if (!dir || typeof dir !== 'string' || !isValidWorkspaceDirName(dir)) return;
  try {
    await fetch('/api-v2/session_create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: dir }),
    });
  } catch {
    /* 沙箱未启动等：静默忽略 */
  }
}

/** 将已安装 Skill 包只读挂载到当前会话的 skills/ 目录。 */
export async function mountSkillWorkspace(
  dir: string | null | undefined,
  installPath: string | null | undefined,
): Promise<boolean> {
  if (!dir || typeof dir !== 'string' || !isValidWorkspaceDirName(dir)) return false;
  if (!installPath || typeof installPath !== 'string' || !/^[a-z0-9_.-]+$/i.test(installPath)) return false;
  try {
    const response = await fetch('/api-v2/skill_mount', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: dir, installPath }),
    });
    const result = (await response.json()) as { ok?: boolean };
    return response.ok && result.ok === true;
  } catch {
    return false;
  }
}

/** 从当前会话的 skills/ 目录移除已挂载的 Skill 包副本。 */
export async function unmountSkillWorkspace(
  dir: string | null | undefined,
  installPath: string | null | undefined,
): Promise<boolean> {
  if (!dir || typeof dir !== 'string' || !isValidWorkspaceDirName(dir)) return false;
  if (!installPath || typeof installPath !== 'string' || !/^[a-z0-9_.-]+$/i.test(installPath)) return false;
  try {
    const response = await fetch('/api-v2/skill_unmount', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: dir, installPath }),
    });
    const result = (await response.json()) as { ok?: boolean };
    return response.ok && result.ok === true;
  } catch {
    return false;
  }
}

/** 将已安装 Skill 包只读挂载到所有现有会话工作目录（含公共工作区）。 */
export async function mountSkillWorkspaceEverywhere(
  installPath: string | null | undefined,
): Promise<boolean> {
  if (!installPath || typeof installPath !== 'string' || !/^[a-z0-9_.-]+$/i.test(installPath)) return false;
  try {
    const response = await fetch('/api-v2/skill_mount_all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ installPath }),
    });
    const result = (await response.json()) as { ok?: boolean };
    return response.ok && result.ok === true;
  } catch {
    return false;
  }
}

/** 从所有会话工作目录移除已挂载的 Skill 包副本。 */
export async function unmountSkillWorkspaceEverywhere(
  installPath: string | null | undefined,
): Promise<boolean> {
  if (!installPath || typeof installPath !== 'string' || !/^[a-z0-9_.-]+$/i.test(installPath)) return false;
  try {
    const response = await fetch('/api-v2/skill_unmount_all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ installPath }),
    });
    const result = (await response.json()) as { ok?: boolean };
    return response.ok && result.ok === true;
  } catch {
    return false;
  }
}

/**
 * 删除会话时清理其专属磁盘工作目录。
 * 沙箱不可用时不阻塞会话删除。
 */
export async function deleteSessionWorkspace(dir: string | null | undefined): Promise<void> {
  if (dir && typeof dir === 'string' && isValidWorkspaceDirName(dir)) {
    try {
      await fetch('/api-v2/session_delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: dir }),
      });
    } catch {
      /* 沙箱不可用：磁盘目录无法删除，忽略 */
    }
  }
}

/** 在系统文件管理器中打开会话工作目录。 */
export async function openSessionWorkspace(dir: string | null | undefined): Promise<void> {
  const session = normalizeWorkspaceDir(dir);
  if (!session) throw new Error('Invalid workspace directory');
  const response = await fetch('/api-v2/workspace_open', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session }),
  });
  const result = (await response.json()) as { ok?: boolean; code?: string; message?: string };
  if (!response.ok || !result.ok) {
    if (result.code === 'workspace_open_local_only') throw new Error('WORKSPACE_OPEN_LOCAL_ONLY');
    throw new Error(result.message ?? `HTTP ${response.status}`);
  }
}

/** 规范化会话工作目录名；不合规时返回 null 并禁止访问。 */
export function normalizeWorkspaceDir(dir: string | null | undefined): string | null {
  if (!dir || typeof dir !== 'string') return null;
  const s = dir.replace(/\\/g, '/').trim();
  return isValidWorkspaceDirName(s) ? s : null;
}

/** shell 确认请求回调（由调用方注入，走统一确认弹窗链路） */
type ToolConfirmFn = (req: ToolConfirmationRequest) => Promise<boolean>;

/** 填充 {{param}} 占位符 */
function interpolate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const val = key.split('.').reduce<unknown>((acc, k) => (acc as Record<string, unknown>)?.[k], args);
    if (val == null) return '';
    return String(val);
  });
}

export async function executeGeneratedTool(
  execution: GeneratedToolExecution,
  args: Record<string, unknown>,
  confirm?: ToolConfirmFn | null,
  workspaceDir?: string | null,
  skillInstallPath?: string | null,
): Promise<string> {
  switch (execution.type) {
    case 'template':
      return truncateToolOutput(interpolate(execution.template ?? '', args));
    case 'http_get':
      return execHttpGet(execution, args);
    case 'javascript':
      return execJavaScript(execution, args, workspaceDir);
    case 'shell':
      return execShell(execution, args, confirm, workspaceDir, skillInstallPath);
    default:
      return `ERROR: Unknown execution type ${(execution as GeneratedToolExecution).type}`;
  }
}

export function truncateToolOutput(s: string): string {
  return s.length > MAX_OUTPUT_CHARS ? `${s.slice(0, MAX_OUTPUT_CHARS)}\n…(truncated)` : s;
}

function normalizePath(path: string): string {
  return sanitizeRelativePath(path);
}

// ---------- http_get ----------
async function execHttpGet(execution: GeneratedToolExecution, args: Record<string, unknown>): Promise<string> {
  const raw = interpolate(execution.url ?? '', args);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'ERROR: Invalid URL';
  }
  if (url.protocol !== 'https:') return 'ERROR: Only public HTTPS URLs are allowed';
  // 屏蔽内网地址
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === '127.0.0.1' ||
    /^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '[::1]'
  ) {
    return 'ERROR: Private network addresses are not allowed';
  }
  try {
    const resp = await fetch(url.toString(), {
      signal: AbortSignal.timeout(10_000),
      redirect: 'manual',
    });
    const text = await resp.text();
    return truncateToolOutput(text);
  } catch (e) {
    return `ERROR: Request failed: ${(e as Error).message}`;
  }
}

// ---------- javascript（Web Worker 沙箱，async/await + 受限桥接 API）----------
/**
 * Worker 内注入的受限桥接函数（$read / $write / $append / $list）。
 * 实现通过 postMessage 与主线程通信，实际能力全部复用主线程中已验证的
 * 文件读写沙箱（路径校验、大小上限、磁盘/虚拟双模式），工具代码本身
 * 拿不到任意文件系统或网络能力。
 */
const JS_INJECT_BOOT = `
self.__pending = new Map();
self.__seq = 0;
self.__bridge = (method, payload) => new Promise((resolve, reject) => {
  const id = ++self.__seq;
  self.__pending.set(id, { resolve, reject });
  self.postMessage({ __bridge__: true, id, method, payload });
});
self.__req = async (name, payload) => {
  const r = await self.__bridge(name, payload);
  if (r && r.ok === false) throw new Error(r.error || 'Operation failed');
  return r;
};
self.__run = async (ev) => {
  const input = ev.input;
  const $read = async (p) => (await self.__req('read', { path: p })).content;
  const $write = async (p, c) => (await self.__req('write', { path: p, content: c })).result;
  const $append = async (p, c) => (await self.__req('append', { path: p, content: c })).result;
  const $list = async () => (await self.__req('list', {})).files;
  const $display = async (p, options = {}) => (await self.__req('display', { path: p, options })).result;
  try {
    const fn = new Function('input', '$read', '$write', '$append', '$list', '$display', CODE_FN);
    const result = await fn(input, $read, $write, $append, $list, $display);
    let safe;
    try {
      safe = JSON.parse(JSON.stringify(result ?? null));
    } catch (e) {
      self.postMessage({ __error__: 'Result is not serializable: ' + String(e) });
      return;
    }
    self.postMessage({ __result__: safe });
  } catch (e) {
    self.postMessage({ __error__: String((e && e.message) || e) });
  }
};
self.onmessage = (ev) => {
  const d = ev.data;
  if (d && d.__bridge_resp__) {
    const p = self.__pending.get(d.id);
    if (!p) return;
    self.__pending.delete(d.id);
    if (d.ok) p.resolve(d.result); else p.reject(new Error(d.error));
    return;
  }
  self.__run(d);
};
`;

function createSandboxWorker(code: string): Worker {
  // 函数体内声明 let result，兼容旧式 `result = {...}` 用户代码；
  // 函数体为 async 包装，用户代码可用 await + $read/$write/$append/$list
  const codeFn = `return (async () => { "use strict";\nlet result;\n${code}\nreturn result; })();`;
  const src = JS_INJECT_BOOT.replace('CODE_FN', JSON.stringify(codeFn));
  const blob = new Blob([src], { type: 'application/javascript' });
  return new Worker(URL.createObjectURL(blob));
}

const DISPLAY_REF_PREFIX = 'DISPLAY_REF: ';

type DisplayKind = 'text' | 'html' | 'image' | 'unsupported';

interface DisplayPayload {
  path: string;
  kind: DisplayKind;
  title?: string;
  submissionAccess: 'available' | 'unavailable';
  postSubmitBehavior: PostSubmitBehavior;
}

async function execJavaScript(
  execution: GeneratedToolExecution,
  args: Record<string, unknown>,
  workspaceDir?: string | null,
): Promise<string> {
  const code = execution.code ?? '';
  if (code.length > MAX_JAVASCRIPT_CODE_CHARS) {
    return `ERROR: Code exceeds ${MAX_JAVASCRIPT_CODE_CHARS.toLocaleString('en-US')} characters`;
  }
  const input = JSON.parse(JSON.stringify(args ?? {}));

  return new Promise((resolve) => {
    let worker: Worker;
    let displayPayload: DisplayPayload | null = null;
    try {
      worker = createSandboxWorker(code);
    } catch (e) {
      resolve(`ERROR: Failed to create sandbox: ${(e as Error).message}`);
      return;
    }
    // 单次执行总超时（含所有桥接等待），到点即 terminate
    const timer = setTimeout(() => {
      worker.terminate();
      resolve('ERROR: Script execution timed out (5000ms)');
    }, 5000);
    // 桥接请求：复用主线程已验证的文件沙箱能力
    worker.onmessage = (ev: MessageEvent) => {
      const d = ev.data;
      if (!d) return;
      if (d.__bridge__) {
        void handleBridgeCall(d, workspaceDir, displayPayload).then(
          (result) => {
            if (d.method === 'display' && result.ok === true && result.payload) displayPayload = result.payload;
            worker.postMessage({ __bridge_resp__: true, id: d.id, ok: true, result });
          },
          (err) => worker.postMessage({ __bridge_resp__: true, id: d.id, ok: false, error: String((err && err.message) || err) })
        );
        return;
      }
      if (d.__error__) {
        clearTimeout(timer);
        worker.terminate();
        resolve(`ERROR: ${d.__error__}`);
        return;
      }
      if ('__result__' in d) {
        clearTimeout(timer);
        worker.terminate();
        const result = truncateToolOutput(JSON.stringify(d.__result__ ?? null));
        resolve(displayPayload ? `${DISPLAY_REF_PREFIX}${JSON.stringify(displayPayload)}\n${result}` : result);
        return;
      }
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(`ERROR: ${e.message}`);
    };
    worker.postMessage({ input });
  });
}

interface BridgeResponse {
  ok: boolean;
  content?: string;
  result?: string;
  files?: string[];
  payload?: DisplayPayload;
  error?: string;
}

/**
 * 主线程侧桥接实现：全部复用已验证的文件沙箱逻辑。
 * 统一返回 { ok, content?/result?/files?/payload?, error? }，Worker 内 $read 等
 * 在失败时 reject 成 Error，工具代码用 try/catch 接住。
 */
async function handleBridgeCall(
  req: { method: string; payload: Record<string, unknown> },
  workspaceDir?: string | null,
  existingDisplay?: DisplayPayload | null,
): Promise<BridgeResponse> {
  const { method, payload } = req;
  switch (method) {
    case 'read': {
      const path = sanitizeRelativePath(String(payload.path ?? ''));
      await requireFileServer(workspaceDir);
      const text = await diskFileRead(path, workspaceDir!);
      if (text === null) return { ok: false, error: `File not found: ${path}` };
      return { ok: true, content: text.slice(0, MAX_READ_CHARS) };
    }
    case 'write': {
      const path = sanitizeRelativePath(String(payload.path ?? ''));
      const content = String(payload.content ?? '');
      await requireFileServer(workspaceDir);
      return { ok: true, result: await diskFileWrite(path, content, false, workspaceDir!) };
    }
    case 'append': {
      const path = sanitizeRelativePath(String(payload.path ?? ''));
      const content = String(payload.content ?? '');
      await requireFileServer(workspaceDir);
      return { ok: true, result: await diskFileWrite(path, content, true, workspaceDir!) };
    }
    case 'list': {
      await requireFileServer(workspaceDir);
      const files = await diskFileList(workspaceDir!);
      return { ok: true, files: files.slice(0, 500) };
    }
    case 'display': {
      if (existingDisplay) return { ok: false, error: 'Only one file can be displayed per script execution' };
      const path = sanitizeRelativePath(String(payload.path ?? ''));
      await requireFileServer(workspaceDir);
      if (await diskFileRead(path, workspaceDir!) === null) return { ok: false, error: `File not found: ${path}` };
      const rawOptions = payload.options;
      const options = rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions)
        ? rawOptions as Record<string, unknown>
        : {};
      const rawTitle = options.title;
      const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : undefined;
      const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
      const kind: DisplayKind = /^(html?)$/.test(extension)
        ? 'html'
        : /^(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(extension)
          ? 'image'
          : 'text';
      const submissionOptions = normalizeDisplaySubmissionOptions(
        kind,
        options.allowMessageSubmission,
        options.postSubmitBehavior,
      );
      const displayPayload: DisplayPayload = {
        path,
        kind,
        title,
        ...submissionOptions,
      };
      return { ok: true, result: `Displayed ${path} in a popup`, payload: displayPayload };
    }
    default:
      return { ok: false, error: `Unknown bridge method ${method}` };
  }
}

// ---------- file_read / file_write（仅使用项目 sandbox_workspace/）----------
interface ServiceProbeState {
  available: boolean;
  retryAt: number;
}

async function probeLocalService(
  state: ServiceProbeState,
  url: string,
  body: Record<string, unknown>,
  workspaceDir?: string | null,
): Promise<boolean> {
  if (!normalizeWorkspaceDir(workspaceDir)) return false;
  if (state.available) return true;
  if (Date.now() < state.retryAt) return false;
  if (typeof window === 'undefined' || !/^https?:\/\//.test(window.location.origin)) {
    state.retryAt = Date.now() + 60_000;
    return false;
  }
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    state.available = resp.ok;
  } catch {
    state.available = false;
  }
  if (!state.available) state.retryAt = Date.now() + 5000;
  return state.available;
}

/** 本地文件服务可用性（与本地命令服务共用端点，成功则缓存） */
const fileServerProbe: ServiceProbeState = { available: false, retryAt: 0 };
async function detectFileServer(workspaceDir?: string | null): Promise<boolean> {
  return probeLocalService(fileServerProbe, '/api-v2/file_list', { session: workspaceDir }, workspaceDir);
}

async function requireFileServer(workspaceDir?: string | null): Promise<void> {
  if (!(await detectFileServer(workspaceDir))) {
    throw new Error('Local workspace service is unavailable; files cannot be read or written');
  }
}

async function diskFileRead(path: string, workspaceDir: string): Promise<string | null> {
  try {
    const resp = await fetch('/api-v2/file_read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, session: workspaceDir }),
    });
    const data = (await resp.json()) as { ok?: boolean; message?: string; content?: string };
    if (resp.ok && data.ok) return data.content ?? '';
    if (data.message === 'File not found') return null;
    throw new Error(data.message || `HTTP ${resp.status}`);
  } catch (e) {
    throw new Error(`Failed to read from local workspace: ${(e as Error).message}`);
  }
}

async function diskFileWrite(
  path: string,
  content: string,
  append: boolean,
  workspaceDir: string,
): Promise<string> {
  try {
    const resp = await fetch('/api-v2/file_write', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        content,
        mode: append ? 'append' : 'write',
        session: workspaceDir,
      }),
    });
    const data = (await resp.json()) as { ok?: boolean; message?: string };
    if (!resp.ok || !data.ok) throw new Error(data?.message || `HTTP ${resp.status}`);
    return `OK: Wrote ${content.length} characters to ${path}`;
  } catch (e) {
    throw new Error(`Failed to write to disk: ${(e as Error).message}`);
  }
}

async function diskFileDelete(path: string, workspaceDir: string): Promise<void> {
  try {
    const resp = await fetch('/api-v2/file_delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, session: workspaceDir }),
    });
    const data = (await resp.json()) as { ok?: boolean; message?: string };
    if (!resp.ok || !data.ok) throw new Error(data.message || `HTTP ${resp.status}`);
  } catch (e) {
    throw new Error(`Failed to delete from local workspace: ${(e as Error).message}`);
  }
}

async function diskFileList(workspaceDir: string): Promise<string[]> {
  try {
    const resp = await fetch('/api-v2/file_list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: workspaceDir }),
    });
    const data = (await resp.json()) as { ok?: boolean; files?: string[]; message?: string };
    if (resp.ok && data.ok) return data.files ?? [];
    throw new Error(data.message || `HTTP ${resp.status}`);
  } catch (e) {
    throw new Error(`Failed to list local workspace: ${(e as Error).message}`);
  }
}

// ---------- file_read ----------
/**
 * 读取工作区文件文本。
 * 从 sandbox_workspace/ 读取；文件不存在返回 null，服务不可用时抛出明确错误。
 * 供 file_read 工具、file_display 展示以及弹窗回看共用。
 */
export async function readWorkspaceFileText(path: string, workspaceDir: string): Promise<string | null> {
  const readablePath = normalizePath(path);
  if (!readablePath) throw new Error('Invalid path');
  await requireFileServer(workspaceDir);
  return diskFileRead(readablePath, workspaceDir);
}

export interface WorkspaceFileProbe {
  kind: 'image' | 'text' | 'binary';
  mime: string;
  size: number;
}

/**
 * 只读取工作区文件的元信息（类型 / 大小），不返回文件内容。
 * 供 file_read 判断应走文本读取还是图片读取；文件不存在返回 null。
 */
export async function probeWorkspaceFile(path: string, workspaceDir: string): Promise<WorkspaceFileProbe | null> {
  const readablePath = normalizePath(path);
  if (!readablePath) throw new Error('Invalid path');
  await requireFileServer(workspaceDir);
  try {
    const resp = await fetch('/api-v2/file_read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: readablePath, session: workspaceDir, meta: true }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      message?: string;
      kind?: unknown;
      mime?: unknown;
      size?: unknown;
    };
    if (
      resp.ok
      && data.ok
      && (data.kind === 'image' || data.kind === 'text' || data.kind === 'binary')
      && typeof data.mime === 'string'
      && typeof data.size === 'number'
    ) {
      return { kind: data.kind, mime: data.mime, size: data.size };
    }
    if (data.message === 'File not found') return null;
    throw new Error(data.message || `HTTP ${resp.status}`);
  } catch (e) {
    throw new Error(`Failed to inspect local workspace file: ${(e as Error).message}`);
  }
}

/** 读取工作区二进制文件，供头像等受限资源使用。 */
export async function readWorkspaceFileBase64(path: string, workspaceDir: string): Promise<string | null> {
  const readablePath = normalizePath(path);
  if (!readablePath) throw new Error('Invalid path');
  await requireFileServer(workspaceDir);
  const resp = await fetch('/api-v2/preview_read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: readablePath, session: workspaceDir }),
  });
  const data = (await resp.json()) as { ok?: boolean; message?: string; content?: string };
  if (resp.status === 404 || data.message === 'File not found') return null;
  if (!resp.ok || !data.ok || typeof data.content !== 'string') throw new Error(data.message || `HTTP ${resp.status}`);
  return data.content;
}

/**
 * 写入本地沙箱工作区。
 * 与 file_write 工具一致：仅允许工作区相对路径；普通会话的 public 软链只读。
 * 供 file_edit 复用同一写入链路。
 */
export async function writeWorkspaceFileTextFor(
  path: string,
  content: string,
  workspaceDir: string,
  append = false,
): Promise<string> {
  const normalizedPath = normalizePath(path);
  if (!normalizedPath) throw new Error('Invalid path');
  await requireFileServer(workspaceDir);
  return diskFileWrite(normalizedPath, content, append, workspaceDir);
}

export async function writeWorkspaceFileBase64For(path: string, base64: string, workspaceDir: string): Promise<void> {
  const normalizedPath = normalizePath(path);
  if (!normalizedPath) throw new Error('Invalid path');
  await requireFileServer(workspaceDir);
  const resp = await fetch('/api-v2/file_write_base64', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: normalizedPath, content: base64, session: workspaceDir }),
  });
  const data = (await resp.json()) as { ok?: boolean; message?: string };
  if (!resp.ok || !data.ok) throw new Error(data.message || `HTTP ${resp.status}`);
}

/** 删除工作区中的文件或目录。 */
export async function deleteWorkspaceFile(path: string, workspaceDir: string): Promise<void> {
  const normalizedPath = normalizePath(path);
  if (!normalizedPath) throw new Error('Invalid path');
  await requireFileServer(workspaceDir);
  await diskFileDelete(normalizedPath, workspaceDir);
}

// ---------- 会话工作区枚举（文件管理器浏览共用） ----------
/**
 * 列出当前会话专属工作区内的全部文件相对路径。
 * 仅通过本地沙箱服务枚举；服务不可用时抛出明确错误。
 */
export async function listSessionWorkspaceFiles(workspaceDir: string): Promise<string[]> {
  // 文件列表响应本身即可确认服务可用，避免首次打开文件管理器时重复请求同一端点。
  try {
    const files = await diskFileList(workspaceDir);
    fileServerProbe.available = true;
    return files.slice(0, 500);
  } catch (error) {
    fileServerProbe.available = false;
    fileServerProbe.retryAt = Date.now() + 5000;
    throw error;
  }
}

// ---------- shell（真实执行：白名单直执 + 其它命令确认）----------

/** 按服务端规则统计换行、连接符和管道分隔的命令，忽略引号和转义内的连接符。 */
function countShellCommands(script: string): number {
  let count = 0;
  let commandStart = 0;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let index = 0; index < script.length; index++) {
    const char = script[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    const operator = script.startsWith('&&', index) ? '&&' : script.startsWith('||', index) ? '||' : char === ';' ? ';' : char === '|' ? '|' : char === '\n' ? '\n' : null;
    if (!operator) continue;
    const command = script.slice(commandStart, index).trim();
    if (!command) {
      if (operator === '\n') {
        commandStart = index + 1;
        continue;
      }
      throw new Error(`Missing command before operator ${operator}`);
    }
    if (!command.startsWith('#')) count += 1;
    index += operator.length - 1;
    commandStart = index + 1;
  }
  if (quote) throw new Error('Command contains an unclosed quote');
  const command = script.slice(commandStart).trim();
  if (!command) return count;
  if (!command.startsWith('#')) count += 1;
  return count;
}

/** 本地命令服务是否可用（成功则永久缓存；失败后短暂重试，避免探测结果永久失效） */
const sandboxProbe: ServiceProbeState = { available: false, retryAt: 0 };
async function detectSandbox(workspaceDir?: string | null): Promise<boolean> {
  return probeLocalService(
    sandboxProbe,
    '/api-v2/exec',
    { script: 'echo 1', session: workspaceDir },
    workspaceDir,
  );
}

/** 把整段脚本送去本地命令服务执行（白名单/确认票据/超时均由服务端校验） */
async function execShell(
  execution: GeneratedToolExecution,
  args: Record<string, unknown>,
  confirm?: ToolConfirmFn | null,
  workspaceDir?: string | null,
  skillInstallPath?: string | null,
): Promise<string> {
  const script = interpolate(execution.script ?? '', args);
  if (script.length > 8000) return 'ERROR: Script exceeds 8,000 characters';
  let commandCount: number;
  try {
    commandCount = countShellCommands(script);
  } catch (error) {
    return `ERROR: ${(error as Error).message}`;
  }
  if (commandCount === 0) return 'ERROR: Script is empty';
  if (commandCount > 20) return 'ERROR: Script contains more than 20 commands';

  // 先尝试让本地命令服务执行（服务端决定是否需要确认）
  const safeWorkspaceDir = normalizeWorkspaceDir(workspaceDir);
  const result = await sendToSandbox(script, safeWorkspaceDir, skillInstallPath);
  if (typeof result === 'string') return result; // ERROR: ...

  // 服务端返回需要确认：脚本包含非白名单命令
  if (result.needConfirm) {
    const confirmationRequestId = result.confirmationRequestId;
    let approved = false;
    if (confirm && confirmationRequestId) {
      try {
        approved = await confirm({
          sessionId: -1,
          toolName: 'run_shell_script',
          title: translate('tool.gateShellNonAllowlistedTitle'),
          message: translate('tool.gateShellNonAllowlistedMsg'),
          argsJson: JSON.stringify({ script }),
        });
      } catch {
        approved = false;
      }
    }
    if (!approved) return 'CANCELLED: user rejected shell';
    const approvalError = await approveSandboxScript(confirmationRequestId!);
    if (approvalError) return approvalError;
    return await execSandboxScript(script, confirmationRequestId!, safeWorkspaceDir!, skillInstallPath);
  }

  return truncateToolOutput(result.output ?? '');
}

interface SandboxResult {
  needConfirm: boolean;
  output?: string;
  confirmationRequestId?: string;
  confirmationReason?: 'non_allowlisted';
}

/** 发送脚本到本地沙箱；返回 needConfirm=true 表示需用户批准后重发 */
async function sendToSandbox(script: string, workspaceDir: string | null, skillInstallPath?: string | null): Promise<SandboxResult | string> {
  const available = await detectSandbox(workspaceDir);
  if (!available) return 'ERROR: Local command service is not running (start it with node sandbox-server.mjs)';
  try {
    const resp = await fetch('/api-v2/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ script: script.slice(0, 8000), session: workspaceDir, skillInstallPath }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      message?: string;
      output?: string;
      needConfirm?: boolean;
      confirmationRequestId?: string;
      confirmationReason?: 'non_allowlisted';
    };
    if (resp.ok && data.ok) return { needConfirm: false, output: data.output ?? '' };
    if (data.needConfirm) {
      return {
        needConfirm: true,
        confirmationRequestId: data.confirmationRequestId,
        confirmationReason: data.confirmationReason,
      };
    }
    return `ERROR: ${data?.message ?? `HTTP ${resp.status}`}`;
  } catch (e) {
    return `ERROR: Shell execution endpoint failed: ${(e as Error).message}`;
  }
}

/** 用户确认后，通过 Vite 的受信任端点批准待执行请求。 */
async function approveSandboxScript(confirmationRequestId: string): Promise<string | null> {
  try {
    const resp = await fetch('/api-v2/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmationRequestId }),
    });
    const data = (await resp.json()) as { ok?: boolean; message?: string };
    if (resp.ok && data.ok) return null;
    return `ERROR: ${data?.message ?? `HTTP ${resp.status}`}`;
  } catch (error) {
    return `ERROR: Shell approval endpoint failed: ${(error as Error).message}`;
  }
}

/** 消费已由受信任批准端点授权的一次性请求。 */
async function execSandboxScript(
  script: string,
  confirmationRequestId: string,
  workspaceDir: string,
  skillInstallPath?: string | null,
): Promise<string> {
  const resp = await fetch('/api-v2/exec', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      script: script.slice(0, 8000),
      confirmationRequestId,
      session: workspaceDir,
      skillInstallPath,
    }),
  });
  const data = (await resp.json()) as { ok?: boolean; message?: string; output?: string };
  if (resp.ok && data.ok) return truncateToolOutput(data.output ?? '');
  return `ERROR: ${data?.message ?? `HTTP ${resp.status}`}`;
}
