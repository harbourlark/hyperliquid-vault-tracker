import assert from 'node:assert/strict';
import test from 'node:test';
import { RestClient } from '@siebly/hyperliquid-api';
import {
  HLP_VAULT_ADDRESS as V,
  ValidationError,
  fetchVaultExposure,
  fetchWalletVaultExposure,
  formatVaultExposure,
  formatVaultExposureCsv,
} from '../dist/index.js';

const A = '0x010461c14e146ac35fe42271bdc1134ee31c703a';
const B = '0x31ca8395cf837de08b24da3f660e77761dfb974b';
const USER = '0xdf3c7a2872693f814f0c2a3507869d342927f540';

function position(coin, size, value) {
  return {
    type: 'oneWay',
    position: {
      coin, szi: String(size), positionValue: String(value),
      entryPx: '100', liquidationPx: null,
      leverage: { type: 'cross', value: 5 },
      unrealizedPnl: '4', returnOnEquity: '0', marginUsed: '20',
      maxLeverage: 20, cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
    },
  };
}

function setup(t) {
  const calls = [];
  t.mock.method(RestClient.prototype, 'getVaultDetails', async ({ vaultAddress }) => {
    const a = vaultAddress.toLowerCase();
    if (![V, A, B].includes(a)) return null;
    return {
      name: a === V ? 'Parent' : a === A ? 'Child A' : 'Child B',
      vaultAddress: a,
      relationship: a === V ? { type: 'parent', data: { childAddresses: [A, B] } } : { type: 'child' },
      portfolio: [['day', { accountValueHistory: [[1, '1000']], pnlHistory: [], vlm: '0' }]],
    };
  });
  t.mock.method(RestClient.prototype, 'getPerpAccountSummary', async ({ user, dex }) => {
    calls.push([user, dex ?? '']);
    let assetPositions = [];
    if (dex === 'xyz' && user === A) assetPositions = [position('xyz:TSLA', 2, 400)];
    if (!dex && user === A) assetPositions = [position('BTC', 2, 200), position('ETH', 1, 100)];
    if (!dex && user === B) assetPositions = [position('BTC', -1, 100)];
    return { assetPositions };
  });
  t.mock.method(RestClient.prototype, 'getPerpDexs', async () => [null, { name: 'xyz' }]);
  t.mock.method(RestClient.prototype, 'getUserVaultDeposits', async () => [
    { vaultAddress: V, equity: '250', lockedUntilTimestamp: 0 },
  ]);
  return calls;
}

test('exposure includes children once and preserves offsetting long and short positions', async (t) => {
  const calls = setup(t);
  const report = await fetchVaultExposure([V, A, V.toUpperCase().replace('0X', '0x')], { allDexs: true });
  assert.equal(calls.length, 6);
  assert.equal(report.complete, true);
  const btc = report.markets.find((m) => m.coin === 'BTC');
  assert.equal(btc.longUsd, 200);
  assert.equal(btc.shortUsd, 100);
  assert.equal(btc.netUsd, 100);
  assert.equal(btc.netSize, 1);
  assert.equal(btc.offsetting, true);
  assert.equal(report.totals.grossUsd, 800);
  assert.equal(report.markets.find((m) => m.coin === 'xyz:TSLA').dex, 'xyz');
  assert.match(formatVaultExposure(report, 1), /Showing 1 of 3 markets/);
  assert.equal(formatVaultExposureCsv(report).trim().split('\n').length, 4);
});

test('wallet exposure scales positions by the depositor ownership', async (t) => {
  setup(t);
  const report = await fetchWalletVaultExposure(USER, { coins: ['BTC', 'TSLA'], allDexs: true });
  assert.equal(report.scope, 'wallet');
  assert.equal(report.vaults[0].ownershipFraction, 0.25);
  assert.deepEqual(report.markets.map((m) => m.coin), ['xyz:TSLA', 'BTC']);
  assert.equal(report.totals.longUsd, 150);
  assert.equal(report.totals.shortUsd, 25);
});

test('exposure supports excluding children and filtering small markets', async (t) => {
  const calls = setup(t);
  const parent = await fetchVaultExposure([V], { includeChildren: false });
  assert.equal(parent.positions.length, 0);
  assert.equal(calls.length, 1);
  const filtered = await fetchVaultExposure([V], { minValueUsd: 150 });
  assert.deepEqual(filtered.markets.map((m) => m.coin), ['BTC']);
});

test('exposure reports partial failures and rejects unknown DEXs', async (t) => {
  setup(t);
  t.mock.method(RestClient.prototype, 'getPerpAccountSummary', async ({ user }) => {
    if (user === B) throw new Error('Request failed');
    return { assetPositions: [] };
  });
  const report = await fetchVaultExposure([V]);
  assert.equal(report.complete, false);
  assert.match(report.warnings.join(' '), /Request failed/);
  await assert.rejects(fetchVaultExposure([V], { dexs: ['unknown'] }), ValidationError);
  await assert.rejects(fetchVaultExposure([V], { minValueUsd: -1 }), ValidationError);
});
