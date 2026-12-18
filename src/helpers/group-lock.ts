import { TransactionType } from '@prisma/client';

// A settled group stays open for a week after its last settlement, then no money can be added,
// changed or removed. Nothing is stored: the lock follows from the group's own transactions.
export const GROUP_LOCK_DELAY_MS = 7 * 24 * 60 * 60 * 1000;

export type LastTransaction = { type: TransactionType; createdAt: Date };

// When the group locks (or locked), or null if it isn't heading for a lock. A group is only
// headed for one when nobody owes anything and the newest transaction is the settlement that
// closed it out.
export function groupLockedAt(
  remainingDebts: number,
  lastTransaction: LastTransaction | null | undefined,
): Date | null {
  if (remainingDebts !== 0 || lastTransaction?.type !== 'SETTLEMENT')
    return null;

  return new Date(lastTransaction.createdAt.getTime() + GROUP_LOCK_DELAY_MS);
}

export function groupLockState(
  remainingDebts: number,
  lastTransaction: LastTransaction | null | undefined,
  now = new Date(),
) {
  const lockedAt = groupLockedAt(remainingDebts, lastTransaction);

  return {
    isLocked: !!lockedAt && lockedAt <= now,
    lockedAt,
  };
}
