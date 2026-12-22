import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

// Re-baselined 2026-12-22 to the measured sizes plus about 5% headroom, so material route growth still fails.
// The old numbers predate two changes. The landing redesign took / to about 174 KB gzip. Then commit 1ac12c8 moved
// the wallet providers (wagmi, viem and the connectors, about 240 KB gzip) from a dynamic ssr:false import into the
// root layout so pages ship real HTML. Every page downloaded that chunk before as well, right after hydration; this
// script did not count it because a lazy chunk is not in the route's client manifest. Shrinking the wallet stack
// is separate work; lower these numbers when it lands.
const budgets = {
  page: { label: '/', maximum: 440_000 },
  'analytics/page': { label: '/analytics', maximum: 450_000 },
  'leaderboard/page': { label: '/leaderboard', maximum: 450_000 },
  'markets/page': { label: '/markets', maximum: 460_000 },
};

const manifestPath = path.join('.next', 'app-build-manifest.json');
const failures = [];

function getRouteFiles(route) {
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    return manifest.pages?.[`/${route}`] ?? [];
  }

  const clientManifestPath = path.join(
    '.next',
    'server',
    'app',
    `${route}_client-reference-manifest.js`,
  );
  if (!existsSync(clientManifestPath)) return [];

  const context = {};
  context.globalThis = context;
  vm.runInNewContext(readFileSync(clientManifestPath, 'utf8'), context);
  const routeManifest = Object.values(context.__RSC_MANIFEST ?? {})[0];
  const files = new Set();
  for (const clientModule of Object.values(routeManifest?.clientModules ?? {})) {
    for (const chunk of clientModule.chunks ?? []) files.add(chunk);
  }
  return [...files];
}

for (const [route, { label, maximum }] of Object.entries(budgets)) {
  const files = getRouteFiles(route);
  if (!Array.isArray(files) || files.length === 0) {
    failures.push(`${label}: client build manifest is missing`);
    continue;
  }

  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of new Set(files.filter((entry) => entry.endsWith('.js')))) {
    const filePath = path.join('.next', file);
    rawBytes += statSync(filePath).size;
    gzipBytes += gzipSync(readFileSync(filePath)).length;
  }

  console.log(
    `${label}: ${(gzipBytes / 1024).toFixed(1)} KiB gzip `
    + `(${(rawBytes / 1024).toFixed(1)} KiB raw), budget ${(maximum / 1024).toFixed(1)} KiB`,
  );
  if (gzipBytes > maximum) {
    failures.push(`${label}: ${gzipBytes} gzip bytes exceeds ${maximum}`);
  }
}

if (failures.length > 0) {
  console.error(`Bundle budget failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
