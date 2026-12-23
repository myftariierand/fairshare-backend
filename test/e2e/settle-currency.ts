// Groups can settle up in a second currency, e.g. home after a trip. Expenses stay in the group
// currency; settlements record what was paid in the other one, at the rate the client showed.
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
  const c = await mkUser('carol');
  const addExpense = (u: any, G: string, paidBy: any, splits: [any, number][]) =>
    request(s).post('/transactions').set(u.h).send({
      groupId: G, amount: splits.reduce((t, [, n]) => t + n, 0), category: 'FOOD', description: 'Stuff', paidBy: paidBy.id,
      splits: splits.map(([p, amount]) => ({ userId: p.id, amount })),
    });
  const edit = (u: any, G: string, fields: Record<string, string>) => {
    let r = request(s).patch(`/groups/${G}`).set(u.h).field('name', 'G');
    for (const [k, v] of Object.entries({ currency: 'JPY', ...fields })) r = r.field(k, v);
    return r;
  };
  const pay = (creditor: any, G: string, debtor: any, amount: number, paidIn?: any) =>
    request(s).post('/transactions/settle').set(creditor.h).send({ groupId: G, amount, description: 'paid', paidBy: debtor.id, paidIn });
  const group = (G: string) => db.group.findUnique({ where: { id: G } });

  const G = await (async () => {
    const r = await request(s).post('/groups').set(a.h).field('name', 'G').field('currency', 'JPY');
    for (const m of [b, c]) await db.groupMember.create({ data: { groupId: r.body.id, userId: m.id } });
    return r.body.id as string;
  })();
  check('expense in JPY', (await addExpense(a, G, a, [[a, 12400], [b, 12400], [c, 5000]])).status, 201);

  console.log('--- setting the settle-up currency');
  check('currency without rate', (await edit(a, G, { settleCurrency: 'EUR' })).status, 400);
  check('rate without currency', (await edit(a, G, { settleRate: '0.0062' })).status, 400);
  check('same as group currency', (await edit(a, G, { settleCurrency: 'JPY', settleRate: '1' })).status, 400);
  check('zero rate', (await edit(a, G, { settleCurrency: 'EUR', settleRate: '0' })).status, 400);
  check('too many decimals', (await edit(a, G, { settleCurrency: 'EUR', settleRate: '0.000000001' })).status, 400);
  check('unknown currency', (await edit(a, G, { settleCurrency: 'XYZ', settleRate: '0.0062' })).status, 400);
  check('nothing saved', (await group(G)).settleCurrency, null);
  const set = await edit(a, G, { settleCurrency: 'EUR', settleRate: '0.0062' });
  check('set EUR at 0.0062', set.status, 200);
  check('returned currency', set.body.settleCurrency, 'EUR');
  check('returned rate', Number(set.body.settleRate), 0.0062);
  check('a member can change it', (await edit(b, G, { settleRate: '0.0063' })).status, 200);
  check('rate changed, currency kept', `${(await group(G)).settleCurrency} ${(await group(G)).settleRate}`, 'EUR 0.0063');
  check('leaving fields out keeps them', (await edit(a, G, {})).status, 200);
  check('still set', (await group(G)).settleCurrency, 'EUR');
  check('main currency still locked', (await edit(a, G, { currency: 'EUR', settleCurrency: '', settleRate: '' })).status, 409);
  check('view shows it', (await request(s).get(`/groups/${G}`).set(c.h)).body.settleCurrency, 'EUR');

  console.log('--- settling in it');
  check('stale rate', (await pay(a, G, b, 12400, { currency: 'EUR', rate: 0.0062 })).status, 409);
  check('wrong currency', (await pay(a, G, b, 12400, { currency: 'USD', rate: 0.0063 })).status, 409);
  check('rounds to nothing', (await pay(a, G, b, 0.5, { currency: 'EUR', rate: 0.0063 })).status, 400);
  check('nothing recorded', await db.transaction.count({ where: { groupId: G, type: 'SETTLEMENT' } }), 0);
  const p1 = await pay(a, G, b, 12400, { currency: 'EUR', rate: 0.0063 });
  check('paid in EUR', p1.status, 201);
  const st = await db.transaction.findUnique({ where: { id: p1.body.id } });
  check('amount kept in JPY', Number(st.amount), 12400);
  check('paid currency', st.paidCurrency, 'EUR');
  check('paid amount', Number(st.paidAmount), 78.12);
  check('paid rate', Number(st.paidRate), 0.0063);
  check('debt cleared exactly', (await request(s).get(`/groups/${G}`).set(a.h)).body.settlements.some((d: any) => d.from.id === b.id), false);
  const p2 = await pay(a, G, c, 5000);
  check('paid in JPY still works', p2.status, 201);
  const st2 = await db.transaction.findUnique({ where: { id: p2.body.id } });
  check('no paid currency', st2.paidCurrency, null);
  check('group settled', (await group(G)).remainingDebts, 0);

  console.log('--- clearing it');
  check('clear', (await edit(a, G, { settleCurrency: '', settleRate: '' })).status, 200);
  check('cleared', `${(await group(G)).settleCurrency} ${(await group(G)).settleRate}`, 'null null');
  check('earlier settlement keeps its EUR', Number((await db.transaction.findUnique({ where: { id: p1.body.id } })).paidAmount), 78.12);
  check('add a debt', (await addExpense(b, G, b, [[a, 10], [b, 10]])).status, 201);
  check('settle in EUR once cleared', (await pay(b, G, a, 10, { currency: 'EUR', rate: 0.0063 })).status, 409);

  await app.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
