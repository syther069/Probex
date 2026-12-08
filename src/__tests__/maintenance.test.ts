import { describe, expect, it } from 'vitest';
import { MAINTENANCE_HTML, isMaintenancePath, maintenanceEnabled } from '@/lib/maintenance';

describe('maintenance mode', () => {
  it('is off unless MAINTENANCE_MODE is exactly true', () => {
    expect(maintenanceEnabled({})).toBe(false);
    expect(maintenanceEnabled({ MAINTENANCE_MODE: 'false' })).toBe(false);
    expect(maintenanceEnabled({ MAINTENANCE_MODE: '1' })).toBe(false);
    expect(maintenanceEnabled({ MAINTENANCE_MODE: 'true' })).toBe(true);
    expect(maintenanceEnabled({ MAINTENANCE_MODE: ' TRUE ' })).toBe(true);
  });

  it('defaults to off when the variable is unset, so a fresh deploy shows the site', () => {
    expect(maintenanceEnabled({ MAINTENANCE_MODE: undefined })).toBe(false);
    expect(maintenanceEnabled({ MAINTENANCE_MODE: '' })).toBe(false);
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
    expect(MAINTENANCE_HTML).toContain('ArcSignal is being upgraded');
    expect(MAINTENANCE_HTML).toContain('new name and a new concept');
    expect(MAINTENANCE_HTML).not.toMatch(/<script/i);
  });
});
