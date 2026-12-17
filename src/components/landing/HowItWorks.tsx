'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, MessagesSquare, FileCheck2, Pause, Play } from 'lucide-react';
import s from './landing.module.css';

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

export default function HowItWorks() {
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
    <section id="how-it-works" aria-labelledby="how-title" className={s.frame + ' ' + s.split + ' ' + s.intents}>
      <div>
        <p className={s.label}>01 / X Intents</p>
        <h2 id="how-title">From debate to market.</h2>
        <p className={s.description}>
          Grok finds questions people are debating on X. Probex drafts a YES or NO market.
          A reviewer checks the question, deadline and source before it opens for trading.
        </p>
        <Link href="/guide" className={s.inline}>First trade guide <ArrowUpRight size={18} aria-hidden /></Link>
      </div>
      <div className={s.example}>
        <div className={s.topics} role="group" aria-label="Choose an example topic">
          {examples.map(item => (
            <button key={item.topic} type="button" aria-pressed={item === selected}
              onClick={() => { setPlaying(false); setSelected(item); }}>{item.topic}</button>
          ))}
          <button type="button" className={s.play} onClick={() => setPlaying(!playing)}
            aria-label={playing ? 'Pause examples' : 'Play examples'}>
            {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
            <span>{playing ? 'Pause' : 'Play'}</span>
          </button>
        </div>
        <div className={s.stories} aria-live={playing ? 'off' : 'polite'} aria-atomic="true">
          {examples.map(item => (
            <div key={item.topic} className={s.story} aria-hidden={selected !== item}>
              <div>
                <MessagesSquare aria-hidden size={20} />
                <span className={s.label}>Example debate</span>
                <p>{item.debate}</p>
              </div>
              <div>
                <FileCheck2 aria-hidden size={20} />
                <span className={s.label}>Draft question</span>
                <h3>{item.question}</h3>
                <p className={s.source}><BookOpen aria-hidden size={16} />{item.source}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
