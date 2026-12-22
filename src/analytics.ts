import type {
  PortfolioPeriod,
  VaultDetails,
  VaultFollower,
} from '@siebly/hyperliquid-api';
import type { UserVaultOverview, VaultReport } from './index.js';

export interface DrawdownMetrics {
  pointCount: number;
  startEquityUsd: number | null;
  endEquityUsd: number | null;
  returnPct: number | null;
  peakEquityUsd: number | null;
  peakTimestampMs: number | null;
  troughEquityUsd: number | null;
  troughTimestampMs: number | null;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  currentDrawdownUsd: number;
  currentDrawdownPct: number;
}

export type ConcentrationTier = 'dispersed' | 'moderate' | 'concentrated';

export interface DepositorConcentration {
  depositorCount: number;
  positiveDepositorCount: number;
  totalTrackedEquityUsd: number;
  top1SharePct: number;
  top5SharePct: number;
  top10SharePct: number;
  hhi: number;
  effectiveDepositors: number;
  tier: ConcentrationTier;
}

export type VaultSortMetric = 'tvl' | 'apr' | 'pnl' | 'followers' | 'volume30d';

export interface RankVaultsOptions {
  sortBy?: VaultSortMetric;
  onlyOpenDeposits?: boolean;
  excludeClosed?: boolean;
  minTvlUsd?: number;
  limit?: number;
}

export interface RankedVaultRow {
  rank: number;
  vaultAddress: string;
  name: string;
  tvlUsd: number | null;
  apr: number;
  allTimePnlUsd: number | null;
  volume30dUsd: number;
  followerCount: number;
  leaderFraction: number;
  leaderCommission: number;
  allowDeposits: boolean;
  isClosed: boolean;
}

export interface VaultAllocationRow {
  vaultAddress: string;
  equityUsd: number;
  sharePct: number;
}

export interface PortfolioAllocationSummary {
  user: string;
  totalDepositedUsd: number;
  vaultCount: number;
  leadingCount: number;
  largestVaultSharePct: number;
  allocations: VaultAllocationRow[];
}

export interface VaultDetailsAnalysis {
  vaultAddress: string;
  name: string;
  period: PortfolioPeriod | null;
  drawdown: DrawdownMetrics;
  concentration: DepositorConcentration;
}

function round(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function computeVaultDrawdown(
  history: ReadonlyArray<readonly [number, string]>,
): DrawdownMetrics {
  const points: Array<{ ts: number; value: number }> = [];
  for (const [ts, raw] of history) {
    const value = Number(raw);
    if (Number.isFinite(ts) && Number.isFinite(value)) {
      points.push({ ts, value });
    }
  }

  if (points.length === 0) {
    return {
      pointCount: 0,
      startEquityUsd: null,
      endEquityUsd: null,
      returnPct: null,
      peakEquityUsd: null,
      peakTimestampMs: null,
      troughEquityUsd: null,
      troughTimestampMs: null,
      maxDrawdownUsd: 0,
      maxDrawdownPct: 0,
      currentDrawdownUsd: 0,
      currentDrawdownPct: 0,
    };
  }

  const first = points[0]!;
  const last = points[points.length - 1]!;

  let runningPeak = first.value;
  let runningPeakTs = first.ts;
  let bestPeak = first.value;
  let bestPeakTs = first.ts;
  let bestTrough = first.value;
  let bestTroughTs = first.ts;
  let maxDdUsd = 0;
  let maxDdPct = 0;

  for (const pt of points) {
    if (pt.value >= runningPeak) {
      runningPeak = pt.value;
      runningPeakTs = pt.ts;
      continue;
    }
    const ddUsd = runningPeak - pt.value;
    const ddPct = runningPeak > 0 ? (ddUsd / runningPeak) * 100 : 0;
    if (ddPct > maxDdPct || (ddPct === maxDdPct && ddUsd > maxDdUsd)) {
      maxDdPct = ddPct;
      maxDdUsd = ddUsd;
      bestPeak = runningPeak;
      bestPeakTs = runningPeakTs;
      bestTrough = pt.value;
      bestTroughTs = pt.ts;
    }
  }

  const currentDdUsd = Math.max(0, runningPeak - last.value);
  const currentDdPct =
    runningPeak > 0 ? (currentDdUsd / runningPeak) * 100 : 0;
  const returnPct =
    first.value > 0 ? ((last.value - first.value) / first.value) * 100 : null;

  return {
    pointCount: points.length,
    startEquityUsd: round(first.value, 2),
    endEquityUsd: round(last.value, 2),
    returnPct: returnPct === null ? null : round(returnPct, 4),
    peakEquityUsd: round(bestPeak, 2),
    peakTimestampMs: bestPeakTs,
    troughEquityUsd: round(bestTrough, 2),
    troughTimestampMs: bestTroughTs,
    maxDrawdownUsd: round(maxDdUsd, 2),
    maxDrawdownPct: round(maxDdPct, 4),
    currentDrawdownUsd: round(currentDdUsd, 2),
    currentDrawdownPct: round(currentDdPct, 4),
  };
}

export function computeDepositorConcentration(
  followers: readonly VaultFollower[],
  totalEquityUsd?: number | null,
): DepositorConcentration {
  const equities = followers
    .map((f) => Number(f.vaultEquity))
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => b - a);

  const trackedTotal = equities.reduce((acc, v) => acc + v, 0);
  const denominator =
    totalEquityUsd !== undefined &&
    totalEquityUsd !== null &&
    Number.isFinite(totalEquityUsd) &&
    totalEquityUsd > trackedTotal
      ? totalEquityUsd
      : trackedTotal;

  if (equities.length === 0 || denominator <= 0) {
    return {
      depositorCount: followers.length,
      positiveDepositorCount: 0,
      totalTrackedEquityUsd: 0,
      top1SharePct: 0,
      top5SharePct: 0,
      top10SharePct: 0,
      hhi: 0,
      effectiveDepositors: 0,
      tier: 'dispersed',
    };
  }

  const sharePct = (count: number): number => {
    const sum = equities.slice(0, count).reduce((acc, v) => acc + v, 0);
    return round((sum / denominator) * 100, 4);
  };

  let hhi = 0;
  for (const eq of equities) {
    const pct = (eq / denominator) * 100;
    hhi += pct * pct;
  }

  const roundedHhi = round(hhi, 2);
  const effectiveDepositors = roundedHhi > 0 ? round(10_000 / roundedHhi, 2) : 0;
  const tier: ConcentrationTier =
    roundedHhi >= 2500
      ? 'concentrated'
      : roundedHhi >= 1500
        ? 'moderate'
        : 'dispersed';

  return {
    depositorCount: followers.length,
    positiveDepositorCount: equities.length,
    totalTrackedEquityUsd: round(trackedTotal, 2),
    top1SharePct: sharePct(1),
    top5SharePct: sharePct(5),
    top10SharePct: sharePct(10),
    hhi: roundedHhi,
    effectiveDepositors,
    tier,
  };
}

