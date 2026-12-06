export const SHARED_UI_STATE_KEYS = {
  welcomeCompleted: 'welcome-completed',
  manualProgress: 'manual-progress',
  githubStarUnlock: 'github-star-unlock',
  lastSeenVersion: 'last-seen-version',
  browserUiPreferences: 'browser-ui-preferences',
} as const;

const LEGACY_KEYS: Record<string, string> = {
  [SHARED_UI_STATE_KEYS.welcomeCompleted]: 'tavern-harness:welcome-completed',
  [SHARED_UI_STATE_KEYS.manualProgress]: 'tavern-harness:manual-progress',
  [SHARED_UI_STATE_KEYS.githubStarUnlock]: 'tavern-harness:github-star-unlock',
  [SHARED_UI_STATE_KEYS.lastSeenVersion]: 'tavern-harness:last-seen-version',
  [SHARED_UI_STATE_KEYS.browserUiPreferences]: 'th-browser-ui-preferences',
};

const values = new Map<string, string>();
const memoryFallback = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();
let initialized = false;
let persist: ((key: string, value: string) => Promise<void>) | null = null;

function legacyValue(key: string): { available: boolean; value: string | null } {
  try {
    return { available: true, value: localStorage.getItem(LEGACY_KEYS[key]) };
  } catch {
    return { available: false, value: null };
  }
}

function notify(key: string): void {
  listeners.get(key)?.forEach((listener) => listener());
}

export function readSharedUiState(key: string): string | null {
  const legacy = legacyValue(key);
  if (legacy.available) return initialized ? values.get(key) ?? null : legacy.value;
  return memoryFallback.get(key) ?? null;
}

export function writeSharedUiState(key: string, value: string): boolean {
  values.set(key, value);
  let storedLocally = true;
  try {
    localStorage.setItem(LEGACY_KEYS[key], value);
  } catch {
    storedLocally = false;
    memoryFallback.set(key, value);
  }
  notify(key);
  if (persist) {
    void persist(key, value).catch((error) => {
      console.error(`Failed to persist shared UI state ${key}`, error);
    });
  }
  return storedLocally;
}

export function subscribeSharedUiState(key: string, listener: () => void): () => void {
  let keyListeners = listeners.get(key);
  if (!keyListeners) {
    keyListeners = new Set();
    listeners.set(key, keyListeners);
  }
  keyListeners.add(listener);
  return () => keyListeners?.delete(listener);
}

export async function initializeSharedUiState(
  records: Array<{ key: string; value: string }>,
  writable: boolean,
  save: (key: string, value: string) => Promise<void>,
): Promise<void> {
  persist = save;
  values.clear();
  for (const record of records) values.set(record.key, record.value);

  const migrations: Promise<void>[] = [];
  if (writable) {
    for (const key of Object.values(SHARED_UI_STATE_KEYS)) {
      if (values.has(key)) continue;
      const legacy = legacyValue(key);
      if (legacy.value == null) continue;
      values.set(key, legacy.value);
      migrations.push(save(key, legacy.value));
    }
  }
  initialized = true;
  for (const key of Object.values(SHARED_UI_STATE_KEYS)) notify(key);
  await Promise.all(migrations);
}
