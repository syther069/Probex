/** The console pages a sign-in can lead back to, as paths below the private console path. The home page is the empty one. */
const PAGE = /^(?:\/(?:settlement|creation|markets|trades|users|controls|report|costs|audit|support)|\/users\/0x[0-9a-fA-F]{40})?$/;

/**
 * Where to go after a sign-in. The value comes from the address bar, so only a known console page passes, with its filters
 * encoded again. Everything else is the console home. The result is always put behind `/<ADMIN_CONSOLE_PATH>`, so it can
 * never lead to another site or another part of this one.
 */
export function returnPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 500) return '';
  const [page, ...rest] = value.split('?');
  if (!PAGE.test(page)) return '';
  const query = new URLSearchParams(rest.join('?')).toString();
  return query ? `${page}?${query}` : page;
}

type Search = Record<string, string | string[] | undefined>;

/** The sign-in page for a visit that has no session. `expired`: the browser still holds the cookie of a session that ended. */
export function signInPath(slug: string, page: string, search: Search, expired: boolean): string {
  const wanted = new URLSearchParams(Object.entries(search).flatMap(([name, value]) => [value ?? []].flat().map((v) => [name, v])));
  const next = returnPath(wanted.size ? `${page}?${wanted}` : page);
  const query = new URLSearchParams({ ...(next ? { next } : {}), ...(expired ? { expired: '1' } : {}) });
  return `/${slug}/login${query.size ? `?${query}` : ''}`;
}
