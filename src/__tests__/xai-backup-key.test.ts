import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { grokSearch, xaiConfigured, xaiPost } from '@/lib/xai';
import { scanGroup, writeCounterCase } from '@/lib/x-intents-scan';
import { INTENT_GROUPS } from '@/lib/x-intents-types';

const ok = (json: unknown) => new Response(JSON.stringify(json), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number) => new Response('no credits', { status });
const answer = { output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello', annotations: [] }] }] };
const keyOf = (init?: RequestInit) => String((init?.headers as Record<string, string>)?.Authorization ?? '');

beforeEach(() => {
  vi.stubEnv('XAI_API_KEY', 'primary-key');
  vi.stubEnv('XAI_API_KEY_BACKUP', 'backup-key');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('backup xAI key for market creation', () => {
  it('switches to the backup key when the main key is out of credits (402)', async () => {
    const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => (keyOf(init).includes('primary') ? fail(402) : ok({ fine: true })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(xaiPost('/responses', {}, 3, { useBackupKey: true })).resolves.toEqual({ fine: true });
    expect(fetchMock.mock.calls.map(([, init]) => keyOf(init))).toEqual(['Bearer primary-key', 'Bearer backup-key']);
  });

  it('also switches on a rejected main key (401, 403)', async () => {
    for (const status of [401, 403]) {
      vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => (keyOf(init).includes('primary') ? fail(status) : ok({ fine: status }))));
      await expect(xaiPost('/responses', {}, 1, { useBackupKey: true })).resolves.toEqual({ fine: status });
    }
  });

  it('never touches the backup key unless the caller allows it', async () => {
    const fetchMock = vi.fn(async (_u: string, _init?: RequestInit) => fail(402));
    vi.stubGlobal('fetch', fetchMock);
    await expect(xaiPost('/responses', {}, 3)).rejects.toThrow(/402/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(keyOf(fetchMock.mock.calls[0][1])).toBe('Bearer primary-key');
  });

  it('switches when xAI answers 400 "Incorrect API key provided" for the main key', async () => {
    const wrongKey = () => new Response('{"code":"invalid-argument","error":"Incorrect API key provided. You can obtain an API key from https://console.x.ai."}', { status: 400 });
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => (keyOf(init).includes('primary') ? wrongKey() : ok({ fine: true }))));
    await expect(xaiPost('/responses', {}, 1, { useBackupKey: true })).resolves.toEqual({ fine: true });
  });

  it('does not use the backup for a bad request (400)', async () => {
    const fetchMock = vi.fn(async () => fail(400));
    vi.stubGlobal('fetch', fetchMock);
    await expect(xaiPost('/responses', {}, 3, { useBackupKey: true })).rejects.toThrow(/400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('counts the backup call as a billed attempt', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => (keyOf(init).includes('primary') ? fail(402) : ok({}))));
    const onAttempt = vi.fn();
    await xaiPost('/responses', {}, 3, { useBackupKey: true, onAttempt });
    expect(onAttempt).toHaveBeenCalledTimes(2);
  });

  it('uses the backup alone when only the backup is set', async () => {
    vi.stubEnv('XAI_API_KEY', '');
    const fetchMock = vi.fn(async (_u: string, _init?: RequestInit) => ok({ fine: true }));
    vi.stubGlobal('fetch', fetchMock);
    expect(xaiConfigured()).toBe(false);
    expect(xaiConfigured(true)).toBe(true);
    await expect(xaiPost('/responses', {}, 1, { useBackupKey: true })).resolves.toEqual({ fine: true });
    expect(keyOf(fetchMock.mock.calls[0][1])).toBe('Bearer backup-key');
  });

  it('grokSearch passes the permission through', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => (keyOf(init).includes('primary') ? fail(402) : ok(answer))));
    await expect(grokSearch({ prompt: 'x', useBackupKey: true })).resolves.toMatchObject({ text: 'hello' });
  });

  it('X Intents scans and counter-cases ask for the backup key', async () => {
    const search = vi.fn(async () => ({ text: '', citations: [], model: 'm', responseId: null, usage: null }));
    await scanGroup(INTENT_GROUPS[0], { grokSearch: search });
    await writeCounterCase({ question: 'q', rule: 'r', deadline: 'd', sourceName: 's', topic: 't', whyTrending: 'w', xLean: 0.7 } as never, { grokSearch: search });
    expect(search).toHaveBeenCalledTimes(2);
    for (const [input] of search.mock.calls as unknown as [{ useBackupKey?: boolean }][]) expect(input.useBackupKey).toBe(true);
  });
});
