/**
 * What each label on the Analytics page means. The information tooltips and the list "How these numbers are counted" both
 * use these texts, so nothing is said only in a tooltip and the two cannot differ. They describe what src/lib/analytics.ts
 * counts: change a text when the counting changes.
 */
export type Tip = { label: string; text: string; /** Said in the list only. */ more?: string };

export const TIPS = {
  read: { label: 'Last read', text: 'When Probex last read Arc. Newer trades and results may not show here yet.' },
  fromX: { label: 'Questions from X', text: 'Markets whose idea came from a topic on X. Probex picks came from an official calendar instead.' },
  disputed: { label: 'Disputed results', text: 'Final results that someone challenged. Anyone can challenge a proposed result by posting a bond during the time to dispute.' },
  traded: {
    label: 'Traded', text: 'What people paid to buy plus what they received for selling. The starting money Probex puts into each market is not counted.',
    more: 'Every trade counts once.',
  },
  held: { label: 'Held for payouts', text: 'USDC locked in the market contracts to pay winners, including the starting money. It should always cover everything that is owed.' },
  right: {
    label: 'Who was right?', text: 'We take what each side said before trading stopped. 50% or more counts as YES. Then we compare it with the official result.',
    more: 'Cancelled markets are left out.',
  },
  x: { label: 'X', text: 'The share of sampled X posts that expected YES, read before the market opened. Newer markets show it only when enough posts were read.' },
  market: {
    label: 'The market', text: 'The YES price after the last real trade. A market without trades has no reading.',
    more: 'The 50% a market starts at is not an opinion.',
  },
  ai: { label: 'The AI', text: "The middle value of the AI agents' last forecasts before trading stopped.", more: 'It needs two agents.' },
  closed: { label: 'Closed', text: 'When the question closed. Trading normally stops a little earlier.' },
  toFinal: { label: 'Close to final', text: 'Time from closing until the result was final, including the time to dispute.' },
  dispute: { label: 'Time to dispute', text: 'How long anyone could challenge the proposed result, counted from when it was proposed.' },
  onArc: { label: 'On Arc', text: 'Public blockchain records of when the result was proposed and when it became final.' },
  price: { label: 'Price read', text: 'The price behind the proposed result, read from the named source at the closing time or just after it.' },
  open: { label: 'Open markets', text: 'Markets that can be traded now.', more: 'Once trading stops, a market waits for its result.' },
  daily: { label: 'USDC traded per day', text: 'Buys and sales added together for each day, in UTC. The chart shows 30 days at most.' },
  wallets: { label: 'Wallets', text: 'Different wallets that traded. One person can use more than one.' },
  older: { label: 'First version of Probex', text: 'The first version used shared pools. These numbers are separate and not part of the totals above.' },
} satisfies Record<string, Tip>;
/** The same labels with other words, for a network that counts in another way. */
export type Tips = Record<keyof typeof TIPS, Tip>;
