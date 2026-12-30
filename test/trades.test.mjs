import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  fetchVaultTrades,
  formatVaultTradesCsv,
  formatVaultTrades,
} from '../dist/index.js';

const parent = '0x' + '1'.repeat(40);
const child = '0x' + '2'.repeat(40);
const fill = (overrides = {}) => ({
  time: 2000, coin: 'BTC', side: 'B', dir: 'Open Long', px: '100', sz: '2',
  closedPnl: '0', crossed: false, oid: 1, tid: 1, hash: '0xabc', ...overrides,
});

function client(data = {}) {
  const calls = [];
  return {
    calls,
    async getVaultDetails({ vaultAddress }) {
      if (vaultAddress === parent) {
        return { name: 'Parent', relationship: { type: 'parent', data: { childAddresses: [child] } } };
      }
      if (vaultAddress === child) return { name: 'Child', relationship: { type: 'child' } };
      return null;
    },
    async getUserFillsByTime(params) {
      calls.push(params);
      return typeof data[params.user] === 'function'
        ? data[params.user](params)
        : (data[params.user] ?? []);
    },
  };
}

test('trades include child vaults once and summarise filtered fills', async () => {
  const c = client({
    [parent]: [fill()],
    [child]: [
      fill({ oid: 2, tid: 2, time: 3000, side: 'A', sz: '1', closedPnl: '5', crossed: true, dir: 'Close Long' }),
      fill({ oid: 3, tid: 3, time: 3500, coin: 'xyz:ETH' }),
    ],
  });
  const r = await fetchVaultTrades([parent, child], { start: 1000, end: 4000 }, c);
  assert.equal(r.vaults.length, 2);
  assert.equal(c.calls.length, 2);
  assert.equal(r.totals.fills, 3);
  assert.equal(r.totals.totalValueUsd, 500);
  const btc = r.summary.find((s) => s.group === 'BTC');
  assert.equal(btc.netSize, 1);
  assert.equal(btc.closedPnlUsd, 5);
  assert.equal(btc.makerFills, 1);
  assert.equal(btc.takerFills, 1);
  const filtered = await fetchVaultTrades([parent], {
    start: 1000, end: 4000, coins: ['ETH'], side: 'buy', minValueUsd: 150, group: 'day',
  }, c);
  assert.deepEqual(filtered.trades.map((t) => t.coin), ['xyz:ETH']);
  const own = await fetchVaultTrades([parent], { start: 1000, end: 4000, includeChildren: false }, c);
  assert.equal(own.trades.length, 1);
  assert.match(formatVaultTrades(r), /Total fills: 3/);
  assert.equal(formatVaultTradesCsv(r).trim().split('\n').length, 4);
});

test('trades paginate across shared timestamps without duplicating fills', async () => {
  const first = Array.from({ length: 2000 }, (_, i) => fill({ oid: i + 1, tid: i + 1, time: 2000 + i }));
  const boundary = first.at(-1);
  const c = client({
    [child]: ({ startTime }) => startTime === 2000
      ? first
      : [boundary, fill({ oid: 3000, tid: 3000, time: 5000 })],
  });
  const r = await fetchVaultTrades([child], { start: 2000, end: 6000 }, c);
  assert.equal(r.trades.length, 2001);
  assert.equal(r.complete, true);
  const limited = await fetchVaultTrades([child], { start: 2000, end: 6000, maxPages: 1 }, c);
  assert.equal(limited.complete, false);
  assert.equal(limited.warnings.length, 1);
});

test('trades preserve partial results and escape CSV text', async () => {
  const c = client({ [parent]: [fill({ coin: '=BAD' })] });
  const original = c.getUserFillsByTime;
  c.getUserFillsByTime = async (params) => {
    if (params.user === child) throw new Error('unavailable');
    return original(params);
  };
  const r = await fetchVaultTrades([parent], { start: 1000, end: 4000 }, c);
  assert.equal(r.complete, false);
  assert.equal(r.trades.length, 1);
  assert.match(formatVaultTradesCsv(r), /'=BAD/);
});

test('trades reject invalid options and unknown vaults', async () => {
  await assert.rejects(fetchVaultTrades([parent], { days: 1, start: 1 }, client()), /either/);
  await assert.rejects(fetchVaultTrades([parent], { start: 5, end: 1 }, client()), /valid time range/);
  await assert.rejects(fetchVaultTrades([parent], { maxPages: 0 }, client()), /max-pages/);
  await assert.rejects(fetchVaultTrades(['0x' + '3'.repeat(40)], {}, client()), /Vault not found/);
  const r = spawnSync(process.execPath, ['dist/cli.js', 'trades', parent, '--side', 'invalid'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});
