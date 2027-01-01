import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  fetchVaultFunding,
  formatVaultFunding,
  formatVaultFundingCsv,
} from '../dist/index.js';

const parent = '0x' + '1'.repeat(40);
const child = '0x' + '2'.repeat(40);
const payment = (overrides = {}) => {
  const { time = 2000, ...delta } = overrides;
  return {
    time,
    hash: '0x0',
    delta: { type: 'funding', coin: 'BTC', usdc: '3', szi: '-2', fundingRate: '0.0001', nSamples: null, ...delta },
  };
};
const fill = (overrides = {}) => ({
  time: 2000, coin: 'BTC', side: 'B', dir: 'Close Short', px: '100', sz: '2',
  closedPnl: '10', crossed: false, oid: 1, tid: 1, hash: '0xabc', ...overrides,
});

function client(data = {}, fills = {}) {
  const calls = [];
  let details = 0;
  return {
    calls,
    get details() { return details; },
    async getVaultDetails({ vaultAddress }) {
      details++;
      if (vaultAddress === parent) {
        return { name: 'Parent', relationship: { type: 'parent', data: { childAddresses: [child] } } };
      }
      if (vaultAddress === child) return { name: '=Child', relationship: { type: 'child' } };
      return null;
    },
    async getUserFundingHistory(params) {
      calls.push(params);
      const value = data[params.user] ?? [];
      return typeof value === 'function' ? value(params) : value;
    },
    async getUserFillsByTime(params) {
      const value = fills[params.user] ?? [];
      return typeof value === 'function' ? value(params) : value;
    },
  };
}

const range = { start: 1000, end: 9000 };
const fixture = () => ({
  [parent]: [payment()],
  [child]: [
    payment({ time: 3000, usdc: '-2' }),
    payment({ time: 4000, coin: 'xyz:ETH', usdc: '1.5', szi: '4' }),
  ],
});

test('funding includes shared child vaults once and summarises received and paid amounts', async () => {
  const c = client(fixture());
  const r = await fetchVaultFunding([parent, child], range, c);
  assert.equal(r.vaults.length, 2);
  assert.equal(c.calls.length, 2);
  assert.deepEqual(r.totals, { payments: 3, receivedUsdc: 4.5, paidUsdc: 2, netUsdc: 2.5 });
  assert.equal(r.summary.find((s) => s.group === 'BTC').netUsdc, 1);
  assert.equal(r.complete, true);
  assert.match(formatVaultFunding(r), /Hyperliquid vault funding/);
  assert.match(formatVaultFundingCsv(r), /"'=Child"/);
});

test('funding filters markets, payment direction and position side', async () => {
  const c = client(fixture());
  const eth = await fetchVaultFunding([parent], { ...range, coins: ['ETH'], group: 'day' }, c);
  assert.deepEqual(eth.payments.map((p) => p.coin), ['xyz:ETH']);
  assert.equal(eth.summary[0].group, '1970-01-01');
  const paid = await fetchVaultFunding([parent], { ...range, direction: 'paid', group: 'vault' }, c);
  assert.equal(paid.totals.netUsdc, -2);
  assert.equal(paid.summary[0].vaultAddress, child);
  const long = await fetchVaultFunding([parent], { ...range, position: 'long' }, c);
  assert.equal(long.totals.payments, 1);
  const own = await fetchVaultFunding([parent], { ...range, includeChildren: false }, c);
  assert.equal(own.totals.payments, 1);
});

test('funding paginates inclusive timestamps and removes overlapping entries', async () => {
  const first = Array.from({ length: 500 }, (_, i) =>
    payment({ time: 2000 + Math.floor(i / 2), coin: 'C' + i }));
  const boundary = first.filter((p) => p.time === first[499].time);
  const c = client({ [parent]: ({ startTime }) =>
    startTime === 1000 ? first : [...boundary, payment({ time: 5000, usdc: '-1' })] });
  const r = await fetchVaultFunding([parent], { ...range, includeChildren: false }, c);
  assert.equal(c.calls.length, 2);
  assert.equal(c.calls[1].startTime, first[499].time);
  assert.equal(r.totals.payments, 501);
  assert.equal(r.totals.netUsdc, 1499);
  assert.equal(r.complete, true);

  const limited = await fetchVaultFunding([parent], { ...range, includeChildren: false, maxPages: 1 }, c);
  assert.equal(limited.complete, false);
  assert.match(limited.warnings[0], /may be incomplete/);
});

test('funding combines closed trading PnL with funding for the same range', async () => {
  const c = client(fixture(), {
    [child]: [fill(), fill({ coin: 'SOL', tid: 2, oid: 2, closedPnl: '4' })],
  });
  const r = await fetchVaultFunding([parent], { ...range, includeTrades: true }, c);
  assert.equal(c.details, 2);
  assert.deepEqual(r.combined.totals, {
    fills: 2, fundingPayments: 3, closedPnlUsd: 14, netFundingUsdc: 2.5, combinedPnl: 16.5,
  });
  assert.equal(r.combined.summary.find((s) => s.group === 'BTC').combinedPnl, 11);
  assert.equal(r.combined.summary.find((s) => s.group === 'SOL').combinedPnl, 4);
  assert.match(formatVaultFundingCsv(r), /combinedPnl/);
  assert.match(formatVaultFunding(r), /Closed PnL plus net funding/);
});

test('funding retains other data when an individual request fails', async () => {
  const data = fixture();
  data[child] = () => { throw new Error('unavailable'); };
  const r = await fetchVaultFunding([parent], range, client(data));
  assert.equal(r.complete, false);
  assert.equal(r.totals.payments, 1);
  const partial = await fetchVaultFunding([parent], { ...range, includeTrades: true },
    client(fixture(), { [child]: () => { throw new Error('unavailable'); } }));
  assert.equal(partial.complete, false);
  assert.equal(partial.totals.payments, 3);
});

test('funding rejects invalid library options and CLI flags before fetching', async () => {
  const c = client();
  await assert.rejects(fetchVaultFunding([parent], { ...range, days: 1 }, c), /either/);
  await assert.rejects(fetchVaultFunding([parent], { ...range, includeTrades: true, direction: 'paid' }, c), /cannot be combined/);
  assert.match(formatVaultFundingCsv(await fetchVaultFunding([parent], range, c)), /^time,vaultAddress/);
  const run = (...args) => spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' });
  for (const args of [
    ['funding', parent, '--view', 'combined'],
    ['funding', parent, '--direction', 'other'],
    ['funding', parent, '--json', '--csv'],
    ['funding', parent, '--days', '1', '--start', '1000'],
    ['inspect', parent, '--include-trades'],
  ]) {
    const result = run(...args);
    assert.notEqual(result.status, 0, args.join(' '));
  }
});
