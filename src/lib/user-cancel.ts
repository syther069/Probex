/** True when the user dismissed the passkey or wallet prompt (a quiet "Cancelled", not an error). */
export function isUserCancel(e: unknown): boolean {
  const seen = new Set<unknown>();
  let cur: unknown = e;
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const x = cur as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (x.name === 'NotAllowedError' || x.name === 'UserRejectedRequestError' || x.code === 4001) return true;
    if (typeof x.message === 'string' && /user (rejected|denied|cancel)/i.test(x.message)) return true;
    cur = x.cause;
  }
  return false;
}
