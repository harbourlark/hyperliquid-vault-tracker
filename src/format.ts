import type {
  DepositorConcentration,
  RankedVaultRow,
} from './analytics.js';
import type { UserVaultOverview, VaultReport } from './index.js';

export {
  formatVaultFlows,
  formatVaultFlowsCsv,
  formatVaultHistory,
  formatVaultHistoryCsv,
} from './history-format.js';

/** Hyperliquid caps the followers array in vaultDetails at 100 entries. */
const FOLLOWER_LIST_CAP = 100;

function usd(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return 'n/a';
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 'n/a';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function shortAddr(addr: string): string {
  if (addr.length <= 14) return addr;
  return `${addr.slice(0, 8)}...${addr.slice(-6)}`;
}

function pad(text: string, width: number, right = false): string {
  if (text.length >= width) return text.slice(0, width);
  const spaces = ' '.repeat(width - text.length);
  return right ? spaces + text : text + spaces;
}

export function formatVaultReport(report: VaultReport): string {
  const lines: string[] = [];
  lines.push(`${report.name} (${report.vaultAddress})`);
  if (report.description) {
    lines.push(`Description: ${report.description}`);
  }
  lines.push(
    `Leader: ${report.leader} | Leader share: ${pct(report.leaderFraction)} | Commission: ${pct(report.leaderCommission)}`,
  );
  lines.push(
    `TVL: ${usd(report.totalEquityUsd)} | APR: ${pct(report.apr)} | Followers: ${report.followerCount} | Deposits: ${report.allowDeposits ? 'open' : 'closed'} | Status: ${report.isClosed ? 'closed' : 'active'}`,
  );
  if (report.relationshipType === 'parent') {
    lines.push(
      `Structure: parent vault (${report.childAddresses.length} child vaults)`,
    );
  } else if (report.relationshipType === 'child') {
    lines.push(`Structure: child vault (leader: ${report.leader})`);
  }

  const keyPeriods = ['day', 'week', 'month', 'allTime'] as const;
  const matched = keyPeriods
    .map((p) => report.periods.find((item) => item.period === p))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  if (matched.length > 0) {
    lines.push('');
    lines.push('Performance snapshots:');
    lines.push(
      `${pad('Period', 10)} ${pad('Equity', 18, true)} ${pad('PnL', 18, true)} ${pad('Volume', 20, true)}`,
    );
    lines.push('-'.repeat(69));
    for (const p of matched) {
      lines.push(
        `${pad(p.period, 10)} ${pad(usd(p.latestEquityUsd), 18, true)} ${pad(usd(p.latestPnlUsd), 18, true)} ${pad(usd(p.volumeUsd), 20, true)}`,
      );
    }
  }

  if (report.followerState) {
    lines.push('');
    lines.push(
      `Queried user (${report.followerState.user}): equity ${usd(report.followerState.vaultEquity)}, PnL ${usd(report.followerState.pnl)}, all-time PnL ${usd(report.followerState.allTimePnl)}, days following: ${report.followerState.daysFollowing}`,
    );
  }

  if (report.followerCount >= FOLLOWER_LIST_CAP) {
    lines.push('');
    lines.push(
      `Note: Hyperliquid returns at most ${FOLLOWER_LIST_CAP} follower entries per vault, so the follower count and top depositors may be capped.`,
    );
  }

  if (report.topFollowers.length > 0) {
    lines.push('');
    const n = report.topFollowers.length;
    lines.push(`Top ${n} depositor${n === 1 ? '' : 's'}:`);
    lines.push(
      `${pad('User', 18)} ${pad('Equity', 16, true)} ${pad('PnL', 16, true)} ${pad('Days', 6, true)}`,
    );
    lines.push('-'.repeat(59));
    for (const f of report.topFollowers) {
      lines.push(
        `${pad(shortAddr(f.user), 18)} ${pad(usd(f.vaultEquity), 16, true)} ${pad(usd(f.pnl), 16, true)} ${pad(String(f.daysFollowing), 6, true)}`,
      );
    }
  }

  return lines.join('\n');
}

export function formatVaultTable(vaults: VaultReport[]): string {
  if (vaults.length === 0) return 'No vaults found.';
  const lines: string[] = [];
  lines.push(
    `${pad('Name', 30)} ${pad('TVL', 16, true)} ${pad('All-time PnL', 16, true)} ${pad('APR', 9, true)} ${pad('Address', 18)}`,
  );
  lines.push('-'.repeat(93));
  for (const v of vaults) {
    lines.push(
      `${pad(v.name || '(unnamed)', 30)} ${pad(usd(v.totalEquityUsd), 16, true)} ${pad(usd(v.allTimePnlUsd), 16, true)} ${pad(pct(v.apr), 9, true)} ${pad(shortAddr(v.vaultAddress), 18)}`,
    );
  }
  return lines.join('\n');
}

export function formatRankedVaults(rows: RankedVaultRow[]): string {
  if (rows.length === 0) return 'No vaults matched the ranking criteria.';
  const lines: string[] = [];
  lines.push(
    `${pad('#', 3, true)} ${pad('Name', 26)} ${pad('TVL', 16, true)} ${pad('APR', 9, true)} ${pad('All-time PnL', 16, true)} ${pad('Followers', 10, true)} ${pad('Address', 18)}`,
  );
  lines.push('-'.repeat(104));
  for (const r of rows) {
    lines.push(
      `${pad(String(r.rank), 3, true)} ${pad(r.name || '(unnamed)', 26)} ${pad(usd(r.tvlUsd), 16, true)} ${pad(pct(r.apr), 9, true)} ${pad(usd(r.allTimePnlUsd), 16, true)} ${pad(String(r.followerCount), 10, true)} ${pad(shortAddr(r.vaultAddress), 18)}`,
    );
  }
  return lines.join('\n');
}

export function formatDepositorConcentration(
  summary: DepositorConcentration,
): string {
  return [
    `Depositors: ${summary.positiveDepositorCount} active (${summary.depositorCount} total)`,
    `Tracked equity: ${usd(summary.totalTrackedEquityUsd)}`,
    `Top shares: top-1 ${summary.top1SharePct.toFixed(2)}% | top-5 ${summary.top5SharePct.toFixed(2)}% | top-10 ${summary.top10SharePct.toFixed(2)}%`,
    `HHI: ${summary.hhi.toFixed(2)} (${summary.tier}, effective depositors: ${summary.effectiveDepositors.toFixed(2)})`,
  ].join('\n');
}

export function formatUserVaultOverview(overview: UserVaultOverview): string {
  const lines: string[] = [];
  lines.push(`Wallet: ${overview.user}`);
  lines.push(
    `Total vault equity: ${usd(overview.totalDepositedUsd)} across ${overview.deposits.length} vault(s)`,
  );

  if (overview.leadingVaults.length > 0) {
    lines.push('');
    lines.push('Leading vaults:');
    for (const v of overview.leadingVaults) {
      lines.push(`  - ${v.name} (${v.address})`);
    }
  }

  if (overview.deposits.length > 0) {
    lines.push('');
    lines.push('Vault deposits:');
    lines.push(`${pad('Vault Address', 44)} ${pad('Equity', 18, true)}`);
    lines.push('-'.repeat(63));
    for (const d of overview.deposits) {
      lines.push(`${pad(d.vaultAddress, 44)} ${pad(usd(d.equity), 18, true)}`);
    }
  }

  return lines.join('\n');
}
