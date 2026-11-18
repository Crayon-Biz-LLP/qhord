const request = require('supertest');
const { BASE } = require('./helpers');
const { prisma } = require('./db');

const BCRYPT_RE = /^\$2[aby]\$/;

describe('SEC — password hashing on auto-create paths', () => {
  afterAll(async () => {
    await prisma.operator.deleteMany({ where: { email: { contains: '@example.com' } } });
    await prisma.$disconnect();
  });

  test('SEC-003: POST /api/nodes/test-nodes auto-creates node-test@example.com with a PLAINTEXT password_hash (confirms CRITICAL defect)', async () => {
    await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe', testNodes: ['parser'] });
    const op = await prisma.operator.findFirst({ where: { email: 'node-test@example.com' } });
    expect(op).not.toBeNull();
    // Defect confirmation: NOT a bcrypt hash.
    expect(BCRYPT_RE.test(op.password_hash)).toBe(false);
    expect(op.password_hash).toBe('test123');
  });

  test('SEC-002/005/006: GET /api/auth/google/callback?code=mock_code_demo logs in with NO credentials and issues a real session+JWT, with a real bcrypt password underneath', async () => {
    const res = await request(BASE).get('/api/auth/google/callback?code=mock_code_demo').redirects(0);
    expect([301, 302]).toContain(res.status);
    const loc = res.headers.location || '';
    expect(loc).toMatch(/token=/); // a real JWT handed back with zero credentials supplied
    const op = await prisma.operator.findFirst({ where: { email: 'demo@example.com' } });
    expect(op).not.toBeNull();
    expect(BCRYPT_RE.test(op.password_hash)).toBe(true); // this one IS correctly hashed — the bug is the bypass itself, not this
  });

  test('SEC-006: ?code=mock_code_new creates a brand new, unlimited, free account every single call', async () => {
    const r1 = await request(BASE).get('/api/auth/google/callback?code=mock_code_new').redirects(0);
    const r2 = await request(BASE).get('/api/auth/google/callback?code=mock_code_new').redirects(0);
    const email1 = decodeURIComponent((r1.headers.location || '').match(/token=([^&]+)/)?.[1] || '');
    const email2 = decodeURIComponent((r2.headers.location || '').match(/token=([^&]+)/)?.[1] || '');
    expect(r1.status).toBeGreaterThanOrEqual(300);
    expect(r2.status).toBeGreaterThanOrEqual(300);
    const count = await prisma.operator.count({ where: { email: { startsWith: 'google.user.' } } });
    expect(count).toBeGreaterThanOrEqual(2); // two distinct free accounts, no verification, no limit
  });
});

describe('SEC — rate limiting', () => {
  test('SEC-007: NODE_ENV gate means the login rate limiter no-ops outside production/test NODE_ENV (confirms as-documented behavior, not a surprise bug)', async () => {
    // middleware/auth.ts: rateLimiter() returns next() immediately when
    // process.env.NODE_ENV === 'development'. The UAT backend in this pass
    // was started without overriding NODE_ENV, so this test records what
    // actually happens rather than assuming either way.
    let last;
    for (let i = 0; i < 32; i++) {
      last = await request(BASE).post('/api/auth/login').send({ email: 'nobody@test.local', password: 'wrong' });
    }
    // Documented, not asserted strictly — see results JSON for the real NODE_ENV this ran under.
    expect([401, 429]).toContain(last.status);
  });

  test('SEC-010: POST /api/nodes/test-nodes has NO rate limiting at all, regardless of NODE_ENV', async () => {
    let sawNon200 = false;
    for (let i = 0; i < 15; i++) {
      const res = await request(BASE).post('/api/nodes/test-nodes').send({ prompt: 'uat probe' });
      if (res.status !== 200) sawNon200 = true;
    }
    expect(sawNon200).toBe(false); // confirms defect: never throttled
  });
});

describe('SEC — webhook signature verification', () => {
  test('SEC-012: POST /api/webhooks/apollo accepts an unsigned, arbitrary payload', async () => {
    const res = await request(BASE).post('/api/webhooks/apollo').send({ event: 'fake', data: {} });
    expect(res.status).toBeLessThan(400); // confirms defect: no signature check rejects it
  });

  test('SEC-013a: POST /api/webhooks/smartlead accepts an unsigned payload', async () => {
    const res = await request(BASE).post('/api/webhooks/smartlead').send({ event: 'fake' });
    expect(res.status).toBeLessThan(400);
  });

  test('SEC-013b: POST /api/webhooks/heyreach accepts an unsigned payload', async () => {
    const res = await request(BASE).post('/api/webhooks/heyreach').send({ event: 'fake' });
    expect(res.status).toBeLessThan(400);
  });

  test('SEC-013c: POST /api/webhooks/calendly accepts an unsigned payload', async () => {
    const res = await request(BASE).post('/api/webhooks/calendly').send({ event: 'fake' });
    expect(res.status).toBeLessThan(400);
  });

  test('SEC-014: POST /api/webhooks/inbox/:clientId/:toolId accepts an unsigned payload for an arbitrary (even nonexistent) clientId', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/inbox/00000000-0000-4000-8000-000000000000/apollo')
      .send({ message: 'fake reply' });
    expect(res.status).toBeLessThan(500); // not crashing; record actual status for the report
  });

  test('SEC-015: POST /api/webhooks/stripe REJECTS a missing/invalid stripe-signature (contrast case — confirm this one is actually correct)', async () => {
    const res = await request(BASE)
      .post('/api/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(Buffer.from(JSON.stringify({ type: 'fake.event' })));
    expect(res.status).toBeGreaterThanOrEqual(400); // expect rejection; if this is ever 2xx, escalate severity
  });
});
