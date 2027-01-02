/**
 * xAI (Grok) client. Server-only.
 *
 * Two entry points:
 * - `xaiChat` for plain JSON forecasts (chat completions), used by the scored Grok agent fallback.
 * - `grokSearch` for answers grounded in live X and web posts (Responses API with the
 *   server-side `x_search` / `web_search` tools). Every claim comes back with citations.
 *
 * Post text from X is untrusted. Callers must tell the model to treat it as data and must never
 * let it affect settlement.
 */

import { createSseParser, type SseFrame } from '@/lib/sse';

export const DEFAULT_XAI_MODEL = 'grok-4.7';
const BASE_URL = 'https://api.x.ai/v1';
const RETRY_DELAYS = [1000, 2000, 4000];

export class XaiError extends Error {
  constructor(message: string, public status?: number) {
    super(`[xAI] ${message}`);
    this.name = 'XaiError';
  }
}

/** An attempt the caller's budget gate refused: no HTTP request was made for it. */
export class XaiBudgetError extends XaiError {
  constructor(reason: string) {
    super(`not attempted: ${reason}`);
    this.name = 'XaiBudgetError';
  }
}

export function xaiModel(): string {
  return process.env.XAI_MODEL?.trim() || DEFAULT_XAI_MODEL;
}

/** `allowBackup`: also true when only XAI_API_KEY_BACKUP is set (market creation may use the backup key). */
export function xaiConfigured(allowBackup = false): boolean {
  return Boolean(process.env.XAI_API_KEY || (allowBackup && process.env.XAI_API_KEY_BACKUP));
}

/** Main key first, then the backup key (a separate xAI account) when the caller may use it. */
function xaiKeys(useBackupKey = false): string[] {
  const keys = [process.env.XAI_API_KEY, useBackupKey ? process.env.XAI_API_KEY_BACKUP : undefined];
  return keys.filter((k): k is string => Boolean(k?.trim()));
}

/**
 * Out of credits (402), a rejected key (401, 403), or a wrong key, which xAI reports as 400 "Incorrect API key":
 * the next key may still work. Any other 400 is a bad request and would fail on every key.
 */
function isKeyProblem(error: unknown): boolean {
  if (!(error instanceof XaiError) || error.status === undefined) return false;
  return [401, 402, 403].includes(error.status) || (error.status === 400 && /incorrect api key/i.test(error.message));
}

/** Waits, but wakes early (and throws) when the signal aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal));
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(abortReason(signal as AbortSignal)); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  return reason instanceof Error ? reason : new XaiError(`aborted: ${String(reason ?? 'time budget spent')}`);
}

/**
 * One HTTP attempt to xAI, for usage accounting. `usage` is xAI's own usage object as returned (its
 * `cost_in_usd_ticks` is the billed cost, tools included); null when the attempt got no answer. Never holds a key:
 * `keySlot` only says which configured key was used.
 */
export type XaiUsageEvent = {
  outcome: 'ok' | 'http_error' | 'network_error' | 'aborted';
  status: number | null;
  usage: unknown;
  responseId: string | null;
  model: string | null;
  keySlot: 'main' | 'backup';
  durationMs: number;
  error: string | null;
};
export type XaiUsageReporter = (event: XaiUsageEvent) => void | Promise<void>;

/** Reporting never breaks a call: a reporter that throws or rejects is ignored. */
async function report(onUsage: XaiUsageReporter | undefined, event: XaiUsageEvent): Promise<void> {
  if (!onUsage) return;
  try {
    await onUsage(event);
  } catch {
    // Accounting is best effort here; the caller's budget gate decides whether a call may start.
  }
}

const keySlot = (key: string): 'main' | 'backup' => (key === process.env.XAI_API_KEY ? 'main' : 'backup');

/**
 * Granted before one HTTP attempt: that attempt's own usage reporter (so its record carries its own hold) and `settle`,
 * called once after the attempt has been reported, to reconcile the hold with that record.
 */
export type AttemptPermit = { ok: true; onUsage?: XaiUsageReporter; settle?: () => Promise<void> } | { ok: false; reason: string };
/** Asked before every HTTP attempt, retries and backup-key attempts included. A refusal sends nothing. */
export type AttemptGate = (info: { keySlot: 'main' | 'backup' }) => Promise<AttemptPermit>;

