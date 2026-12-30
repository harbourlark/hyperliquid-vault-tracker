import type { RestClient, UserFill } from '@siebly/hyperliquid-api';
import { getRestClient } from './clients.js';
import {
  ValidationError,
  dedupeAddresses,
  normalizeAddress,
  validateTimeoutMs,
  withTimeout,
} from './validation.js';

export type VaultTradeGroup = 'coin' | 'vault' | 'day';
type Client = Pick<RestClient, 'getVaultDetails' | 'getUserFillsByTime'>;

export interface VaultTradesOptions {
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
  /** Maximum pages per vault. Default 5. */
  maxPages?: number;
  /** A bare ticker also matches that ticker on HIP-3 DEXs. */
  coins?: string[];
  side?: 'buy' | 'sell';
  minValueUsd?: number;
  group?: VaultTradeGroup;
}

export interface VaultTrade {
  vaultAddress: string;
  vaultName: string;
  time: number;
  coin: string;
  side: 'buy' | 'sell';
  direction: string;
  price: number;
  size: number;
  valueUsd: number;
  closedPnlUsd: number;
  liquidity: 'maker' | 'taker';
  orderId: number;
  tradeId: number;
  hash: string;
}

export interface VaultTradeSummary {
  group: string;
  vaultAddress: string | null;
  fills: number;
  buyValueUsd: number;
  sellValueUsd: number;
  totalValueUsd: number;
  netSize: number | null;
  closedPnlUsd: number;
  makerFills: number;
  takerFills: number;
  closingFills: number;
  winningClosingFills: number;
}

export interface VaultTradesReport {
  network: 'mainnet' | 'testnet';
  start: string;
  end: string;
  group: VaultTradeGroup;
  vaults: Array<{ vaultAddress: string; name: string }>;
  trades: VaultTrade[];
  summary: VaultTradeSummary[];
  totals: {
    fills: number;
    buyValueUsd: number;
    sellValueUsd: number;
    totalValueUsd: number;
    closedPnlUsd: number;
  };
  complete: boolean;
  warnings: string[];
}

const DAY = 86_400_000;

function numeric(value: string, label: string): number {
  const n = Number(value);
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Invalid numeric value for ' + label + '.');
  }
  return n;
}

export function summariseVaultTrades(
  trades: VaultTrade[],
  group: VaultTradeGroup,
): VaultTradeSummary[] {
  const groups = new Map<string, VaultTradeSummary>();
  for (const t of trades) {
    const label =
      group === 'coin' ? t.coin :
      group === 'vault' ? t.vaultName :
      new Date(t.time).toISOString().slice(0, 10);
    const key = group === 'vault' ? t.vaultAddress : label;
    let s = groups.get(key);
    if (!s) {
      s = {
        group: label,
        vaultAddress: group === 'vault' ? t.vaultAddress : null,
        fills: 0,
        buyValueUsd: 0,
        sellValueUsd: 0,
        totalValueUsd: 0,
        netSize: group === 'coin' ? 0 : null,
        closedPnlUsd: 0,
        makerFills: 0,
        takerFills: 0,
        closingFills: 0,
        winningClosingFills: 0,
      };
      groups.set(key, s);
    }
    s.fills++;
    if (t.side === 'buy') s.buyValueUsd += t.valueUsd;
    else s.sellValueUsd += t.valueUsd;
    s.totalValueUsd += t.valueUsd;
    if (s.netSize !== null) s.netSize += t.side === 'buy' ? t.size : -t.size;
    s.closedPnlUsd += t.closedPnlUsd;
    if (t.liquidity === 'maker') s.makerFills++;
    else s.takerFills++;
    if (/^Close|>/.test(t.direction) || /liquidation/i.test(t.direction) || t.closedPnlUsd !== 0) {
      s.closingFills++;
      if (t.closedPnlUsd > 0) s.winningClosingFills++;
    }
  }
  return [...groups.values()].sort((a, b) =>
    group === 'day'
      ? a.group.localeCompare(b.group)
      : b.totalValueUsd - a.totalValueUsd || a.group.localeCompare(b.group),
  );
}

