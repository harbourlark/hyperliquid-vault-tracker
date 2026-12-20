import {
  RestClient,
  type LeadingVault,
  type PortfolioPeriod,
  type PortfolioSnapshot,
  type UserVaultDeposit,
  type VaultDetails,
  type VaultFollower,
} from '@siebly/hyperliquid-api';

export interface VaultTrackerOptions {
  testnet?: boolean;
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

function createClient(options: VaultTrackerOptions = {}): RestClient {
  return new RestClient({ testnet: Boolean(options.testnet) });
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

function toVaultReport(
  details: VaultDetails,
  topLimit: number,
): VaultReport {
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
  const client = createClient(options);
  const details = await client.getVaultDetails({
    vaultAddress,
    ...(options.user ? { user: options.user } : {}),
  });
  if (!details) return null;
  return toVaultReport(details, options.topFollowers ?? 10);
}

export async function fetchVaultComparison(
  vaultAddresses: string[],
  options: VaultTrackerOptions = {},
): Promise<VaultReport[]> {
  const client = createClient(options);
  const results = await Promise.all(
    vaultAddresses.map((vaultAddress) =>
      client.getVaultDetails({ vaultAddress }),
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
  const client = createClient(options);
  const [leadingVaults, deposits] = await Promise.all([
    client.getLeadingVaults({ user }),
    client.getUserVaultDeposits({ user }),
  ]);

  const sortedDeposits = [...deposits].sort(
    (a, b) => Number(b.equity) - Number(a.equity),
  );
  const totalDepositedUsd = sortedDeposits.reduce((sum, item) => {
    const val = Number(item.equity);
    return sum + (Number.isFinite(val) ? val : 0);
  }, 0);

  return {
    user,
    leadingVaults,
    deposits: sortedDeposits,
    totalDepositedUsd,
  };
}

export type {
  LeadingVault,
  PortfolioPeriod,
  PortfolioSnapshot,
  UserVaultDeposit,
  VaultDetails,
  VaultFollower,
};