export type XaiCallOptions = {
  /** Aborts the request and any retry; no attempt starts once it has fired. */
  signal?: AbortSignal;
  /** Called once per HTTP attempt, retries included, so callers can count every billed call. */
  onAttempt?: () => void;
  /** Called after each HTTP attempt (success or failure) with what xAI reported, for the usage ledger. */
  onUsage?: XaiUsageReporter;
  /** Market creation only: when the main key is out of credits or rejected, try XAI_API_KEY_BACKUP. */
  useBackupKey?: boolean;
  /** Budget gate, asked before each HTTP attempt (request cap and spending hold). Refused: XaiBudgetError, no request. */
  beforeAttempt?: AttemptGate;
};

/**
 * POST with retries on network errors, 429 and 5xx. 4xx (bad request, auth) fail at once, except that with
 * `useBackupKey` a key problem (401, 402, 403) on the main key moves on to the backup key.
 */
export async function xaiPost(path: string, body: unknown, retries = RETRY_DELAYS.length, options: XaiCallOptions = {}): Promise<any> {
  const keys = xaiKeys(options.useBackupKey);
  if (!keys.length) throw new XaiError('XAI_API_KEY is not configured');
  for (let i = 0; i < keys.length; i++) {
    try {
      return await xaiPostWithKey(keys[i], path, body, retries, options);
    } catch (error) {
      if (!isKeyProblem(error) || i === keys.length - 1) throw error;
    }
  }
  throw new XaiError('no xAI key worked');
}

