/**
 * A small limit on how often one caller may use a route, kept in this server's memory. Several servers each count for
 * themselves, so it slows abuse down; it is not an exact quota.
 */
type Window = { start: number; count: number };

/** `allow(key)` is true for the first `max` calls of a key in each window. */
export function rateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const windows = new Map<string, Window>();
  return (key: string): boolean => {
    const at = now();
    const current = windows.get(key);
    if (current && at - current.start < windowMs) {
      current.count += 1;
      return current.count <= max;
    }
    // Old windows go when the map grows, so it can never fill up with callers that left.
    if (windows.size >= 5_000) for (const [name, window] of windows) if (at - window.start >= windowMs) windows.delete(name);
    if (windows.size >= 5_000) return false;
    windows.set(key, { start: at, count: 1 });
    return true;
  };
}

export function clientIp(request: Request): string {
  return request.headers.get('x-real-ip')
    ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? 'unknown';
}
