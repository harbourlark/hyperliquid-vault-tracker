import type { RestClient, UserFunding } from '@siebly/hyperliquid-api';
import { getRestClient } from './clients.js';
import { fetchVaultTrades, type VaultTrade } from './trades.js';
import {
  ValidationError,
  dedupeAddresses,
  normalizeAddress,
  validateTimeoutMs,
  withTimeout,
} from './validation.js';

export type VaultFundingGroup = 'coin' | 'vault' | 'day';
type Client = Pick<RestClient, 'getVaultDetails' | 'getUserFundingHistory' | 'getUserFillsByTime'>;

export interface VaultFundingOptions {
  testnet?: boolean;
  timeoutMs?: number;
  /** Include child vaults. Default true. */
  includeChildren?: boolean;
  /** Lookback in days. Default 7. Cannot be combined with start. */
  days?: number;
  /** Inclusive Unix time in milliseconds. */
  start?: number;
  /** Inclusive Unix time in milliseconds. Default now. */
  end?: number;
  /** Maximum pages per vault. Default 20. */
  maxPages?: number;
  /** A bare ticker also matches that ticker on HIP-3 DEXs. */
  coins?: string[];
  direction?: 'received' | 'paid';
  position?: 'long' | 'short';
  group?: VaultFundingGroup;
  /** Also fetch closed trading PnL for the same vaults, markets and time range. */
  includeTrades?: boolean;
}

export interface VaultFundingPayment {
  vaultAddress: string;
  vaultName: string;
  time: number;
  coin: string;
  /** Positive when received, negative when paid. */
  usdc: number;
  positionSize: number;
  fundingRate: number;
  samples: UserFunding['delta']['nSamples'];
}

export interface VaultFundingSummary {
  group: string;
  vaultAddress: string | null;
  payments: number;
  receivedUsdc: number;
  paidUsdc: number;
  netUsdc: number;
}

export interface VaultFundingCombined {
  group: string;
  vaultAddress: string | null;
  fills: number;
  fundingPayments: number;
  closedPnlUsd: number;
  netFundingUsdc: number;
  combinedPnl: number;
}

export interface VaultFundingReport {
  network: 'mainnet' | 'testnet';
  start: string;
  end: string;
  group: VaultFundingGroup;
  vaults: Array<{ vaultAddress: string; name: string }>;
  payments: VaultFundingPayment[];
  summary: VaultFundingSummary[];
  totals: Omit<VaultFundingSummary, 'group' | 'vaultAddress'>;
  combined?: {
    summary: VaultFundingCombined[];
    totals: Omit<VaultFundingCombined, 'group' | 'vaultAddress'>;
  };
  complete: boolean;
  warnings: string[];
}

const DAY = 86_400_000;
const PAGE_SIZE = 500;

function numeric(value: string, label: string): number {
  const n = Number(value);
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Invalid numeric value for ' + label + '.');
  }
  return n;
}

function groupKey(
  item: Pick<VaultFundingPayment, 'coin' | 'vaultAddress' | 'vaultName' | 'time'>,
  group: VaultFundingGroup,
): { key: string; label: string; vaultAddress: string | null } {
  if (group === 'vault') {
    return { key: item.vaultAddress, label: item.vaultName, vaultAddress: item.vaultAddress };
  }
  const label = group === 'day' ? new Date(item.time).toISOString().slice(0, 10) : item.coin;
  return { key: label, label, vaultAddress: null };
}

function sortGroups<T extends { group: string }>(
  rows: T[],
  group: VaultFundingGroup,
  weight: (row: T) => number,
): T[] {
  return rows.sort((a, b) =>
    group === 'day'
      ? a.group.localeCompare(b.group)
      : weight(b) - weight(a) || a.group.localeCompare(b.group),
  );
}

export function summariseVaultFunding(
  payments: VaultFundingPayment[],
  group: VaultFundingGroup,
): VaultFundingSummary[] {
  const groups = new Map<string, VaultFundingSummary>();
  for (const p of payments) {
    const { key, label, vaultAddress } = groupKey(p, group);
    let s = groups.get(key);
    if (!s) {
      s = { group: label, vaultAddress, payments: 0, receivedUsdc: 0, paidUsdc: 0, netUsdc: 0 };
      groups.set(key, s);
    }
    s.payments++;
    if (p.usdc >= 0) s.receivedUsdc += p.usdc;
    else s.paidUsdc -= p.usdc;
    s.netUsdc += p.usdc;
  }
  return sortGroups([...groups.values()], group, (s) => s.receivedUsdc + s.paidUsdc);
}

