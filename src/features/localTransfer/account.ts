export interface CurrentAccountIdentity {
  fingerprint: string | null;
  /** UI-only hint for local confirmation dialogs; never persisted into backup files. */
  displayHint: string | null;
  hostOrigin: string;
}

/** An export-session hint. Existing browser-profile stores are not partitioned by login. */
export async function currentAccountIdentity(): Promise<CurrentAccountIdentity> {
  const hostOrigin = typeof location !== 'undefined' ? location.origin : '';
  try {
    const response = await fetch('/api/auth/session', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { fingerprint: null, displayHint: null, hostOrigin };
    const user = (await response.json())?.user;
    if (typeof user?.id !== 'string' || !user.id.trim()) {
      return { fingerprint: null, displayHint: null, hostOrigin };
    }
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('gpt-voyager/transfer/account/v1:' + user.id),
    );
    const fingerprint = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    const rawHint =
      (typeof user.email === 'string' && user.email.trim()) ||
      (typeof user.name === 'string' && user.name.trim()) ||
      null;
    const displayHint = rawHint ? rawHint.slice(0, 80) : null;
    return { fingerprint, displayHint, hostOrigin };
  } catch {
    return { fingerprint: null, displayHint: null, hostOrigin };
  }
}

export async function currentAccountFingerprint(): Promise<string | null> {
  return (await currentAccountIdentity()).fingerprint;
}

export function isValidAccountFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function accountMatch(source: unknown, current: string | null): 'matched' | 'unknown' {
  if (source == null) return 'unknown';
  if (!isValidAccountFingerprint(source)) throw new Error('invalid');
  if (!current) return 'unknown';
  if (source !== current) throw new Error('account-mismatch');
  return 'matched';
}

/** Cloud operations strictly require both sides to carry matching verified fingerprints. */
export function assertCloudAccountMatch(source: unknown, current: string | null): string {
  if (!isValidAccountFingerprint(source)) throw new Error('invalid');
  if (!current || !isValidAccountFingerprint(current)) throw new Error('login-required');
  if (source !== current) throw new Error('account-mismatch');
  return current;
}
