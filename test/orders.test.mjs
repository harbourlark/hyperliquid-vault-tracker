import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fetchVaultOrders, formatVaultOrders, formatVaultOrdersCsv } from '../dist/index.js';

const parent = '0x' + '1'.repeat(40);
const child = '0x' + '2'.repeat(40);
const order = (overrides = {}) => ({
  coin: 'BTC', side: 'B', limitPx: '99', sz: '2', origSz: '3', oid: 1,
  timestamp: 1000, isTrigger: false, isPositionTpsl: false, reduceOnly: false,
  orderType: 'Limit', triggerCondition: 'N/A', triggerPx: '0.0', tif: 'Gtc',
  ...overrides,
});

function client() {
  return {
    async getVaultDetails({ vaultAddress }) {
      if (vaultAddress === parent) {
        return { name: 'Parent', relationship: { type: 'parent', data: { childAddresses: [child] } } };
      }
      if (vaultAddress === child) return { name: 'Child', relationship: { type: 'child' } };
      return null;
    },
    async getPerpDexs() { return [null, { name: 'xyz' }]; },
    async getAllMids(params) {
      return params?.dex === 'xyz' ? { 'xyz:BTC': 200 } : { BTC: 100 };
    },
    async getFrontendOpenOrders({ user, dex }) {
      if (dex === 'xyz') return user === child ? [order({ oid: 10, coin: 'xyz:BTC', limitPx: '210', side: 'A' })] : [];
      if (user === child) return [];
      return [order({
        children: [order({
          oid: 2, side: 'A', isTrigger: true, isPositionTpsl: true, reduceOnly: true,
          orderType: 'Stop Market', triggerPx: '90', triggerCondition: 'Price below 90',
          sz: '0', origSz: '0',
        })],
      }), order({
        oid: 3, side: 'A', isTrigger: true, reduceOnly: true, orderType: 'Take Profit Limit',
        triggerPx: '110', triggerCondition: 'Price above 110', limitPx: '109', sz: '1',
      })];
    },
  };
}

test('orders combine child vaults and separate limit and trigger orders', async () => {
  const r = await fetchVaultOrders([parent, child], { allDexs: true }, client());
  assert.equal(r.vaults.length, 2);
  assert.deepEqual(r.dexs, ['main', 'xyz']);
  assert.equal(r.orders.length, 4);
  assert.equal(r.totals.buyLimitValueUsd, 198);
  assert.equal(r.totals.sellLimitValueUsd, 420);
  assert.equal(r.totals.sellTriggerValueUsd, 110);
  assert.equal(r.totals.unsizedOrders, 1);
  assert.equal(r.totals.triggerOrders, 2);
  const nested = r.orders.find((o) => o.orderId === 2);
  assert.equal(nested.parentOrderId, 1);
  assert.equal(nested.valueUsd, null);
  assert.ok(Math.abs(r.orders.find((o) => o.orderId === 1).distancePct + 1) < 1e-10);
  assert.equal(r.complete, true);
});

test('orders filter by market, side, type, value and distance', async () => {
  const c = client();
  const ids = async (options) => (await fetchVaultOrders([parent], options, c)).orders.map((o) => o.orderId).sort((a, b) => a - b);
  assert.deepEqual(await ids({ dexs: ['xyz'], coins: ['BTC'] }), [1, 2, 3, 10]);
  assert.deepEqual(await ids({ dexs: ['xyz'], coins: ['xyz:BTC'] }), [10]);
  assert.deepEqual(await ids({ type: 'trigger', side: 'sell' }), [2, 3]);
  assert.deepEqual(await ids({ maxDistancePct: 2 }), [1]);
  assert.deepEqual(await ids({ minValueUsd: 150 }), [1]);
  const r = await fetchVaultOrders([parent], { includeChildren: false, group: 'vault' }, c);
  assert.equal(r.summary[0].vaultAddress, parent);
  assert.match(formatVaultOrders(r, 'orders', 1), /Showing 1 of 3 orders/);
});

test('orders preserve partial results when requests fail', async () => {
  const c = client();
  const original = c.getFrontendOpenOrders;
  c.getAllMids = async () => { throw new Error('prices unavailable'); };
  c.getFrontendOpenOrders = async (p) => {
    if (p.user === child) throw new Error('orders unavailable');
    return original(p);
  };
  const r = await fetchVaultOrders([parent], {}, c);
  assert.equal(r.complete, false);
  assert.equal(r.warnings.length, 2);
  assert.equal(r.orders.length, 3);
  assert.equal(r.orders[0].distancePct, null);
  const filtered = await fetchVaultOrders([parent], { maxDistancePct: 10 }, c);
  assert.equal(filtered.orders.length, 0);
});

test('orders CSV exports include headers and escape text', async () => {
  const c = client();
  c.getVaultDetails = async () => ({ name: '=Vault', relationship: { type: 'normal' } });
  const r = await fetchVaultOrders([parent], {}, c);
  assert.match(formatVaultOrdersCsv(r), /"'=Vault"/);
  assert.equal(formatVaultOrdersCsv(r).trim().split('\n').length, 4);
  const empty = await fetchVaultOrders([parent], { coins: ['NONE'] }, c);
  assert.equal(formatVaultOrdersCsv(empty).trim().split('\n').length, 1);
  assert.equal(formatVaultOrdersCsv(empty, 'summary').trim().split('\n').length, 1);
  assert.match(formatVaultOrders(empty), /No matching open orders/);
});

test('orders reject invalid options', async () => {
  await assert.rejects(fetchVaultOrders([parent], { dexs: ['missing'] }, client()), /Unknown HIP-3 DEX/);
  await assert.rejects(fetchVaultOrders(['0x' + '3'.repeat(40)], {}, client()), /Vault not found/);
  for (const flags of [
    ['--days', '1'], ['--side', 'invalid'], ['--type', 'market'],
    ['--dex', 'xyz', '--all-dexs'], ['--json', '--csv'],
  ]) {
    const r = spawnSync(process.execPath, ['dist/cli.js', 'orders', parent, ...flags], { encoding: 'utf8' });
    assert.equal(r.status, 2, flags.join(' '));
  }
});
