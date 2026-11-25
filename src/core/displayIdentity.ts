export interface DisplayIdentityInput {
  path: string;
  sessionId: number | null;
}

export function activeDisplayIdentity(display: DisplayIdentityInput): string {
  const segments: string[] = [];
  for (const segment of display.path.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..' && segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop();
    else segments.push(segment);
  }
  return `${display.sessionId ?? 'shared'}:${segments.join('/')}`;
}
