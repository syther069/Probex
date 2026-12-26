import { describe, expect, it } from 'vitest';
import { absoluteUrl, resolveSiteUrl } from '@/lib/site-url';

describe('resolveSiteUrl', () => {
  it('uses SITE_URL when it is a valid http(s) address, without a trailing slash', () => {
    expect(resolveSiteUrl({ SITE_URL: 'https://probex.example' })).toBe('https://probex.example');
    expect(resolveSiteUrl({ SITE_URL: ' https://probex.example/// ' })).toBe('https://probex.example');
  });

  it('keeps a path prefix if one is configured', () => {
    expect(resolveSiteUrl({ SITE_URL: 'https://example.com/probex/' })).toBe('https://example.com/probex');
  });

  it('falls back to localhost outside production', () => {
    expect(resolveSiteUrl({})).toBe('http://localhost:3000');
    expect(resolveSiteUrl({ NODE_ENV: 'development' })).toBe('http://localhost:3000');
  });

  it('falls back to the live domain, theprobex.xyz since 26 December 2026, when SITE_URL is unset', () => {
    expect(resolveSiteUrl({ NODE_ENV: 'production' })).toBe('https://theprobex.xyz');
  });

  it('ignores a value that is not an http(s) URL', () => {
    expect(resolveSiteUrl({ SITE_URL: 'not a url' })).toBe('http://localhost:3000');
    expect(resolveSiteUrl({ SITE_URL: 'javascript:alert(1)' })).toBe('http://localhost:3000');
    expect(resolveSiteUrl({ SITE_URL: 'ftp://example.com', NODE_ENV: 'production' })).toBe('https://theprobex.xyz');
  });
});

describe('absoluteUrl', () => {
  it('joins a path onto the site address with exactly one slash', () => {
    const env = { SITE_URL: 'https://probex.example/' };
    expect(absoluteUrl('/docs', env)).toBe('https://probex.example/docs');
    expect(absoluteUrl('docs/guide', env)).toBe('https://probex.example/docs/guide');
    expect(absoluteUrl('/', env)).toBe('https://probex.example/');
  });
});
