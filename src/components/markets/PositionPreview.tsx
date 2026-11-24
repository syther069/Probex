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
      <div className="rounded-xl border border-[#4FDBC8]/30 bg-[#4FDBC8]/10 p-3">
        <span className="block text-xs text-[#B0ABB5]">{copy.ifRight}</span>
        <strong className="text-[#4FDBC8]">You get ≈ {props.ifRight}</strong>
        <span className="block text-xs text-[#B0ABB5]">profit ≈ {props.profitIfRight}</span>
      </div>
      <div className="rounded-xl border border-[#FFB4AB]/30 bg-[#FFB4AB]/10 p-3">
        <span className="block text-xs text-[#B0ABB5]">{copy.ifWrong}</span>
        <strong className="text-[#FFB4AB]">You lose {props.ifWrong}</strong>
      </div>
    </div>
  );
}
