import { SkillServiceError } from './validator.mjs';

const GITHUB_HOST = 'github.com';
const SEGMENT = /^[A-Za-z0-9_.-]+$/;

function validSegments(parts) {
  return parts.length >= 2 && parts.every((part) => SEGMENT.test(part) && part !== '.' && part !== '..');
}

export function normalizeGitHubSkillSource(input) {
  if (typeof input !== 'string' || input.length < 3 || input.length > 2048 || /[\r\n\0]/.test(input)) {
    throw new SkillServiceError('INVALID_SKILL_SOURCE', 'Skill source must be a single GitHub source', 400);
  }
  const source = input.trim();
  if (!source || /\s/.test(source) || source.startsWith('-')) {
    throw new SkillServiceError('INVALID_SKILL_SOURCE', 'Skill source must not contain options, commands, or whitespace', 400);
  }

  let owner;
  let repo;
  let ref = null;
  let subdirectory = '';
  if (source.startsWith('https://')) {
    let url;
    try { url = new URL(source); } catch { throw new SkillServiceError('INVALID_SKILL_SOURCE', 'Invalid GitHub URL', 400); }
    if (url.hostname.toLowerCase() !== GITHUB_HOST || url.username || url.password || url.port || url.search || url.hash) {
      throw new SkillServiceError('INVALID_SKILL_SOURCE', 'Only public github.com HTTPS URLs without credentials or parameters are accepted', 400);
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[1]?.endsWith('.git')) parts[1] = parts[1].slice(0, -4);
    owner = parts[0];
    repo = parts[1];
    if (parts.length > 2) {
      if (parts[2] !== 'tree' || parts.length < 4) throw new SkillServiceError('INVALID_SKILL_SOURCE', 'GitHub URL must point to a repository or tree', 400);
      ref = parts[3];
      subdirectory = parts.slice(4).join('/');
    }
    if (!validSegments([owner, repo, ...(ref ? [ref] : []), ...subdirectory.split('/').filter(Boolean)])) {
      throw new SkillServiceError('INVALID_SKILL_SOURCE', 'GitHub source contains invalid path segments', 400);
    }
  } else {
    const parts = source.split('/');
    if (!validSegments(parts)) throw new SkillServiceError('INVALID_SKILL_SOURCE', 'Use owner/repo[/subdirectory] or a public GitHub HTTPS URL', 400);
    [owner, repo] = parts;
    if (repo.endsWith('.git')) repo = repo.slice(0, -4);
    subdirectory = parts.slice(2).join('/');
  }

  const sourceUri = `https://${GITHUB_HOST}/${owner}/${repo}${subdirectory ? `/tree/${ref || 'HEAD'}/${subdirectory}` : ''}`;
  return { owner, repo, ref, subdirectory, sourceUri };
}

async function fetchJson(url, timeoutMs) {
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tavern-Harness-Skill-Inspector' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', `GitHub returned ${response.status}`, response.status === 404 ? 404 : 502);
  return response.json();
}

