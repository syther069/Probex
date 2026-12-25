'use client';

/**
 * The icons of the Analytics page. It is drawn on the server, and a server component that imports the icon library itself
 * makes every visitor download all of it (272 KB). Behind this client boundary only these four are sent.
 */
export { Check, ChevronRight, Info, X as Cross } from '@/components/ui/icons';