/** Download and summarise fills for vaults and their child vaults. */
export async function fetchVaultTrades(
  addresses: string[],
  options: VaultTradesOptions = {},
  client?: Client,
): Promise<VaultTradesReport> {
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
  const maxPages = options.maxPages ?? 5;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    throw new ValidationError('--max-pages must be an integer between 1 and 100.');
  }
  const group = options.group ?? 'coin';
  if (!['coin', 'vault', 'day'].includes(group)) {
    throw new ValidationError('Group must be coin, vault or day.');
  }
  if (options.side !== undefined && options.side !== 'buy' && options.side !== 'sell') {
    throw new ValidationError('--side must be buy or sell.');
  }
  const minValue = options.minValueUsd ?? 0;
  if (!Number.isFinite(minValue) || minValue < 0) {
    throw new ValidationError('--min-value must be a non-negative number.');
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
  const vaults: VaultTradesReport['vaults'] = [];
  const trades: VaultTrade[] = [];

  while (queue.length) {
    const address = queue.shift()!;
    if (visited.has(address)) continue;
    visited.add(address);
    let name: string;
    try {
      const details = await call(c.getVaultDetails({ vaultAddress: address }));
      if (!details) throw new Error('Vault not found');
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
    const seen = new Set<string>();
    let cursor = start;
    try {
      for (let page = 0; page < maxPages; page++) {
        const batch: UserFill[] = await call(c.getUserFillsByTime({
          user: address,
          startTime: cursor,
          endTime: end,
        }));
        let added = 0;
        for (const f of batch) {
          const key = [f.coin, f.tid, f.oid, f.time].join(':');
          if (seen.has(key)) continue;
          seen.add(key);
          added++;
          if (f.time < start || f.time > end) continue;
          const side = f.side === 'B' ? 'buy' : 'sell';
          if (options.side && options.side !== side) continue;
          if (options.coins?.length) {
            const ticker = f.coin.includes(':') ? f.coin.split(':').slice(1).join(':') : f.coin;
            if (!options.coins.some((coin) => coin === f.coin || coin === ticker)) continue;
          }
          const price = numeric(f.px, 'fill price');
          const size = numeric(f.sz, 'fill size');
          const valueUsd = price * size;
          if (valueUsd < minValue) continue;
          trades.push({
            vaultAddress: address,
            vaultName: name,
            time: f.time,
            coin: f.coin,
            side,
            direction: f.dir,
            price,
            size,
            valueUsd,
            closedPnlUsd: numeric(f.closedPnl, 'closed PnL'),
            liquidity: f.crossed ? 'taker' : 'maker',
            orderId: f.oid,
            tradeId: f.tid,
            hash: f.hash,
          });
        }
        if (batch.length < 2000) break;
        const last = Math.max(...batch.map((f) => f.time));
        if (page === maxPages - 1 || !added || last <= cursor) {
          warnings.push(
            'Trade history may be incomplete for ' + name +
            '. Use a shorter time range or increase --max-pages.',
          );
          break;
        }
        cursor = last;
      }
    } catch (e) {
      warnings.push('Could not read all trades for ' + name + ': ' + message(e));
    }
    if (seen.size >= 10000) {
      warnings.push(
        name + ' returned 10,000 fills; Hyperliquid retains only the 10,000 most recent fills.',
      );
    }
  }

  trades.sort((a, b) => b.time - a.time || a.vaultAddress.localeCompare(b.vaultAddress));
  const totals = {
    fills: trades.length,
    buyValueUsd: 0,
    sellValueUsd: 0,
    totalValueUsd: 0,
    closedPnlUsd: 0,
  };
  for (const t of trades) {
    if (t.side === 'buy') totals.buyValueUsd += t.valueUsd;
    else totals.sellValueUsd += t.valueUsd;
    totals.totalValueUsd += t.valueUsd;
    totals.closedPnlUsd += t.closedPnlUsd;
  }
  return {
    network: options.testnet ? 'testnet' : 'mainnet',
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    group,
    vaults,
    trades,
    summary: summariseVaultTrades(trades, group),
    totals,
    complete: warnings.length === 0,
    warnings,
  };
}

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

export function formatVaultTrades(
  report: VaultTradesReport,
  view: 'summary' | 'fills' = 'summary',
  limit = 20,
): string {
  const lines = [
    'Hyperliquid vault trades (' + report.network + ')',
    report.start + ' to ' + report.end,
    'Vaults: ' + report.vaults.map((v) => v.name).join(', '),
    '',
  ];
  if (view === 'fills') {
    lines.push(...table(
      ['Time (UTC)', 'Vault', 'Market', 'Side', 'Price', 'Size', 'Value USD', 'Closed PnL', 'Liquidity'],
      report.trades.slice(0, limit).map((t) => [
        new Date(t.time).toISOString(),
        t.vaultName,
        t.coin,
        t.side,
        String(t.price),
        String(t.size),
        fixed(t.valueUsd),
        fixed(t.closedPnlUsd),
        t.liquidity,
      ]),
    ));
    if (report.trades.length > limit) {
      lines.push('Showing ' + limit + ' of ' + report.trades.length + ' fills.');
    }
  } else {
    lines.push(...table(
      [report.group === 'day' ? 'Day (UTC)' : report.group === 'vault' ? 'Vault' : 'Market',
        'Fills', 'Buy USD', 'Sell USD', 'Total USD', 'Closed PnL', 'Maker', 'Taker'],
      report.summary.slice(0, limit).map((s) => [
        s.group,
        String(s.fills),
        fixed(s.buyValueUsd),
        fixed(s.sellValueUsd),
        fixed(s.totalValueUsd),
        fixed(s.closedPnlUsd),
        String(s.makerFills),
        String(s.takerFills),
      ]),
    ));
    if (report.summary.length > limit) {
      lines.push('Showing ' + limit + ' of ' + report.summary.length + ' groups.');
    }
  }
  if (!report.trades.length) lines.push('No matching trades.');
  lines.push(
    '',
    'Total fills: ' + report.totals.fills +
      ' | Total value: $' + fixed(report.totals.totalValueUsd) +
      ' | Closed PnL: $' + fixed(report.totals.closedPnlUsd),
  );
  for (const w of report.warnings) lines.push('Warning: ' + w);
  return lines.join('\n');
}

export function formatVaultTradesCsv(
  report: VaultTradesReport,
  view: 'summary' | 'fills' = 'fills',
): string {
  const rows: Array<Record<string, string | number | null>> =
    view === 'fills'
      ? report.trades.map((t) => ({
          time: new Date(t.time).toISOString(),
          vaultAddress: t.vaultAddress,
          vaultName: t.vaultName,
          coin: t.coin,
          side: t.side,
          direction: t.direction,
          price: t.price,
          size: t.size,
          valueUsd: t.valueUsd,
          closedPnlUsd: t.closedPnlUsd,
          liquidity: t.liquidity,
          orderId: t.orderId,
          tradeId: t.tradeId,
          hash: t.hash,
        }))
      : report.summary.map((s) => ({ ...s }));
  const columns = rows.length
    ? Object.keys(rows[0]!)
    : view === 'fills'
      ? ['time', 'vaultAddress', 'vaultName', 'coin', 'side', 'direction', 'price', 'size',
          'valueUsd', 'closedPnlUsd', 'liquidity', 'orderId', 'tradeId', 'hash']
      : ['group', 'vaultAddress', 'fills', 'buyValueUsd', 'sellValueUsd', 'totalValueUsd',
          'netSize', 'closedPnlUsd', 'makerFills', 'takerFills', 'closingFills',
          'winningClosingFills'];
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
