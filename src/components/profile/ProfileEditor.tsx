'use client';

import { useEffect, useId, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import Button from '@/components/ui/Button';
import Dialog from '@/components/ui/Dialog';
import { ProfileSaveError, type useOwnProfile } from '@/hooks/useOwnProfile';
import { checkProfile, NOTHING_PUBLIC, type ProfileDraft, type ProfileErrors } from '@/lib/profile-rules';
import ProfileFields from './ProfileFields';
import VisibilitySwitches from './VisibilitySwitches';

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

async function uploadPhoto(file: File): Promise<{ url: string } | { error: string }> {
  if (!PHOTO_TYPES.includes(file.type)) return { error: 'Choose a JPG, PNG or WebP image.' };
  if (file.size > 2 * 1024 * 1024) return { error: 'Choose an image of 2 MB or smaller.' };
  const form = new FormData();
  form.append('image', file);
  const response = await fetch('/api/profile/upload', { method: 'POST', body: form }).catch(() => null);
  const answer = await response?.json().catch(() => null) as { url?: string; error?: string } | null | undefined;
  return response?.ok && answer?.url ? { url: answer.url } : { error: answer?.error ?? 'The photo could not be uploaded. Try again.' };
}

/**
 * The edit form. While creating a profile it also asks, once, what should be public; everything starts off. Saving is one
 * request with the session cookie, so the wallet never opens.
 */
export default function ProfileEditor({ address, start, creating, save, onClose, onSignIn }: {
  address: string; start: ProfileDraft; creating: boolean; save: ReturnType<typeof useOwnProfile>['save']; onClose: () => void; onSignIn: () => void;
}) {
  const [draft, setDraft] = useState(start);
  const [visibility, setVisibility] = useState(NOTHING_PUBLIC);
  const [errors, setErrors] = useState<ProfileErrors>({});
  const [problem, setProblem] = useState<{ text: string; signedOut: boolean } | null>(null);
  const [uploading, setUploading] = useState(false);
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const busy = uploading || save.isPending;

  const change = (next: Partial<ProfileDraft>) => {
    setDraft((now) => ({ ...now, ...next }));
    setErrors((now) => ({ ...now, ...Object.fromEntries(Object.keys(next).map((key) => [key, undefined])) }));
  };
  // Takes the user to the first field that needs a change, which may be out of sight on a phone.
  useEffect(() => {
    if (Object.values(errors).some(Boolean)) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const onPhoto = async (file: File) => {
    setUploading(true);
    const result = await uploadPhoto(file);
    setUploading(false);
    if ('url' in result) change({ avatarUrl: result.url });
    else setErrors((now) => ({ ...now, avatarUrl: result.error }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setProblem(null);
    const checked = checkProfile(draft);
    if (!checked.ok) { setErrors(checked.errors); return; }
    try {
      await save.mutateAsync({ profile: draft, visibility: creating ? visibility : undefined });
      toast.success('Profile saved.');
      onClose();
    } catch (error) {
      const said = error instanceof ProfileSaveError ? error : null;
      setErrors(said?.errors ?? {});
      if (!said || Object.keys(said.errors).length === 0) setProblem({ text: said?.message ?? 'This could not be saved. Try again.', signedOut: said?.signedOut ?? false });
    }
  };

  return (
    <Dialog
      open onClose={() => { if (!busy) onClose(); }}
      title={creating ? 'Create your profile' : 'Edit profile'}
      description="Every field is optional. Saving is free and does not open your wallet."
      footer={(
        <div className="space-y-3">
          {problem && (
            <p role="alert" className="text-sm text-danger">
              {problem.text}{' '}
              {problem.signedOut && <button type="button" onClick={onSignIn} className="font-medium underline underline-offset-2">Sign in</button>}
            </p>
          )}
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button type="submit" form={formId} disabled={busy} loading={save.isPending}>{save.isPending ? 'Saving…' : 'Save profile'}</Button>
          </div>
        </div>
      )}
    >
      <form ref={form} id={formId} onSubmit={(event) => void submit(event)} noValidate>
        <ProfileFields draft={draft} errors={errors} address={address} onChange={change} onPhoto={(file) => void onPhoto(file)} uploading={uploading} />
        {creating && (
          <fieldset className="mt-6 rounded-2xl border border-rule bg-page/50 p-4">
            <legend className="px-1.5 text-[15px] font-semibold text-ink">Make your profile public?</legend>
            <p className="mb-4 text-[13px] leading-relaxed text-ink-2">This is up to you. Your profile is private until you switch something on, and you can change it at any time.</p>
            <VisibilitySwitches value={visibility} onChange={setVisibility} />
          </fieldset>
        )}
      </form>
    </Dialog>
  );
}
