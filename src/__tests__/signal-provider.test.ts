import { afterEach, describe, expect, it, vi } from 'vitest';
const create = vi.hoisted(() => vi.fn());
vi.mock('groq-sdk', () => ({ default: class { chat = { completions: { create } }; } }));
import { generateAnalysis, DEFAULT_GEMINI_MODEL } from '@/lib/gemini';
const analysis = JSON.stringify({ probability: 60, confidence: 70, confidenceRange: [50, 80], prediction: 'YES', summary: 'Test analysis', bullCase: 'Test support', bearCase: 'Test risk', keyFactors: [], riskFactors: [], sources: [], generatedAt: '2000-01-01' });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });
describe('analysis provider transport metadata', () => {
  it('captures Groq response identity rather than model-authored timestamps', async () => {
    vi.stubEnv('GEMINI_API_KEY', ''); vi.stubEnv('GROQ_API_KEY', 'test-only');
    create.mockResolvedValue({ model: 'actual-test-model', id: 'response-test', system_fingerprint: 'fp_test', choices: [{ message: { content: analysis } }] });
    const result = await generateAnalysis('test prompt', true);
    expect(result.provenance).toMatchObject({ model: 'actual-test-model', version: 'actual-test-model', versionSource: 'provider-model-id', systemFingerprint: 'fp_test', responseId: 'response-test', raw: analysis });
    expect(result.provenance?.generatedAt).not.toBe('2000-01-01');
  });
  it('preserves Gemini modelVersion returned with the generated response', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'AIzaSy-test-only'); vi.stubEnv('GROQ_API_KEY', '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ modelVersion: 'gemini-test-001', responseId: 'response-test', candidates: [{ content: { parts: [{ text: analysis }] } }] }))));
    expect((await generateAnalysis('test prompt', true)).provenance).toMatchObject({ version: 'gemini-test-001', versionSource: 'provider-version', responseId: 'response-test' });
  });
  it('keeps added transport metadata out of the existing trading analysis payload', async () => {
    vi.stubEnv('GEMINI_API_KEY', ''); vi.stubEnv('GROQ_API_KEY', 'test-only');
    create.mockResolvedValue({ model: 'actual-test-model', choices: [{ message: { content: analysis } }] });
    expect((await generateAnalysis('test prompt')).provenance).toBeUndefined();
  });
});
describe('xAI (Grok) provider', () => {
  it('search: false sends no tools and stores no citations, so event agents reason from the brief alone', async () => {
    vi.stubEnv('XAI_API_KEY', 'test-only'); vi.stubEnv('XAI_MODEL', '');
    const body = { id: 'r', model: 'grok-test', output: [{ type: 'message', content: [{ type: 'output_text', text: analysis, annotations: [{ type: 'url_citation', url: 'https://x.com/i/status/9', title: '1' }] }] }] };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
    vi.stubGlobal('fetch', fetchMock);
    const result = await generateAnalysis('test prompt', true, 'xai', { search: false });
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.tools).toBeUndefined();
    expect(result.citations).toBeUndefined();
    expect(result.provenance).toMatchObject({ provider: 'xAI', model: 'grok-test' });
  });
  it('records xAI provenance and the live X/web sources Grok cited', async () => {
    vi.stubEnv('XAI_API_KEY', 'test-only'); vi.stubEnv('XAI_MODEL', '');
    const body = { id: 'xai-response', model: 'grok-test', output: [
      { type: 'x_search_call' },
      { type: 'message', content: [{ type: 'output_text', text: `Evidence [[1]](https://x.com/i/status/1). ${analysis}`,
        annotations: [{ type: 'url_citation', url: 'https://x.com/i/status/1', title: '1' }, { type: 'url_citation', url: 'https://www.coindesk.com/a', title: 'CoinDesk story' }] }] },
    ] };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body)));
    vi.stubGlobal('fetch', fetchMock);
    const result = await generateAnalysis('test prompt', true, 'xai');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.x.ai/v1/responses');
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.tools.map((t: { type: string }) => t.type)).toEqual(['x_search', 'web_search']);
    expect(sent.tools[0].from_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.provenance).toMatchObject({ provider: 'xAI', model: 'grok-test', responseId: 'xai-response' });
    expect(result.citations).toEqual([
      { url: 'https://x.com/i/status/1', title: null, kind: 'x' },
      { url: 'https://www.coindesk.com/a', title: 'CoinDesk story', kind: 'web' },
    ]);
    expect(result.probability).toBe(60);
  });
  it('never falls back to another provider under the Grok name', async () => {
    vi.useFakeTimers();
    vi.stubEnv('XAI_API_KEY', 'test-only'); vi.stubEnv('GROQ_API_KEY', 'test-only');
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => new Response('down', { status: 503 })));
    const pending = generateAnalysis('test prompt', true, 'xai');
    const assertion = expect(pending).rejects.toThrow(/xAI/);
    await vi.runAllTimersAsync();
    await assertion;
    expect(create).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
