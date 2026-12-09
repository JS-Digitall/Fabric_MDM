/** Expiry of a JWT access token in epoch ms, or null when the token or its `exp` can't be read. */
export function tokenExpiresAt(jwt: string): number | null {
  const part = jwt.split('.')[1];
  if (!part) return null;
  try {
    const exp = (JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { exp?: unknown }).exp;
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** True when a pool built on this token should be replaced; an unknown expiry always refreshes. */
export function needsRefresh(expiresAt: number | null, now: number, marginMs = 300_000): boolean {
  return expiresAt === null || expiresAt - now < marginMs;
}
