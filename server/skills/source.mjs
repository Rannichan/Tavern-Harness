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
  const path = [normalized.subdirectory, 'SKILL.md'].filter(Boolean).join('/');
  const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(normalized.owner)}/${encodeURIComponent(normalized.repo)}/${commitSha}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const response = await fetch(rawUrl, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new SkillServiceError('SKILL_SOURCE_FETCH_FAILED', `Unable to read SKILL.md from GitHub (${response.status})`, response.status === 404 ? 404 : 502);
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > 256 * 1024) throw new SkillServiceError('SKILL_MARKDOWN_TOO_LARGE', 'SKILL.md exceeds the inspection limit', 413);
  const content = await response.text();
  if (Buffer.byteLength(content, 'utf8') > 256 * 1024) throw new SkillServiceError('SKILL_MARKDOWN_TOO_LARGE', 'SKILL.md exceeds the inspection limit', 413);
  return {
    content,
    sourceUri: `https://${GITHUB_HOST}/${normalized.owner}/${normalized.repo}${normalized.subdirectory ? `/tree/${ref}/${normalized.subdirectory}` : ''}`,
    sourceRevision: commitSha,
  };
}
