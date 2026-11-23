/**
 * Pure checks used by scripts/write-v2-manifest.mts before a deployment manifest is written or registered.
 * Kept free of chain and database calls so they can be unit tested.
 */

/** Lowercase every string so address checksum case never counts as a change. */
function normalize(value: unknown): unknown {
  if (typeof value === 'string') return value.toLowerCase();
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
}

/**
 * Dotted paths whose values differ between two manifests (changed, added or removed).
 * Key order and address case are ignored. Empty means the manifests describe the same deployment.
 */
export function manifestDifferences(a: unknown, b: unknown, prefix = ''): string[] {
  const left = normalize(a);
  const right = normalize(b);
  const isObject = (v: unknown) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  if (!isObject(left) || !isObject(right)) {
    return JSON.stringify(left) === JSON.stringify(right) ? [] : [prefix || '(root)'];
  }
  const l = left as Record<string, unknown>;
  const r = right as Record<string, unknown>;
  const keys = new Set([...Object.keys(l), ...Object.keys(r)]);
  const out: string[] = [];
  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (!(key in l) || !(key in r)) out.push(path);
    else out.push(...manifestDifferences(l[key], r[key], path));
  }
  return out;
}

export type RoleHolderCheck = {
  role: string;
  account: string;
  label: string;
  /** true: this account must hold the role. false: it must not (compromised wallet, deployer). */
  mustHold: boolean;
  /** What the chain says. */
  holds: boolean;
};

/** Human-readable problems, one per failed check, in input order. Empty means every role is held as expected. */
export function roleHolderProblems(checks: RoleHolderCheck[]): string[] {
  const problems: string[] = [];
  for (const c of checks) {
    if (c.mustHold && !c.holds) problems.push(`${c.label} ${c.account} does not hold ${c.role}`);
    if (!c.mustHold && c.holds) problems.push(`${c.label} ${c.account} still holds ${c.role}`);
  }
  return problems;
}
