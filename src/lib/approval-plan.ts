// Shared by the buy and sell windows: how much to approve, and whether an approval is needed at all.
export const APPROVAL_BUDGET_MULTIPLE = 5n;

/** Amount to approve: the exact trade size, or a budget of several trades so later trades skip the approval. */
export function approvalAmount(amount: bigint, exact: boolean): bigint {
  return exact ? amount : amount * APPROVAL_BUDGET_MULTIPLE;
}

/** Approve only when the current allowance is below the amount being spent. */
export function planApproval({ allowance, needed, exact }: { allowance: bigint; needed: bigint; exact: boolean }): {
  needsApproval: boolean;
  approveAmount: bigint;
} {
  if (needed <= 0n || allowance >= needed) return { needsApproval: false, approveAmount: 0n };
  return { needsApproval: true, approveAmount: approvalAmount(needed, exact) };
}

/** Wallet confirmations a sell needs: V2.1 is one router call; older markets swap then merge. */
export function sellConfirmations({ v21, needsApproval }: { v21: boolean; needsApproval: boolean }): number {
  return (v21 ? 1 : 2) + (needsApproval ? 1 : 0);
}
