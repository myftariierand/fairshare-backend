import { GROUP_LOCK_DELAY_MS, groupLockState } from './group-lock';

const now = new Date('2026-12-18T12:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const DAY = 24 * 60 * 60 * 1000;

describe('groupLockState', () => {
  it('is open for a group with no transactions', () => {
    expect(groupLockState(0, null, now)).toEqual({
      isLocked: false,
      lockedAt: null,
    });
  });

  it('is open while debts remain, however old the settlement', () => {
    const last = { type: 'SETTLEMENT' as const, createdAt: ago(30 * DAY) };
    expect(groupLockState(1, last, now).isLocked).toBe(false);
  });

  it('is open when the newest transaction is an expense', () => {
    const last = { type: 'EXPENSE' as const, createdAt: ago(30 * DAY) };
    expect(groupLockState(0, last, now).isLocked).toBe(false);
  });

  it('stays open during the week after the last settlement', () => {
    const createdAt = ago(6 * DAY);
    const state = groupLockState(0, { type: 'SETTLEMENT', createdAt }, now);
    expect(state.isLocked).toBe(false);
    expect(state.lockedAt).toEqual(
      new Date(createdAt.getTime() + GROUP_LOCK_DELAY_MS),
    );
  });

  it('locks exactly a week after the last settlement', () => {
    const last = { type: 'SETTLEMENT' as const, createdAt: ago(7 * DAY) };
    expect(groupLockState(0, last, now)).toEqual({
      isLocked: true,
      lockedAt: now,
    });
  });
});
