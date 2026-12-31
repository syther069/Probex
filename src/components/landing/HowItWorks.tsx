'use client';

import { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, Check, MessagesSquare, FileCheck2, Pause, Play } from 'lucide-react';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

const examples = [
  {
    topic: 'Rates', debate: 'Is the Fed about to cut rates?',
    question: 'Will the Fed lower the upper bound of its target rate at its next scheduled meeting?',
    source: 'Federal Reserve · FOMC statement',
  },
  {
    topic: 'Inflation', debate: 'Is inflation picking up again?',
    question: 'Will the next U.S. CPI report show a monthly rise of at least 0.3% in seasonally adjusted CPI-U?',
    source: 'Bureau of Labor Statistics · CPI release',
  },
  {
    topic: 'Jobs', debate: 'Is hiring slowing down?',
    question: 'Will the next U.S. jobs report show a gain of fewer than 100,000 nonfarm payroll jobs?',
    source: 'Bureau of Labor Statistics · Employment Situation',
  },
];

export default function HowItWorks({ net }: { net: LandingNetwork }) {
  const [selected, setSelected] = useState(examples[0]);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setSelected(item => examples[(examples.indexOf(item) + 1) % examples.length]);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [playing]);
  return (
    <section id="how-it-works" aria-labelledby="how-title" className={s.section}>
      <div className={`${s.frame} ${s.split}`}>
        <div>
          <p className={s.kicker}>01 · X Intents</p>
          <h2 id="how-title" className={s.h2}>From a debate on X to a market you can trade.</h2>
          <p className={s.lede}>
            Grok finds questions people are arguing about on X. Probex drafts a YES or NO market, and a person checks it before any trading starts.
          </p>
          <ul className={s.checks}>
            <li><span><Check aria-hidden size={14} /></span><span><b>Found on X.</b> Grok surfaces the questions people are debating right now.</span></li>
            <li><span><Check aria-hidden size={14} /></span><span><b>Written as YES or NO.</b> Each draft gets a clear deadline and one source that settles it.</span></li>
            <li><span><Check aria-hidden size={14} /></span><span><b>Checked by a reviewer.</b> The question, deadline and source are approved before the market opens.</span></li>
          </ul>
          {net.exchange && <p className={s.pending}>X Intents run on Arc Testnet today. The markets on mainnet are chosen by our team.</p>}
          <div className={s.sectionCta}>
            <SiteLink href="/docs/first-trade" className={`${s.btn} ${s.btnDark}`}>First trade guide <ArrowUpRight size={17} aria-hidden /></SiteLink>
          </div>
        </div>
        <div className={s.card}>
          <div className={s.chrome}><span>probex · draft from X</span><span className={s.tag}>Example</span></div>
          <div className={s.cardBody}>
            <div className={s.topics} role="group" aria-label="Choose an example topic">
              {examples.map(item => (
                <button key={item.topic} type="button" aria-pressed={item === selected}
                  onClick={() => { setPlaying(false); setSelected(item); }}>{item.topic}</button>
              ))}
              <button type="button" className={s.play} onClick={() => setPlaying(!playing)}
                aria-label={playing ? 'Pause examples' : 'Play examples'}>
                {playing ? <Pause size={15} aria-hidden /> : <Play size={15} aria-hidden />}
                <span>{playing ? 'Pause' : 'Play'}</span>
              </button>
            </div>
            <div className={s.stories} aria-live={playing ? 'off' : 'polite'} aria-atomic="true">
              {examples.map(item => (
                <div key={item.topic} className={s.story} aria-hidden={selected !== item}>
                  <div className={s.storyRow}>
                    <MessagesSquare aria-hidden size={19} />
                    <div><span className={s.label}>Debate on X</span><p>{item.debate}</p></div>
                  </div>
                  <div className={s.storyRow}>
                    <FileCheck2 aria-hidden size={19} />
                    <div>
                      <span className={s.label}>Draft question</span>
                      <h3>{item.question}</h3>
                      <p className={s.source}><BookOpen aria-hidden size={15} />{item.source}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
