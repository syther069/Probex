import { positionLabel, type Token } from '@/lib/market-display';

/**
 * Text for the V2 / external position modal, by token (rebuild plan Phase 2). The modal trades FOLLOW/FADE on chain;
 * the user only ever sees YES/NO. The "follows the AI" hint appears only for a real ArcSignal pick (aiPick), never for
 * the thesis side a mirrored market was created with.
 */
export function positionCopy(input: { token: Token; aiPick: Token | null }) {
  const label = positionLabel(input);
  const other: Token = input.token === 'YES' ? 'NO' : 'YES';
  return {
    label,
    toast: `${label} placed on Arc.`,
    submit: `Place ${input.token} position`,
    ifRight: `If ${input.token} wins`,
    ifWrong: `If ${other} wins`,
  };
}

export function PositionPreview(props: { token: Token; ifRight: string; profitIfRight: string; ifWrong: string }) {
  const copy = positionCopy({ token: props.token, aiPick: null });
  return (
    <div className="grid grid-cols-2 gap-2 font-sans text-sm" aria-live="polite">
      <div className="rounded-xl border border-success/40 bg-success/10 p-3">
        <span className="block text-xs text-ink-2">{copy.ifRight}</span>
        <strong className="text-success">You get ≈ {props.ifRight}</strong>
        <span className="block text-xs text-ink-2">profit ≈ {props.profitIfRight}</span>
      </div>
      <div className="rounded-xl border border-danger/30 bg-danger/10 p-3">
        <span className="block text-xs text-ink-2">{copy.ifWrong}</span>
        <strong className="text-danger">You lose {props.ifWrong}</strong>
      </div>
    </div>
  );
}