async function resolveCommitSha(owner, repo, ref, timeoutMs) {
  const commit = await fetchJson(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`, timeoutMs);
  if (typeof commit.sha !== 'string' || !/^[0-9a-f]{40}$/i.test(commit.sha)) {
    throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', 'GitHub did not return a valid commit SHA', 502);
  }
  return commit.sha.toLowerCase();
}

const MAX_PACKAGE_FILES = 1_000;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_FILE_BYTES = 100 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;
const TEXT_FILE = /\.(?:md|json|txt|ya?ml|js|mjs|cjs|ts|tsx|jsx|py|sh|css|html|xml|svg)$/i;

function packagePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.startsWith('/') || path.includes('\0') || path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new SkillServiceError('INVALID_PATH', `Invalid Skill package path: ${String(path)}`);
  }
  return path;
}

function rawGitHubUrl(owner, repo, commitSha, path) {
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${commitSha}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

async function fetchPackageFile(owner, repo, commitSha, path, timeoutMs) {
  const response = await fetch(rawGitHubUrl(owner, repo, commitSha, path), {
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', `Unable to read ${path} from GitHub (${response.status})`, response.status === 404 ? 404 : 502);
  const fileLimit = TEXT_FILE.test(path) ? MAX_TEXT_FILE_BYTES : MAX_BINARY_FILE_BYTES;
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > fileLimit) throw new SkillServiceError('FILE_TOO_LARGE', `Skill file is too large: ${path}`, 413);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > fileLimit) throw new SkillServiceError('FILE_TOO_LARGE', `Skill file is too large: ${path}`, 413);
  const content = bytes.toString('utf8');
  return Buffer.from(content, 'utf8').equals(bytes)
    ? { path, content }
    : { path, contentBase64: bytes.toString('base64') };
}

export async function fetchGitHubSkillMarkdown(input, options = {}) {
  const normalized = normalizeGitHubSkillSource(input);
  const timeoutMs = options.timeoutMs ?? 10_000;
  let ref = normalized.ref;
  if (!ref) {
    const repository = await fetchJson(`https://api.github.com/repos/${encodeURIComponent(normalized.owner)}/${encodeURIComponent(normalized.repo)}`, timeoutMs);
    if (typeof repository.default_branch !== 'string' || !SEGMENT.test(repository.default_branch)) {
      throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', 'GitHub repository has no valid default branch', 502);
    }
    ref = repository.default_branch;
  }
  const commitSha = await resolveCommitSha(normalized.owner, normalized.repo, ref, timeoutMs);
  const tree = await fetchJson(`https://api.github.com/repos/${encodeURIComponent(normalized.owner)}/${encodeURIComponent(normalized.repo)}/git/trees/${commitSha}?recursive=1`, timeoutMs);
  if (tree?.truncated || !Array.isArray(tree?.tree)) {
    throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', 'GitHub did not return a complete repository tree', 502);
  }
  const prefix = normalized.subdirectory ? `${normalized.subdirectory}/` : '';
  const entries = tree.tree.filter((entry) => typeof entry?.path === 'string' && (entry.path === normalized.subdirectory || entry.path.startsWith(prefix)));
  if (entries.some((entry) => entry.type !== 'blob' && entry.type !== 'tree')) {
    throw new SkillServiceError('INVALID_SOURCE', 'Skill directory may contain only regular files');
  }
  const filesToFetch = entries.filter((entry) => entry.type === 'blob').map((entry) => {
    const path = packagePath(entry.path.slice(prefix.length));
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', `GitHub did not provide a valid size for ${path}`, 502);
    return { path, size: entry.size };
  });
  if (!filesToFetch.some((file) => file.path === 'SKILL.md')) {
    throw new SkillServiceError('MISSING_ENTRY', 'Skill package must contain SKILL.md', 404);
  }
  if (filesToFetch.length > MAX_PACKAGE_FILES) throw new SkillServiceError('INVALID_SOURCE', 'A Skill package must contain 1-1000 files', 413);
  let declaredTotal = 0;
  for (const file of filesToFetch) {
    const fileLimit = TEXT_FILE.test(file.path) ? MAX_TEXT_FILE_BYTES : MAX_BINARY_FILE_BYTES;
    if (file.size > fileLimit) throw new SkillServiceError('FILE_TOO_LARGE', `Skill file is too large: ${file.path}`, 413);
    declaredTotal += file.size;
    if (declaredTotal > MAX_PACKAGE_BYTES) throw new SkillServiceError('PACKAGE_TOO_LARGE', 'Skill package exceeds 100 MB', 413);
  }
  const files = [];
  let totalSize = 0;
  for (const file of filesToFetch) {
    const fetched = await fetchPackageFile(normalized.owner, normalized.repo, commitSha, [normalized.subdirectory, file.path].filter(Boolean).join('/'), timeoutMs);
    const bytes = fetched.contentBase64 ? Buffer.byteLength(fetched.contentBase64, 'base64') : Buffer.byteLength(fetched.content, 'utf8');
    totalSize += bytes;
    if (totalSize > MAX_PACKAGE_BYTES) throw new SkillServiceError('PACKAGE_TOO_LARGE', 'Skill package exceeds 100 MB', 413);
    files.push({ ...fetched, path: file.path });
  }
  const skillMarkdown = files.find((file) => file.path === 'SKILL.md');
  if (!skillMarkdown?.content) throw new SkillServiceError('INVALID_SOURCE', 'SKILL.md must be valid UTF-8 text');
  return {
    content: skillMarkdown.content,
    files,
    sourceUri: `https://${GITHUB_HOST}/${normalized.owner}/${normalized.repo}${normalized.subdirectory ? `/tree/${ref}/${normalized.subdirectory}` : ''}`,
    sourceRevision: commitSha,
  };
}