async function xaiPostWithKey(key: string, path: string, body: unknown, retries: number, options: XaiCallOptions): Promise<any> {
  const { signal, onAttempt } = options;
  const slot = keySlot(key);
  let lastError: unknown;
  for (let attempt = 0; attempt < Math.max(1, retries); attempt++) {
    if (signal?.aborted) throw abortReason(signal);
    const permit = options.beforeAttempt ? await options.beforeAttempt({ keySlot: slot }) : null;
    if (permit && !permit.ok) {
      const after = lastError instanceof Error ? ` (after: ${lastError.message.slice(0, 160)})` : '';
      throw new XaiBudgetError(`${permit.reason}${after}`);
    }
    if (signal?.aborted) { await permit?.settle?.().catch(() => undefined); throw abortReason(signal); }
    onAttempt?.();
    const onUsage = permit?.onUsage ?? options.onUsage;
    const startedAt = Date.now();
    const base = { keySlot: slot, responseId: null, model: null, usage: null } as const;
    try {
    try {
      const response = await fetch(`${BASE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      });
      if (response.ok) {
        const json = await response.json();
        await report(onUsage, {
          ...base, outcome: 'ok', status: response.status, usage: json?.usage ?? null,
          responseId: json?.id ? String(json.id) : null, model: json?.model ? String(json.model) : null,
          durationMs: Date.now() - startedAt, error: null,
        });
        return json;
      }
      const text = (await response.text()).slice(0, 300);
      const error = new XaiError(`API error ${response.status}: ${text}`, response.status);
      await report(onUsage, { ...base, outcome: 'http_error', status: response.status, durationMs: Date.now() - startedAt, error: error.message });
      if (response.status < 500 && response.status !== 429) throw error;
      lastError = error;
    } catch (error) {
      if (error instanceof XaiError && error.status && error.status < 500 && error.status !== 429) throw error;
      if (!(error instanceof XaiError)) {
        await report(onUsage, {
          ...base, outcome: signal?.aborted ? 'aborted' : 'network_error', status: null, durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
        });
      }
      if (signal?.aborted) throw abortReason(signal);
      lastError = error;
    }
    } finally {
      // After the attempt's report: its hold is reconciled with its own usage record.
      await permit?.settle?.().catch(() => undefined);
    }
    if (attempt < retries - 1) await sleep(RETRY_DELAYS[attempt] ?? 4000, signal);
  }
  throw lastError instanceof Error ? lastError : new XaiError(String(lastError));
}

export type GrokCitation = { url: string; title: string | null; kind: 'x' | 'web' };

export type GrokSearchResult = {
  text: string;
  citations: GrokCitation[];
  model: string;
  responseId: string | null;
  usage: unknown;
};

export function citationKind(url: string): 'x' | 'web' {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return host === 'x.com' || host === 'twitter.com' ? 'x' : 'web';
  } catch {
    return 'web';
  }
}

/** Reads the Responses API output: message text plus url_citation annotations (deduped). */
export function parseResponsesOutput(json: any): { text: string; citations: GrokCitation[] } {
  const texts: string[] = [];
  const seen = new Map<string, GrokCitation>();
  const add = (url: unknown, title: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url) || seen.has(url)) return;
    // Titles are sometimes just "1" (a marker) or the URL itself; neither is a real title.
    const real = typeof title === 'string' && title.length > 2 && title !== url;
    seen.set(url, { url, title: real ? title : null, kind: citationKind(url) });
  };
  for (const item of Array.isArray(json?.output) ? json.output : []) {
    if (item?.type !== 'message') continue;
    for (const part of Array.isArray(item.content) ? item.content : []) {
      if (part?.type !== 'output_text' || typeof part.text !== 'string') continue;
      texts.push(part.text);
      for (const a of Array.isArray(part.annotations) ? part.annotations : []) {
        if (a?.type === 'url_citation') add(a.url, a.title);
      }
    }
  }
  // Some responses also carry a flat list of every source consulted.
  for (const url of Array.isArray(json?.citations) ? json.citations : []) add(url, null);
  return { text: texts.join('\n').trim(), citations: [...seen.values()] };
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

type GrokSearchInput = {
  prompt: string;
  sources?: ('x' | 'web')[];
  lookbackDays?: number;
  maxTurns?: number;
  now?: Date;
  signal?: AbortSignal;
  onAttempt?: () => void;
  onUsage?: XaiUsageReporter;
  useBackupKey?: boolean;
  beforeAttempt?: AttemptGate;
};

function searchRequestBody(input: GrokSearchInput): Record<string, unknown> {
  const sources = input.sources ?? ['x', 'web'];
  const now = input.now ?? new Date();
  const from = new Date(now.getTime() - (input.lookbackDays ?? 3) * 86_400_000);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const tools: Record<string, unknown>[] = [];
  if (sources.includes('x')) tools.push({ type: 'x_search', from_date: isoDay(from), to_date: isoDay(tomorrow) });
  if (sources.includes('web')) tools.push({ type: 'web_search' });
  return {
    model: xaiModel(),
    input: [{ role: 'user', content: input.prompt }],
    tools,
    max_turns: input.maxTurns ?? 3,
  };
}

/**
 * Ask Grok with live X and/or web search. `lookbackDays` bounds X search to recent posts.
 * `maxTurns` caps how many search rounds the model may run, which caps cost.
 */
export async function grokSearch(input: GrokSearchInput): Promise<GrokSearchResult> {
  const json = await xaiPost('/responses', searchRequestBody(input), RETRY_DELAYS.length, {
    signal: input.signal, onAttempt: input.onAttempt, onUsage: input.onUsage, useBackupKey: input.useBackupKey,
    beforeAttempt: input.beforeAttempt,
  });
  const { text, citations } = parseResponsesOutput(json);
  if (!text) throw new XaiError('Grok returned no answer text');
  return { text, citations, model: String(json?.model ?? xaiModel()), responseId: json?.id ? String(json.id) : null, usage: json?.usage ?? null };
}

export type GrokStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string; citations: GrokCitation[]; model: string };

type ResponsesEvent =
  | { kind: 'delta'; text: string }
  | { kind: 'completed'; response: any }
  | { kind: 'error'; message: string };

/**
 * Reads one Responses API stream frame (https://docs.x.ai "Streaming"): `response.output_text.delta` carries answer
 * text, `response.completed` carries the whole response (message text and url_citation annotations, parsed by
 * `parseResponsesOutput`), `response.failed` / `error` end the stream with a message. Reasoning, search-call and
 * content-part events are ignored. There is no `[DONE]` sentinel.
 */
export function interpretResponsesFrame(frame: SseFrame): ResponsesEvent | null {
  let data: any;
  try { data = JSON.parse(frame.data); } catch { return null; }
  const type = typeof data?.type === 'string' ? data.type : frame.event;
  if (type === 'response.output_text.delta') {
    return typeof data.delta === 'string' && data.delta ? { kind: 'delta', text: data.delta } : null;
  }
  if (type === 'response.completed' || type === 'response.incomplete') return { kind: 'completed', response: data.response ?? {} };
  if (type === 'response.failed' || type === 'error') {
    const message = data?.response?.error?.message ?? data?.error?.message ?? data?.message;
    return { kind: 'error', message: typeof message === 'string' && message ? message.slice(0, 300) : 'stream failed' };
  }
  return null;
}

/**
 * Streaming variant of `grokSearch` (Responses API with `stream: true`). Yields `delta` events as text arrives and
 * one final `done` event with the full text and citations. One attempt, no retries: callers fall back to
 * `grokSearch` when this throws before any delta. Aborting `signal` cancels the upstream request.
 */
export async function* grokSearchStream(input: GrokSearchInput): AsyncGenerator<GrokStreamEvent> {
  const key = process.env.XAI_API_KEY;
  if (!key) throw new XaiError('XAI_API_KEY is not configured');
  input.onAttempt?.();
  const startedAt = Date.now();
  // Exactly one usage report per stream: from response.completed when it arrives, otherwise when the stream stops.
  let reported = false;
  const reportOnce = async (event: Omit<XaiUsageEvent, 'keySlot' | 'durationMs'>) => {
    if (reported) return;
    reported = true;
    await report(input.onUsage, { ...event, keySlot: 'main', durationMs: Date.now() - startedAt });
  };
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/responses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ ...searchRequestBody(input), stream: true }),
      signal: input.signal,
      redirect: 'error',
    });
  } catch (error) {
    await reportOnce({
      outcome: input.signal?.aborted ? 'aborted' : 'network_error', status: null, usage: null, responseId: null, model: null,
      error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
    });
    throw error;
  }
  if (!response.ok) {
    const error = new XaiError(`API error ${response.status}: ${(await response.text()).slice(0, 300)}`, response.status);
    await reportOnce({ outcome: 'http_error', status: response.status, usage: null, responseId: null, model: null, error: error.message });
    throw error;
  }
  if (!response.body) {
    await reportOnce({ outcome: 'ok', status: response.status, usage: null, responseId: null, model: null, error: 'empty stream' });
    throw new XaiError('Grok returned an empty stream');
  }
  const status = response.status;

  const parser = createSseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let streamed = '';
  // The response.completed payload, kept for the usage report (it carries `usage` and the response id).
  let completed: any = null;
  const handle = function* (frames: SseFrame[]): Generator<GrokStreamEvent | 'end'> {
    for (const frame of frames) {
      const event = interpretResponsesFrame(frame);
      if (!event) continue;
      if (event.kind === 'delta') {
        streamed += event.text;
        yield { type: 'delta', text: event.text };
      } else if (event.kind === 'error') {
        throw new XaiError(event.message);
      } else {
        const parsed = parseResponsesOutput(event.response);
        completed = event.response;
        const text = parsed.text || streamed.trim();
        if (!text) throw new XaiError('Grok returned no answer text');
        yield { type: 'done', text, citations: parsed.citations, model: String(event.response?.model ?? xaiModel()) };
        yield 'end';
        return;
      }
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const frames = done ? [...parser.push(decoder.decode()), ...parser.flush()] : parser.push(decoder.decode(value, { stream: true }));
      for (const out of handle(frames)) {
        if (out === 'end') return;
        yield out;
      }
      if (done) break;
    }
  } finally {
    // Stops the upstream request when the consumer quits early (client disconnect) or after an error.
    await reader.cancel().catch(() => undefined);
    await reportOnce({
      outcome: completed ? 'ok' : input.signal?.aborted ? 'aborted' : 'ok', status, usage: completed?.usage ?? null,
      responseId: completed?.id ? String(completed.id) : null, model: completed?.model ? String(completed.model) : null,
      error: completed ? null : 'stream ended without response.completed',
    });
  }
  // The stream ended without response.completed: keep what arrived rather than losing it.
  if (!streamed.trim()) throw new XaiError('Grok stream ended without an answer');
  yield { type: 'done', text: streamed.trim(), citations: [], model: xaiModel() };
}

/** Pulls the first JSON object out of a model reply (handles ```json fences and citation markers). */
export function extractJson<T = unknown>(text: string): T {
  const cleaned = text.replace(/```(?:json)?/gi, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) throw new XaiError('No JSON object in Grok reply');
  // Inline citation links like [[1]](https://…) can land inside strings; strip them before parsing.
  const body = cleaned.slice(start, end + 1).replace(/\[\[\d+\]\]\([^)]*\)/g, '');
  try {
    return JSON.parse(body) as T;
  } catch (error) {
    throw new XaiError(`Invalid JSON from Grok: ${error instanceof Error ? error.message : String(error)}`);
  }
}
