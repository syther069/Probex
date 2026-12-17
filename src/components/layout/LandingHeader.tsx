'use client';

import Link from 'next/link';
import { ArrowUpRight, Moon, Sun } from 'lucide-react';
import { useEffect, useState, type MouseEvent } from 'react';
import Logo from '@/components/ui/Logo';
import { useTheme } from '@/components/ui/useTheme';
import s from './LandingHeader.module.css';

export const LANDING_SECTIONS = [
  { id: 'how-it-works', label: 'X Intents' },
  { id: 'forecasts', label: 'AI forecasts' },
  { id: 'settlement', label: 'Settlement' },
  { id: 'faq', label: 'FAQ' },
];

function ThemeSwitch() {
  const { resolved, setPref } = useTheme();
  const next = resolved === 'dark' ? 'light' : 'dark';
  function toggle(event: MouseEvent<HTMLButtonElement>) {
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setPref(next);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const change = document.startViewTransition(() => setPref(next));
    // A second click can skip the snapshot. The preference still applies.
    void change.ready.then(() => {
      document.documentElement.animate({
        clipPath: [0, radius].map(r => `circle(${r}px at ${x}px ${y}px)`),
      }, { duration: 490, easing: 'cubic-bezier(.25,.7,.25,1)', pseudoElement: '::view-transition-new(root)' });
    }, () => {});
  }
  return (
    <button type="button" className={s.theme} onClick={toggle} aria-label={`Switch to ${next} mode`}>
      {next === 'dark' ? <Moon size={18} aria-hidden /> : <Sun size={19} aria-hidden />}
      <span aria-hidden>{next === 'dark' ? 'Dark' : 'Light'} mode</span>
    </button>
  );
}

export default function LandingHeader() {
  const [current, setCurrent] = useState('');

  useEffect(() => {
    const sections = LANDING_SECTIONS.map(({ id }) => document.getElementById(id));
    // The mobile header has two rows. Track the section just under it.
    let observer: IntersectionObserver | undefined;
    function observe() {
      // Some browsers briefly report a zero-height viewport when resizing.
      const height = window.innerHeight;
      if (height < 3) return;
      observer?.disconnect();
      const top = Math.min(height - 2, Math.max(116, Math.round(height * .22)));
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) setCurrent(entry.target.id);
          else setCurrent(previous => previous === entry.target.id ? '' : previous);
        }
      }, { rootMargin: `${-top}px 0px ${top + 2 - height}px 0px` });
      for (const section of sections) if (section) observer.observe(section);
    }
    observe();
    window.addEventListener('resize', observe);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', observe);
    };
  }, []);

  return (
    <header className={s.header}>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:rounded-md focus:bg-panel focus:p-3">
        Skip to content
      </a>
      <div className={s.bar}>
        <a href="#main" aria-label="Probex home" className={s.brand}><Logo size={34} wordmark /></a>
        <nav aria-label="On this page" className={s.links}>
          {LANDING_SECTIONS.map(({ id, label }) => (
            <a href={'#' + id} key={id} aria-current={current === id ? 'location' : undefined}>{label}</a>
          ))}
        </nav>
        <div className={s.actions}>
          <ThemeSwitch />
          <Link href="/markets" className={s.cta}>
            Open markets <ArrowUpRight aria-hidden size={17} />
          </Link>
        </div>
      </div>
    </header>
  );
}