function getMonthVolume(report: VaultReport): number {
  const month = report.periods.find((p) => p.period === 'month');
  return month ? month.volumeUsd : 0;
}

function metricValue(report: VaultReport, sortBy: VaultSortMetric): number {
  switch (sortBy) {
    case 'apr':
      return Number.isFinite(report.apr) ? report.apr : -Infinity;
    case 'pnl':
      return report.allTimePnlUsd ?? -Infinity;
    case 'followers':
      return report.followerCount;
    case 'volume30d':
      return getMonthVolume(report);
    case 'tvl':
    default:
      return report.totalEquityUsd ?? -Infinity;
  }
}

export function rankVaults(
  reports: readonly VaultReport[],
  options: RankVaultsOptions = {},
): RankedVaultRow[] {
  const sortBy: VaultSortMetric = options.sortBy ?? 'tvl';
  const filtered = reports.filter((r) => {
    if (options.onlyOpenDeposits && !r.allowDeposits) return false;
    if (options.excludeClosed && r.isClosed) return false;
    if (
      options.minTvlUsd !== undefined &&
      (r.totalEquityUsd ?? 0) < options.minTvlUsd
    ) {
      return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const diff = metricValue(b, sortBy) - metricValue(a, sortBy);
    if (diff !== 0) return diff;
    const tvlDiff = (b.totalEquityUsd ?? 0) - (a.totalEquityUsd ?? 0);
    if (tvlDiff !== 0) return tvlDiff;
    return a.vaultAddress.localeCompare(b.vaultAddress);
  });

  const sliced =
    options.limit !== undefined && options.limit >= 0
      ? sorted.slice(0, options.limit)
      : sorted;

  return sliced.map((r, index) => ({
    rank: index + 1,
    vaultAddress: r.vaultAddress,
    name: r.name,
    tvlUsd: r.totalEquityUsd,
    apr: r.apr,
    allTimePnlUsd: r.allTimePnlUsd,
    volume30dUsd: getMonthVolume(r),
    followerCount: r.followerCount,
    leaderFraction: r.leaderFraction,
    leaderCommission: r.leaderCommission,
    allowDeposits: r.allowDeposits,
    isClosed: r.isClosed,
  }));
}

export function summarisePortfolioAllocation(
  overview: UserVaultOverview,
): PortfolioAllocationSummary {
  const total =
    Number.isFinite(overview.totalDepositedUsd) &&
    overview.totalDepositedUsd > 0
      ? overview.totalDepositedUsd
      : 0;

  const allocations: VaultAllocationRow[] = overview.deposits
    .map((d) => {
      const eq = Number(d.equity);
      const equityUsd = Number.isFinite(eq) ? round(eq, 2) : 0;
      const sharePct = total > 0 ? round((equityUsd / total) * 100, 4) : 0;
      return {
        vaultAddress: d.vaultAddress,
        equityUsd,
        sharePct,
      };
    })
    .sort((a, b) => b.equityUsd - a.equityUsd);

  return {
    user: overview.user,
    totalDepositedUsd: round(total, 2),
    vaultCount: allocations.length,
    leadingCount: overview.leadingVaults.length,
    largestVaultSharePct: allocations[0]?.sharePct ?? 0,
    allocations,
  };
}

export function analyseVaultDetails(
  details: VaultDetails,
  preferredPeriod: PortfolioPeriod = 'allTime',
): VaultDetailsAnalysis {
  const preferred = details.portfolio.find(([p]) => p === preferredPeriod);
  const chosen =
    preferred ??
    details.portfolio.find(([, snap]) => snap.accountValueHistory.length > 0);

  const drawdown = computeVaultDrawdown(
    chosen ? chosen[1].accountValueHistory : [],
  );

  const allTimeSnap = details.portfolio.find(([p]) => p === 'allTime')?.[1];
  const lastEquityEntry =
    allTimeSnap?.accountValueHistory[
      allTimeSnap.accountValueHistory.length - 1
    ];
  const totalEquityUsd = lastEquityEntry ? Number(lastEquityEntry[1]) : null;
  const concentration = computeDepositorConcentration(
    details.followers,
    Number.isFinite(totalEquityUsd) ? totalEquityUsd : null,
  );

  return {
    vaultAddress: details.vaultAddress,
    name: details.name,
    period: chosen ? chosen[0] : null,
    drawdown,
    concentration,
  };
}
