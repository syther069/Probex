import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';

// Measured 2026-12-23 plus about 5% headroom, so material route growth still fails. Gzip size of the JS in each
// route's client manifest (React's framework chunks are not counted), with no NEXT_PUBLIC_* env, as in CI.
//   /             183.5 KiB   (was 408.8 KiB)
//   /analytics    192.6 KiB   (was 417.9 KiB)
//   /leaderboard  193.6 KiB   (was 418.9 KiB)
//   /markets      199.2 KiB   (was 428.3 KiB)
// The drop came from loading the Circle SDK (@circle-fin/modular-wallets-core plus viem's account-abstraction code,
// about 214 KB gzip) with import() instead of through the root layout's account provider. What is left is mostly
// wagmi, viem and TanStack Query, which the server-rendered pages need for their wallet hooks.
// Code behind import() is not in the manifest, so this script cannot see it: the Circle SDK, the wallet and sign-in
// modals and the WalletConnect / Reown AppKit provider (only loaded when a user picks it) can grow unnoticed here.
// src/__tests__/account-sdk-lazy.test.ts fails if the Circle SDK is imported statically again.
const budgets = {
  page: { label: '/', maximum: 198_000 },
  'analytics/page': { label: '/analytics', maximum: 208_000 },
  'leaderboard/page': { label: '/leaderboard', maximum: 209_000 },
  'markets/page': { label: '/markets', maximum: 215_000 },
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
