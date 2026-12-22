import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyseVaultDetails,
  computeDepositorConcentration,
  computeVaultDrawdown,
  rankVaults,
  summarisePortfolioAllocation,
} from '../dist/analytics.js';
import {
  formatDepositorConcentration,
  formatRankedVaults,
} from '../dist/format.js';
import { dedupeAddresses, normalizeAddress, ValidationError } from '../dist/index.js';

test('computeVaultDrawdown calculates peak-to-trough and current drawdown', () => {
  const history = [
    [1000, '100000'],
    [2000, '125000'],
    [3000, '100000'],
    [4000, '130000'],
    [5000, '117000'],
  ];
  const dd = computeVaultDrawdown(history);
  assert.equal(dd.pointCount, 5);
  assert.equal(dd.startEquityUsd, 100000);
  assert.equal(dd.endEquityUsd, 117000);
  assert.equal(dd.returnPct, 17);
  assert.equal(dd.peakEquityUsd, 125000);
  assert.equal(dd.troughEquityUsd, 100000);
  assert.equal(dd.maxDrawdownUsd, 25000);
  assert.equal(dd.maxDrawdownPct, 20);
  assert.equal(dd.currentDrawdownUsd, 13000);
  assert.equal(dd.currentDrawdownPct, 10);
});

test('computeVaultDrawdown handles empty and invalid series gracefully', () => {
  const dd = computeVaultDrawdown([[1000, 'NaN']]);
  assert.equal(dd.pointCount, 0);
  assert.equal(dd.peakEquityUsd, null);
  assert.equal(dd.maxDrawdownPct, 0);
});

test('computeDepositorConcentration classifies concentrated vs dispersed vaults', () => {
  const concentrated = computeDepositorConcentration([
    { user: '0x1', vaultEquity: '800', pnl: '10', allTimePnl: '20', daysFollowing: 10 },
    { user: '0x2', vaultEquity: '200', pnl: '2', allTimePnl: '5', daysFollowing: 5 },
  ]);
  assert.equal(concentrated.top1SharePct, 80);
  assert.equal(concentrated.hhi, 6800);
  assert.equal(concentrated.tier, 'concentrated');

  const dispersedFollowers = Array.from({ length: 10 }, (_, idx) => ({
    user: `0x${idx}`,
    vaultEquity: '100',
    pnl: '1',
    allTimePnl: '2',
    daysFollowing: 3,
  }));
  const dispersed = computeDepositorConcentration(dispersedFollowers);
  assert.equal(dispersed.top1SharePct, 10);
  assert.equal(dispersed.hhi, 1000);
  assert.equal(dispersed.effectiveDepositors, 10);
  assert.equal(dispersed.tier, 'dispersed');
});

test('rankVaults filters and ranks deterministically across metrics', () => {
  const makeReport = (overrides) => ({
    vaultAddress: '0x0000000000000000000000000000000000000001',
    name: 'Alpha',
    description: '',
    leader: '0x00000000000000000000000000000000000000aa',
    apr: 0.12,
    leaderFraction: 0.1,
    leaderCommission: 0.1,
    allowDeposits: true,
    isClosed: false,
    relationshipType: 'normal',
    childAddresses: [],
    totalEquityUsd: 500000,
    allTimePnlUsd: 50000,
    followerCount: 40,
    topFollowers: [],
    followerState: null,
    periods: [{ period: 'month', volumeUsd: 1000000, latestEquityUsd: 500000, latestPnlUsd: 10000 }],
    ...overrides,
  });

  const reports = [
    makeReport({ vaultAddress: '0x0000000000000000000000000000000000000001', name: 'BigTVL', totalEquityUsd: 2000000, apr: 0.08, allowDeposits: true }),
    makeReport({ vaultAddress: '0x0000000000000000000000000000000000000002', name: 'HighAPR', totalEquityUsd: 300000, apr: 0.45, allowDeposits: true }),
    makeReport({ vaultAddress: '0x0000000000000000000000000000000000000003', name: 'Closed', totalEquityUsd: 900000, apr: 0.99, allowDeposits: false, isClosed: true }),
  ];

  const ranked = rankVaults(reports, {
    sortBy: 'apr',
    onlyOpenDeposits: true,
    excludeClosed: true,
  });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].name, 'HighAPR');
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[1].name, 'BigTVL');
  assert.equal(ranked[1].rank, 2);

  const table = formatRankedVaults(ranked);
  assert.ok(table.includes('HighAPR'));
  assert.ok(table.includes('BigTVL'));
});

test('summarisePortfolioAllocation computes wallet shares accurately', () => {
  const summary = summarisePortfolioAllocation({
    user: '0x677d831aef5328190852e24f13c46cac05f984e7',
    leadingVaults: [{ name: 'HLP', address: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303' }],
    deposits: [
      { vaultAddress: '0xaaa', equity: '750' },
      { vaultAddress: '0xbbb', equity: '250' },
    ],
    totalDepositedUsd: 1000,
  });
  assert.equal(summary.vaultCount, 2);
  assert.equal(summary.leadingCount, 1);
  assert.equal(summary.largestVaultSharePct, 75);
  assert.equal(summary.allocations[1].sharePct, 25);
});

test('analyseVaultDetails combines drawdown and depositor concentration', () => {
  const details = {
    name: 'Sample Vault',
    vaultAddress: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
    leader: '0x677d831aef5328190852e24f13c46cac05f984e7',
    description: 'Test',
    portfolio: [
      [
        'allTime',
        {
          accountValueHistory: [
            [1000, '1000'],
            [2000, '800'],
            [3000, '1200'],
          ],
          pnlHistory: [],
          vlm: '5000',
        },
      ],
    ],
    apr: 0.2,
    followerState: null,
    leaderFraction: 0.1,
    leaderCommission: 0.1,
    followers: [
      { user: '0x1', vaultEquity: '600', pnl: '50', allTimePnl: '50', daysFollowing: 10 },
      { user: '0x2', vaultEquity: '600', pnl: '50', allTimePnl: '50', daysFollowing: 10 },
    ],
    maxDistributable: 0,
    maxWithdrawable: 0,
    isClosed: false,
    relationship: { type: 'normal' },
    allowDeposits: true,
    alwaysCloseOnWithdraw: false,
  };
  const analysis = analyseVaultDetails(details);
  assert.equal(analysis.period, 'allTime');
  assert.equal(analysis.drawdown.maxDrawdownPct, 20);
  assert.equal(analysis.concentration.hhi, 5000);
  assert.ok(formatDepositorConcentration(analysis.concentration).includes('HHI: 5000.00'));
});

test('address validation and deduplication reject malformed values', () => {
  assert.throws(() => normalizeAddress('0x123'), ValidationError);
  const deduped = dedupeAddresses([
    '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
    '0xDFC24B077BC1425AD1DEA75BCB6F8158E10DF303',
  ]);
  assert.equal(deduped.length, 1);
});
