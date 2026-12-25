import Switch from '@/components/ui/Switch';
import type { Visibility } from '@/lib/profile-rules';

const PARTS: { id: keyof Visibility; label: string; detail: string }[] = [
  { id: 'profile', label: 'Name, photo and bio', detail: 'Who you are on Probex.' },
  { id: 'positions', label: 'Open positions', detail: 'The markets you hold shares in now, what you paid and what they are worth.' },
  { id: 'history', label: 'Trades and history', detail: 'The markets you traded and how they ended. Markets you still hold shares in are left out while Open positions is off.' },
  { id: 'links', label: 'X and Discord names', detail: 'Shown as not verified.' },
];

/** The user's own choice of what their public page shows, part by part. */
export default function VisibilitySwitches({ value, onChange }: { value: Visibility; onChange: (next: Visibility) => void }) {
  return (
    <div>
      <ul className="space-y-3.5">
        {PARTS.map(({ id, label, detail }) => (
          <li key={id}>
            <Switch checked={value[id]} onChange={(on) => onChange({ ...value, [id]: on })} label={label} className="[&>label]:font-medium [&>label]:text-ink" />
            <p className="mt-0.5 pl-11 text-[13px] leading-snug text-ink-3">{detail}</p>
          </li>
        ))}
      </ul>
      <p className="mt-4 border-t border-rule pt-3 text-[13px] leading-relaxed text-ink-2">
        Trades on a blockchain are public anyway. This only controls what Probex shows on your profile page. Your email is never shown.
      </p>
    </div>
  );
}
