import {
  type LeadingVault,
  type PortfolioPeriod,
  type PortfolioSnapshot,
  type UserVaultDeposit,
  type VaultDetails,
  type VaultFollower,
} from '@siebly/hyperliquid-api';
import {
  analyseVaultDetails,
  computeDepositorConcentration,
  computeVaultDrawdown,
  rankVaults,
  summarisePortfolioAllocation,
  type ConcentrationTier,
  type DepositorConcentration,
  type DrawdownMetrics,
  type PortfolioAllocationSummary,
  type RankVaultsOptions,
  type RankedVaultRow,
  type VaultAllocationRow,
  type VaultDetailsAnalysis,
  type VaultSortMetric,
} from './analytics.js';
import { clearClientCache, getRestClient } from './clients.js';
import {
  ValidationError,
  dedupeAddresses,
  isValidAddress,
  normalizeAddress,
  validateTimeoutMs,
  validateTopFollowers,
  withTimeout,
} from './validation.js';

export const HLP_VAULT_ADDRESS = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';

export interface VaultTrackerOptions {
  testnet?: boolean;
  timeoutMs?: number;
}

export interface PeriodMetrics {
  period: PortfolioPeriod;
  volumeUsd: number;
  latestEquityUsd: number | null;
  latestPnlUsd: number | null;
}

export interface VaultReport {
  vaultAddress: string;
  name: string;
  description: string;
  leader: string;
  apr: number;
  leaderFraction: number;
  leaderCommission: number;
  allowDeposits: boolean;
  isClosed: boolean;
  relationshipType: VaultDetails['relationship']['type'];
  childAddresses: string[];
  totalEquityUsd: number | null;
  allTimePnlUsd: number | null;
  followerCount: number;
  topFollowers: VaultFollower[];
  followerState: VaultFollower | null;
  periods: PeriodMetrics[];
}

export interface UserVaultOverview {
  user: string;
  leadingVaults: LeadingVault[];
  deposits: UserVaultDeposit[];
  totalDepositedUsd: number;
}

