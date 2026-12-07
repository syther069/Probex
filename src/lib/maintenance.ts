/**
 * Maintenance mode: every page request gets one standalone notice page (no app shell, no wallet code).
 * API routes, Next.js assets and public files are left alone so scheduled jobs and the logo keep working.
 * Live-site branch: ON by default while ArcSignal is rebuilt; MAINTENANCE_MODE=false turns it off. Pure functions, used by src/proxy.ts.
 */

export function maintenanceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.MAINTENANCE_MODE?.trim().toLowerCase() !== 'false';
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
<title>ArcSignal is being upgraded</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px;
    background: radial-gradient(ellipse at top, #1a1530 0%, #0b0a10 60%); color: #e7e4ec;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 560px; width: 100%; text-align: center; }
  img { display: block; margin: 0 auto; width: 64px; height: 64px; border-radius: 14px; }
  .tag { display: inline-block; margin: 20px 0 8px; padding: 4px 12px; border: 1px solid #3b3550; border-radius: 999px;
    font: 600 11px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .12em; text-transform: uppercase; color: #b9a6ff; }
  h1 { margin: 8px 0 12px; font-size: clamp(26px, 5vw, 36px); line-height: 1.2; color: #fff; }
  p { margin: 0 0 14px; font-size: 16px; line-height: 1.6; color: #b0abb5; }
  .card { margin-top: 24px; padding: 16px 18px; border: 1px solid #2a2638; border-radius: 12px; background: #12101a; text-align: left; }
  .card p { margin: 0; font-size: 14px; }
  a { color: #c8b8ff; }
  footer { margin-top: 28px; font-size: 12px; color: #6f6a78; }
</style>
</head>
<body>
<main>
  <img src="/logo.webp" alt="ArcSignal logo">
  <div class="tag">Upgrade in progress</div>
  <h1>ArcSignal is being upgraded</h1>
  <p>We have taken the site offline while we rebuild it. It will come back with a new name and a new concept.</p>
  <p>Thank you for your patience. We will share the launch date when it is ready.</p>
  <div class="card">
    <p>For updates, or questions about anything you used on ArcSignal, follow and message
      <a href="https://x.com/ArcSignal_" rel="noopener noreferrer">@ArcSignal_ on X</a>.</p>
  </div>
  <footer>ArcSignal is built on Arc and is not an official Arc or Circle product.</footer>
</main>
</body>
</html>`;
