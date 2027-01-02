import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  fetchVaultOrderHistory, formatVaultOrderHistory, formatVaultOrderHistoryCsv,
} from '../dist/index.js';

const parent = '0x' + '1'.repeat(40);
const child = '0x' + '2'.repeat(40);
const record = (status, time, overrides = {}) => ({
  status,
  statusTimestamp: time,
  order: {
    coin: 'BTC', side: 'B', limitPx: '100', sz: '0', origSz: '2', oid: 1,
    timestamp: 1000, isTrigger: false, isPositionTpsl: false, reduceOnly: false,
    orderType: 'Limit', triggerCondition: 'N/A', triggerPx: '0.0', tif: 'Gtc',
    ...overrides,
  },
});

function client() {
  return {
    async getVaultDetails({ vaultAddress }) {
      if (vaultAddress === parent) {
        return { name: '=Parent', relationship: { type: 'parent', data: { childAddresses: [child] } } };
      }
      if (vaultAddress === child) return { name: 'Child', relationship: { type: 'child' } };
      return null;
    },
    async getOrderHistory({ user }) {
      if (user === child) {
        return [record('perpMarginRejected', 5000, { oid: 1, coin: 'xyz:ETH', side: 'A' })];
      }
      return [
        record('canceled', 4000, { oid: 2, sz: '1' }),
        record('filled', 3000),
        record('open', 1000, { oid: 2, sz: '2', origSz: '0' }),
        record('open', 1000, { sz: '2', origSz: '0' }),
      ];
    },
  };
}

test('order history combines status changes and counts rejection reasons across child vaults', async () => {
  const r = await fetchVaultOrderHistory([parent, child], {}, client());
  assert.equal(r.orders.length, 3);
  assert.equal(r.vaults.length, 2);
  assert.deepEqual(r.orders.map((o) => o.outcome), ['rejected', 'cancelled', 'filled']);
  const filled = r.orders[2];
  assert.equal(filled.originalSize, 2);
  assert.equal(filled.lifetimeMs, 2000);
  assert.deepEqual(filled.events.map((e) => e.status), ['open', 'filled']);
  assert.equal(r.totals.medianLifetimeMs, 3000);
  assert.deepEqual(r.rejectionReasons, [{ status: 'perpMarginRejected', orders: 1 }]);
  assert.match(formatVaultOrderHistory(r), /perpMarginRejected: 1/);
  assert.equal(r.vaults[0].statusChanges, 4);
});

test('order history filters by latest status, time, market and side', async () => {
  const c = client();
  const ids = async (options) => (await fetchVaultOrderHistory([parent], options, c)).orders
    .map((o) => o.orderId);
  assert.deepEqual(await ids({ outcomes: ['open'] }), []);
  assert.deepEqual(await ids({ start: 3000, end: 4000 }), [1]);
  assert.deepEqual(await ids({ coins: ['ETH'], side: 'sell' }), [1]);
  assert.deepEqual(await ids({ statuses: ['canceled'] }), [2]);
  assert.deepEqual(await ids({ includeChildren: false, outcomes: ['rejected'] }), []);
  const daily = await fetchVaultOrderHistory([parent], { group: 'day' }, c);
  assert.equal(daily.summary[0].group, '1970-01-01');
  assert.equal(daily.summary[0].orders, 3);
  await assert.rejects(fetchVaultOrderHistory([parent], { start: 4, end: 3 }, c), /earlier/);
  await assert.rejects(fetchVaultOrderHistory([parent], { start: 1, days: 1 }, c), /either/);
});

test('order history reports partial failures and retention limits and stops on rate limits', async () => {
  const c = client();
  const original = c.getOrderHistory;
  c.getOrderHistory = async (p) => {
    if (p.user === child) throw new Error('history unavailable');
    return Array.from({ length: 2000 }, (_, i) => record('someFutureStatus', 2000, { oid: i + 1 }));
  };
  const r = await fetchVaultOrderHistory([parent], {}, c);
  assert.equal(r.complete, false);
  assert.equal(r.vaults[0].reachedLimit, true);
  assert.equal(r.totals.unknown, 2000);
  assert.match(formatVaultOrderHistory(r, 'orders', 1), /Showing 1 of 2000 orders/);
  assert.match(formatVaultOrderHistory(r), /maximum of 2000/);
  c.getOrderHistory = async () => { throw Object.assign(new Error('Request failed'), { status: 429 }); };
  await assert.rejects(fetchVaultOrderHistory([parent], {}, c), /Request failed/);
  c.getOrderHistory = original;
  const csv = formatVaultOrderHistoryCsv(await fetchVaultOrderHistory([parent], {}, c));
  assert.ok(csv.includes(String.fromCharCode(34, 39) + "=Parent"));
  assert.equal(formatVaultOrderHistoryCsv(await fetchVaultOrderHistory([parent], {}, c), 'summary').trim()
    .split(String.fromCharCode(10)).length, 3);
});

test('order history CLI rejects invalid arguments before requesting data', () => {
  for (const flags of [
    ['--start', '2026-02-30'], ['--start', 'yesterday'], ['--json', '--csv'],
    ['--state', 'bad'], ['--dex', 'xyz'], ['--days'],
    ['--start', '2026-02-02', '--end', '2026-02-01'],
  ]) {
    const r = spawnSync(process.execPath, ['dist/cli.js', 'order-history', parent, ...flags], { encoding: 'utf8' });
    assert.notEqual(r.status, 0, flags.join(' '));
  }
});
