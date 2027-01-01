'use client';

import { useRouter } from 'next/navigation';
import React, { useState } from 'react';
import { button } from '../ActionConfirm';

/** Marks a message as done, or as open again. It changes nothing else. */
export default function MarkDone({ base, id, done }: { base: string; id: number; done: boolean }) {
  const router = useRouter();
  const [working, setWorking] = useState(false); const [failed, setFailed] = useState(false);
  const mark = async () => {
    setWorking(true); setFailed(false);
    const response = await fetch(`${base}/exchange/mark`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ id, done: !done }) }).catch(() => null);
    setWorking(false);
    if (response?.ok) router.refresh(); else setFailed(true);
  };
  return <><button type="button" className={button('plain')} disabled={working} onClick={() => void mark()}>{working ? 'Saving' : done ? 'Open again' : 'Mark as done'}</button>
    {failed ? <p role="alert" className="text-xs text-danger">This could not be saved. Try again.</p> : null}</>;
}
