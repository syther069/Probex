import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grokSearch, xaiPost, type XaiUsageEvent } from '@/lib/xai';

const ok = (json: unknown) => new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number) => new Response('busy', { status });
const usage = { input_tokens: 1200, output_tokens: 300, cost_in_usd_ticks: 52_000_000 };
const answer = { id: 'resp_1', model: 'grok-4.7', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi', annotations: [] }] }] };

beforeEach(() => {
  vi.stubEnv('XAI_API_KEY', 'main-key');
  vi.stubEnv('XAI_API_KEY_BACKUP', 'backup-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('onUsage: one report per HTTP attempt, never a key', () => {
  it('reports a successful call with its usage, response id, model and the main key slot', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok(answer)));
    const events: XaiUsageEvent[] = [];
    await grokSearch({ prompt: 'p', onUsage: (e) => { events.push(e); } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'ok', status: 200, usage, responseId: 'resp_1', model: 'grok-4.7', keySlot: 'main', error: null });
    expect(events[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(events)).not.toMatch(/main-key|backup-key/);
  });

  it('reports every retried attempt, failures included', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(ok(answer)));
    const events: XaiUsageEvent[] = [];
    const call = xaiPost('/responses', {}, 3, { onUsage: (e) => { events.push(e); } });
    await vi.runAllTimersAsync();
    await call;
    vi.useRealTimers();
    expect(events.map((e) => [e.outcome, e.status])).toEqual([['http_error', 503], ['ok', 200]]);
    expect(events[0].usage).toBeNull();
  });

  it('labels the backup key slot when the main key is out of credits', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) =>
      (String((init?.headers as Record<string, string>).Authorization).includes('main') ? fail(402) : ok(answer))));
    const events: XaiUsageEvent[] = [];
    await xaiPost('/responses', {}, 1, { useBackupKey: true, onUsage: (e) => { events.push(e); } });
    expect(events.map((e) => [e.keySlot, e.status])).toEqual([['main', 402], ['backup', 200]]);
  });

  it('reports a network failure, and a failing reporter never breaks the call', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('socket hang up')).mockResolvedValueOnce(ok(answer)));
    const outcomes: string[] = [];
    const json = await xaiPost('/responses', {}, 2, {
      onUsage: (e) => { outcomes.push(e.outcome); throw new Error('ledger down'); },
    });
    expect(json.id).toBe('resp_1');
    expect(outcomes).toEqual(['network_error', 'ok']);
  });
});

describe('onUsage on the streaming call (Ask Grok)', () => {
  const frame = (type: string, body: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;
  const sse = (text: string) => new Response(new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const drain = async (gen: AsyncGenerator<unknown>) => { for await (const _ of gen) void _; };

  it('reports once, with the usage from response.completed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse(frame('response.output_text.delta', { delta: 'hi' })
      + frame('response.completed', { response: { id: 'resp_9', model: 'grok-4.7', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi', annotations: [] }] }] } }))));
    const events: XaiUsageEvent[] = [];
    const { grokSearchStream } = await import('@/lib/xai');
    await drain(grokSearchStream({ prompt: 'p', onUsage: (e) => { events.push(e); } }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'ok', usage, responseId: 'resp_9', keySlot: 'main' });
  });

  it('reports a stream that ended without usage, and an HTTP error, once each', async () => {
    const { grokSearchStream } = await import('@/lib/xai');
    const events: XaiUsageEvent[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => sse(frame('response.output_text.delta', { delta: 'partial' }))));
    await drain(grokSearchStream({ prompt: 'p', onUsage: (e) => { events.push(e); } }));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('rate limited', { status: 429 })));
    await expect(drain(grokSearchStream({ prompt: 'p', onUsage: (e) => { events.push(e); } }))).rejects.toMatchObject({ status: 429 });
    expect(events.map((e) => [e.outcome, e.status, e.usage])).toEqual([['ok', 200, null], ['http_error', 429, null]]);
  });
});
