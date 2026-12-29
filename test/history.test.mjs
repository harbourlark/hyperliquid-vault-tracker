import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { RestClient } from '@siebly/hyperliquid-api';
import {
  HLP_VAULT_ADDRESS as V,
  ValidationError,
  analyseVaultHistory,
  fetchVaultFlows,
  fetchVaultHistory,
  parseHistoryTime,
} from '../dist/index.js';
import {
  formatVaultFlows,
  formatVaultFlowsCsv,
  formatVaultHistory,
  formatVaultHistoryCsv,
} from '../dist/format.js';

const OTHER = '0x010461c14e146ac35fe42271bdc1134ee31c703a';
const USER = '0xdf3c7a2872693f814f0c2a3507869d342927f540';
const START = Date.parse('2026-01-01T00:00:00Z');
const END = Date.parse('2026-01-03T00:00:00Z');

function deposit(time, usdc = '10', vault = V) {
  return { time, hash: '0x' + time, delta: { type: 'vaultDeposit', vault, usdc } };
}
function withdrawal(time, amount, vault = V) {
  return {
    time, hash: '0x' + time,
    delta: {
      type: 'vaultWithdraw', vault, user: USER, requestedUsd: amount,
      commission: '1', closingCost: '0', basis: '5', netWithdrawnUsd: amount,
    },
  };
}
function mock(t, pages) {
  const calls = [];
  t.mock.method(RestClient.prototype, 'getVaultDetails', async () => ({ name: 'Test vault', vaultAddress: V, portfolio: [] }));
  t.mock.method(RestClient.prototype, 'getUserNonFundingLedgerUpdates', async (params) => {
    calls.push(params);
    const page = pages.shift();
    if (page instanceof Error) throw page;
    return page ?? [];
  });
  return calls;
}
function fullPage() {
  const page = Array.from({ length: 1999 }, (_, i) => deposit(START + i, '1'));
  page.push(deposit(START + 5000, '2'));
  return page;
}

test('vault flows paginate across inclusive boundaries and summarise days', async (t) => {
  const first = fullPage();
  const boundary = deposit(START + 5000, '3');
  const day2 = START + 86_400_000;
  const calls = mock(t, [
    first,
    [
      first.at(-1),
      boundary,
      withdrawal(day2, '20'),
      { time: day2 + 1, hash: 'dist', delta: { type: 'vaultDistribution', vault: V, usdc: '4' } },
      deposit(day2 + 2, '100', OTHER),
      { time: day2 + 3, hash: 'other', delta: { type: 'deposit', usdc: '500' } },
      deposit(END + 1, '500'),
    ],
  ]);
  const result = await fetchVaultFlows(V, { start: START, end: END });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].startTime, START + 5000);
  assert.equal(result.entries.length, 2003);
  assert.deepEqual(result.totals, {
    count: 2003, depositsUsd: 2004, withdrawalsUsd: 20, distributionsUsd: 4, netFlowUsd: 1980,
  });
  assert.deepEqual(result.daily.map((d) => [d.date, d.netFlowUsd]), [
    ['2026-01-01', 2004], ['2026-01-02', -24],
  ]);
  assert.equal(result.complete, true);
});

test('wallet flows group transactions by vault and apply filters', async (t) => {
  const rows = () => [deposit(START, '50'), withdrawal(START + 1, '12', OTHER), deposit(START + 2, '8', OTHER),
    { time: START + 3, hash: 'create', delta: { type: 'vaultCreate', vault: V, usdc: '100' } }];
  mock(t, [rows(), rows()]);
  const all = await fetchVaultFlows(USER, { scope: 'wallet', start: START, end: END });
  assert.equal(all.name, null);
  assert.equal(all.totals.netFlowUsd, 146);
  assert.deepEqual(all.byVault.map((v) => [v.vaultAddress, v.netFlowUsd]), [[V, 150], [OTHER, -4]]);
  const filtered = await fetchVaultFlows(USER, {
    scope: 'wallet', vaultAddress: OTHER, type: 'withdrawal', start: START, end: END,
  });
  assert.equal(filtered.entries.length, 1);
  assert.equal(filtered.entries[0].amountUsd, -12);
  assert.equal(filtered.entries[0].user, USER);
});

test('vault flows retain collected data and warn when pagination stops early', async (t) => {
  mock(t, [fullPage(), new Error('request failed'), fullPage()]);
  const failed = await fetchVaultFlows(V, { start: START, end: END });
  assert.equal(failed.complete, false);
  assert.match(failed.warnings[0], /request failed/);
  assert.equal(failed.entries.length, 2000);

  const limited = await fetchVaultFlows(V, { start: START, end: END, maxPages: 1 });
  assert.equal(limited.complete, false);
  assert.match(formatVaultFlows(limited), /Reached the limit of 1 pages/);
});

