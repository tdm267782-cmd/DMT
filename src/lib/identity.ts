const ADJECTIVES = [
  'Unknown',
  'Hidden',
  'Silent',
  'Shadow',
  'Midnight',
  'Masked',
  'Crimson',
  'Distant',
  'Faded',
  'Quiet',
  'Obscure',
  'Ashen',
  'Velvet',
  'Nameless',
  'Hollow',
  'Wandering',
];

const NOUNS = [
  'Voice',
  'Student',
  'Mind',
  'Observer',
  'Watcher',
  'Echo',
  'Scholar',
  'Visitor',
  'Chronicler',
  'Listener',
  'Figure',
  'Note',
  'Lantern',
  'Whisper',
];

export function generateAnonymousAlias(): string {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  const num = Math.floor(100 + Math.random() * 900);
  return `${adj} ${noun} #${num}`;
}

export function formatRelativeTime(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const sec = Math.max(0, Math.floor(diffMs / 1000));
  if (sec < 60) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString();
}

export function formatRetentionLabel(expiresAt: Date | null, hasExpiry: boolean): string {
  if (!hasExpiry || !expiresAt) return 'Permanent';
  const diffMs = expiresAt.getTime() - Date.now();
  if (diffMs <= 0) return 'Expired';
  const days = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  if (days <= 1) {
    const hrs = Math.max(1, Math.ceil(diffMs / (60 * 60 * 1000)));
    return `${hrs}h left`;
  }
  return `${days}d left`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const AUTHOR_SECRET_STORAGE_KEY = 'dm_author_secret';

export function getOrCreateAuthorSecret(): string {
  let secret = localStorage.getItem(AUTHOR_SECRET_STORAGE_KEY) || '';
  if (secret.length < 16) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(AUTHOR_SECRET_STORAGE_KEY, secret);
  }
  return secret;
}

export async function getAuthorKeyHash(): Promise<string> {
  const secret = getOrCreateAuthorSecret();
  const data = new TextEncoder().encode(secret);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const VISITOR_ID_STORAGE_KEY = 'dm_visitor_id';

export function getOrCreateVisitorId(): string {
  let id = localStorage.getItem(VISITOR_ID_STORAGE_KEY) || '';
  if (!/^dm_vis_[a-zA-Z0-9_-]{12,64}$/.test(id)) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    id = `dm_vis_${hex}`;
    localStorage.setItem(VISITOR_ID_STORAGE_KEY, id);
  }
  return id;
}