function latestPoint(series: Array<[number, string]>): number | null {
  const last = series[series.length - 1];
  if (!last) return null;
  const parsed = Number(last[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function summarisePeriod(
  period: PortfolioPeriod,
  snapshot: PortfolioSnapshot,
): PeriodMetrics {
  const volume = Number(snapshot.vlm);
  return {
    period,
    volumeUsd: Number.isFinite(volume) ? volume : 0,
    latestEquityUsd: latestPoint(snapshot.accountValueHistory),
    latestPnlUsd: latestPoint(snapshot.pnlHistory),
  };
}

function toVaultReport(details: VaultDetails, topLimit: number): VaultReport {
  const periods = details.portfolio.map(([period, snapshot]) =>
    summarisePeriod(period, snapshot),
  );
  const allTime = periods.find((p) => p.period === 'allTime');
  const sortedFollowers = [...details.followers].sort(
    (a, b) => Number(b.vaultEquity) - Number(a.vaultEquity),
  );
  const childAddresses =
    details.relationship.type === 'parent'
      ? details.relationship.data.childAddresses
      : [];

  return {
    vaultAddress: details.vaultAddress,
    name: details.name,
    description: details.description,
    leader: details.leader,
    apr: details.apr,
    leaderFraction: details.leaderFraction,
    leaderCommission: details.leaderCommission,
    allowDeposits: details.allowDeposits,
    isClosed: details.isClosed,
    relationshipType: details.relationship.type,
    childAddresses,
    totalEquityUsd: allTime?.latestEquityUsd ?? null,
    allTimePnlUsd: allTime?.latestPnlUsd ?? null,
    followerCount: details.followers.length,
    topFollowers: sortedFollowers.slice(0, Math.max(0, topLimit)),
    followerState: details.followerState,
    periods,
  };
}

export async function fetchVaultReport(
  vaultAddress: string,
  options: VaultTrackerOptions & { user?: string; topFollowers?: number } = {},
): Promise<VaultReport | null> {
  const addr = normalizeAddress(vaultAddress, 'vaultAddress');
  const user = options.user
    ? normalizeAddress(options.user, 'user')
    : undefined;
  const topLimit = validateTopFollowers(options.topFollowers);
  const timeoutMs = validateTimeoutMs(options.timeoutMs);

  const client = getRestClient(Boolean(options.testnet));
  const details = await withTimeout(
    client.getVaultDetails({
      vaultAddress: addr,
      ...(user ? { user } : {}),
    }),
    timeoutMs,
    `getVaultDetails(${addr})`,
  );
  if (!details) return null;
  return toVaultReport(details, topLimit);
}

export async function fetchVaultComparison(
  vaultAddresses: string[],
  options: VaultTrackerOptions = {},
): Promise<VaultReport[]> {
  const uniqueAddresses = dedupeAddresses(vaultAddresses, 'vaultAddress');
  if (uniqueAddresses.length === 0) {
    throw new ValidationError('Provide at least one 0x vault address.');
  }
  const timeoutMs = validateTimeoutMs(options.timeoutMs);
  const client = getRestClient(Boolean(options.testnet));
  const results = await Promise.all(
    uniqueAddresses.map((vaultAddress) =>
      withTimeout(
        client.getVaultDetails({ vaultAddress }),
        timeoutMs,
        `getVaultDetails(${vaultAddress})`,
      ),
    ),
  );
  return results
    .filter((item): item is VaultDetails => item !== null)
    .map((details) => toVaultReport(details, 0))
    .sort((a, b) => (b.totalEquityUsd ?? 0) - (a.totalEquityUsd ?? 0));
}

export async function fetchChildVaults(
  parentVaultAddress: string,
  options: VaultTrackerOptions = {},
): Promise<{ parent: VaultReport; children: VaultReport[] } | null> {
  const parent = await fetchVaultReport(parentVaultAddress, {
    ...options,
    topFollowers: 0,
  });
  if (!parent) return null;
  if (parent.childAddresses.length === 0) {
    return { parent, children: [] };
  }
  const children = await fetchVaultComparison(parent.childAddresses, options);
  return { parent, children };
}

export async function fetchUserVaultOverview(
  user: string,
  options: VaultTrackerOptions = {},
): Promise<UserVaultOverview> {
  const wallet = normalizeAddress(user, 'user');
  const timeoutMs = validateTimeoutMs(options.timeoutMs);
  const client = getRestClient(Boolean(options.testnet));
  const [leadingVaults, deposits] = await withTimeout(
    Promise.all([
      client.getLeadingVaults({ user: wallet }),
      client.getUserVaultDeposits({ user: wallet }),
    ]),
    timeoutMs,
    `fetchUserVaultOverview(${wallet})`,
  );

  const sortedDeposits = [...deposits].sort(
    (a, b) => Number(b.equity) - Number(a.equity),
  );
  const totalDepositedUsd = sortedDeposits.reduce((sum, item) => {
    const val = Number(item.equity);
    return sum + (Number.isFinite(val) ? val : 0);
  }, 0);

  return {
    user: wallet,
    leadingVaults,
    deposits: sortedDeposits,
    totalDepositedUsd,
  };
}

export {
  ValidationError,
  analyseVaultDetails,
  clearClientCache,
  computeDepositorConcentration,
  computeVaultDrawdown,
  dedupeAddresses,
  getRestClient,
  isValidAddress,
  normalizeAddress,
  rankVaults,
  summarisePortfolioAllocation,
};

export {
  analyseVaultHistory,
  fetchVaultFlows,
  fetchVaultHistory,
  parseHistoryTime,
} from './history.js';
export type {
  VaultFlowEntry,
  VaultFlowOptions,
  VaultFlowTotals,
  VaultFlowType,
  VaultFlows,
  VaultHistory,
  VaultHistoryPoint,
  VaultHistoryTime,
} from './history.js';

export type {
  ConcentrationTier,
  DepositorConcentration,
  DrawdownMetrics,
  LeadingVault,
  PortfolioAllocationSummary,
  PortfolioPeriod,
  PortfolioSnapshot,
  RankVaultsOptions,
  RankedVaultRow,
  UserVaultDeposit,
  VaultAllocationRow,
  VaultDetails,
  VaultDetailsAnalysis,
  VaultFollower,
  VaultSortMetric,
};

export {
  aggregateVaultExposure,
  fetchVaultExposure,
  fetchWalletVaultExposure,
  formatVaultExposure,
  formatVaultExposureCsv,
} from './exposure.js';
export type {
  ExposureAccount,
  VaultExposure,
  VaultExposureOptions,
  VaultExposurePosition,
  VaultMarketExposure,
} from './exposure.js';

export {
  fetchVaultTrades,
  summariseVaultTrades,
  formatVaultTrades,
  formatVaultTradesCsv,
  type VaultTrade,
  type VaultTradeGroup,
  type VaultTradeSummary,
  type VaultTradesOptions,
  type VaultTradesReport,
} from './trades.js';

export {
  checkVaultChanges,
  compareVaultSnapshots,
  formatVaultWatchReport,
  readVaultWatchState,
  snapshotVault,
  type VaultWatchBaseline,
  type VaultWatchEvent,
  type VaultWatchOptions,
  type VaultWatchReport,
  type VaultWatchResult,
  type VaultWatchSnapshot,
  type VaultWatchState,
} from './watch.js';

export * from './funding.js';
export * from './orders.js';
export * from './order-history.js';
