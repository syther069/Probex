'use client';

import { useId, useRef } from 'react';
import Button from '@/components/ui/Button';
import Input, { fieldClasses } from '@/components/ui/Input';
import { cx } from '@/components/ui/cx';
import { BIO_MAX, cleanBio, countCharacters, type ProfileDraft, type ProfileErrors } from '@/lib/profile-rules';
import { ProfilePhoto } from './ProfileIdentity';

/** The fields of the edit form. */
export default function ProfileFields({ draft, errors, address, onChange, onPhoto, uploading }: {
  draft: ProfileDraft; errors: ProfileErrors; address: string; onChange: (change: Partial<ProfileDraft>) => void; onPhoto: (file: File) => void; uploading: boolean;
}) {
  const file = useRef<HTMLInputElement>(null);
  const bioId = useId();
  const count = countCharacters(cleanBio(draft.bio));
  const tooLong = count > BIO_MAX;
  const bioError = errors.bio ?? (tooLong ? `${count - BIO_MAX} too many. Shorten your bio to save it.` : undefined);
  const field = (id: 'username' | 'xHandle' | 'discordName' | 'email') => ({
    value: draft[id], error: errors[id], onChange: (event: { target: { value: string } }) => onChange({ [id]: event.target.value }), autoCapitalize: 'none', spellCheck: false,
  });
  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-4">
          <ProfilePhoto address={address} avatarUrl={draft.avatarUrl || null} />
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => file.current?.click()} disabled={uploading} loading={uploading}>{uploading ? 'Uploading…' : 'Upload photo'}</Button>
              {draft.avatarUrl && !uploading && <Button variant="ghost" size="sm" onClick={() => onChange({ avatarUrl: '' })}>Remove</Button>}
            </div>
            <p className="text-xs text-ink-3">JPG, PNG or WebP, up to 2 MB. It is kept on an image host, where anyone who has its address can open it.</p>
          </div>
          <input
            ref={file} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" aria-label="Photo" tabIndex={-1}
            onChange={(event) => { const picked = event.target.files?.[0]; event.target.value = ''; if (picked) onPhoto(picked); }}
          />
        </div>
        {errors.avatarUrl && <p className="mt-2 text-xs text-danger">{errors.avatarUrl}</p>}
      </div>
      <Input label="Username" hint="3 to 20 letters, numbers or underscores." autoComplete="off" {...field('username')} />
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor={bioId} className="block text-[13px] font-medium text-ink-2">Bio</label>
          <span className={cx('font-mono text-xs num', tooLong ? 'text-danger' : 'text-ink-3')}>{count} / {BIO_MAX}</span>
        </div>
        <textarea
          id={bioId} rows={4} value={draft.bio} onChange={(event) => onChange({ bio: event.target.value })}
          aria-invalid={bioError ? true : undefined} aria-describedby={bioError ? `${bioId}-error` : undefined} className={cx(fieldClasses, 'h-auto resize-none py-2.5')}
        />
        {bioError && <p id={`${bioId}-error`} className="text-xs text-danger">{bioError}</p>}
      </div>
      <Input label="X username" placeholder="@name" autoComplete="off" {...field('xHandle')} />
      <Input label="Discord username" autoComplete="off" {...field('discordName')} />
      <Input label="Email" type="email" inputMode="email" placeholder="name@gmail.com" autoComplete="email" hint="Only you see this. It is never on your public page." {...field('email')} />
    </div>
  );
}
