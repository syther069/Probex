import { NextResponse } from 'next/server';
import { usageReporter } from '@/lib/ai-usage-store';
import { grokSearch, xaiConfigured } from '@/lib/xai';
import { buildAskPrompt, cleanAnswer, validateHistory, validateQuestion, validateYesPrice } from '@/lib/ask-grok-shared';
import { askEventStream, MAX_CITATIONS } from '@/lib/ask-grok-stream';
import { consumeAskQuota, loadAskContext } from '@/lib/ask-grok';
import { clientIp } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (process.env.ENABLE_ASK_GROK !== 'true' || !xaiConfigured()) {
    return NextResponse.json({ error: 'Ask Grok is not available right now.' }, { status: 503 });
  }
  const { id } = await params;
  if (!id || id.length > 200) return NextResponse.json({ error: 'Invalid market ID' }, { status: 400 });

  let question: string;
  let history: ReturnType<typeof validateHistory>;
  let yesPrice: number | null;
  try {
    const body = (await request.json().catch(() => ({}))) as { question?: unknown; history?: unknown; yesPrice?: unknown };
    question = validateQuestion(body.question);
    history = validateHistory(body.history);
    yesPrice = validateYesPrice(body.yesPrice);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid question' }, { status: 400 });
  }

  try {
    const context = await loadAskContext(id);
    if (!context) return NextResponse.json({ error: 'Market not found' }, { status: 404 });
    const limited = await consumeAskQuota(clientIp(request));
    if (limited) return NextResponse.json({ error: limited }, { status: 429 });
    // Questions and conversations are never stored; only aggregate usage counts are kept.
    const prompt = buildAskPrompt(context, question, { history, yesPrice });
    if (request.headers.get('accept')?.includes('text/event-stream')) {
      return new Response(askEventStream({ prompt, signal: request.signal }), {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' },
      });
    }
    const result = await grokSearch({ prompt, sources: ['x', 'web'], lookbackDays: 7, maxTurns: 3, signal: request.signal, onUsage: usageReporter('ask-grok') });
    return NextResponse.json({ answer: cleanAnswer(result.text), citations: result.citations.slice(0, MAX_CITATIONS), model: result.model });
  } catch (error) {
    console.error('Ask Grok failed:', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Grok could not answer right now. Please try again in a moment.' }, { status: 502 });
  }
}
