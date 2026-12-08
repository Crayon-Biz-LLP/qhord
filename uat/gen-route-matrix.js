// Generates uat/results/route-matrix.csv: every mounted route in the app,
// with its resolved full path and whether requireAuth actually applies to it
// (accounting for router.use(requireAuth) ordering, and per-route requireAuth).
// Read-only — does not call the app, just parses source.
const fs = require('fs');
const path = require('path');

const ROUTES_DIR = path.join(__dirname, '..', 'backend', 'src', 'routes');
const INDEX_FILE = path.join(__dirname, '..', 'backend', 'src', 'index.ts');

const indexSrc = fs.readFileSync(INDEX_FILE, 'utf8');

// Map import name -> source file, then mount prefix -> import name
const importToFile = {};
for (const m of indexSrc.matchAll(/import\s+(\w+)\s+from\s+'\.\/routes\/([\w-]+)'/g)) {
  importToFile[m[1]] = m[2] + '.ts';
}
const mounts = []; // { prefix, file }
for (const m of indexSrc.matchAll(/app\.use\('([^']+)'(?:,\s*[\w.]+,\s*)?,\s*(\w+)\)/g)) {
  const file = importToFile[m[2]];
  if (file) mounts.push({ prefix: m[1], file });
}
// also catch the raw-body stripe mount: app.use('/api/webhooks/stripe', express.raw(...), stripeWebhookRoutes)
for (const m of indexSrc.matchAll(/app\.use\('([^']+)'[^;]*?,\s*(\w+)\);/g)) {
  const file = importToFile[m[2]];
  if (file && !mounts.some((x) => x.prefix === m[1] && x.file === file)) mounts.push({ prefix: m[1], file });
}

const rows = [];
for (const { prefix, file } of mounts) {
  const full = path.join(ROUTES_DIR, file);
  if (!fs.existsSync(full)) continue;
  const src = fs.readFileSync(full, 'utf8');
  const lines = src.split('\n');

  // find line numbers where router.use(requireAuth) applies (whole-router gate)
  let wholeRouterAuthLine = null;
  lines.forEach((l, i) => {
    if (/router\.use\(\s*requireAuth/.test(l)) wholeRouterAuthLine = wholeRouterAuthLine ?? i + 1;
  });

  const routeRe = /router\.(get|post|put|patch|delete)\(\s*['"]([^'"]*)['"]/g;
  let m;
  while ((m = routeRe.exec(src))) {
    const method = m[1].toUpperCase();
    const subPath = m[2];
    const lineNo = src.slice(0, m.index).split('\n').length;
    // does this specific line also carry an inline requireAuth as a middleware arg on the same statement?
    const stmt = src.slice(m.index, src.indexOf('\n', m.index) + 1);
    const inlineAuth = /requireAuth/.test(stmt);
    const gatedByRouterUse = wholeRouterAuthLine !== null && lineNo > wholeRouterAuthLine;
    const authRequired = inlineAuth || gatedByRouterUse;
    const fullPath = (prefix.replace(/\/$/, '') + '/' + subPath.replace(/^\//, '')).replace(/\/$/, '') || prefix;
    rows.push({ method, path: fullPath || prefix, file, authRequired, lineNo });
  }
}

const header = 'method,path,source_file,line,auth_required\n';
const body = rows
  .map((r) => `${r.method},${r.path},${r.file},${r.lineNo},${r.authRequired}`)
  .join('\n');
fs.writeFileSync(path.join(__dirname, 'results', 'route-matrix.csv'), header + body + '\n');
console.log(`Wrote ${rows.length} routes to uat/results/route-matrix.csv`);