test('vault flows report stalled pagination and invalid ledger amounts', async (t) => {
  const same = Array.from({ length: 2000 }, () => deposit(START, '1'));
  mock(t, [
    same, same,
    [deposit(START, 'bad'), deposit(START + 1, '2')],
    new Error('first page failed'),
  ]);
  const stuck = await fetchVaultFlows(V, { start: START, end: END });
  assert.equal(stuck.entries.length, 2000);
  assert.match(stuck.warnings[0], /could not advance/);

  const invalid = await fetchVaultFlows(V, { start: START, end: END });
  assert.equal(invalid.entries.length, 1);
  assert.equal(invalid.complete, false);
  await assert.rejects(fetchVaultFlows(V, { start: START, end: END }), /first page failed/);
});

test('flow options reject invalid ranges and incompatible filters before requests', async (t) => {
  const calls = mock(t, []);
  for (const options of [
    { days: 0 }, { days: 1.5 }, { days: 3, start: START },
    { start: END, end: START }, { start: '2026-02-30' },
    { end: Date.now() + 10_000 }, { maxPages: 0 },
    { vaultAddress: OTHER }, { type: 'unknown' }, { start: '' },
  ]) {
    await assert.rejects(fetchVaultFlows(V, options), ValidationError);
  }
  assert.equal(calls.length, 0);
  assert.equal(parseHistoryTime('2026-01-01', 'end', true), Date.parse('2026-01-01T23:59:59.999Z'));
  assert.equal(parseHistoryTime('2026-01-01T01:00:00+01:00', 'start'), START);
  assert.equal(parseHistoryTime(String(START), 'start'), START);
  assert.throws(() => parseHistoryTime('99999999999999999999', 'start'), ValidationError);
});

const details = {
  name: 'Test vault',
  vaultAddress: V,
  portfolio: [[
    'week',
    {
      accountValueHistory: [[START, '1000'], [START + 1, '2100'], [START + 2, '1890'], [START + 3, '2000']],
      pnlHistory: [[START, '0'], [START + 1, '100'], [START + 2, '190'], [START + 3, '-10']],
      vlm: '5000',
    },
  ]],
};

test('vault history separates PnL changes from capital flows', async (t) => {
  t.mock.method(RestClient.prototype, 'getVaultDetails', async ({ vaultAddress }) =>
    vaultAddress === V ? details : null);
  const h = await fetchVaultHistory(V, { period: 'week' });
  assert.equal(h.summary.equityChangeUsd, 1000);
  assert.equal(h.summary.pnlChangeUsd, -10);
  assert.equal(h.summary.impliedNetFlowUsd, 1010);
  assert.deepEqual(h.points.map((p) => p.impliedNetFlowUsd), [null, 1000, -300, 310]);
  assert.equal(h.summary.maxPnlDrawdownUsd, 200);
  const expected = (1.1) * (1 + 90 / 2100) * (1 - 200 / 1890) - 1;
  assert.ok(Math.abs(h.summary.compoundedReturn - expected) < 1e-7);
  assert.equal(await fetchVaultHistory(OTHER), null);
  assert.equal(await fetchVaultHistory(V, { period: 'day' }), null);
  await assert.rejects(fetchVaultHistory(V, { period: 'year' }), ValidationError);

  const missing = structuredClone(details);
  missing.portfolio[0][1].pnlHistory.splice(1, 1);
  const partial = analyseVaultHistory(missing, 'week');
  assert.equal(partial.points[1].pnlUsd, null);
  assert.equal(partial.summary.compoundedReturn, null);

  const empty = structuredClone(details);
  empty.portfolio[0][1].accountValueHistory = [];
  empty.portfolio[0][1].pnlHistory = [];
  assert.match(formatVaultHistory(analyseVaultHistory(empty, 'week')), /Samples: 0/);
});

test('history and flow formatters export every row as CSV', async (t) => {
  const row = deposit(START, '10');
  row.hash = '=HYPERLINK("x")';
  mock(t, [[row, withdrawal(START + 1, '3')], []]);
  const flows = await fetchVaultFlows(V, { start: START, end: END });
  const csv = formatVaultFlowsCsv(flows).trimEnd().split('\n');
  assert.equal(csv.length, 3);
  assert.ok(csv[1].endsWith('"' + "'=HYPERLINK(" + '""x""' + ')"'));
  assert.ok(csv[2].includes(',withdrawal,-3,'));
  const history = analyseVaultHistory(details, 'week');
  assert.equal(formatVaultHistoryCsv(history).trimEnd().split('\n').length, 5);
  assert.match(formatVaultHistory(history, 1), /Latest 1 of 4 samples/);
  const empty = await fetchVaultFlows(V, { start: START, end: END });
  assert.match(formatVaultFlows(empty), /No matching vault transactions/);
});

test('CLI rejects invalid history options with exit code 2', () => {
  for (const args of [
    ['flows', V, '--json', '--csv'],
    ['flows', V, '--days', '2', '--start', '2026-01-01'],
    ['flows', V, '--vault', OTHER],
    ['history', V, '--period', 'year'],
    ['history', V, '--days', '2'],
    ['inspect', V, '--csv'],
    ['flows', V, OTHER],
  ]) {
    const result = spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 2, args.join(' ') + ': ' + result.stderr);
  }
});