describe('Gemini provider hardening', () => {
  const ok = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: analysis }] } }] }));
  const err = (status: number, body = '{}') => new Response(body, { status });
  const groqOk = () => create.mockResolvedValue({ model: 'groq-model', choices: [{ message: { content: analysis } }] });
  const KEY = 'AIzaSy-secret-key-123';
  const setup = (fetchMock: ReturnType<typeof vi.fn>) => {
    vi.stubEnv('GEMINI_API_KEY', KEY); vi.stubEnv('GROQ_API_KEY', 'test-only'); vi.stubEnv('GEMINI_MODEL', '');
    vi.stubGlobal('fetch', fetchMock); vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
  };
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const run = async (p: Promise<unknown>) => { await vi.runAllTimersAsync(); return p; };

  it('uses default model in URL and identity, key only in header', async () => {
    const f = vi.fn().mockResolvedValue(ok()); setup(f);
    const r = await run(generateAnalysis('p', true)) as Awaited<ReturnType<typeof generateAnalysis>>;
    const [url, init] = f.mock.calls[0];
    expect(url).toContain(`/models/${DEFAULT_GEMINI_MODEL}:generateContent`);
    expect(url).not.toContain('key=');
    expect(url).not.toContain(KEY);
    expect(init.headers['x-goog-api-key']).toBe(KEY);
    expect(r.provenance?.model).toBe(DEFAULT_GEMINI_MODEL);
  });
  it('honours GEMINI_MODEL', async () => {
    const f = vi.fn().mockResolvedValue(ok()); setup(f); vi.stubEnv('GEMINI_MODEL', 'gemini-custom');
    const r = await run(generateAnalysis('p', true)) as Awaited<ReturnType<typeof generateAnalysis>>;
    expect(f.mock.calls[0][0]).toContain('/models/gemini-custom:');
    expect(r.provenance?.model).toBe('gemini-custom');
  });
  it.each([
    [400, '{"error":{"status":"INVALID_ARGUMENT","message":"API key not valid","details":[{"reason":"API_KEY_INVALID"}]}}'],
    [401, '{}'], [403, '{}'], [404, '{"error":{"message":"model not found"}}'],
  ])('fails fast on %i and falls back to Groq with Groq provenance', async (status, body) => {
    const f = vi.fn().mockResolvedValue(err(status, body)); setup(f); groqOk();
    const r = await run(generateAnalysis('p', true)) as Awaited<ReturnType<typeof generateAnalysis>>;
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.provenance).toMatchObject({ provider: 'Groq', model: 'groq-model' });
  });
  it.each([429, 500, 503])('retries %i then succeeds', async (status) => {
    const f = vi.fn().mockResolvedValueOnce(err(status)).mockResolvedValueOnce(ok()); setup(f);
    const r = await run(generateAnalysis('p', true)) as Awaited<ReturnType<typeof generateAnalysis>>;
    expect(f).toHaveBeenCalledTimes(2);
    expect(r.provenance?.provider).toBe('Google');
  });
  it('retries network errors then falls back to Groq', async () => {
    const f = vi.fn().mockRejectedValue(new TypeError('fetch failed')); setup(f); groqOk();
    const r = await run(generateAnalysis('p', true)) as Awaited<ReturnType<typeof generateAnalysis>>;
    expect(f).toHaveBeenCalledTimes(3);
    expect(r.provenance?.provider).toBe('Groq');
  });
  it('never leaks the key in errors or logs', async () => {
    const f = vi.fn().mockResolvedValue(err(400, `bad key ${KEY}`)); setup(f);
    vi.stubEnv('GROQ_API_KEY', ''); 
    const p = generateAnalysis('p', true).catch((e: Error) => e);
    await vi.runAllTimersAsync();
    const e = await p as Error;
    expect(e.message).not.toContain(KEY);
    expect(JSON.stringify((console.warn as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(KEY);
  });
});
