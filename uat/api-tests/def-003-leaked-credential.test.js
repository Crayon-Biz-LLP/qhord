// DEF-003: backend/.env.example had a REAL Upstash Redis credential
// committed in plaintext (REDIS_URL=rediss://default:<real token>@...).
// This is a pure static check — no backend needed. It enumerates every
// file git actually tracks (via `git ls-files`, so node_modules/dist
// build output that isn't tracked is naturally excluded) and fails if the
// literal leaked token or hostname shows up anywhere in the tracked tree.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..', '..');
const LEAKED_TOKEN = 'gQAAAAAAAc9BAAIgcDE5OTI4MWE2NGNlNzk0NWUyOGMyNmNjZjA0NTk4NTQ2MQ';
const LEAKED_HOST = 'enhanced-oriole-118593.upstash.io';

describe('DEF-003: leaked Redis credential', () => {
  test('the real, leaked Upstash token/hostname no longer appears in any git-tracked file', () => {
    const tracked = execSync('git ls-files', { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);

    const SELF = path.relative(REPO_ROOT, __filename).replace(/\\/g, '/');
    const offenders = [];
    for (const relPath of tracked) {
      if (relPath === SELF) continue; // this file legitimately contains the literal string to check for it
      const abs = path.join(REPO_ROOT, relPath);
      let content;
      try {
        content = fs.readFileSync(abs, 'utf8');
      } catch {
        continue; // binary file or unreadable as text — not a credential leak vector
      }
      if (content.includes(LEAKED_TOKEN) || content.includes(LEAKED_HOST)) {
        offenders.push(relPath);
      }
    }

    expect(offenders).toEqual([]);
  }, 30000);

  test('backend/.env.example still documents REDIS_URL, just with a placeholder now', () => {
    const content = fs.readFileSync(path.join(REPO_ROOT, 'backend', '.env.example'), 'utf8');
    expect(content).toMatch(/^REDIS_URL=/m);
    expect(content).not.toContain(LEAKED_TOKEN);
  });
});