/** Combine realised trading PnL and funding payments over the same interval. */
export function combineVaultFundingAndTrades(
  payments: VaultFundingPayment[],
  trades: VaultTrade[],
  group: VaultFundingGroup,
): NonNullable<VaultFundingReport['combined']> {
  const groups = new Map<string, VaultFundingCombined>();
  const totals = { fills: 0, fundingPayments: 0, closedPnlUsd: 0, netFundingUsdc: 0, combinedPnl: 0 };
  const get = (item: VaultFundingPayment | VaultTrade): VaultFundingCombined => {
    const { key, label, vaultAddress } = groupKey(item, group);
    let row = groups.get(key);
    if (!row) {
      row = {
        group: label, vaultAddress, fills: 0, fundingPayments: 0,
        closedPnlUsd: 0, netFundingUsdc: 0, combinedPnl: 0,
      };
      groups.set(key, row);
    }
    return row;
  };
  for (const p of payments) {
    for (const row of [get(p), totals]) {
      row.fundingPayments++;
      row.netFundingUsdc += p.usdc;
      row.combinedPnl += p.usdc;
    }
  }
  for (const t of trades) {
    for (const row of [get(t), totals]) {
      row.fills++;
      row.closedPnlUsd += t.closedPnlUsd;
      row.combinedPnl += t.closedPnlUsd;
    }
  }
  return {
    summary: sortGroups(
      [...groups.values()],
      group,
      (s) => Math.abs(s.closedPnlUsd) + Math.abs(s.netFundingUsdc),
    ),
    totals,
  };
}

