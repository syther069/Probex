/**
 * Streams an Ask Grok answer to the browser as server-sent events.
 *
 * Events: `delta` {text} (answer text so far arrives in pieces), `done` {text, citations, model} (final cleaned text and
 * sources), `error` {message}. Comment lines (": ...") are keep-alives and carry nothing.
 * If the upstream stream fails before any text, the non-streaming call runs instead, so one question costs one quota
 * count either way. Aborting `signal` (the client left) cancels the upstream request.
 */
import { usageReporter } from '@/lib/ai-usage-store';
import { grokSearch, grokSearchStream, type GrokCitation, type GrokStreamEvent } from '@/lib/xai';
import { cleanAnswer } from '@/lib/ask-grok-shared';
import { encodeSse } from '@/lib/sse';

export const MAX_CITATIONS = 8;

export type AskStreamDeps = {
  stream: (input: { prompt: string; sources: ('x' | 'web')[]; lookbackDays: number; maxTurns: number; signal: AbortSignal }) => AsyncGenerator<GrokStreamEvent>;
  search: (input: { prompt: string; sources: ('x' | 'web')[]; lookbackDays: number; maxTurns: number; signal: AbortSignal }) => Promise<{ text: string; citations: GrokCitation[]; model: string }>;
};

// Every attempt is recorded in the usage ledger (no-op until migration 017 is applied).
const defaultDeps: AskStreamDeps = {
  stream: (input) => grokSearchStream({ ...input, onUsage: usageReporter('ask-grok') }),
  search: (input) => grokSearch({ ...input, onUsage: usageReporter('ask-grok') }),
};

export function askEventStream(options: { prompt: string; signal?: AbortSignal; keepAliveMs?: number; deps?: AskStreamDeps }): ReadableStream<Uint8Array> {
  const deps = options.deps ?? defaultDeps;
  const upstream = new AbortController();
  const onAbort = () => upstream.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) upstream.abort();
  const encoder = new TextEncoder();
  const input = { prompt: options.prompt, sources: ['x', 'web'] as ('x' | 'web')[], lookbackDays: 7, maxTurns: 3, signal: upstream.signal };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const write = (chunk: string) => {
        if (!open) return;
        try { controller.enqueue(encoder.encode(chunk)); } catch { open = false; }
      };
      const done = (text: string, citations: GrokCitation[], model: string) =>
        write(encodeSse('done', { text: cleanAnswer(text), citations: citations.slice(0, MAX_CITATIONS), model }));
      write(': ok\n\n');
      const keepAlive = setInterval(() => write(': ping\n\n'), options.keepAliveMs ?? 10_000);
      let sentText = false;
      try {
        try {
          for await (const event of deps.stream(input)) {
            if (event.type === 'delta') { sentText = true; write(encodeSse('delta', { text: event.text })); }
            else done(event.text, event.citations, event.model);
          }
        } catch (error) {
          if (upstream.signal.aborted || sentText) throw error;
          console.warn('Ask Grok stream failed before any text, using non-streaming call:', error instanceof Error ? error.message : error);
          const result = await deps.search(input);
          write(encodeSse('delta', { text: result.text }));
          done(result.text, result.citations, result.model);
        }
      } catch (error) {
        if (!upstream.signal.aborted) {
          console.error('Ask Grok failed:', error instanceof Error ? error.message : error);
          write(encodeSse('error', { message: 'Grok could not answer right now. Please try again in a moment.' }));
        }
      } finally {
        clearInterval(keepAlive);
        options.signal?.removeEventListener('abort', onAbort);
        open = false;
        try { controller.close(); } catch { /* already closed or cancelled */ }
      }
    },
    cancel() { upstream.abort(); },
  });
}
