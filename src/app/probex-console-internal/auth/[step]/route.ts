import { NextResponse, type NextRequest } from 'next/server';
import { consoleRequestContext, notFoundResponse, refusalResponse } from '@/lib/admin/guard';
import { ADMIN_COOKIE, clearedSessionCookie, hashToken, readSession, sessionCookie } from '@/lib/admin/session';
import { beginLogin, beginRegistration, finishLogin, finishRegistration, hashIp } from '@/lib/admin/webauthn';

/**
 * Console sign-in endpoints, reached only as /<ADMIN_CONSOLE_PATH>/auth/<step> (src/proxy.ts). POST only, same origin
 * only. Anything else, or a console that is off, gets a 404.
 */
export const dynamic = 'force-dynamic';

const json = (body: unknown) => NextResponse.json(body, { headers: { 'cache-control': 'no-store' } });

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export async function POST(request: NextRequest, { params }: { params: Promise<{ step: string }> }) {
  const ctx = consoleRequestContext(request);
  if (!ctx) return notFoundResponse();
  const { step } = await params;
  const body = await readBody(request);
  try {
    switch (step) {
      case 'register-options':
        return json(await beginRegistration(ctx, text(body.setupCode)));
      case 'register': {
        await finishRegistration(ctx, text(body.setupCode), body.response as never, text(body.label));
        return json({ ok: true });
      }
      case 'login-options':
        return json(await beginLogin(ctx));
      case 'login': {
        const { token } = await finishLogin(ctx, body.response as never);
        const response = json({ ok: true });
        response.cookies.set(sessionCookie(token));
        return response;
      }
      case 'logout':
      case 'logout-all': {
        const token = request.cookies.get(ADMIN_COOKIE)?.value;
        const session = await readSession(ctx.store, token, ctx.now);
        if (!session) return notFoundResponse();
        if (step === 'logout') await ctx.store.deleteSession(hashToken(token!));
        else await ctx.store.deleteAllSessions();
        await ctx.store.recordEvent({ at: ctx.now, kind: step === 'logout' ? 'logout' : 'logout_all', ipHash: hashIp(ctx.ip), passkeyId: session.passkeyId, detail: null });
        const response = json({ ok: true });
        response.cookies.set(clearedSessionCookie());
        return response;
      }
      default:
        return notFoundResponse();
    }
  } catch (error) {
    return refusalResponse(error);
  }
}

export function GET() {
  return notFoundResponse();
}
