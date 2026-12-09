'use client';

import { useCallback, useSyncExternalStore } from 'react';
import {
  parseThemePref, resolveTheme, THEME_EVENT, THEME_STORAGE_KEY, type ResolvedTheme, type ThemePref,
} from '@/lib/design/theme';

const darkQuery = '(prefers-color-scheme: dark)';

function readPref(): ThemePref {
  try {
    return parseThemePref(localStorage.getItem(THEME_STORAGE_KEY)) ?? 'dark';
  } catch {
    return 'dark';
  }
}

function subscribe(notify: () => void) {
  const media = window.matchMedia(darkQuery);
  media.addEventListener('change', notify);
  window.addEventListener(THEME_EVENT, notify);
  window.addEventListener('storage', notify);
  return () => {
    media.removeEventListener('change', notify);
    window.removeEventListener(THEME_EVENT, notify);
    window.removeEventListener('storage', notify);
  };
}

function apply(resolved: ResolvedTheme) {
  document.documentElement.classList.toggle('dark', resolved === 'dark');
}

/** Theme preference stored per device; the class on <html> is set before paint by THEME_INIT_SCRIPT. */
export function useTheme(): { pref: ThemePref; resolved: ResolvedTheme; setPref: (pref: ThemePref) => void } {
  const pref = useSyncExternalStore(subscribe, readPref, () => 'dark' as ThemePref);
  const prefersDark = useSyncExternalStore(subscribe, () => window.matchMedia(darkQuery).matches, () => true);
  const resolved = resolveTheme(pref, prefersDark);

  const setPref = useCallback((next: ThemePref) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage can be blocked; the choice still applies for this page view.
    }
    apply(resolveTheme(next, window.matchMedia(darkQuery).matches));
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  return { pref, resolved, setPref };
}
