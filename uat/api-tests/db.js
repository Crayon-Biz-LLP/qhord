// Reuses the backend's own generated Prisma client + its real DATABASE_URL
// (read-only from backend/.env) so UAT tests can assert on real DB state
// without duplicating schema/generation. All test data created through
// this client is cleaned up by each test file's afterAll.
const path = require('path');
const fs = require('fs');

const envPath = path.join(__dirname, '..', '..', 'backend', '.env');
const envTxt = fs.readFileSync(envPath, 'utf8');
for (const line of envTxt.split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const { PrismaClient } = require(path.join(__dirname, '..', '..', 'backend', 'node_modules', '@prisma', 'client'));
const prisma = new PrismaClient();

module.exports = { prisma };
