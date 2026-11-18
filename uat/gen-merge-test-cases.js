// Merges the generated auth-matrix cases with the hand-authored functional
// cases into uat/02-test-cases.csv and uat/02-test-cases.md, and prints a
// P0/P1 count per module to stdout.
const fs = require('fs');
const path = require('path');

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c === '\r') { /* skip */ }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

const authRows = parseCsv(fs.readFileSync(path.join(__dirname, 'results', 'auth-matrix-cases.csv'), 'utf8'));
// Hand-authored cases live as structured JS data, not hand-typed CSV text —
// a prior pass had unescaped commas inside free-text fields silently shift
// columns (including Priority) in the old .csv version. Importing the
// array directly removes that entire class of bug.
const handRows = [
  ['ID', 'Module', 'Scenario', 'Role', 'Preconditions', 'Steps', 'Test data', 'Expected result', 'Priority', 'Type'],
  ...require('./hand-authored-cases.js'),
];

const header = ['ID', 'Module', 'Scenario', 'Role', 'Preconditions', 'Steps', 'Test data', 'Expected result', 'Priority', 'Type'];

// Normalize the raw file-based module names the auth-matrix generator uses
// onto the same canonical module names used in 01-module-inventory.md /
// the hand-authored cases, so the per-module count table isn't split into
// look-alike duplicate rows (e.g. "campaigns" vs "Campaigns").
const MODULE_ALIAS = {
  auth: 'Auth & Sessions',
  clients: 'Clients',
  'unified-inbox': 'Inbox',
  tools: 'Tools',
  executions: 'Execution/Queue',
  plans: 'Billing/Subscription',
  campaigns: 'Campaigns',
  'node-status': 'Node testing (debug endpoint)',
  approvals: 'Approvals',
  execution: 'Execution/Queue',
  queue: 'Execution/Queue',
  workflows: 'Workflows',
  memory: 'Dashboard/Analytics',
  'ai-metrics': 'Dashboard/Analytics',
  subscription: 'Billing/Subscription',
  'command-center': 'Dashboard/Analytics',
  settings: 'Settings',
  leads: 'Leads',
  dashboard: 'Dashboard/Analytics',
  analytics: 'Dashboard/Analytics',
  playbooks: 'Playbooks',
  deals: 'Deals',
  owners: 'Owners',
  inbox: 'Inbox',
  'inbox-webhooks': 'Provider webhooks',
  webhooks: 'Provider webhooks',
  'stripe-webhook': 'Billing/Subscription',
};

const all = [...authRows.slice(1), ...handRows.slice(1)].map((r) => {
  const r2 = [...r];
  if (MODULE_ALIAS[r2[1]]) r2[1] = MODULE_ALIAS[r2[1]];
  return r2;
});

// write csv
const esc = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
const csvOut = [header.join(','), ...all.map((r) => r.map(esc).join(','))].join('\n') + '\n';
fs.writeFileSync(path.join(__dirname, '02-test-cases.csv'), csvOut);

// counts per module x priority
const counts = {};
for (const r of all) {
  const [, mod, , , , , , , prio] = r;
  counts[mod] = counts[mod] || { P0: 0, P1: 0, P2: 0, P3: 0, total: 0 };
  counts[mod][prio] = (counts[mod][prio] || 0) + 1;
  counts[mod].total++;
}

let summary = '| Module | P0 | P1 | P2 | P3 | Total |\n|---|---|---|---|---|---|\n';
let grandTotal = { P0: 0, P1: 0, P2: 0, P3: 0, total: 0 };
for (const mod of Object.keys(counts).sort()) {
  const c = counts[mod];
  summary += `| ${mod} | ${c.P0 || 0} | ${c.P1 || 0} | ${c.P2 || 0} | ${c.P3 || 0} | ${c.total} |\n`;
  grandTotal.P0 += c.P0 || 0; grandTotal.P1 += c.P1 || 0; grandTotal.P2 += c.P2 || 0; grandTotal.P3 += c.P3 || 0; grandTotal.total += c.total;
}
summary += `| **TOTAL** | **${grandTotal.P0}** | **${grandTotal.P1}** | **${grandTotal.P2}** | **${grandTotal.P3}** | **${grandTotal.total}** |\n`;

let md = `# Qhord — UAT Test Cases (Phase 2)\n\n`;
md += `Full machine-readable copy: [02-test-cases.csv](./02-test-cases.csv) (${all.length} rows).\n\n`;
md += `## Count per module\n\n${summary}\n`;
md += `## All cases, grouped by module\n\n`;

const byModule = {};
for (const r of all) {
  const mod = r[1];
  (byModule[mod] = byModule[mod] || []).push(r);
}
for (const mod of Object.keys(byModule).sort()) {
  md += `### ${mod}\n\n`;
  for (const r of byModule[mod]) {
    const [id, , scenario, role, pre, steps, data, expected, prio, type] = r;
    md += `**${id}** [${prio} / ${type}] — ${scenario}\n`;
    md += `- Role: ${role}\n`;
    md += `- Preconditions: ${pre}\n`;
    md += `- Steps: ${steps}\n`;
    md += `- Test data: ${data}\n`;
    md += `- Expected: ${expected}\n\n`;
  }
}
fs.writeFileSync(path.join(__dirname, '02-test-cases.md'), md);

console.log(summary);
console.log(`Total cases: ${all.length} (auth-matrix generated: ${authRows.length - 1}, hand-authored: ${handRows.length - 1})`);
