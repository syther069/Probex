import type { ActionStore, AdminAction } from '@/lib/admin/action-store';

/** In-memory ActionStore with the same transition rules as the SQL one. `clock.now` is the database time. */
export function memoryActionStore(clock: { now: number }) {
  type Row = AdminAction & { target: string | null; startedAt: number };
  const rows = new Map<string, Row>();
  const live = (r: Row) => r.status === 'scheduled' || r.status === 'running';
  const store: ActionStore = {
    async insert(a) {
      if (a.target !== null && [...rows.values()].some((r) => live(r) && r.target === a.target)) return false;
      rows.set(a.id, {
        id: a.id, kind: a.kind, payload: a.payload, actor: a.actor, status: 'scheduled', createdAt: new Date(clock.now).toISOString(),
        runAfter: new Date(clock.now + a.waitSeconds * 1000).toISOString(), finishedAt: null, txHash: null, message: null, target: a.target, startedAt: 0,
      });
      return true;
    },
    async claim(id) {
      const r = rows.get(id);
      if (!r || r.status !== 'scheduled' || Date.parse(r.runAfter) > clock.now) return null;
      Object.assign(r, { status: 'running', startedAt: clock.now });
      return { ...r };
    },
    async due(limit) {
      return [...rows.values()].filter((r) => r.status === 'scheduled' && Date.parse(r.runAfter) <= clock.now).slice(0, limit).map((r) => r.id);
    },
    async cancel(id) {
      const r = rows.get(id);
      if (!r || r.status !== 'scheduled') return null;
      r.status = 'cancelled';
      return { ...r };
    },
    async setTx(id, txHash) { rows.get(id)!.txHash = txHash; },
    async finish(id, status, message) {
      const r = rows.get(id)!;
      if (r.status === 'running') Object.assign(r, { status, message, finishedAt: new Date(clock.now).toISOString() });
    },
    async markStale(minutes) {
      const stale = [...rows.values()].filter((r) => r.status === 'running' && r.startedAt < clock.now - minutes * 60_000);
      for (const r of stale) Object.assign(r, { status: 'unknown', message: 'stopped' });
      return stale.map((r) => ({ ...r }));
    },
    async recent(limit) { return [...rows.values()].slice(0, limit); },
  };
  return { store, rows };
}
