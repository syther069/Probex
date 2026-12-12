import { describe, expect, it } from 'vitest';
import { MAINTENANCE_HTML, isMaintenancePath, maintenanceEnabled } from '@/lib/maintenance';

describe('maintenance mode', () => {
  it('is on by default on the live production deploy', () => {
    expect(maintenanceEnabled({ VERCEL_ENV: 'production' })).toBe(true);
    expect(maintenanceEnabled({ VERCEL_ENV: 'production', MAINTENANCE_MODE: '' })).toBe(true);
    expect(maintenanceEnabled({ VERCEL_ENV: 'production', MAINTENANCE_MODE: 'true' })).toBe(true);
  });

  it('turns off on production only with MAINTENANCE_MODE=false', () => {
    expect(maintenanceEnabled({ VERCEL_ENV: 'production', MAINTENANCE_MODE: 'false' })).toBe(false);
    expect(maintenanceEnabled({ VERCEL_ENV: 'production', MAINTENANCE_MODE: ' FALSE ' })).toBe(false);
  });

  it('is off on localhost and preview deploys unless MAINTENANCE_MODE=true', () => {
    expect(maintenanceEnabled({})).toBe(false);
    expect(maintenanceEnabled({ VERCEL_ENV: 'preview' })).toBe(false);
    expect(maintenanceEnabled({ VERCEL_ENV: 'development', MAINTENANCE_MODE: '1' })).toBe(false);
    expect(maintenanceEnabled({ MAINTENANCE_MODE: 'true' })).toBe(true);
    expect(maintenanceEnabled({ VERCEL_ENV: 'preview', MAINTENANCE_MODE: ' TRUE ' })).toBe(true);
  });

  it('covers every page', () => {
    for (const p of ['/', '/markets', '/market/0xabc', '/portfolio', '/ops/intents', '/docs/guide']) expect(isMaintenancePath(p)).toBe(true);
  });

  it('leaves API routes, Next assets and public files alone', () => {
    for (const p of ['/api/cron/index', '/api/markets/1/ask', '/_next/static/chunks/a.js', '/logo.webp', '/favicon.ico', '/oracle-rules-event.json', '/robots.txt']) {
      expect(isMaintenancePath(p)).toBe(false);
    }
  });

  it('says what is happening and loads nothing but the logo', () => {
    expect(MAINTENANCE_HTML).toContain('Probex is under development');
    expect(MAINTENANCE_HTML).not.toContain('new name');
    expect(MAINTENANCE_HTML).not.toMatch(/<script/i);
  });
});
