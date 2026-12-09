'use client';

import Sheet from '@/components/ui/Sheet';
import { buttonClasses } from '@/components/ui/Button';
import { fieldClasses } from '@/components/ui/Input';

export const panelButton = `${buttonClasses('primary', 'lg')} w-full`;
export const panelGhost = `${buttonClasses('secondary', 'lg')} w-full`;
export const panelInput = fieldClasses;
export const panelLabel = 'mb-1.5 mt-4 block text-[13px] font-medium text-ink-2';

/** Shared frame for the deposit and withdraw panels: bottom sheet on phones, centered dialog above. */
export default function PanelShell({ isOpen, onClose, title, children }: Readonly<{ isOpen: boolean; onClose: () => void; title: string; children: React.ReactNode }>) {
  return <Sheet open={isOpen} onClose={onClose} title={title}>{children}</Sheet>;
}
