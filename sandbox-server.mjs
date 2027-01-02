#!/usr/bin/env node
// ============================================================
// 生成式技能受控本地命令执行服务（可选，独立进程）
//
// 默认不启动。启动后 vite 开发服务器会把 /api-v2/exec 转发到本服务，
// 前端生成式技能的 shell 类型即可真实执行命令。
//
// 执行模型：
//   - 仅监听 127.0.0.1（不回显到局域网）
//   - 白名单命令直接执行，无需确认
//   - 任一非白名单命令均需用户批准并回传服务端签发的一次性确认票据
//   - 支持受控的 &&、||、;、管道及 < / > / >> 重定向；无 shell 解释器（spawn shell:false），
//     仅展开服务端派生的路径变量；不支持通用变量、命令替换或其它 shell 语法
//   - 每个命令组 5s 超时，超时即 kill 进程树
//   - 输出截断 64KB，合并 stderr
//
// 启动：node sandbox-server.mjs [port]   （默认 17891）
// 锁文件：.sandbox-port（写端口号，供 vite 插件读取）
// ============================================================

import { createServer } from 'node:http';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  writeFileSync, existsSync, lstatSync, readlinkSync, readFile, writeFile, mkdirSync, mkdtempSync, readdir, readdirSync, statSync, symlinkSync, realpathSync, rmSync, unlink, cpSync, chmodSync, createReadStream, createWriteStream, openSync, readSync, closeSync,
} from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname, basename, resolve, sep, delimiter, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { resolveStandardSkillDirectory } from './server/skills/standard.mjs';

/**
 * 启动沙箱命令服务（子进程模式与 in-process 模式共用）。
 *
 * env 与 platform 可覆盖（in-process 测试用 platform: 'android' 验证功能闸门）；
 * 默认读取进程环境。返回的 close() 可重复调用，关闭 HTTP server 并清理临时目录。
 */
