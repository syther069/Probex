import { X_URL } from '@/lib/links';

/**
 * Maintenance mode: every page request gets one standalone notice page (no app shell, no wallet code).
 * API routes, Next.js assets and public files are left alone so scheduled jobs and the logo keep working.
 * On by default for the live production deploy (VERCEL_ENV=production); MAINTENANCE_MODE=false turns it off there.
 * Localhost and preview deploys show the app unless MAINTENANCE_MODE=true. Pure functions, used by src/proxy.ts.
 */

export function maintenanceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const mode = env.MAINTENANCE_MODE?.trim().toLowerCase();
  if (mode === 'true') return true;
  if (mode === 'false') return false;
  return env.VERCEL_ENV === 'production';
}

/** True for requests that should get the notice: pages only. */
export function isMaintenancePath(pathname: string): boolean {
  if (pathname.startsWith('/api/') || pathname === '/api') return false;
  if (pathname.startsWith('/_next/')) return false;
  // Public files (logo.webp, favicon.ico, robots.txt, oracle-rules.json, ...) have an extension in the last segment.
  const last = pathname.split('/').pop() ?? '';
  return !/\.[a-z0-9]+$/i.test(last);
}

export const MAINTENANCE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Probex is under development</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    background: #0A1F17; color: #F2EFE6;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 560px; width: 100%; text-align: center; }
  img { display: block; margin: 0 auto; width: 64px; height: 64px; border-radius: 14px; }
  .tag { display: inline-block; margin: 20px 0 8px; padding: 4px 12px; border: 1px solid #2A4A3A; border-radius: 999px;
    font: 600 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; color: #B8D8C8; }
  h1 { margin: 8px 0 12px; font-size: clamp(26px, 5vw, 36px); line-height: 1.2; color: #F2EFE6; }
  p { margin: 0 0 14px; font-size: 16px; line-height: 1.6; color: #B8D8C8; }
  .card { margin-top: 24px; padding: 16px 18px; border: 1px solid #2A4A3A; border-radius: 12px; background: transparent; text-align: left; }
  .card p { margin: 0; font-size: 14px; }
  a { color: #B8D8C8; }
  footer { margin-top: 28px; font-size: 12px; color: #B8D8C8; }
</style>
</head>
<body>
<main>
  <img src="/logo.svg" alt="Probex logo">
  <div class="tag">Under development</div>
  <h1>Probex is under development</h1>
  <p>Probex is a prediction market with AI forecasts, built on Arc. The site is offline while we finish building and testing it.</p>
  <p>Thank you for your patience. We will share the launch date when it is ready.</p>
  <div class="card">
    <p>For updates, or questions about anything you used on Probex, follow and message
      <a href="${X_URL}" rel="noopener noreferrer">@${X_URL.split('/').pop()} on X</a>.</p>
  </div>
  <footer>Probex is built on Arc and is not an official Arc or Circle product.</footer>
</main>
</body>
</html>`;