/** Download funding payments for vaults and their child vaults without an API key. */
export async function fetchVaultFunding(
  addresses: string[],
  options: VaultFundingOptions = {},
  client?: Client,
): Promise<VaultFundingReport> {
  validateTimeoutMs(options.timeoutMs);
  if (!addresses.length) throw new ValidationError('Provide at least one vault address.');
  const roots = dedupeAddresses(addresses).map((a) => a.toLowerCase());
  const end = options.end ?? Date.now();
  if (options.start !== undefined && options.days !== undefined) {
    throw new ValidationError('Use either --days or --start, not both.');
  }
  const days = options.days ?? 7;
  if (!Number.isFinite(days) || days <= 0) {
    throw new ValidationError('--days must be a positive number.');
  }
  const start = options.start ?? end - days * DAY;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end) {
    throw new ValidationError('Specify a valid time range with start before end.');
  }
  const maxPages = options.maxPages ?? 20;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    throw new ValidationError('--max-pages must be an integer between 1 and 100.');
  }
  const group = options.group ?? 'coin';
  if (!['coin', 'vault', 'day'].includes(group)) {
    throw new ValidationError('Group must be coin, vault or day.');
  }
  if (options.direction !== undefined && !['received', 'paid'].includes(options.direction)) {
    throw new ValidationError('--direction must be received or paid.');
  }
  if (options.position !== undefined && !['long', 'short'].includes(options.position)) {
    throw new ValidationError('--position must be long or short.');
  }
  if (options.includeTrades && (options.direction !== undefined || options.position !== undefined)) {
    throw new ValidationError('--include-trades cannot be combined with --direction or --position.');
  }
  if (options.coins?.some((c) => !c.trim())) {
    throw new ValidationError('--coin must contain non-empty market names.');
  }

  const c: Client = client ?? getRestClient(options.testnet ?? false);
  const call = <T>(p: Promise<T>): Promise<T> =>
    withTimeout(p, options.timeoutMs, 'Hyperliquid request');
  const warnings: string[] = [];
  const message = (e: unknown): string => e instanceof Error ? e.message : String(e);
  const queue = [...roots];
  const visited = new Set<string>();
  const vaults: VaultFundingReport['vaults'] = [];
  const payments: VaultFundingPayment[] = [];
  const detailsCache = new Map<string, Awaited<ReturnType<Client['getVaultDetails']>>>();

  while (queue.length) {
    const address = queue.shift()!;
    if (visited.has(address)) continue;
    visited.add(address);
    let name: string;
    try {
      const details = await call(c.getVaultDetails({ vaultAddress: address }));
      if (!details) throw new Error('Vault not found');
      detailsCache.set(address, details);
      name = details.name;
      if (options.includeChildren !== false && details.relationship.type === 'parent') {
        for (const child of details.relationship.data.childAddresses) {
          queue.push(normalizeAddress(child, 'child vault address').toLowerCase());
        }
      }
    } catch (e) {
      if (roots.includes(address)) {
        throw new Error('Could not read vault ' + address + ': ' + message(e));
      }
      warnings.push('Could not read child vault ' + address + ': ' + message(e));
      continue;
    }
    vaults.push({ vaultAddress: address, name });
    // Funding hashes are often zero. Identify entries by their full contents and
    // retain repeated identical entries according to their count on a single page.
    const seen = new Map<string, number>();
    let cursor = start;
    try {
      for (let page = 0; page < maxPages; page++) {
        const batch = await call(c.getUserFundingHistory({
          user: address,
          startTime: cursor,
          endTime: end,
        }));
        if (!Array.isArray(batch)) throw new Error('Unexpected funding response');
        let added = 0;
        const pageCounts = new Map<string, number>();
        for (const f of batch) {
          const d = f.delta;
          const key = JSON.stringify([f.time, f.hash, d.coin, d.usdc, d.szi, d.fundingRate, d.nSamples]);
          const count = (pageCounts.get(key) ?? 0) + 1;
          pageCounts.set(key, count);
          if (count <= (seen.get(key) ?? 0)) continue;
          seen.set(key, count);
          added++;
          if (f.time < start || f.time > end) continue;
          const usdc = numeric(d.usdc, 'funding payment');
          const positionSize = numeric(d.szi, 'funding position size');
          const fundingRate = numeric(d.fundingRate, 'funding rate');
          if (options.coins?.length) {
            const ticker = d.coin.includes(':') ? d.coin.split(':').slice(1).join(':') : d.coin;
            if (!options.coins.some((coin) => coin === d.coin || coin === ticker)) continue;
          }
          if (options.direction === 'received' && usdc <= 0) continue;
          if (options.direction === 'paid' && usdc >= 0) continue;
          if (options.position === 'long' && positionSize <= 0) continue;
          if (options.position === 'short' && positionSize >= 0) continue;
          payments.push({
            vaultAddress: address,
            vaultName: name,
            time: f.time,
            coin: d.coin,
            usdc,
            positionSize,
            fundingRate,
            samples: d.nSamples,
          });
        }
        if (batch.length < PAGE_SIZE) break;
        const last = Math.max(...batch.map((f) => f.time));
        if (page === maxPages - 1 || !added || last <= cursor) {
          warnings.push(
            'Funding history may be incomplete for ' + name +
            '. Use a shorter time range or increase --max-pages.',
          );
          break;
        }
        cursor = last;
      }
    } catch (e) {
      warnings.push('Could not read all funding payments for ' + name + ': ' + message(e));
    }
  }

  payments.sort((a, b) =>
    b.time - a.time ||
    a.vaultAddress.localeCompare(b.vaultAddress) ||
    a.coin.localeCompare(b.coin),
  );
  const totals = { payments: payments.length, receivedUsdc: 0, paidUsdc: 0, netUsdc: 0 };
  for (const p of payments) {
    if (p.usdc >= 0) totals.receivedUsdc += p.usdc;
    else totals.paidUsdc -= p.usdc;
    totals.netUsdc += p.usdc;
  }

  let combined: VaultFundingReport['combined'];
  if (options.includeTrades) {
    const trades: VaultTrade[] = [];
    // Query each resolved vault separately so a failed trade request does not
    // discard the funding payments already downloaded.
    for (const vault of vaults) {
      try {
        const report = await fetchVaultTrades(
          [vault.vaultAddress],
          {
            ...(options.testnet !== undefined ? { testnet: options.testnet } : {}),
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            ...(options.coins ? { coins: options.coins } : {}),
            includeChildren: false,
            start,
            end,
            maxPages,
          },
          {
            getVaultDetails: async (params) => {
              const cached = detailsCache.get(params.vaultAddress.toLowerCase());
              return cached ?? c.getVaultDetails(params);
            },
            getUserFillsByTime: (params) => c.getUserFillsByTime(params),
          },
        );
        trades.push(...report.trades);
        warnings.push(...report.warnings);
      } catch (e) {
        warnings.push('Could not read trades for ' + vault.name + ': ' + message(e));
      }
    }
    combined = combineVaultFundingAndTrades(payments, trades, group);
  }

  return {
    network: options.testnet ? 'testnet' : 'mainnet',
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    group,
    vaults,
    payments,
    summary: summariseVaultFunding(payments, group),
    totals,
    ...(combined ? { combined } : {}),
    complete: warnings.length === 0,
    warnings,
  };
}

