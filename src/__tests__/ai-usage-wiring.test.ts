import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  grokSearch: vi.fn(async () => ({ text: '{"probability":0.6,"confidence":0.5,"reasoning":"r","keyFactors":[]}', citations: [], model: 'grok-4.7', responseId: 'r1', usage: null })),
  xaiPost: vi.fn(async () => ({ id: 'r2', model: 'grok-4.7', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"probability":0.6,"confidence":0.5,"reasoning":"r","keyFactors":[]}', annotations: [] }] }] })),
  grokSearchStream: vi.fn(async function* () { yield { type: 'done' as const, text: 'hi', citations: [], model: 'grok-4.7' }; }),
}));
vi.mock('@/lib/ai-usage-store', () => ({ usageReporter: (feature: string) => Object.assign(() => undefined, { feature }) }));
vi.mock('@/lib/xai', async (load) => ({
  ...(await load<typeof import('@/lib/xai')>()), xaiConfigured: () => true,
  grokSearch: h.grokSearch, xaiPost: h.xaiPost, grokSearchStream: h.grokSearchStream,
}));

import { generateAnalysis } from '@/lib/gemini';
import { askEventStream } from '@/lib/ask-grok-stream';

const tagOf = (fn: unknown) => (fn as { feature?: string } | undefined)?.feature;

describe('other Grok features record their usage under their own name', () => {
  it('the Grok agent, with and without search', async () => {
    await generateAnalysis('prompt', false, 'xai').catch(() => null);
    expect(tagOf((h.grokSearch.mock.calls[0] as unknown as [{ onUsage?: unknown }])[0].onUsage)).toBe('grok-agent');
    await generateAnalysis('prompt', false, 'xai', { search: false }).catch(() => null);
    expect(tagOf((h.xaiPost.mock.calls[0] as unknown as [string, unknown, unknown, { onUsage?: unknown }])[3].onUsage)).toBe('grok-agent');
  });

  it('Ask Grok', async () => {
    const reader = askEventStream({ prompt: 'p' }).getReader();
    while (!(await reader.read()).done) { /* drain */ }
    expect(tagOf((h.grokSearchStream.mock.calls[0] as unknown as [{ onUsage?: unknown }])[0].onUsage)).toBe('ask-grok');
  });
});
