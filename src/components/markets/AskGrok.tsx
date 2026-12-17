'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Send, Square, Trash2, MessageSquareText } from 'lucide-react';
import {
  ASK_DISCLAIMER, ASK_MAX_CHARS, ASK_MAX_HISTORY_MESSAGES, ASK_STARTERS, cleanStreamingAnswer, type AskMessage,
} from '@/lib/ask-grok-shared';
import { createSseParser } from '@/lib/sse';

type Citation = { url: string; title: string | null; kind: 'x' | 'web' };
export type Message = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  state: 'streaming' | 'done' | 'stopped' | 'error';
  error?: string;
};

const FALLBACK_ERROR = 'Grok could not answer right now. Please try again in a moment.';

function safeUrl(value: string): string | undefined {
  try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:' ? value : undefined; } catch { return undefined; }
}

function citationLabel(c: Citation): string {
  if (c.kind === 'x') return c.title ? `Post on X: ${c.title}` : 'Post on X';
  try { return c.title ?? new URL(c.url).hostname.replace(/^www\./, ''); } catch { return c.title ?? 'Source'; }
}

/** The conversation sent with a follow-up: finished question and answer pairs only, latest 6 turns. */
function historyFor(messages: Message[]): AskMessage[] {
  const out: AskMessage[] = [];
  for (let i = 0; i < messages.length - 1; i++) {
    const q = messages[i];
    const a = messages[i + 1];
    if (q.role === 'user' && a.role === 'assistant' && a.content.trim() && a.state !== 'error') {
      out.push({ role: 'user', content: q.content }, { role: 'assistant', content: a.content });
    }
  }
  return out.slice(-ASK_MAX_HISTORY_MESSAGES);
}