export type VaultFundingView = 'summary' | 'payments' | 'combined';

const fixed = (n: number): string =>
  n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)),
  );
  return [header, ...rows].map((r) =>
    r.map((v, i) => i === 0 ? v.padEnd(widths[i]!) : v.padStart(widths[i]!))
      .join('  ')
      .trimEnd(),
  );
}

function labelFor(report: VaultFundingReport): string {
  return report.group === 'day' ? 'Day (UTC)' : report.group === 'vault' ? 'Vault' : 'Market';
}

export function formatVaultFunding(
  report: VaultFundingReport,
  view: VaultFundingView = report.combined ? 'combined' : 'summary',
  limit = 20,
): string {
  const lines = [
    'Hyperliquid vault funding (' + report.network + ')',
    report.start + ' to ' + report.end,
    'Vaults: ' + report.vaults.map((v) => v.name).join(', '),
    '',
  ];
  let header: string[];
  let rows: string[][];
  if (view === 'payments') {
    header = ['Time (UTC)', 'Vault', 'Market', 'Position size', 'Funding rate', 'USDC'];
    rows = report.payments.map((p) => [
      new Date(p.time).toISOString(), p.vaultName, p.coin, String(p.positionSize),
      String(p.fundingRate), fixed(p.usdc),
    ]);
  } else if (view === 'combined') {
    if (!report.combined) throw new ValidationError('--view combined requires --include-trades.');
    header = [labelFor(report), 'Fills', 'Funding payments', 'Closed PnL USD', 'Net funding USDC', 'Combined'];
    rows = report.combined.summary.map((s) => [
      s.group, String(s.fills), String(s.fundingPayments), fixed(s.closedPnlUsd),
      fixed(s.netFundingUsdc), fixed(s.combinedPnl),
    ]);
  } else {
    header = [labelFor(report), 'Payments', 'Received USDC', 'Paid USDC', 'Net USDC'];
    rows = report.summary.map((s) => [
      s.group, String(s.payments), fixed(s.receivedUsdc), fixed(s.paidUsdc), fixed(s.netUsdc),
    ]);
  }
  lines.push(...table(header, rows.slice(0, limit)));
  if (rows.length > limit) lines.push('Showing ' + limit + ' of ' + rows.length + ' rows.');
  if (!rows.length) lines.push('No matching records.');
  lines.push(
    '',
    'Funding payments: ' + report.totals.payments +
      ' | Received: ' + fixed(report.totals.receivedUsdc) +
      ' | Paid: ' + fixed(report.totals.paidUsdc) +
      ' | Net: ' + fixed(report.totals.netUsdc) + ' USDC',
  );
  if (report.combined) {
    const t = report.combined.totals;
    lines.push(
      'Closed PnL: ' + fixed(t.closedPnlUsd) +
      ' | Closed PnL plus net funding: ' + fixed(t.combinedPnl),
      'Combined values exclude unrealised PnL and other trading costs.',
    );
  }
  for (const w of report.warnings) lines.push('Warning: ' + w);
  return lines.join('\n');
}

export function formatVaultFundingCsv(
  report: VaultFundingReport,
  view: VaultFundingView = report.combined ? 'combined' : 'payments',
): string {
  if (view === 'combined' && !report.combined) {
    throw new ValidationError('--view combined requires --include-trades.');
  }
  const definitions: Record<VaultFundingView, string[]> = {
    payments: ['time', 'vaultAddress', 'vaultName', 'coin', 'usdc', 'positionSize', 'fundingRate', 'samples'],
    summary: ['group', 'vaultAddress', 'payments', 'receivedUsdc', 'paidUsdc', 'netUsdc'],
    combined: ['group', 'vaultAddress', 'fills', 'fundingPayments', 'closedPnlUsd', 'netFundingUsdc', 'combinedPnl'],
  };
  const rows: Array<Record<string, string | number | null>> =
    view === 'payments'
      ? report.payments.map((p) => ({ ...p, time: new Date(p.time).toISOString() }))
      : view === 'combined'
        ? report.combined!.summary.map((s) => ({ ...s }))
        : report.summary.map((s) => ({ ...s }));
  const columns = definitions[view];
  const escape = (v: string | number | null | undefined): string => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v);
    const safe = /^[=+@\-\t\r]/.test(v) ? "'" + v : v;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [
    columns.join(','),
    ...rows.map((r) => columns.map((c) => escape(r[c])).join(',')),
  ].join('\n') + '\n';
}
