// DEF-011: POST /api/auth/2fa/login-verify had no rate limiting at all —
// a 6-digit TOTP code (1,000,000 combinations) could be brute-forced.
// Fixed with TWO stacked limiters: the existing per-IP rateLimiter() and a
// new per-userId userRateLimiter(), since a distributed attacker spreading
// guesses across many source IPs would never trip the IP-based one alone.
//
// Both limiters no-op under NODE_ENV==='development' (DEF-021, a separate,
// already-known, deliberate dev-convenience gate — not this file's
// concern). To actually observe 429s, this MUST run against a backend
// started with NODE_ENV set to something else, pointed at a disposable DB:
//   UAT_BASE_URL=http://localhost:4001 DATABASE_URL=<disposable db url> \
//   NODE_ENV=production PORT=4001 EXECUTION_MODE=mock GROQ_API_KEY= \
//     npx ts-node --transpile-only src/index.ts   (in backend/)
// then:
//   UAT_BASE_URL=http://localhost:4001 DATABASE_URL=<disposable db url> \
//     npx jest def-011-2fa-ratelimit.test.js --testTimeout=30000
const request = require('supertest');
const speakeasy = require(require('path').join(__dirname, '..', '..', 'backend', 'node_modules', 'speakeasy'));
const { BASE } = require('./helpers');
const { prisma } = require('./db');

describe('DEF-011: 2FA login-verify rate limiting', () => {
  let op;
  const secret = speakeasy.generateSecret({ length: 20 }).base32;

  beforeAll(async () => {
    const s = Date.now().toString(36);
    op = await prisma.operator.create({
      data: { email: `uat-def011-${s}@test.local`, password_hash: 'x', name: 'UAT DEF011', role: 'operator', email_verified: true, two_factor_secret: secret },
    });
  });
  afterAll(async () => {
    await prisma.operator.delete({ where: { id: op.id } });
    await prisma.$disconnect();
  });

  test('per-IP limiter: 11 wrong-code attempts from the SAME source IP trips 429 by the 11th (limit is 10 per 15 min)', async () => {
    let last;
    for (let i = 0; i < 11; i++) {
      last = await request(BASE).post('/api/auth/2fa/login-verify').send({ userId: op.id, token: '000000' });
    }
    expect(last.status).toBe(429);
  }, 20000);

  test('per-user limiter: 11 wrong-code attempts for the SAME userId from 11 DIFFERENT source IPs still trips 429 (the IP limiter alone would never catch this)', async () => {
    // trust proxy is enabled in index.ts, so a fresh X-Forwarded-For value
    // per request gives req.ip a genuinely different value each time —
    // the per-IP limiter never sees the same key twice, so if a 429 still
    // shows up, it can only be the per-userId limiter catching it.
    let last;
    for (let i = 0; i < 11; i++) {
      last = await request(BASE)
        .post('/api/auth/2fa/login-verify')
        .set('X-Forwarded-For', `10.${i}.${i}.${i}`)
        .send({ userId: op.id, token: '000000' });
    }
    expect(last.status).toBe(429);
  }, 20000);

  test('a correct TOTP code still works when under the limit (positive control, fresh operator)', async () => {
    const s = Date.now().toString(36) + '2';
    const freshSecret = speakeasy.generateSecret({ length: 20 }).base32;
    const freshOp = await prisma.operator.create({
      data: { email: `uat-def011-${s}@test.local`, password_hash: 'x', name: 'UAT DEF011 fresh', role: 'operator', email_verified: true, two_factor_secret: freshSecret },
    });
    try {
      const code = speakeasy.totp({ secret: freshSecret, encoding: 'base32' });
      // A fresh, never-before-seen IP — the earlier tests in this file
      // deliberately exhaust the default test-client IP's limit, and the
      // in-memory ipCache persists for the backend process's lifetime.
      const res = await request(BASE)
        .post('/api/auth/2fa/login-verify')
        .set('X-Forwarded-For', '203.0.113.99')
        .send({ userId: freshOp.id, token: code });
      expect(res.status).toBe(200);
      expect(res.body.token).toBeTruthy();
    } finally {
      await prisma.operator.delete({ where: { id: freshOp.id } });
    }
  }, 20000);
});