/** Research chat for this market. Answers stream in, use live X and web posts, and link their sources. */
export default function AskGrok({ marketId, yesPrice = null }: { marketId: string; yesPrice?: number | null }) {
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const patch = useCallback((id: number, change: Partial<Message> | ((m: Message) => Partial<Message>)) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...(typeof change === 'function' ? change(m) : change) } : m)));
  }, []);

  const ask = useCallback(async (question: string) => {
    const q = question.trim();
    if (q.length < 3 || busy) return;
    const history = historyFor(messagesRef.current);
    const userId = nextId.current++;
    const answerId = nextId.current++;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setInput('');
    setMessages((prev) => [...prev,
      { id: userId, role: 'user', content: q, citations: [], state: 'done' },
      { id: answerId, role: 'assistant', content: '', citations: [], state: 'streaming' },
    ]);
    try {
      const response = await fetch(`/api/markets/${encodeURIComponent(marketId)}/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ question: q, history, yesPrice: typeof yesPrice === 'number' && Number.isFinite(yesPrice) ? yesPrice : undefined }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body?.error ?? FALLBACK_ERROR);
      }
      if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
        const body = await response.json();
        patch(answerId, { content: String(body.answer ?? ''), citations: body.citations ?? [], state: 'done' });
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser();
      let finished = false;
      const handle = (frames: { event: string; data: string }[]) => {
        for (const frame of frames) {
          let data: { text?: string; citations?: Citation[]; message?: string };
          try { data = JSON.parse(frame.data); } catch { continue; }
          if (frame.event === 'delta' && data.text) {
            patch(answerId, (m) => ({ content: m.content + data.text }));
          } else if (frame.event === 'done') {
            finished = true;
            patch(answerId, (m) => ({ content: data.text ?? m.content, citations: data.citations ?? [], state: 'done' }));
          } else if (frame.event === 'error') {
            finished = true;
            patch(answerId, { state: 'error', error: data.message ?? FALLBACK_ERROR });
          }
        }
      };
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { handle(parser.flush()); break; }
        handle(parser.push(decoder.decode(value, { stream: true })));
      }
      if (!finished) patch(answerId, (m) => (m.content ? { state: 'done' } : { state: 'error', error: FALLBACK_ERROR }));
    } catch (err) {
      if (controller.signal.aborted) {
        patch(answerId, { state: 'stopped' });
      } else {
        patch(answerId, { state: 'error', error: err instanceof Error && err.message ? err.message : FALLBACK_ERROR });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(false);
    }
  }, [busy, marketId, patch, yesPrice]);

  function stop() { abortRef.current?.abort(); }
  function clear() {
    abortRef.current?.abort();
    setMessages([]);
    setInput('');
  }

  return <section aria-labelledby="ask-grok-title" className="rounded-xl border border-rule bg-panel p-4 sm:p-5 space-y-3 text-ink">
    <div className="flex items-start justify-between gap-3">
      <div>
        <h2 id="ask-grok-title" className="flex items-center gap-2 text-lg font-semibold"><MessageSquareText aria-hidden size={18} className="text-ai" />Research with Grok</h2>
        <p className="text-sm text-ink-2">Ask about this market&apos;s topic and follow up. Answers use live posts on X and the web, with links.</p>
      </div>
      {messages.length ? <button type="button" onClick={clear} aria-label="Clear conversation"
        className="flex shrink-0 min-h-[36px] items-center gap-1.5 rounded-lg border border-rule px-2.5 text-xs text-ink-2 hover:border-rule-strong hover:text-ink">
        <Trash2 size={14} /> Clear
      </button> : null}
    </div>

    <div className="flex flex-wrap gap-2">
      {ASK_STARTERS.map((s) => <button key={s.label} type="button" disabled={busy} onClick={() => void ask(s.question)}
        className="rounded-full border border-rule px-3 py-1.5 text-xs text-ink-2 hover:border-rule-strong hover:text-ink disabled:opacity-50">{s.label}</button>)}
    </div>

    {messages.length ? <div ref={listRef} role="log" aria-live="polite" aria-busy={busy} className="max-h-[28rem] space-y-3 overflow-y-auto pr-1">
      {messages.map((m) => <AskGrokMessage key={m.id} message={m} />)}
    </div> : null}

    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(input); }}>
      <label htmlFor="ask-grok-input" className="sr-only">Your question</label>
      <input id="ask-grok-input" value={input} onChange={(e) => setInput(e.target.value)} maxLength={ASK_MAX_CHARS} disabled={busy}
        placeholder={messages.length ? 'Ask a follow-up…' : 'Ask anything about this market…'} enterKeyHint="send" autoComplete="off"
        className="min-w-0 flex-1 rounded-xl border border-rule bg-sunken px-3 py-2 text-base sm:text-sm outline-none focus:border-cta disabled:opacity-60" />
      {busy
        ? <button type="button" onClick={stop} aria-label="Stop"
          className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-rule-strong px-3 text-sm font-bold text-ink hover:bg-sunken">
          <Square size={14} /> Stop
        </button>
        : <button type="submit" disabled={input.trim().length < 3} aria-label="Ask Grok"
          className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-cta px-3 text-sm font-medium text-on-cta disabled:opacity-45">
          <Send size={15} /> Ask
        </button>}
    </form>
    <p className="text-xs text-ink-2">{ASK_DISCLAIMER} Grok can be wrong. Your conversation stays in this browser tab and is not saved.</p>
  </section>;
}

/** One message in the Ask Grok log. Long answers and long unbroken questions wrap inside their bubble. */
export function AskGrokMessage({ message: m }: { message: Message }) {
  return m.role === 'user'
    ? <div className="flex justify-end">
          <p className="max-w-[70ch] min-w-0 whitespace-pre-wrap break-words rounded-xl bg-sunken px-4 py-3 text-base leading-[1.6] text-ink">{m.content}</p>
        </div>
    : <div className="flex justify-start">
          <article className="max-w-[70ch] min-w-0 rounded-xl border border-rule bg-panel px-4 py-3 text-base leading-[1.6] text-ink">
            <p className="mb-1 text-[13px] font-medium text-ai">Grok</p>
            {m.content ? <p className="whitespace-pre-wrap break-words">{cleanStreamingAnswer(m.content)}</p> : null}
            {m.state === 'streaming' ? <p role="status" className="flex items-center gap-1.5 text-xs text-ink-2">
              <Loader2 size={13} className="animate-spin" /> {m.content ? 'Writing…' : 'Searching X and the web…'}
            </p> : null}
            {m.state === 'stopped' ? <p className="mt-1 text-xs text-ink-2">{m.content ? 'Stopped.' : 'Stopped before an answer.'}</p> : null}
            {m.state === 'error' ? <p role="alert" className="mt-1 text-sm text-danger">{m.error ?? FALLBACK_ERROR}</p> : null}
            {m.citations.length ? <ol className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Sources">
              {m.citations.map((c, j) => {
                const href = safeUrl(c.url);
                return href ? <li key={c.url}><a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-ink underline">[{j + 1}] {citationLabel(c)}</a></li> : null;
              })}
            </ol> : null}
          </article>
        </div>;
}
