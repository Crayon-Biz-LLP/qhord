const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');

// Mirrors backend/src/middleware/auth.ts's JWT_SECRET fallback. We read the
// real one from the backend's .env (read-only, never written to) so tokens
// we mint are accepted by the real running server.
function readJwtSecretFromEnvFile() {
  try {
    const envPath = path.join(__dirname, '..', '..', 'backend', '.env');
    const txt = fs.readFileSync(envPath, 'utf8');
    const m = txt.match(/^JWT_SECRET=(.*)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}
const JWT_SECRET = process.env.JWT_SECRET || readJwtSecretFromEnvFile() || 'development-secret';

function mintToken(payload, opts = {}) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: opts.expiresIn || '12h' });
}

function expiredToken(payload) {
  // issued in the past, already-expired exp claim
  return jwt.sign({ ...payload, iat: Math.floor(Date.now() / 1000) - 3600 }, JWT_SECRET, { expiresIn: '-1h' });
}

function tamperedToken(payload) {
  const real = mintToken(payload);
  // flip a char in the signature segment so it fails verification
  const parts = real.split('.');
  parts[2] = parts[2].slice(0, -1) + (parts[2].slice(-1) === 'A' ? 'B' : 'A');
  return parts.join('.');
}

const BASE = process.env.UAT_BASE_URL || 'http://localhost:4000';

module.exports = { mintToken, expiredToken, tamperedToken, BASE, JWT_SECRET };
