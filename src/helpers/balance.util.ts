import { Prisma, TransactionType } from '@prisma/client';

type Person = {
  id: string;
  name: string;
};

type Balance = {
  from: Person;
  to: Person;
  amount: number;
};

type Transaction = Prisma.TransactionGetPayload<{
  include: {
    splits: { include: { user: { select: { id: true; name: true } } } };
    paidBy: { select: { id: true; name: true } };
  };
}>;

// Amounts are stored with two decimals, so whole cents add up without rounding errors
const toCents = (amount: Prisma.Decimal) => amount.mul(100).toNumber();

// Names come from the transactions, not the member list: people who have left the
// group are still part of its history
const getPeople = (transactions: Transaction[]) => {
  const people = new Map<string, Person>();

  for (const { paidBy, splits } of transactions) {
    people.set(paidBy.id, { id: paidBy.id, name: paidBy.name });
    for (const { user } of splits) {
      people.set(user.id, { id: user.id, name: user.name });
    }
  }

  return people;
};

export class BalanceUtil {
  // ------------------------
  // 1. Calculate raw balances
  // ------------------------
  static calculateGroupBalances(transactions: Transaction[]): Balance[] {
    const people = getPeople(transactions);
    const owed = new Map<string, Map<string, number>>();

    for (const { type, paidById, splits } of transactions) {
      if (type !== TransactionType.EXPENSE) continue;

      for (const { userId, amount } of splits) {
        if (userId === paidById) continue;

        const fromUser = owed.get(userId) ?? new Map<string, number>();
        fromUser.set(paidById, (fromUser.get(paidById) ?? 0) + toCents(amount));
        owed.set(userId, fromUser);
      }
    }

    // Convert to array without netting
    const result: Balance[] = [];
    for (const [from, fromUser] of owed) {
      for (const [to, cents] of fromUser) {
        if (cents !== 0) {
          result.push({
            from: people.get(from)!,
            to: people.get(to)!,
            amount: cents / 100,
          });
        }
      }
    }

    return result;
  }

  // ------------------------
  // 2. Simplify balances
  // ------------------------
  // Walks the history in order. An expense changes what people owe, so the suggestions are
  // planned again from everyone's net balance. A settlement pays one suggested debt, so it only
  // reduces that pair and the other suggestions stay as they were. If a settlement doesn't fit
  // a suggestion (older data, or more than the pair owed), the suggestions are planned again.
  static simplifyBalances(transactions: Transaction[]): Balance[] {
    const people = getPeople(transactions);
    const net = new Map<string, number>();
    // debtor -> creditor -> cents, in the order they were planned
    let plan: Map<string, Map<string, number>> | null = null;

    // Oldest first, then by id, so the result doesn't depend on row order
    const ordered = [...transactions].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
        a.id.localeCompare(b.id),
    );

    for (const { type, paidById, splits } of ordered) {
      // Expenses and settlements net the same way: whoever paid is up by that amount, and
      // whoever the split names is down by it. A settlement's split is the person repaid.
      for (const { userId, amount } of splits) {
        if (userId === paidById) continue;

        const cents = toCents(amount);

        let fitsPlan = false;
        if (type === TransactionType.SETTLEMENT) {
          // The suggestions as they stood when this was paid
          plan ??= planFromNet(net);
          const toUsers = plan.get(paidById);
          const owed = toUsers?.get(userId) ?? 0;
          if (cents <= owed) {
            if (cents === owed) toUsers!.delete(userId);
            else toUsers!.set(userId, owed - cents);
            fitsPlan = true;
          }
        }

        net.set(paidById, (net.get(paidById) ?? 0) + cents);
        net.set(userId, (net.get(userId) ?? 0) - cents);

        if (!fitsPlan) plan = null;
      }
    }

    plan ??= planFromNet(net);

    const simplified: Balance[] = [];
    for (const [from, toUsers] of plan) {
      for (const [to, cents] of toUsers) {
        simplified.push({
          from: people.get(from)!,
          to: people.get(to)!,
          amount: cents / 100,
        });
      }
    }

    return simplified;
  }
}

// Pairs the biggest debtors with the biggest creditors, which keeps the number of payments low
function planFromNet(net: Map<string, number>) {
  // Biggest amounts first, then by id, so the result doesn't depend on row order
  const byAmount = (a: [string, number], b: [string, number]) =>
    Math.abs(b[1]) - Math.abs(a[1]) || a[0].localeCompare(b[0]);

  const entries = [...net.entries()].map(
    ([id, cents]) => [id, cents] as [string, number],
  );
  entries.sort(byAmount);
  const debtors = entries.filter(([, cents]) => cents < 0);
  const creditors = entries.filter(([, cents]) => cents > 0);

  const plan = new Map<string, Map<string, number>>();
  let i = 0,
    j = 0;

  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const settleAmount = Math.min(-debtor[1], creditor[1]);

    const toUsers = plan.get(debtor[0]) ?? new Map<string, number>();
    toUsers.set(creditor[0], settleAmount);
    plan.set(debtor[0], toUsers);

    debtor[1] += settleAmount;
    creditor[1] -= settleAmount;

    if (debtor[1] === 0) i++;
    if (creditor[1] === 0) j++;
  }

  return plan;
}