export async function startSandboxServer(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;


  const __dirname = dirname(fileURLToPath(import.meta.url));
  const PORT = Number(options.port ?? env.SANDBOX_PORT ?? 17891);
  const LOCK_FILE = options.lockFile === null ? null : join(env.TAVERN_HARNESS_RUNTIME_DIR || __dirname, '.sandbox-port');
  const SERVICE_TOKEN = options.serviceToken ?? env.COMMAND_SERVICE_TOKEN;
  const APPROVAL_TOKEN = options.approvalToken ?? env.COMMAND_APPROVAL_TOKEN;
  if (!SERVICE_TOKEN || !APPROVAL_TOKEN) {
    throw new Error('[command-service] missing COMMAND_SERVICE_TOKEN or COMMAND_APPROVAL_TOKEN');
  }
  // Android 探针实测嵌入 Node 可以 spawn /system/bin 下的 toybox 命令，保留 shell；
  // iOS 真机的 App 沙箱不允许创建子进程，nodejs-mobile 的 child_process 也不受支持，
  // 因此必须在能力层关闭 shell（否则 /exec 会走到必然失败的 spawn）。
  // workspace_open 依赖桌面文件管理器，Android / iOS 都不可用。
  const isMobilePlatform = platform === 'android' || platform === 'ios';
  const capabilities = {
    shell: platform !== 'ios',
    workspaceOpen: !isMobilePlatform,
    ...(options.capabilities ?? {}),
  };

  // ---- Windows 适配 ----
  // 该命令集为 Unix 风格。Windows 上尽量使用 Git for Windows 自带的
  // usr/bin 工具（bool 验证过 pwd/ls/date/echo 等均存在）。
  const IS_WIN = platform === 'win32';
  function findGitUsrBin() {
    if (!IS_WIN) return null;
    const candidates = [
      // 常见 Git 安装位置（不含 \cmd 的父级为安装根，usr\bin 在根下）
      'C:\\Program Files\\Git\\usr\\bin',
      'C:\\Program Files (x86)\\Git\\usr\\bin',
    ];
    try {
      const which = spawnSync('where', ['git'], { encoding: 'utf8' });
      if (which.status === 0 && which.stdout) {
        const gitPath = which.stdout.split(/\r?\n/).find((l) => l.trim());
        if (gitPath) {
          const root = dirname(dirname(gitPath)); // 去掉 \cmd\git.exe
          const p = join(root, 'usr', 'bin');
          if (existsSync(join(p, 'pwd.exe'))) return p;
        }
      }
    } catch { /* ignore */ }
    for (const c of candidates) if (existsSync(join(c, 'pwd.exe'))) return c;
    return null;
  }
  const GIT_USR_BIN = findGitUsrBin();
  // Android 的嵌入 Node 里 os.tmpdir() 可能返回不可写的 /tmp，优先使用插件设置的 TMPDIR。
  const SANDBOX_ENV_ROOT = mkdtempSync(join(env.TMPDIR || tmpdir(), 'tavern-harness-env-'));
  const SANDBOX_HOME = join(SANDBOX_ENV_ROOT, 'home');
  const SANDBOX_TMP = join(SANDBOX_ENV_ROOT, 'tmp');
  mkdirSync(SANDBOX_HOME, { recursive: true });
  mkdirSync(SANDBOX_TMP, { recursive: true });
  const cleanupSandboxEnv = () => rmSync(SANDBOX_ENV_ROOT, { recursive: true, force: true });
  process.once('exit', cleanupSandboxEnv);

  // 子进程仅继承运行所需变量；Git usr\bin 放在 PATH 最前，保证 Unix 命令优先。
  const SPAWN_ENV = {
    PATH: GIT_USR_BIN ? `${GIT_USR_BIN}${delimiter}${env.PATH ?? ''}` : (env.PATH ?? ''),
    LANG: env.LANG ?? 'C.UTF-8',
    LC_ALL: env.LC_ALL ?? '',
    HOME: SANDBOX_HOME,
    TMPDIR: SANDBOX_TMP,
  };

  /**
   * 命令行分词：支持单引号/双引号（去引号）、反斜杠转义、引号内空白保持原样。
   * `& | ; > < ( ) \` 等字符在引号外保持字面量；`$` 仅展开服务端提供的白名单路径变量，
   * 不支持通用 shell 变量或参数展开。仍然每行一条命令、经 spawn 直接执行（无 shell 解释器），
   * 不构成拼接/注入。
   * 参数以空白开头/结尾（如 printf 的 \n" 结尾）会被 trim 掉，与之前行为一致。
   */
  function tokenize(line, variables = null) {
    const tokens = [];
    let cur = null;   // 当前 token 缓冲（null 表示不在 token 中）
    let quote = null; // null | "'" | '"'
    let i = 0;
    const appendVariable = () => {
      let name;
      if (line[i + 1] === '{') {
        const end = line.indexOf('}', i + 2);
        if (end < 0) throw new Error('Unsupported variable expression');
        name = line.slice(i + 2, end);
        i = end + 1;
      } else {
        const match = line.slice(i + 1).match(/^[A-Za-z_][A-Za-z0-9_]*/);
        if (!match) throw new Error('Unsupported variable expression');
        [name] = match;
        i += name.length + 1;
      }
      if (!['WORKSPACE', 'TMPDIR', 'SKILLS_DIR', 'SKILL_DIR'].includes(name)) {
        throw new Error(`Unknown or unsupported variable: $${name}`);
      }
      if (name === 'SKILL_DIR' && !variables?.SKILL_DIR) {
        throw new Error('$SKILL_DIR is unavailable outside a Skill execution context');
      }
      cur += variables?.[name] ?? `$${name}`;
    };
    while (i < line.length) {
      const ch = line[i];
      if (quote) {
        if (ch === '\\' && quote === '"' && i + 1 < line.length) {
          const nx = line[i + 1];
          if (nx === '"' || nx === '\\' || nx === '$') {
            cur += nx;
            i += 2;
            continue;
          }
          cur += ch;
          i += 1;
          continue;
        }
        if (ch === quote) {
          quote = null;
          i += 1;
          continue;
        }
        if (ch === '$' && quote === '"') {
          appendVariable();
          continue;
        }
        cur += ch;
        i += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        if (cur === null) cur = '';
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '\\' && i + 1 < line.length) {
        if (cur === null) cur = '';
        cur += line[i + 1];
        i += 2;
        continue;
      }
      if (ch === '$') {
        if (cur === null) cur = '';
        appendVariable();
        continue;
      }
      if (/\s/.test(ch)) {
        if (cur !== null) {
          tokens.push(cur);
          cur = null;
        }
        i += 1;
        continue;
      }
      if (cur === null) cur = '';
      cur += ch;
      i += 1;
    }
    if (cur !== null) tokens.push(cur);
    return tokens;
  }

  /** 在引号与转义之外拆分受控连接符，不解释任何其它 shell 语法。 */
  function parseCommandLine(line) {
    const commands = [];
    const operators = [];
    let start = 0;
    let quote = null;
    let escaped = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      const operator = line.startsWith('&&', i) ? '&&' : line.startsWith('||', i) ? '||' : ch === ';' ? ';' : ch === '\n' ? ';' : null;
      if (!operator) continue;
      const command = line.slice(start, i).trim();
      if (!command) {
        if (ch === '\n') {
          start = i + 1;
          continue;
        }
        throw new Error(`Missing command before operator ${operator}`);
      }
      if (!command.startsWith('#')) {
        commands.push(command);
        operators.push(operator);
      }
      i += operator.length - 1;
      start = i + 1;
    }
    if (quote) throw new Error('Command contains an unclosed quote');
    const command = line.slice(start).trim();
    if (!command) {
      if (commands.length === 0) return { commands, operators: [] };
      throw new Error('Missing command after operator');
    }
    if (!command.startsWith('#')) commands.push(command);
    return { commands, operators };
  }

  /** 在保留引号和转义的前提下，将受支持的重定向操作符变为独立 token。 */
  function separateRedirectOperators(value) {
    let out = '';
    let quote = null;
    let escaped = false;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (escaped) {
        escaped = false;
        out += ch;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        out += ch;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = null;
        out += ch;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        out += ch;
        continue;
      }
      if (ch === '2' && value[i + 1] === '>') {
        const operator = value.startsWith('2>>', i) ? '2>>' : value.startsWith('2>&1', i) ? '2>&1' : '2>';
        out += ` ${operator} `;
        i += operator.length - 1;
        continue;
      }
      if (ch === '<' || ch === '>') {
        const operator = ch === '>' && value[i + 1] === '>' ? '>>' : ch;
        out += ` ${operator} `;
        i += operator.length - 1;
        continue;
      }
      out += ch;
    }
    return out;
  }

  /** 解析单个命令组中的管道和受控重定向。 */
  function parseCommandGroup(group, variables = null) {
    const segments = [];
    let start = 0;
    let quote = null;
    let escaped = false;
    for (let i = 0; i < group.length; i++) {
      const ch = group[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch !== '|') continue;
      const segment = group.slice(start, i).trim();
      if (!segment) throw new Error('Missing command before pipe');
      segments.push(segment);
      start = i + 1;
    }
    if (quote) throw new Error('Command contains an unclosed quote');
    const lastSegment = group.slice(start).trim();
    if (!lastSegment) throw new Error('Missing command after pipe');
    segments.push(lastSegment);

    return segments.map((segment) => {
      const tokens = tokenize(separateRedirectOperators(segment), variables);
      const args = [];
      let input = null;
      let output = null;
      let errorOutput = null;
      let mergeErrorToOutput = false;
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const isRedirect = ['<', '>', '>>', '2>', '2>>', '2>&1'].includes(token);
        if (!isRedirect) {
          args.push(token);
          continue;
        }
        if (token === '2>&1') {
          if (mergeErrorToOutput || errorOutput) throw new Error('Multiple standard error redirections are unsupported');
          mergeErrorToOutput = true;
          continue;
        }
        const path = tokens[++i];
        if (!path || ['<', '>', '>>', '2>', '2>>', '2>&1'].includes(path)) {
          throw new Error(`Missing path after ${token}`);
        }
        if (token === '<') {
          if (input) throw new Error('Multiple input redirections are unsupported');
          input = path;
        } else if (token === '>' || token === '>>') {
          if (output) throw new Error('Multiple output redirections are unsupported');
          output = { path, append: token === '>>' };
        } else {
          if (errorOutput || mergeErrorToOutput) throw new Error('Multiple standard error redirections are unsupported');
          errorOutput = { path, append: token === '2>>' };
        }
      }
      if (!args.length) throw new Error('Missing command');
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0])) throw new Error('Variable assignments are unsupported');
      return normalizeCommandBuiltin({ cmd: args[0], args: args.slice(1), input, output, errorOutput, mergeErrorToOutput });
    });
  }

  /**
   * POSIX `command` 内建的最小实现（不是完整 shell，仍在受控语法内）。
   *
   * `command` 只是 shell 内建，Android 的 PATH 里没有同名可执行文件；
   * 直接 spawn 会得到 `spawn command EACCES`（Android 的 exec 对找不到的
   * 命令返回 EACCES）。桌面 macOS 的 /usr/bin/command 也只是一个
   * `builtin command "$@"` 的 shell 脚本。这里在服务端直接实现同样语义：
   *   command -v NAME...  → 查询是否可用（只读，不需要确认）
   *   command -V NAME...  → 同上的详细输出
   *   command [--] NAME ARG... → 等价于直接执行 NAME ARG...
   */
  function normalizeCommandBuiltin(command) {
    if (command.cmd !== 'command') return command;
    let index = 0;
    let queryFlag = null;
    let queryUsesDefaultPath = false;
    for (; index < command.args.length; index++) {
      const arg = command.args[index];
      if (arg === '--') {
        index += 1;
        break;
      }
      if (arg === '-v' || arg === '-V') {
        queryFlag = arg;
        continue;
      }
      if (arg === '-p') {
        queryUsesDefaultPath = true;
        continue;
      }
      if (arg.startsWith('-') && arg !== '-') {
        throw new Error(`Unsupported option for command: ${arg}`);
      }
      break;
    }
    if (queryFlag) {
      const names = command.args.slice(index);
      if (names.length === 0) throw new Error('command -v requires a command name');
      return {
        ...command,
        builtin: 'command-query',
        queryFlag,
        queryNames: names,
        queryUsesDefaultPath,
        args: names,
      };
    }
    if (index >= command.args.length) {
      // `command` 不带参数什么也不做并返回成功；映射到白名单的 true 以保留重定向行为。
      return { ...command, cmd: 'true', args: [] };
    }
    return { ...command, cmd: command.args[index], args: command.args.slice(index + 1) };
  }

  // ---- 白名单：可直接执行；名单外命令统一请求用户许可 ----
  const SHELL_ALLOWLIST_GROUPS = {
    basicInfo: [
      'pwd', 'date', 'whoami', 'uname', 'hostname', 'uptime', 'which',
    ],
    fileAndDirectory: [
      'ls', 'touch', 'mkdir', 'cp', 'basename', 'dirname', 'du', 'stat', 'file',
    ],
    textProcessing: [
      'echo', 'printf', 'cat', 'head', 'tail', 'wc', 'uniq', 'grep', 'cut', 'tr',
      'diff', 'cmp', 'od', 'xxd', 'hexdump', 'strings', 'tee', 'jq',
    ],
    systemQuery: [
      'localectl', 'timedatectl', 'ffprobe',
    ],
    logicAndMath: [
      'true', 'false', 'seq', 'factor', 'bc', 'sha256sum', 'md5sum', 'cksum', 'sum',
    ],
  };
  const SHELL_ALLOWED_REAL = new Set(Object.values(SHELL_ALLOWLIST_GROUPS).flat());

  const TERMUX_BIN = platform === 'android' && env.PREFIX
    ? join(env.PREFIX, 'bin')
    : null;
  // Android 没有桌面端的 /bin、/usr/bin，系统命令在 /system/bin 等目录
  // （toybox applet）。把 android 的 PATH 目录也纳入候选，仍然逐条经过
  // resolveTrustedCommand 的 root 拥有 / 不可写校验，不会信任 App 可写目录。
  const androidCommandDirs = platform === 'android'
    ? [
      ...(env.PATH ?? '').split(delimiter).map((dir) => dir.trim()).filter(Boolean),
      '/system/bin', '/system/xbin', '/vendor/bin', '/system_ext/bin', '/product/bin',
    ]
    : [];
  const TRUSTED_COMMAND_DIRS = (IS_WIN
    ? [GIT_USR_BIN]
    : [...new Set([...androidCommandDirs, '/bin', '/usr/bin', '/usr/sbin', '/sbin', TERMUX_BIN])])
    .filter(Boolean)
    .map((dir) => {
      try {
        return realpathSync(dir);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  function isRootOwnedPath(path) {
    let current = path;
    while (true) {
      const entry = statSync(current);
      if (entry.uid !== 0 || (entry.mode & 0o022) !== 0) return false;
      const parent = dirname(current);
      if (parent === current) return true;
      current = parent;
    }
  }

  function resolveTrustedCommand(command) {
    const names = IS_WIN ? [`${command}.exe`, command] : [command];
    for (const trustedDir of TRUSTED_COMMAND_DIRS) {
      for (const name of names) {
        const candidate = join(trustedDir, name);
        if (!existsSync(candidate)) continue;
        try {
          const resolved = realpathSync(candidate);
          if (IS_WIN) return candidate; // Windows 无 POSIX 权限位（Git usr/bin 的 exe 显示 666），跳过 uid/writable 校验
          const executable = statSync(resolved);
          const writableByNonOwner = (executable.mode & 0o022) !== 0;
          const trustedSystemExecutable = executable.uid === 0 && !writableByNonOwner && isRootOwnedPath(dirname(resolved));
          const trustedTermuxExecutable = trustedDir === TERMUX_BIN
            && isInside(trustedDir, resolved)
            && executable.uid === process.getuid()
            && !writableByNonOwner;
          // Preserve the applet path: resolving /system/bin/head to toybox loses the applet name.
          if (trustedSystemExecutable || trustedTermuxExecutable) return candidate;
        } catch { /* try next candidate */ }
      }
    }
    return null;
  }

  const TRUSTED_COMMAND_PATHS = new Map(
    [...SHELL_ALLOWED_REAL]
      .map((command) => [command, resolveTrustedCommand(command)])
      .filter((entry) => entry[1])
  );
  // `command -v/-V` 查询交给系统 shell 内建处理（固定脚本 + 位置参数，不拼接用户输入）。
  const TRUSTED_SHELL = resolveTrustedCommand('sh');

  const MAX_LINES = 20;
  const MAX_SCRIPT_CHARS = 8000;
  const MAX_OUTPUT = 64 * 1024;
  const CMD_TIMEOUT_MS = 5000;
  const CONFIRMATION_TTL_MS = 60_000;
  const MAX_PENDING_CONFIRMATIONS = 1000;
  const pendingConfirmations = new Map();

  function confirmationDigest(operation, sessionBase) {
    return createHash('sha256')
      .update(operation)
      .update('\0')
      .update(sessionBase)
      .digest();
  }

  function issueConfirmationRequest(operation, sessionBase) {
    const now = Date.now();
    for (const [requestId, entry] of pendingConfirmations) {
      if (entry.expiresAt <= now) pendingConfirmations.delete(requestId);
    }
    while (pendingConfirmations.size >= MAX_PENDING_CONFIRMATIONS) {
      pendingConfirmations.delete(pendingConfirmations.keys().next().value);
    }
    const requestId = randomBytes(32).toString('base64url');
    pendingConfirmations.set(requestId, {
      digest: confirmationDigest(operation, sessionBase),
      expiresAt: now + CONFIRMATION_TTL_MS,
      approved: false,
    });
    return requestId;
  }

  function approveConfirmationRequest(requestId) {
    if (typeof requestId !== 'string' || !requestId) return false;
    const entry = pendingConfirmations.get(requestId);
    if (!entry) return false;
    if (entry.expiresAt <= Date.now()) {
      pendingConfirmations.delete(requestId);
      return false;
    }
    entry.approved = true;
    return true;
  }

  function consumeApprovedConfirmation(requestId, operation, sessionBase) {
    if (typeof requestId !== 'string' || !requestId) return false;
    const entry = pendingConfirmations.get(requestId);
    if (!entry || !entry.approved) return false;
    pendingConfirmations.delete(requestId);
    if (entry.expiresAt <= Date.now()) return false;
    return timingSafeEqual(entry.digest, confirmationDigest(operation, sessionBase));
  }

  // ---- 真实文件工作区（generate_skill 的 file_read / file_write 落盘区） ----
  // 默认放在用户数据目录，避免 npm 更新或重装删除用户创建的文件。
  // 可通过 TAVERN_HARNESS_WORKSPACE 指向自定义绝对路径。
  function defaultWorkspaceRoot() {
    if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Tavern Harness', 'sandbox_workspace');
    if (platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Tavern Harness', 'sandbox_workspace');
    return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'tavern-harness', 'sandbox_workspace');
  }

  function resolveWorkspaceRoot() {
    const configured = env.TAVERN_HARNESS_WORKSPACE?.trim();
    if (configured) {
      if (!isAbsolute(configured)) throw new Error('TAVERN_HARNESS_WORKSPACE must be an absolute path');
      return resolve(configured);
    }
    return defaultWorkspaceRoot();
  }

  const WORKSPACE_ROOT = resolveWorkspaceRoot();
  const SKILLS_ROOT = resolve(env.TAVERN_HARNESS_DATA_DIR || join(homedir(), '.tavern-harness'), 'skills');
  const LEGACY_WORKSPACE_ROOT = resolve(__dirname, 'sandbox_workspace');

  function migrateLegacyWorkspace() {
    if (WORKSPACE_ROOT === LEGACY_WORKSPACE_ROOT || existsSync(WORKSPACE_ROOT) || !existsSync(LEGACY_WORKSPACE_ROOT)) return;
    try {
      mkdirSync(dirname(WORKSPACE_ROOT), { recursive: true });
      cpSync(LEGACY_WORKSPACE_ROOT, WORKSPACE_ROOT, { recursive: true, dereference: false, errorOnExist: true });
      console.log(`[command-service] migrated workspace to ${WORKSPACE_ROOT}`);
    } catch (error) {
      console.warn(`[command-service] could not migrate legacy workspace: ${error.message}`);
    }
  }

  migrateLegacyWorkspace();
  const RESOLVED_WORKSPACE_ROOT = existsSync(WORKSPACE_ROOT) ? realpathSync(WORKSPACE_ROOT) : WORKSPACE_ROOT;
  const PUBLIC_WORKSPACE = join(RESOLVED_WORKSPACE_ROOT, 'public');
  const MAX_FILE_READ_CHARS = 100_000;   // 单文件读取上限（与前端虚拟工作区一致）
  const MAX_FILE_WRITE_BYTES = 400 * 1024; // 单文件写入上限 400KB
  const MAX_LIST_ENTRIES = 500;
  // 会话工作目录的安全字符集：仅允许小写字母数字、下划线、斜杠、点、连字符，
  // 防止路径穿越/注入（由前端按会话 id 生成，如 "session-12"）
  const SESSION_DIR_RE = /^[a-z0-9_.-]+$/;

  /**
   * 解析会话工作目录。仅允许 sandbox_workspace 下的单层目录。
   */
  function resolveSessionBase(session) {
    if (session === undefined || session === null) throw new Error('A valid session workspace is required');
    const raw = String(session).replace(/\\/g, '/').trim();
    if (!raw || raw.startsWith('/') || raw === '.' || raw === '..' || !SESSION_DIR_RE.test(raw)) {
      throw new Error('A valid session workspace is required');
    }
    return join(RESOLVED_WORKSPACE_ROOT, raw);
  }

  /** 创建会话目录；普通会话不暴露公共工作区。 */
  function ensureSessionBase(base) {
    mkdirSync(PUBLIC_WORKSPACE, { recursive: true });
    mkdirSync(base, { recursive: true });
    if (base === PUBLIC_WORKSPACE) return;
    const legacyPublicLink = join(base, 'public');
    if (
      existsSync(legacyPublicLink)
      && lstatSync(legacyPublicLink).isSymbolicLink()
      && realpathSync(legacyPublicLink) === realpathSync(PUBLIC_WORKSPACE)
    ) {
      rmSync(legacyPublicLink);
    }
  }

  /** 相对路径校验：禁止绝对路径、.. 等，锁定在会话工作目录内 */
  function sanitizeWorkspaceRelativePath(p) {
    const normalized = String(p).replace(/\\/g, '/').trim();
    if (!normalized || normalized.startsWith('/')) throw new Error('Invalid path');
    const parts = normalized.split('/').filter((s) => s && s !== '.');
    if (parts.length === 0) throw new Error('Invalid path');
    if (parts.some((s) => s === '..')) throw new Error('Path must not contain ..');
    return parts.join('/');
  }

  function workspacePathFor(rel, base) {
    const safe = sanitizeWorkspaceRelativePath(rel);
    return join(base, ...safe.split('/'));
  }

  /** 校验最终解析路径仍在会话工作目录内（防符号链接逃逸） */
  function assertInside(root, p) {
    const rp = resolve(p);
    if (rp !== root && !rp.startsWith(root + sep)) throw new Error('Path is outside the workspace');
  }

  function isInside(root, p) {
    return p === root || p.startsWith(root + sep);
  }

  function assertWritableParent(base, parent) {
    let existing = parent;
    while (!existsSync(existing) && existing !== base) existing = dirname(existing);
    assertInside(base, realpathSync(existing));
  }

  function isSkillMountPath(base, p) {
    const skillsDir = join(base, 'skills');
    const target = resolve(p);
    return target === skillsDir || target.startsWith(skillsDir + sep);
  }

  function assertWorkspaceWritable(base, p) {
    if (isSkillMountPath(base, p)) throw new Error('Mounted Skill files are read-only');
  }

  function resolveInstalledSkill(installPath) {
    const name = String(installPath ?? '').trim();
    if (!name || !/^[a-z0-9_.-]+$/i.test(name)) throw new Error('Invalid Skill install path');
    const standard = resolveStandardSkillDirectory(name);
    if (standard) return standard;
    const source = resolve(SKILLS_ROOT, name);
    if (!isInside(SKILLS_ROOT, source) || !existsSync(source) || !lstatSync(source).isDirectory()) {
      throw new Error('Installed Skill not found');
    }
    assertInside(SKILLS_ROOT, realpathSync(source));
    return source;
  }

  function makeTreeReadOnly(root) {
    if (IS_WIN) return;
    const entry = lstatSync(root);
    if (entry.isSymbolicLink()) throw new Error('Installed Skill packages must not contain symbolic links');
    if (entry.isDirectory()) {
      for (const child of readdirSync(root)) makeTreeReadOnly(join(root, child));
      chmodSync(root, 0o555);
    } else if (entry.isFile()) {
      chmodSync(root, 0o444);
    }
  }

  function makeTreeRemovable(root) {
    if (IS_WIN || !existsSync(root)) return;
    const entry = lstatSync(root);
    if (entry.isDirectory()) {
      chmodSync(root, 0o755);
      for (const child of readdirSync(root)) makeTreeRemovable(join(root, child));
    } else if (entry.isFile()) {
      chmodSync(root, 0o644);
    }
  }

  function parseSkillInstallPath(value) {
    const installPath = String(value ?? '').trim();
    if (!installPath || !/^[a-z0-9_.-]+$/i.test(installPath) || installPath === '.' || installPath === '..') {
      throw new Error('Invalid Skill install path');
    }
    return installPath;
  }

  /** 列出工作区根目录下已有的会话目录；createPublic 为 true 时额外保证公共工作区存在。 */
  function listWorkspaceBases(createPublic) {
    if (createPublic) {
      mkdirSync(RESOLVED_WORKSPACE_ROOT, { recursive: true });
      mkdirSync(PUBLIC_WORKSPACE, { recursive: true });
    } else if (!existsSync(RESOLVED_WORKSPACE_ROOT)) {
      return [];
    }
    const bases = [];
    for (const entry of readdirSync(RESOLVED_WORKSPACE_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SESSION_DIR_RE.test(entry.name)) continue;
      bases.push(join(RESOLVED_WORKSPACE_ROOT, entry.name));
    }
    if (createPublic && !bases.includes(PUBLIC_WORKSPACE)) bases.push(PUBLIC_WORKSPACE);
    return bases;
  }

  function mountSkillIntoBase(base, source, installPath) {
    ensureSessionBase(base);
    const skillsDir = join(base, 'skills');
    const target = join(skillsDir, installPath);
    mkdirSync(skillsDir, { recursive: true });
    if (existsSync(target)) {
      if (lstatSync(target).isSymbolicLink()) rmSync(target, { force: true });
      else {
        makeTreeRemovable(target);
        rmSync(target, { recursive: true, force: true });
      }
    }
    try {
      cpSync(source, target, { recursive: true, dereference: false, errorOnExist: true });
      makeTreeReadOnly(target);
    } catch (error) {
      if (existsSync(target)) {
        makeTreeRemovable(target);
        rmSync(target, { recursive: true, force: true });
      }
      throw error;
    }
  }

  function unmountSkillFromBase(base, installPath) {
    const skillsDir = join(base, 'skills');
    const target = join(skillsDir, installPath);
    if (!isInside(skillsDir, target)) throw new Error('Invalid Skill install path');
    let entry;
    try {
      entry = lstatSync(target);
    } catch {
      return false;
    }
    if (entry.isSymbolicLink()) {
      rmSync(target, { force: true });
    } else {
      makeTreeRemovable(target);
      rmSync(target, { recursive: true, force: true });
    }
    return true;
  }

  // ---- HTTP 服务 ----
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const suppliedToken = req.headers['x-command-service-token'];
    const tokenMatches = typeof suppliedToken === 'string'
      && suppliedToken.length === SERVICE_TOKEN.length
      && timingSafeEqual(Buffer.from(suppliedToken), Buffer.from(SERVICE_TOKEN));
    if (!tokenMatches) {
      res.writeHead(401);
      res.end(JSON.stringify({ ok: false, message: 'unauthorized' }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(404);
      res.end(JSON.stringify({ ok: false, message: 'not found' }));
      return;
    }

    if (req.url === '/exec' && !capabilities.shell) {
      res.writeHead(501);
      res.end(JSON.stringify({ ok: false, code: 'shell_unavailable', message: 'Shell execution is not available in this runtime' }));
      return;
    }

    if (req.url === '/approve') {
      const suppliedApprovalToken = req.headers['x-command-approval-token'];
      const approvalTokenMatches = typeof suppliedApprovalToken === 'string'
        && suppliedApprovalToken.length === APPROVAL_TOKEN.length
        && timingSafeEqual(Buffer.from(suppliedApprovalToken), Buffer.from(APPROVAL_TOKEN));
      if (!approvalTokenMatches) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, message: 'approval unauthorized' }));
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 16 * 1024) {
        res.writeHead(413);
        res.end(JSON.stringify({ ok: false, message: 'body too large' }));
        return;
      }
      try {
        const payload = JSON.parse(body);
        const approved = approveConfirmationRequest(payload?.confirmationRequestId);
        res.writeHead(approved ? 200 : 404);
        res.end(JSON.stringify({ ok: approved, message: approved ? undefined : 'confirmation request not found or expired' }));
      } catch {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: 'invalid json' }));
      }
      return;
    }

    // ---- 预览资源端点（仅由 Vite 代理使用） ----
    if (req.url === '/preview_read') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 64 * 1024) {
        res.writeHead(413);
        res.end(JSON.stringify({ ok: false, message: 'body too large' }));
        return;
      }
      try {
        const payload = JSON.parse(body);
        const base = resolveSessionBase(payload?.session);
        const rel = sanitizeWorkspaceRelativePath(payload?.path);
        if (resolvesOutsideSession(rel, base)) throw new Error('Path is outside the workspace');
        const file = resolve(base, rel);
        if (!existsSync(file) || !lstatSync(file).isFile()) throw new Error('File not found');
        assertInside(base, realpathSync(file));
        const content = await readFilePromise(file);
        if (content.length > 8 * 1024 * 1024) throw new Error('Preview file exceeds the 8MB limit');
        res.end(JSON.stringify({ ok: true, content: content.toString('base64') }));
      } catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      }
      return;
    }

    // ---- 真实文件工作区端点（file_read / file_write / file_delete / file_list） ----
    if (req.url === '/file_read' || req.url === '/file_write' || req.url === '/file_write_base64' || req.url === '/file_delete' || req.url === '/file_list') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > (req.url === '/file_write_base64' ? 12 * 1024 * 1024 : 512 * 1024)) {
        res.writeHead(413);
        res.end(JSON.stringify({ ok: false, message: 'body too large' }));
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: 'invalid json' }));
        return;
      }
      try {
        // 会话隔离：同一端点按会话工作目录读写文件（互不影响）
        const base = resolveSessionBase(payload?.session);
        if (req.url === '/file_read') {
          const rawPath = String(payload?.path ?? '').replace(/\\/g, '/').trim();
          if (!rawPath) throw new Error('Invalid path');
          const rel = sanitizeWorkspaceRelativePath(rawPath);
          if (resolvesOutsideSession(rel, base)) {
            throw new Error('Path is outside the workspace');
          }
          const fp = resolve(base, rel);
          // 元信息探测：供前端决定按文本读取还是按图片读取，不返回文件内容。
          if (payload?.meta === true) {
            const meta = probeWorkspaceFileMeta(fp);
            res.end(JSON.stringify({ ok: true, path: rel, ...meta }));
            return;
          }
          const text = await readFileAsync(fp);
          res.end(JSON.stringify({ ok: true, path: rel, content: text.slice(0, MAX_FILE_READ_CHARS) }));
        } else if (req.url === '/file_write' || req.url === '/file_write_base64') {
          const rawPath = String(payload?.path ?? '').replace(/\\/g, '/').trim();
          if (!rawPath) throw new Error('Invalid path');
          const binary = req.url === '/file_write_base64';
          const mode = binary ? 'write' : payload?.mode === 'append' ? 'append' : 'write';
          const content = String(payload?.content ?? '');
          ensureSessionBase(base);
          const rel = sanitizeWorkspaceRelativePath(rawPath);
          if (resolvesOutsideSession(rel, base)) {
            throw new Error('Path is outside the workspace');
          }
          const fp = resolve(base, rel);
          assertWorkspaceWritable(base, fp);
          assertWritableParent(base, dirname(fp));
          mkdirSync(dirname(fp), { recursive: true });
          assertInside(base, realpathSync(dirname(fp)));
          if (existsSync(fp)) assertInside(base, realpathSync(fp));
          const fileContent = binary ? Buffer.from(content, 'base64') : content;
          const bytes = binary ? fileContent.length : Buffer.byteLength(content, 'utf8');
          if (bytes > (binary ? 8 * 1024 * 1024 : MAX_FILE_WRITE_BYTES)) {
            throw new Error(binary ? 'Binary file exceeds the 8MB limit' : `File exceeds the ${MAX_FILE_WRITE_BYTES / 1024}KB limit`);
          }
          if (mode === 'append') {
            const existing = existsSync(fp) ? await readFilePromise(fp, 'utf8') : '';
            await writeFilePromise(fp, existing + content, 'utf8');
          } else {
            await writeFilePromise(fp, fileContent, binary ? undefined : 'utf8');
          }
          res.end(JSON.stringify({ ok: true, path: rel, mode, bytes }));
        } else if (req.url === '/file_delete') {
          const rawPath = String(payload?.path ?? '').replace(/\\/g, '/').trim();
          if (!rawPath) throw new Error('Invalid path');
          const rel = sanitizeWorkspaceRelativePath(rawPath);
          if (resolvesOutsideSession(rel, base)) {
            throw new Error('Path is outside the workspace');
          }
          const fp = resolve(base, rel);
          assertWorkspaceWritable(base, fp);
          if (!existsSync(fp)) throw new Error('File or directory not found');
          const entry = lstatSync(fp);
          if (!entry.isFile() && !entry.isDirectory()) throw new Error('Path is not a file or directory');
          assertInside(base, realpathSync(fp));
          if (entry.isDirectory()) {
            rmSync(fp, { recursive: true, force: false });
          } else {
            await new Promise((resolveDelete, rejectDelete) => {
              unlink(fp, (err) => (err ? rejectDelete(err) : resolveDelete()));
            });
          }
          res.end(JSON.stringify({ ok: true, path: rel }));
        } else {
          // file_list：返回会话工作目录内的相对路径（分组目录）
          const files = [];
          await walkWorkspace(base, '', files);
          files.sort();
          const sliced = files.slice(0, MAX_LIST_ENTRIES);
          res.end(JSON.stringify({ ok: true, files: sliced, truncated: files.length > MAX_LIST_ENTRIES }));
        }
      } catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      }
      return;
    }

    if (['/skill_mount', '/skill_mount_all', '/skill_unmount', '/skill_unmount_all'].includes(req.url)) {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 64 * 1024) {
        res.writeHead(413);
        res.end(JSON.stringify({ ok: false, message: 'body too large' }));
        return;
      }
      try {
        const payload = JSON.parse(body);
        const installPath = parseSkillInstallPath(payload?.installPath);
        const unmount = req.url.startsWith('/skill_unmount');
        const all = req.url.endsWith('_all');
        if (unmount) {
          const bases = all ? listWorkspaceBases(false) : [resolveSessionBase(payload?.session)];
          const removed = bases.filter((base) => unmountSkillFromBase(base, installPath)).length;
          res.end(JSON.stringify({ ok: true, ...(all ? { removed } : {}) }));
        } else {
          const source = resolveInstalledSkill(installPath);
          const bases = all ? listWorkspaceBases(true) : [resolveSessionBase(payload?.session)];
          for (const base of bases) mountSkillIntoBase(base, source, installPath);
          res.end(JSON.stringify({ ok: true, path: `skills/${installPath}`, ...(all ? { sessions: bases.length } : {}) }));
        }
      } catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      }
      return;
    }

    if (req.url === '/workspace_open') {
      if (!capabilities.workspaceOpen) {
        res.writeHead(501);
        res.end(JSON.stringify({ ok: false, code: 'workspace_open_unavailable', message: 'Opening the workspace is not available in this runtime' }));
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 64 * 1024) {
        res.writeHead(413);
        res.end(JSON.stringify({ ok: false, message: 'body too large' }));
        return;
      }
      try {
        const payload = JSON.parse(body);
        const base = resolveSessionBase(payload?.session);
        ensureSessionBase(base);
        const command = IS_WIN ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
        execFile(command, [base], (error) => {
          if (error) console.warn(`[command-service] failed to open workspace: ${error.message}`);
        });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      }
      return;
    }

    // ---- 会话工作目录生命周期：对话创建时预建目录、删除对话时清理目录 ----
    // session_create：幂等，目录已存在则无操作；session_delete：递归删除并忽略不存在。
    // 必须带合法会话工作目录（resolveSessionBase 已拦截 .. / 绝对路径 / 非法字符）。
    if (req.url === '/session_create' || req.url === '/session_delete') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 64 * 1024) {
        res.writeHead(413);
        res.end(JSON.stringify({ ok: false, message: 'body too large' }));
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: 'invalid json' }));
        return;
      }
      try {
        const base = resolveSessionBase(payload?.session);
        if (req.url === '/session_create') {
          ensureSessionBase(base);
        } else {
          if (base === PUBLIC_WORKSPACE) throw new Error('The public workspace cannot be deleted');
          makeTreeRemovable(join(base, 'skills'));
          rmSync(base, { recursive: true, force: true });
        }
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      }
      return;
    }

    if (req.url !== '/exec') {
      res.writeHead(404);
      res.end(JSON.stringify({ ok: false, message: 'not found' }));
      return;
    }

    let body = '';
    for await (const chunk of req) body += chunk;
    if (body.length > 64 * 1024) {
      res.writeHead(413);
      res.end(JSON.stringify({ ok: false, message: 'body too large' }));
      return;
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400);
      res.end(JSON.stringify({ ok: false, message: 'invalid json' }));
      return;
    }
    const script = String(payload?.script ?? '');
    // 会话隔离：shell 命令在会话工作目录（cwd）下执行；自动创建目录
    let sessionBase;
    try {
      sessionBase = resolveSessionBase(payload?.session);
    } catch (e) {
      res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      return;
    }
    ensureSessionBase(sessionBase);
    sessionBase = realpathSync(sessionBase);

    let skillDir = null;
    try {
      if (payload?.skillInstallPath !== undefined && payload?.skillInstallPath !== null) {
        const installPath = String(payload.skillInstallPath).trim();
        resolveInstalledSkill(installPath);
        const mounted = join(sessionBase, 'skills', installPath);
        if (!existsSync(mounted) || !lstatSync(mounted).isDirectory()) throw new Error('Skill is not mounted in this session workspace');
        const realMounted = realpathSync(mounted);
        if (!isInside(join(sessionBase, 'skills'), realMounted)) throw new Error('Invalid Skill execution context');
        skillDir = realMounted;
      }
    } catch (e) {
      res.end(JSON.stringify({ ok: false, message: String((e && e.message) || e) }));
      return;
    }

    const executionId = randomBytes(16).toString('hex');
    const executionTmp = join(sessionBase, '.tmp', executionId);
    mkdirSync(executionTmp, { recursive: true });
    const variables = {
      WORKSPACE: sessionBase,
      TMPDIR: executionTmp,
      SKILLS_DIR: join(sessionBase, 'skills'),
      SKILL_DIR: skillDir,
    };
    const confirmationOperation = JSON.stringify([script, skillDir]);

    // 校验：非白名单命令只能凭服务端签发、绑定脚本、会话与 Skill 上下文的一次性票据执行。
    let check = validateScript(script, sessionBase, variables);
    if (check?.needConfirmReason) {
      if (!consumeApprovedConfirmation(payload?.confirmationRequestId, confirmationOperation, sessionBase)) {
        const confirmationRequestId = issueConfirmationRequest(confirmationOperation, sessionBase);
        rmSync(executionTmp, { recursive: true, force: true });
        res.end(JSON.stringify({
          ok: false,
          needConfirm: true,
          confirmationReason: check.needConfirmReason,
          confirmationRequestId,
          confirmationExpiresInMs: CONFIRMATION_TTL_MS,
          message: 'The script contains a non-allowlisted command and requires user confirmation',
        }));
        return;
      }
      check = null;
    }
    if (check) {
      rmSync(executionTmp, { recursive: true, force: true });
      res.end(JSON.stringify({ ok: false, message: check }));
      return;
    }

    const outputs = [];
    try {
      const { commands, operators } = parseCommandLine(script);
      let currentDirectory = sessionBase;
      let lastCode = 0;
      let lastError = '';
      for (let i = 0; i < commands.length; i++) {
        const previousOperator = operators[i - 1];
        if ((previousOperator === '&&' && lastCode !== 0) || (previousOperator === '||' && lastCode === 0)) continue;
        const parsed = parseCommandGroup(commands[i], variables);
        if (parsed.length === 1 && parsed[0].cmd === 'cd') {
          try {
            currentDirectory = resolveCdTarget(currentDirectory, parsed[0].args, sessionBase);
            lastCode = 0;
            lastError = '';
          } catch (error) {
            lastCode = 1;
            lastError = error.message;
            outputs.push(lastError);
          }
          continue;
        }
        const result = await runCommandGroup(commands[i], currentDirectory, variables, executionTmp);
        lastCode = result.code;
        lastError = result.stderr || (lastCode !== 0 ? `Exit code ${lastCode}` : '');
        if (result.stdout) outputs.push(result.stdout.trimEnd());
        if (result.stderr) outputs.push(result.stderr.trimEnd());
      }
      if (lastCode !== 0) throw new Error(lastError);
    } catch (e) {
      res.end(JSON.stringify({ ok: false, message: `${(e).message}` }));
      return;
    } finally {
      rmSync(executionTmp, { recursive: true, force: true });
    }
    res.end(JSON.stringify({ ok: true, output: outputs.join('\n').slice(0, MAX_OUTPUT) }));
  });

  // ---- 校验与执行 ----
  /**
   * 返回 null → 全部命令均在白名单；'NEED_CONFIRM' → 至少一个命令不在白名单；字符串 → 拒绝原因
   */
  function extractPathCandidate(value) {
    if (!value || value === '-') return null;
    let candidate = value;
    if (value.startsWith('-')) {
      const equalsIndex = value.indexOf('=');
      const traversalIndex = value.indexOf('..');
      const absoluteIndex = value.indexOf('/');
      const pathIndex = equalsIndex >= 0
        ? equalsIndex + 1
        : traversalIndex >= 0
          ? traversalIndex
          : absoluteIndex >= 0
            ? absoluteIndex
            : -1;
      if (pathIndex < 0) return null;
      candidate = value.slice(pathIndex);
    }
    return candidate || null;
  }

  /** Only the platform null device may be used outside the workspace, and only as a redirect sink. */
  function isNullDeviceSink(value) {
    const candidate = extractPathCandidate(value);
    if (!candidate) return false;
    const normalized = candidate.replace(/\\/g, '/').trim();
    return IS_WIN ? normalized.toUpperCase() === 'NUL' : normalized === '/dev/null';
  }

  function redirectWritePath(value, currentDirectory) {
    return isNullDeviceSink(value) ? (IS_WIN ? 'NUL' : '/dev/null') : resolve(currentDirectory, value);
  }

  function resolvesOutsideSession(value, sessionBase, currentDirectory = sessionBase) {
    const candidate = extractPathCandidate(value);
    if (!candidate) return false;
    const target = resolve(currentDirectory, candidate);
    if (!isInside(sessionBase, target)) return true;

    try {
      const realBase = realpathSync(sessionBase);
      const relativeTarget = target.slice(sessionBase.length).split(sep).filter(Boolean);
      let resolvedPrefix = realBase;
      let symlinkHops = 0;
      for (const part of relativeTarget) {
        const next = join(resolvedPrefix, part);
        try {
          if (lstatSync(next).isSymbolicLink()) {
            resolvedPrefix = resolve(dirname(next), readlinkSync(next));
          } else {
            resolvedPrefix = next;
          }
        } catch {
          resolvedPrefix = next;
        }
        if (!isInside(realBase, resolvedPrefix)) return true;
        while (true) {
          try {
            if (!lstatSync(resolvedPrefix).isSymbolicLink()) break;
            if (++symlinkHops > 40) return true;
            resolvedPrefix = resolve(dirname(resolvedPrefix), readlinkSync(resolvedPrefix));
            if (!isInside(realBase, resolvedPrefix)) return true;
          } catch {
            break;
          }
        }
      }
      return false;
    } catch {
      return true;
    }
  }

  function operandsAfterOptions(args, optionsWithValues = new Set()) {
    const operands = [];
    let optionsEnded = false;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (!optionsEnded && arg === '--') {
        optionsEnded = true;
        continue;
      }
      if (!optionsEnded && arg.startsWith('-') && arg !== '-') {
        const option = arg.split('=', 1)[0];
        if (!arg.includes('=') && optionsWithValues.has(option)) index += 1;
        continue;
      }
      operands.push(arg);
    }
    return operands;
  }

  /** cp / mv / install / ln 共用的操作数提取：识别 -t/--target-directory 及其嵌入式形态。 */
  function cpLikeOperands(args) {
    let targetDirectory = null;
    const operands = [];
    let optionsEnded = false;
    for (let index = 0; index < args.length; index++) {
      const arg = args[index];
      if (!optionsEnded && arg === '--') {
        optionsEnded = true;
        continue;
      }
      if (!optionsEnded && (arg === '-t' || arg === '--target-directory')) {
        targetDirectory = args[index + 1] ?? null;
        index += 1;
        continue;
      }
      if (!optionsEnded && arg.startsWith('--target-directory=')) {
        targetDirectory = arg.slice('--target-directory='.length);
        continue;
      }
      if (!optionsEnded && arg.startsWith('-t') && arg.length > 2) {
        targetDirectory = arg.slice(2);
        continue;
      }
      if (!optionsEnded && arg.startsWith('-') && arg !== '-') continue;
      operands.push(arg);
    }
    return { targetDirectory, operands };
  }

  function shellWriteTargets(command, args) {
    if (command === 'touch') {
      return operandsAfterOptions(args, new Set(['-d', '--date', '-r', '--reference', '-t']));
    }
    if (command === 'mkdir') {
      return operandsAfterOptions(args, new Set(['-m', '--mode', '-Z', '--context']));
    }
    if (command === 'tee') return operandsAfterOptions(args);
    if (command === 'uniq') {
      const operands = operandsAfterOptions(args, new Set([
        '-f', '--skip-fields', '-s', '--skip-chars', '-w', '--check-chars',
      ]));
      return operands.length > 1 ? [operands[1]] : [];
    }
    if (command === 'xxd') {
      const operands = operandsAfterOptions(args, new Set([
        '-a', '-c', '-cols', '-g', '-groupsize', '-l', '-len', '-o', '-s', '-seek',
      ]));
      return operands.length > 1 ? [operands[1]] : [];
    }
    // cp / install：只写目标位（-t 目录或最后一个操作数）
    if (command === 'cp' || command === 'install') {
      const { targetDirectory, operands } = cpLikeOperands(args);
      if (targetDirectory) return [targetDirectory];
      return operands.length > 1 ? [operands.at(-1)] : [];
    }
    // mv 会删除源文件，因此源与目标都按写目标校验（源越界同样直接拒绝）
    if (command === 'mv') {
      const { targetDirectory, operands } = cpLikeOperands(args);
      return targetDirectory ? [...operands, targetDirectory] : operands;
    }
    if (command === 'ln') {
      const { targetDirectory, operands } = cpLikeOperands(args);
      if (targetDirectory) return [targetDirectory];
      return operands.length > 1 ? [operands.at(-1)] : [];
    }
    // 以下均为非白名单的已知改动型命令：路径校验必须照常生效，越界直接拒绝而非进入确认通道。
    if (command === 'rm' || command === 'rmdir') return operandsAfterOptions(args);
    if (command === 'shred') {
      return operandsAfterOptions(args, new Set(['-s', '--size', '-n', '--iterations']));
    }
    if (command === 'truncate') {
      return operandsAfterOptions(args, new Set(['-s', '--size']));
    }
    if (command === 'chmod' || command === 'chown' || command === 'chgrp') {
      return operandsAfterOptions(args, new Set(['--reference']));
    }
    if (command === 'dd') return args;
    return [];
  }

  function shellReadTargets(command, args) {
    if (['ls', 'du', 'stat', 'file', 'basename', 'dirname', 'sha256sum', 'md5sum', 'cksum', 'sum', 'ffprobe'].includes(command)) {
      return operandsAfterOptions(args);
    }
    if (['cat', 'head', 'tail', 'wc', 'od', 'hexdump', 'strings', 'cut'].includes(command)) {
      return operandsAfterOptions(args, new Set(['-n', '-c', '-s', '-w', '-f', '--fields']));
    }
    if (command === 'uniq') {
      const operands = operandsAfterOptions(args, new Set([
        '-f', '--skip-fields', '-s', '--skip-chars', '-w', '--check-chars',
      ]));
      return operands.length > 0 ? [operands[0]] : [];
    }
    if (command === 'xxd') {
      const operands = operandsAfterOptions(args, new Set([
        '-a', '-c', '-cols', '-g', '-groupsize', '-l', '-len', '-o', '-s', '-seek',
      ]));
      return operands.length > 0 ? [operands[0]] : [];
    }
    if (command === 'grep') {
      const operands = operandsAfterOptions(args, new Set([
        '-e', '--regexp', '-f', '--file', '-m', '--max-count', '-A', '-B', '-C',
      ]));
      return operands.length > 1 ? operands.slice(1) : [];
    }
    if (command === 'tr') return [];
    if (command === 'diff' || command === 'cmp') {
      const operands = operandsAfterOptions(args);
      return operands.slice(0, 2);
    }
    if (command === 'cp' || command === 'install') {
      const { targetDirectory, operands } = cpLikeOperands(args);
      if (targetDirectory) return operands;
      return operands.length > 1 ? operands.slice(0, -1) : [];
    }
    if (command === 'jq') {
      const operands = operandsAfterOptions(args, new Set([
        '-f', '--from-file', '-L',
      ]));
      if (operands.length === 0) return [];
      if (operands.length === 1) return [];
      return operands.slice(1);
    }
    return [];
  }

  function resolveCdTarget(currentDirectory, args, sessionBase) {
    if (args.length !== 1 || !args[0]) throw new Error('cd requires exactly one directory');
    const target = resolve(currentDirectory, args[0]);
    if (!isInside(sessionBase, target) || resolvesOutsideSession(args[0], sessionBase, currentDirectory)) {
      throw new Error('cd target must stay within the current session workspace');
    }
    if (!existsSync(target) || !lstatSync(target).isDirectory()) throw new Error(`cd: no such directory: ${args[0]}`);
    const realTarget = realpathSync(target);
    if (!isInside(realpathSync(sessionBase), realTarget)) throw new Error('cd target must stay within the current session workspace');
    return realTarget;
  }

  const SKILLS_CLI_MUTATIONS = new Set(['add', 'remove', 'update', 'install', 'sync']);

  /**
   * 识别 npx / npm exec / pnpm dlx 等对 skills CLI 的调用。
   * 沙箱的 HOME 和会话工作区都是隔离的，直接安装不会进入 Tavern Harness 扫描的目录。
   */
  function skillsCliSubcommand(cmd, args) {
    const executable = basename(cmd).toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
    const tokens = args.map((arg) => String(arg));
    let commandTokens;
    if (executable === 'skills') {
      return tokens.find((token) => token !== '--' && !token.startsWith('-')) ?? null;
    }
    if (executable === 'npx' || executable === 'bunx') {
      commandTokens = tokens;
    } else if (['npm', 'pnpm', 'yarn', 'bun'].includes(executable)) {
      const execIndex = tokens.findIndex((token) => token === 'exec' || token === 'x' || token === 'dlx');
      if (execIndex < 0) return null;
      commandTokens = tokens.slice(execIndex + 1);
    } else {
      return null;
    }
    const skillsIndex = commandTokens.findIndex((token) => /^(?:\.\/)?skills(?:@[^/]+)?$/.test(token));
    if (skillsIndex < 0) return null;
    return commandTokens.slice(skillsIndex + 1).find((token) => token !== '--' && !token.startsWith('-')) ?? null;
  }

  function validateScript(script, sessionBase, variables) {
    if (script.length > MAX_SCRIPT_CHARS) return 'Script exceeds 8,000 characters';
    let groups;
    try {
      groups = parseCommandLine(script).commands.map((group) => parseCommandGroup(group, variables));
    } catch (e) {
      return e.message;
    }
    if (groups.length === 0) return 'Script is empty';
    let commandCount = 0;
    let hasNonAllowlistedCommand = false;
    let hasExternalWrite = false;
    let hasExternalRead = false;
    let hasExternalPath = false;
    let currentDirectory = sessionBase;
    for (const commands of groups) {
      commandCount += commands.length;
      if (commandCount > MAX_LINES) return 'Script contains more than 20 commands';
      // 管道形状错误必须在执行任何命令之前拒绝，否则前面的命令已产生副作用。
      if (commands.some((command, index) => command.input && index !== 0)) {
        return 'Input redirection is only supported for the first pipeline command';
      }
      if (commands.some((command, index) => command.output && index !== commands.length - 1)) {
        return 'Output redirection is only supported for the last pipeline command';
      }
      if (commands.some((command) => command.cmd === 'cd')) {
        if (commands.length !== 1) return 'cd cannot be used in a pipeline';
        const [command] = commands;
        if (command.input || command.output || command.errorOutput || command.mergeErrorToOutput) {
          return 'cd does not support redirection';
        }
        try {
          currentDirectory = resolveCdTarget(currentDirectory, command.args, sessionBase);
        } catch (error) {
          return error.message;
        }
        continue;
      }
      for (const command of commands) {
        const { cmd, args, input, output, errorOutput } = command;
        const skillsCommand = skillsCliSubcommand(cmd, args);
        if (skillsCommand && SKILLS_CLI_MUTATIONS.has(skillsCommand)) {
          return 'Do not run the skills CLI in the sandbox shell: its HOME and workspace are isolated from the real Skill directories. Use the install_skill or uninstall_skill tool instead, or ask the user to run the command on the host.';
        }
        // `command -v/-V` 只查询命令是否存在（不执行、无副作用），不需要确认。
        if (command.builtin !== 'command-query' && !SHELL_ALLOWED_REAL.has(cmd)) hasNonAllowlistedCommand = true;
        const commandWriteTargets = shellWriteTargets(cmd, args);
        const redirectWriteTargets = [...(output ? [output.path] : []), ...(errorOutput ? [errorOutput.path] : [])];
        if (
          commandWriteTargets.some((arg) => resolvesOutsideSession(arg, sessionBase, currentDirectory))
          || redirectWriteTargets.some((arg) => !isNullDeviceSink(arg) && resolvesOutsideSession(arg, sessionBase, currentDirectory))
        ) {
          hasExternalWrite = true;
        }
        const workspaceWriteTargets = [...commandWriteTargets, ...redirectWriteTargets.filter((arg) => !isNullDeviceSink(arg))]
          .map((arg) => extractPathCandidate(arg))
          .filter(Boolean)
          .map((arg) => resolve(currentDirectory, arg));
        if (workspaceWriteTargets.some((target) => isSkillMountPath(sessionBase, target))) {
          return 'Mounted Skill files are read-only';
        }
        const readTargets = [...shellReadTargets(cmd, args), ...(input ? [input] : [])];
        if (readTargets.some((arg) => resolvesOutsideSession(arg, sessionBase, currentDirectory))) {
          hasExternalRead = true;
        }
        if ([cmd, ...args].some((arg) => resolvesOutsideSession(arg, sessionBase, currentDirectory))) {
          hasExternalPath = true;
        }
      }
    }
    if (hasExternalRead) return 'Script read paths must stay within the current session workspace';
    if (hasExternalWrite) return 'Script write paths must stay within the current session workspace';
    if (hasExternalPath) return 'Script paths must stay within the current session workspace';
    if (hasNonAllowlistedCommand) return { needConfirmReason: 'non_allowlisted' };
    return null;
  }

  function commandPath(cmd) {
    const trustedPath = SHELL_ALLOWED_REAL.has(cmd) ? TRUSTED_COMMAND_PATHS.get(cmd) : null;
    if (SHELL_ALLOWED_REAL.has(cmd) && !trustedPath) {
      throw new Error(`Allowlisted command ${cmd} is unavailable in a trusted system directory`);
    }
    return trustedPath ?? cmd;
  }

  /**
   * PATH 中是否存在可执行文件。Android 的 exec 对“找不到命令”也返回
   * EACCES（不是 ENOENT），据此可以把这种最常见的失败与真正的权限问题区分开。
   */
  function findExecutableOnPath(cmd) {
    if (cmd.includes('/') || cmd.includes('\\')) return null;
    const names = IS_WIN ? [`${cmd}.exe`, cmd] : [cmd];
    for (const dir of (SPAWN_ENV.PATH ?? '').split(delimiter)) {
      if (!dir) continue;
      for (const name of names) {
        const candidate = join(dir, name);
        try {
          const entry = statSync(candidate);
          if (!entry.isFile()) continue;
          if (!IS_WIN && (entry.mode & 0o111) === 0) continue;
          return candidate;
        } catch { /* not in this directory */ }
      }
    }
    return null;
  }

  function killChild(child) {
    try {
      if (IS_WIN) {
        const killed = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        if (killed.error || killed.status !== 0) child.kill('SIGKILL');
      } else {
        process.kill(-child.pid, 'SIGKILL');
      }
    } catch { /* ignore */ }
  }

  function runCommandGroup(group, currentDirectory, variables, executionTmp) {
    // 管道形状（< 只能在首段、> 只能在末段）已由 validateScript 保证。
    const commands = parseCommandGroup(group, variables);

    return new Promise((resolveResult, reject) => {
      const children = [];
      const input = commands[0].input
        ? createReadStream(resolve(currentDirectory, commands[0].input))
        : null;
      const last = commands.at(-1);
      const output = last.output
        ? createWriteStream(redirectWritePath(last.output.path, currentDirectory), { flags: last.output.append ? 'a' : 'w' })
        : null;
      /** 每段各自的 2> / 2>> 目标；中间段的 stderr 写入文件后不再进入后续段。 */
      const errorSinks = new Set();
      let stdout = '';
      let stderr = '';
      let settled = false;
      let childrenClosed = 0;
      /** 尚未写完的重定向目标（stdout 或某段的 stderr 文件）。 */
      let pendingWrites = 0;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input?.destroy();
        output?.destroy();
        for (const sink of errorSinks) sink.destroy();
        if (error) {
          children.forEach(killChild);
          reject(error);
        } else {
          resolveResult({
            code: children.at(-1)?.exitCode ?? 1,
            stdout,
            stderr: stderr.trim(),
          });
        }
      };
      /** 所有子进程退出且重定向文件都写完后再返回，避免读到只落盘一半的结果。 */
      const resolveAfterFlush = () => {
        if (!settled && childrenClosed === commands.length && pendingWrites === 0) finish(null);
      };
      const trackWrite = (stream) => {
        if (!stream) return;
        pendingWrites += 1;
        stream.on('finish', () => {
          pendingWrites -= 1;
          resolveAfterFlush();
        });
      };
      const timer = setTimeout(() => finish(new Error(`Command timed out (${CMD_TIMEOUT_MS}ms)`)), CMD_TIMEOUT_MS);

      input?.on('error', (error) => finish(new Error(`Failed to read input: ${error.message}`)));
      output?.on('error', (error) => finish(new Error(`Failed to write output: ${error.message}`)));
      trackWrite(output);

      try {
        for (const command of commands) {
          const stderrSink = command.errorOutput
            ? createWriteStream(redirectWritePath(command.errorOutput.path, currentDirectory), { flags: command.errorOutput.append ? 'a' : 'w' })
            : null;
          if (stderrSink) {
            stderrSink.on('error', (error) => finish(new Error(`Failed to write standard error: ${error.message}`)));
            errorSinks.add(stderrSink);
            trackWrite(stderrSink);
          }
          let spawnCommand;
          let spawnArgs;
          if (command.builtin === 'command-query') {
            if (!TRUSTED_SHELL) {
              finish(new Error('command -v is unavailable: no trusted shell was found'));
              return;
            }
            const flag = command.queryFlag === '-V' ? '-V' : '-v';
            const queryLine = `command ${command.queryUsesDefaultPath ? '-p ' : ''}${flag} -- "$name"`;
            const queryScript = [
              'status=0',
              'for name in "$@"; do',
              `  if ${queryLine}; then :; else status=1; fi`,
              'done',
              'exit "$status"',
            ].join('\n');
            spawnCommand = TRUSTED_SHELL;
            spawnArgs = ['-c', queryScript, 'command', ...command.queryNames];
          } else {
            spawnCommand = commandPath(command.cmd);
            spawnArgs = command.args;
          }
          const child = spawn(spawnCommand, spawnArgs, {
            cwd: currentDirectory,
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...SPAWN_ENV, TMPDIR: executionTmp },
            detached: !IS_WIN,
          });
          children.push(child);
          child.on('error', (error) => {
            const missing = (error.code === 'ENOENT' || error.code === 'EACCES')
              && command.builtin !== 'command-query'
              && !SHELL_ALLOWED_REAL.has(command.cmd)
              && !findExecutableOnPath(command.cmd);
            finish(new Error(
              missing
                ? `Failed to execute ${command.cmd}: command not found or not executable (${error.message})`
                : `Failed to execute ${command.cmd}: ${error.message}`,
            ));
          });
          if (stderrSink) {
            child.stderr.pipe(stderrSink);
          } else if (!command.mergeErrorToOutput) {
            child.stderr.on('data', (data) => {
              stderr += data;
              if (stderr.length > MAX_OUTPUT) child.stderr.pause();
            });
          }
          child.on('close', () => {
            childrenClosed += 1;
            resolveAfterFlush();
          });
        }
        for (let index = 0; index < children.length - 1; index++) {
          const current = children[index];
          const next = children[index + 1];
          if (commands[index].mergeErrorToOutput) {
            const merged = new PassThrough();
            current.stdout.pipe(merged, { end: false });
            current.stderr.pipe(merged);
            merged.pipe(next.stdin);
          } else {
            current.stdout.pipe(next.stdin);
          }
        }
        if (input) input.pipe(children[0].stdin);
        else children[0].stdin.end();
        if (output) {
          children.at(-1).stdout.pipe(output, { end: !last.mergeErrorToOutput });
          if (last.mergeErrorToOutput) children.at(-1).stderr.pipe(output);
        } else {
          children.at(-1).stdout.on('data', (data) => {
            stdout += data;
            if (stdout.length > MAX_OUTPUT) children.at(-1).stdout.pause();
          });
          if (last.mergeErrorToOutput) {
            children.at(-1).stderr.on('data', (data) => {
              stdout += data;
              if (stdout.length > MAX_OUTPUT) children.at(-1).stderr.pause();
            });
          }
        }
      } catch (error) {
        finish(error);
      }
    });
  }

  // ---- 真实工作区文件工具 ----
  function readFileAsync(p) {
    return new Promise((resolve, reject) => {
      readFile(p, 'utf8', (err, data) => (err ? reject(new Error('File not found')) : resolve(data)));
    });
  }
  /** 读取文件头判断类别与图片类型（供 file_read 元信息探测）。 */
  function probeWorkspaceFileMeta(p) {
    const stats = statSync(p);
    if (!stats.isFile()) throw new Error('File not found');
    const headLength = Math.min(4096, stats.size);
    const head = Buffer.alloc(headLength);
    if (headLength > 0) {
      const fd = openSync(p, 'r');
      try {
        readSync(fd, head, 0, headLength, 0);
      } finally {
        closeSync(fd);
      }
    }
    const mime = sniffWorkspaceImageMime(head);
    if (mime) return { kind: 'image', mime, size: stats.size };
    if (head.includes(0)) return { kind: 'binary', mime: 'application/octet-stream', size: stats.size };
    try {
      const sample = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(sample)) {
        return { kind: 'binary', mime: 'application/octet-stream', size: stats.size };
      }
    } catch {
      return { kind: 'binary', mime: 'application/octet-stream', size: stats.size };
    }
    return { kind: 'text', mime: 'text/plain', size: stats.size };
  }
  function sniffWorkspaceImageMime(bytes) {
    const starts = (signature) => bytes.length >= signature.length
      && signature.every((value, index) => bytes[index] === value);
    if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
    if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
    if (starts([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return 'image/gif';
    if (starts([0x52, 0x49, 0x46, 0x46]) && bytes.length >= 12
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    return null;
  }
  function readFilePromise(p, enc) {
    return new Promise((resolve, reject) => {
      if (enc === undefined) readFile(p, (err, data) => (err ? reject(err) : resolve(data)));
      else readFile(p, enc, (err, data) => (err ? reject(err) : resolve(data)));
    });
  }
  function writeFilePromise(p, data, enc) {
    return new Promise((resolve, reject) => {
      writeFile(p, data, enc, (err) => (err ? reject(err) : resolve()));
    });
  }
  /** 递归收集工作区相对文件路径（仅文件） */
  function readdirPromise(p) {
    return new Promise((resolve, reject) => {
      readdir(p, { withFileTypes: true }, (err, ents) => (err ? reject(err) : resolve(ents)));
    });
  }
  async function walkWorkspace(dir, prefix, out) {
    let entries;
    try {
      entries = await readdirPromise(dir);
    } catch {
      return; // 目录不存在 → 空
    }
    for (const ent of entries) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      const full = join(dir, ent.name);
      try {
        if (ent.isDirectory()) {
          await walkWorkspace(full, rel, out);
        } else if (ent.isFile()) {
          out.push(rel);
        }
      } catch { /* 跳过无权限项 */ }
    }
  }

    // ---- 锁文件 + 启动 ----
    // 确保工作区根目录存在
    mkdirSync(WORKSPACE_ROOT, { recursive: true });
    await new Promise((resolveListen, rejectListen) => {
      const onError = (error) => {
        server.off('listening', onListening);
        rejectListen(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolveListen();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(PORT, '127.0.0.1');
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Sandbox server did not bind a TCP port');
    if (LOCK_FILE) writeFileSync(LOCK_FILE, String(address.port));
    console.log(`[sandbox-server] listening on http://127.0.0.1:${address.port}${LOCK_FILE ? ` (lock: ${LOCK_FILE})` : ''}`);
    console.log(`[sandbox-server] workspace: ${WORKSPACE_ROOT}`);

    let closePromise = null;
    const close = () => {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        await new Promise((resolveClose) => {
          server.close(() => resolveClose());
          server.closeAllConnections?.();
        });
        process.off('exit', cleanupSandboxEnv);
        cleanupSandboxEnv();
        pendingConfirmations.clear();
      })();
      return closePromise;
    };
    return { server, port: address.port, workspaceRoot: WORKSPACE_ROOT, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const started = await startSandboxServer({
      port: process.argv[2] ? Number(process.argv[2]) : undefined,
      env: process.env,
    });
    let shuttingDown = false;
    const onSignal = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      void Promise.race([
        started.close(),
        new Promise((resolveTimeout) => setTimeout(resolveTimeout, 2000).unref()),
      ]).finally(() => process.exit(0));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
