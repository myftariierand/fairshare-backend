// Settled groups lock a week after their last settlement.
// End-to-end check against a disposable Postgres container. Real AppModule and real Prisma;
// only email, Expo and Cloudinary are stubbed.
process.env.ACCESS_TOKEN_SECRET = 'audit-access-secret-for-tests-only-0123456789';
process.env.REFRESH_TOKEN_SECRET = 'audit-refresh';
process.env.RESET_PASSWORD_SECRET = 'audit-reset-secret-for-tests-only-0123456789';
process.env.GOOGLE_CLIENT_ID = 'x';
process.env.GOOGLE_CLIENT_SECRET = 'x';
process.env.GOOGLE_CALLBACK_URL = 'http://localhost/cb';
process.env.RESEND_API_KEY = 're_fake';
if (!process.env.DATABASE_URL?.includes('127.0.0.1:55432')) throw new Error('refusing to run outside the throwaway database');

const R = require('path').resolve(__dirname, '../../src');
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import * as jwt from 'jsonwebtoken';
import { Expo } from 'expo-server-sdk';

(Expo.prototype as any).sendPushNotificationsAsync = async () => [];

const { AppModule } = require(`${R}/app.module`);
const { DatabaseService } = require(`${R}/database/database.service`);
const { EmailService } = require(`${R}/email/email.service`);
const { CloudinaryService } = require(`${R}/cloudinary/cloudinary.service`);
const { Prisma } = require('@prisma/client');

(Prisma.Decimal.prototype as any).toJSON = function () { return this.toNumber(); };

let fails = 0;
const check = (name: string, got: any, want: any) => {
  const ok = got === want;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  got=${got}${ok ? '' : ` want=${want}`}`);
};

(async () => {
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(require('@nestjs/throttler').ThrottlerStorage).useValue({ increment: async () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }) })
    .overrideProvider(EmailService).useValue({ sendEmail: async () => ({}) })
    .overrideProvider(CloudinaryService).useValue({ uploadFile: async () => ({ public_id: 'x' }), deleteFile: async () => ({}) })
    .compile();
  const app = mod.createNestApplication({ logger: false });
  await app.init();
  const s = app.getHttpServer();
  const db = mod.get(DatabaseService);

  const mkUser = async (name: string) => {
    const u = await db.user.create({ data: { name, email: `${name}@test.dev`, password: null } });
    return { id: u.id, name, h: { Authorization: `Bearer ${jwt.sign({ id: u.id }, process.env.ACCESS_TOKEN_SECRET!)}` } };
  };
  const a = await mkUser('alice');
  const b = await mkUser('bob');

  const mkGroup = async (owner: any, members: any[]) => {
    const r = await request(s).post('/groups').set(owner.h).field('name', 'G').field('currency', 'EUR');
    for (const m of members) await db.groupMember.create({ data: { groupId: r.body.id, userId: m.id } });
    return r.body.id as string;
  };
  const addExpense = (u: any, G: string, paidBy: any, splits: [any, number][]) =>
    request(s).post('/transactions').set(u.h).send({
      groupId: G, amount: splits.reduce((t, [, n]) => t + n, 0), category: 'FOOD', description: 'Stuff', paidBy: paidBy.id,
      splits: splits.map(([p, amount]) => ({ userId: p.id, amount })),
    });
  const view = (u: any, G: string) => request(s).get(`/groups/${G}`).set(u.h);
  const pay = (creditor: any, G: string, debtor: any, amount: number) =>
    request(s).post('/transactions/settle').set(creditor.h).send({ groupId: G, amount, description: 'paid', paidBy: debtor.id });







  const backdate = async (G: string, days: number) => {
    const last = await db.transaction.findFirst({ where: { groupId: G }, orderBy: { createdAt: 'desc' } });
    const all = await db.transaction.findMany({ where: { groupId: G } });
    for (const t of all)
      await db.transaction.update({ where: { id: t.id }, data: { createdAt: new Date(t.createdAt.getTime() - days * 86400000) } });
    return last.id as string;
  };
  const listed = async (u: any, G: string) => (await request(s).get('/groups').set(u.h)).body.find((g: any) => g.id === G);

  console.log('--- a group that was never settled stays open');
  let G = await mkGroup(a, [b]);
  check('new group not locked', (await view(a, G)).body.isLocked, false);
  check('  lockedAt null', (await view(a, G)).body.lockedAt, null);
  await addExpense(a, G, a, [[b, 10]]);
  await backdate(G, 30);
  check('old unpaid debt not locked', (await view(a, G)).body.isLocked, false);
  check('  can still add', (await addExpense(a, G, a, [[b, 1]])).status, 201);

  console.log('--- within the week after settling, the group is open');
  G = await mkGroup(a, [b]);
  await addExpense(a, G, a, [[b, 10]]);
  check('settle', (await pay(a, G, b, 10)).status, 201);
  let r = await view(a, G);
  check('not locked yet', r.body.isLocked, false);
  check('  lockedAt is set', typeof r.body.lockedAt, 'string');
  await backdate(G, 6);
  check('6 days later can add', (await addExpense(a, G, a, [[b, 4]])).status, 201);
  check('  new expense reopens the clock', (await view(a, G)).body.lockedAt, null);

  console.log('--- a week after the last settlement, the group is locked');
  G = await mkGroup(a, [b]);
  const E = (await addExpense(a, G, a, [[b, 10]])).body.id;
  await pay(a, G, b, 10);
  const S = await backdate(G, 8);
  r = await view(a, G);
  check('locked', r.body.isLocked, true);
  check('list shows locked', (await listed(a, G))?.isLocked, true);
  check('  list keeps member count', (await listed(a, G))?._count.members, 2);
  r = await addExpense(a, G, a, [[b, 5]]);
  check('add blocked', r.status, 403);
  check('  says why', /locked/.test(r.body.message), true);
  r = await request(s).patch(`/transactions/${E}`).set(a.h).send({
    groupId: G, amount: 20, category: 'FOOD', description: 'Dinner', paidBy: a.id, splits: [{ userId: b.id, amount: 20 }],
  });
  check('edit blocked', r.status, 403);
  check('delete expense blocked', (await request(s).delete(`/transactions/${E}`).set(a.h)).status, 403);
  check('delete settlement blocked', (await request(s).delete(`/transactions/${S}`).set(a.h)).status, 403);
  check('settle blocked', (await pay(a, G, b, 1)).status, 403);
  check('  nothing was added', await db.transaction.count({ where: { groupId: G } }), 2);
  check('renaming the group still works',
    (await request(s).patch(`/groups/${G}`).set(a.h).field('name', 'Renamed').field('currency', 'EUR')).status, 200);

  console.log('--- a retried create still gets its original row after the lock');
  G = await mkGroup(a, [b]);
  const send = () => request(s).post('/transactions').set(a.h).send({
    groupId: G, amount: 10, category: 'FOOD', description: 'Dinner', paidBy: a.id, splits: [{ userId: b.id, amount: 10 }], idempotencyKey: 'retry-key-1',
  });
  const first = (await send()).body.id;
  await pay(a, G, b, 10);
  await backdate(G, 8);
  r = await send();
  check('repeat is not rejected', r.status < 300, true);
  check('  returns the original', r.body.id, first);

  await app.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e); process.exit(1); });
