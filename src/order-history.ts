import type { HistoricalOrder, RestClient } from '@siebly/hyperliquid-api';
import { getRestClient } from './clients.js';

import {
  ValidationError, dedupeAddresses, normalizeAddress, validateTimeoutMs, withTimeout,
} from './validation.js';

type Client = Pick<RestClient, 'getVaultDetails' | 'getOrderHistory'>;
type Order = HistoricalOrder['order'];
const NL = String.fromCharCode(10);
const DAY = 86_400_000;
const HISTORY_LIMIT = 2000;

export const VAULT_ORDER_OUTCOMES = ['filled', 'open', 'triggered', 'rejected', 'cancelled', 'unknown'] as const;
export type VaultOrderOutcome = typeof VAULT_ORDER_OUTCOMES[number];
export type VaultOrderHistoryGroup = 'coin' | 'vault' | 'day';


export interface VaultOrderHistoryOptions {
  testnet?: boolean;
  timeoutMs?: number;
  /** Include child vaults. Default true. */
  includeChildren?: boolean;
  /** Inclusive start of the latest status change, in Unix milliseconds. */
  start?: number;
  /** Exclusive end of the latest status change, in Unix milliseconds. */
  end?: number;
  days?: number;
  coins?: Array<Order['coin']>;
  side?: 'buy' | 'sell';
  type?: 'limit' | 'trigger' | 'reduce-only';
  outcomes?: VaultOrderOutcome[];
  /** Exact statuses returned by Hyperliquid. */
  statuses?: HistoricalOrder['status'][];
  group?: VaultOrderHistoryGroup;
}

export interface VaultHistoricalOrder {
  vaultAddress: string;
  vaultName: string;
  orderId: Order['oid'];
  clientOrderId: string | null;
  coin: Order['coin'];
  side: 'buy' | 'sell';
  orderType: Order['orderType'];
  timeInForce: string | null;
  isTrigger: boolean;
  isPositionTpsl: boolean;
  reduceOnly: boolean;
  createdAt: string;
  updatedAt: string;
  status: HistoricalOrder['status'];
  outcome: VaultOrderOutcome;
  limitPrice: number;
  triggerPrice: number | null;
  originalSize: number;
  remainingSize: number;
  /** Time from order creation to its final status. Null unless filled, rejected or cancelled. */
  lifetimeMs: number | null;
  events: Array<{ time: string; status: HistoricalOrder['status'] }>;
}

export interface VaultOrderHistoryTotals {
  orders: number;
  filled: number;
  open: number;
  triggered: number;
  rejected: number;
  cancelled: number;
  unknown: number;
  filledPct: number;
  rejectedPct: number;
  cancelledPct: number;
  medianLifetimeMs: number | null;
}

export interface VaultOrderHistoryReport {
  network: 'mainnet' | 'testnet';
  fetchedAt: string;
  start: string | null;
  end: string | null;
  group: VaultOrderHistoryGroup;
  vaults: Array<{
    vaultAddress: string;
    name: string;
    statusChanges: number;
    oldestStatusAt: string | null;
    newestStatusAt: string | null;
    reachedLimit: boolean;
  }>;
  orders: VaultHistoricalOrder[];
  summary: Array<VaultOrderHistoryTotals & { group: string }>;
  rejectionReasons: Array<{ status: HistoricalOrder['status']; orders: number }>;
  totals: VaultOrderHistoryTotals;
  complete: boolean;
  warnings: string[];
}

function outcomeOf(status: string): VaultOrderOutcome {
  if (status === 'filled') return 'filled';
  if (status === 'open') return 'open';
  if (status === 'triggered') return 'triggered';
  if (status === 'rejected' || status.endsWith('Rejected')) return 'rejected';
  if (status === 'canceled' || status.endsWith('Canceled') || status === 'internalCancel') return 'cancelled';
  return 'unknown';
}

function numeric(value: string, label: string): number {
  const n = Number(value);
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Invalid numeric value for ' + label + '.');
  }
  return n;
}

function iso(value: number): string {
  if (!Number.isFinite(value) || value < 0 || !Number.isFinite(new Date(value).getTime())) {
    throw new Error('Invalid timestamp in order history.');
  }
  return new Date(value).toISOString();
}

function percent(part: number, all: number): number {
  return all ? part * 100 / all : 0;
}

function summarise(orders: VaultHistoricalOrder[]): VaultOrderHistoryTotals {
  const t: VaultOrderHistoryTotals = {
    orders: orders.length, filled: 0, open: 0, triggered: 0, rejected: 0,
    cancelled: 0, unknown: 0, filledPct: 0, rejectedPct: 0, cancelledPct: 0,
    medianLifetimeMs: null,
  };
  const lifetimes: number[] = [];
  for (const o of orders) {
    t[o.outcome]++;
    if (o.lifetimeMs !== null) lifetimes.push(o.lifetimeMs);
  }
  lifetimes.sort((a, b) => a - b);
  if (lifetimes.length) {
    const mid = Math.floor(lifetimes.length / 2);
    t.medianLifetimeMs = lifetimes.length % 2
      ? lifetimes[mid]!
      : (lifetimes[mid - 1]! + lifetimes[mid]!) / 2;
  }
  t.filledPct = percent(t.filled, t.orders);
  t.rejectedPct = percent(t.rejected, t.orders);
  t.cancelledPct = percent(t.cancelled, t.orders);
  return t;
}

function isRateLimit(e: unknown): boolean {
  const err = e as { status?: number; response?: { status?: number }; message?: string } | null;
  return err?.status === 429 || err?.response?.status === 429 ||
    /rate.?limit|too many requests/i.test(String(err?.message ?? ''));
}

/** Read recent order history and combine each order's status changes into one record. */
export async function fetchVaultOrderHistory(
  addresses: string[],
  options: VaultOrderHistoryOptions = {},
  client?: Client,
): Promise<VaultOrderHistoryReport> {
  validateTimeoutMs(options.timeoutMs);
  if (!addresses.length) throw new ValidationError('Provide at least one vault address.');
  const roots = dedupeAddresses(addresses).map((a) => a.toLowerCase());
  const group = options.group ?? 'coin';
  if (!['coin', 'vault', 'day'].includes(group)) throw new ValidationError('Group must be coin, vault or day.');
  if (options.side !== undefined && !['buy', 'sell'].includes(options.side)) {
    throw new ValidationError('--side must be buy or sell.');
  }
  if (options.type !== undefined && !['limit', 'trigger', 'reduce-only'].includes(options.type)) {
    throw new ValidationError('--type must be limit, trigger or reduce-only.');
  }
  const categories: readonly string[] = VAULT_ORDER_OUTCOMES;
  for (const s of options.outcomes ?? []) {
    if (!categories.includes(s)) {
      throw new ValidationError('--state must contain ' + categories.join(', ') + '.');
    }
  }
  if (options.coins?.some((c) => !c.trim()) || options.statuses?.some((s) => !s.trim())) {
    throw new ValidationError('Market and status filters must contain non-empty names.');
  }
  for (const [label, v] of [['--start', options.start], ['--end', options.end]] as const) {
    if (v !== undefined && (!Number.isFinite(v) || v < 0 || !Number.isFinite(new Date(v).getTime()))) {
      throw new ValidationError(label + ' must be a valid non-negative timestamp.');
    }
  }
  let start = options.start;
  if (options.days !== undefined) {
    if (options.start !== undefined) throw new ValidationError('Use either --days or --start, not both.');
    if (!Number.isFinite(options.days) || options.days <= 0) {
      throw new ValidationError('--days must be a positive number.');
    }
    start = Math.max(0, (options.end ?? Date.now()) - options.days * DAY);
  }
  if (start !== undefined && options.end !== undefined && start >= options.end) {
    throw new ValidationError('--start must be earlier than --end.');
  }

  const c: Client = client ?? getRestClient(options.testnet ?? false);
  const call = <T>(p: Promise<T>): Promise<T> => withTimeout(p, options.timeoutMs, 'Hyperliquid request');
  const warnings: string[] = [];
  const message = (e: unknown): string => e instanceof Error ? e.message : String(e);
  const queue = [...roots];
  const visited = new Set<string>();
  const found: Array<{ vaultAddress: string; name: string }> = [];
  while (queue.length) {
    const address = queue.shift()!;
    if (visited.has(address)) continue;
    visited.add(address);
    try {
      const details = await call(c.getVaultDetails({ vaultAddress: address }));
      if (!details) throw new Error('Vault not found');
      if (options.includeChildren !== false && details.relationship.type === 'parent') {
        for (const child of details.relationship.data.childAddresses) {
          queue.push(normalizeAddress(child, 'child vault address').toLowerCase());
        }
      }
      found.push({ vaultAddress: address, name: details.name });
    } catch (e) {
      if (isRateLimit(e)) throw e;
      if (roots.includes(address)) throw new Error('Could not read vault ' + address + ': ' + message(e));
      warnings.push('Could not read child vault ' + address + ': ' + message(e));
    }
  }

  const vaults: VaultOrderHistoryReport['vaults'] = [];
  const orders: VaultHistoricalOrder[] = [];
  for (const vault of found) {
    try {
      const data = await call(c.getOrderHistory({ user: vault.vaultAddress }));
      if (!Array.isArray(data)) throw new Error('Unexpected order history response.');
      const grouped = new Map<number, HistoricalOrder[]>();
      let oldest = Infinity;
      let newest = -Infinity;
      for (const row of data) {
        if (!row || !row.order || !Number.isSafeInteger(row.order.oid) || typeof row.status !== 'string') {
          throw new Error('Invalid order history record.');
        }
        iso(row.statusTimestamp);
        iso(row.order.timestamp);
        oldest = Math.min(oldest, row.statusTimestamp);
        newest = Math.max(newest, row.statusTimestamp);
        const list = grouped.get(row.order.oid);
        if (list) list.push(row);
        else grouped.set(row.order.oid, [row]);
      }
      const normalized: VaultHistoricalOrder[] = [];
      for (const rows of grouped.values()) {
        // Hyperliquid returns newest changes first. A stable sort preserves that order for ties.
        const sorted = [...rows].sort((a, b) => b.statusTimestamp - a.statusTimestamp);
        const latest = sorted[0]!;
        const o = latest.order;
        if (o.side !== 'A' && o.side !== 'B') throw new Error('Invalid side for order ' + o.oid + '.');
        const outcome = outcomeOf(latest.status);
        const finished = outcome === 'filled' || outcome === 'rejected' || outcome === 'cancelled';
        let originalSize = 0;
        for (const row of rows) originalSize = Math.max(originalSize, numeric(row.order.origSz, 'original size'));
        const events: VaultHistoricalOrder['events'] = [];
        const seen = new Set<string>();
        for (const row of [...sorted].reverse()) {
          const time = iso(row.statusTimestamp);
          const key = time + ':' + row.status;
          if (!seen.has(key)) {
            seen.add(key);
            events.push({ time, status: row.status });
          }
        }
        normalized.push({
          vaultAddress: vault.vaultAddress,
          vaultName: vault.name,
          orderId: o.oid,
          clientOrderId: o.cloid ?? null,
          coin: o.coin,
          side: o.side === 'B' ? 'buy' : 'sell',
          orderType: o.orderType,
          timeInForce: o.tif ?? null,
          isTrigger: o.isTrigger,
          isPositionTpsl: o.isPositionTpsl,
          reduceOnly: o.reduceOnly,
          createdAt: iso(o.timestamp),
          updatedAt: iso(latest.statusTimestamp),
          status: latest.status,
          outcome,
          limitPrice: numeric(o.limitPx, 'limit price'),
          triggerPrice: o.isTrigger ? numeric(o.triggerPx, 'trigger price') : null,
          originalSize,
          remainingSize: numeric(o.sz, 'remaining size'),
          lifetimeMs: finished ? Math.max(0, latest.statusTimestamp - o.timestamp) : null,
          events,
        });
      }
      vaults.push({
        ...vault,
        statusChanges: data.length,
        oldestStatusAt: data.length ? iso(oldest) : null,
        newestStatusAt: data.length ? iso(newest) : null,
        reachedLimit: data.length >= HISTORY_LIMIT,
      });
      for (const o of normalized) {
        const updated = Date.parse(o.updatedAt);
        if (start !== undefined && updated < start) continue;
        if (options.end !== undefined && updated >= options.end) continue;
        if (options.side && o.side !== options.side) continue;
        if (options.type === 'limit' && o.isTrigger) continue;
        if (options.type === 'trigger' && !o.isTrigger) continue;
        if (options.type === 'reduce-only' && !o.reduceOnly) continue;
        if (options.outcomes?.length && !options.outcomes.includes(o.outcome)) continue;
        if (options.statuses?.length && !options.statuses.includes(o.status)) continue;
        if (options.coins?.length) {
          const ticker = o.coin.includes(':') ? o.coin.split(':').slice(1).join(':') : o.coin;
          if (!options.coins.some((coin) => coin === o.coin || coin === ticker)) continue;
        }
        orders.push(o);
      }
    } catch (e) {
      if (isRateLimit(e)) throw e;
      warnings.push('Could not read order history for ' + vault.name + ': ' + message(e));
    }
  }

  orders.sort((a, b) =>
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
    b.orderId - a.orderId ||
    a.vaultAddress.localeCompare(b.vaultAddress));
  const groups = new Map<string, VaultHistoricalOrder[]>();
  for (const o of orders) {
    const key = group === 'coin' ? o.coin : group === 'vault' ? o.vaultAddress : o.updatedAt.slice(0, 10);
    const list = groups.get(key);
    if (list) list.push(o);
    else groups.set(key, [o]);
  }
  const summary = [...groups].map(([key, list]) => ({ group: key, ...summarise(list) }));
  summary.sort((a, b) => group === 'day'
    ? b.group.localeCompare(a.group)
    : b.orders - a.orders || a.group.localeCompare(b.group));
  const reasons = new Map<HistoricalOrder['status'], number>();
  for (const o of orders) {
    if (o.outcome === 'rejected') reasons.set(o.status, (reasons.get(o.status) ?? 0) + 1);
  }
  const rejectionReasons = [...reasons].map(([status, count]) => ({ status, orders: count }))
    .sort((a, b) => b.orders - a.orders || a.status.localeCompare(b.status));

  return {
    network: options.testnet ? 'testnet' : 'mainnet',
    fetchedAt: new Date().toISOString(),
    start: start === undefined ? null : iso(start),
    end: options.end === undefined ? null : iso(options.end),
    group,
    vaults, orders, summary, rejectionReasons,
    totals: summarise(orders),
    complete: warnings.length === 0,
    warnings,
  };
}

function table(rows: string[][]): string[] {
  const clean = rows.map((r) => r.map((v) => [...v].map((ch) =>
    ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch).join('')));
  const widths = (clean[0] ?? []).map((_, i) => Math.max(...clean.map((r) => (r[i] ?? '').length)));
  return clean.map((r) => r.map((v, i) => v.padEnd(widths[i]!)).join('  ').trimEnd());
}

function duration(ms: number | null): string {
  if (ms === null) return '-';
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60_000) return (ms / 1000).toFixed(1) + ' s';
  if (ms < 3_600_000) return (ms / 60_000).toFixed(1) + ' min';
  return (ms / 3_600_000).toFixed(1) + ' h';
}

export function formatVaultOrderHistory(
  report: VaultOrderHistoryReport,
  view: 'summary' | 'orders' = 'summary',
  top = 20,
): string {
  const lines: string[] = [];
  if (view === 'orders') {
    if (report.orders.length) {
      lines.push(...table([
        ['Updated (UTC)', 'Vault', 'Market', 'Order', 'Side', 'Size', 'Status', 'Lifetime'],
        ...report.orders.slice(0, top).map((o) => [
          o.updatedAt, o.vaultName, o.coin, String(o.orderId), o.side,
          String(o.originalSize), o.status, duration(o.lifetimeMs),
        ]),
      ]));
    }
    if (report.orders.length > top) lines.push('Showing ' + top + ' of ' + report.orders.length + ' orders.');
  } else {
    if (report.summary.length) {
      lines.push(...table([
        [report.group === 'coin' ? 'Market' : report.group === 'vault' ? 'Vault' : 'Day (UTC)',
          'Orders', 'Filled', 'Rejected', 'Cancelled', 'Open', 'Triggered', 'Median lifetime'],
        ...report.summary.slice(0, top).map((s) => [
          report.group === 'vault'
            ? (report.vaults.find((v) => v.vaultAddress === s.group)?.name ?? '') + ' (' + s.group + ')'
            : s.group,
          String(s.orders), String(s.filled), String(s.rejected), String(s.cancelled),
          String(s.open), String(s.triggered), duration(s.medianLifetimeMs),
        ]),
      ]));
    }
    if (report.summary.length > top) lines.push('Showing ' + top + ' of ' + report.summary.length + ' groups.');
  }
  if (!report.orders.length) lines.push('No matching historical orders.');
  const t = report.totals;
  lines.push('', 'Total orders: ' + t.orders +
    ' | Filled: ' + t.filled + ' (' + t.filledPct.toFixed(1) + '%)' +
    ' | Rejected: ' + t.rejected + ' (' + t.rejectedPct.toFixed(1) + '%)' +
    ' | Cancelled: ' + t.cancelled + ' (' + t.cancelledPct.toFixed(1) + '%)');
  if (t.unknown) lines.push('Orders with an unrecognised status: ' + t.unknown);
  if (report.rejectionReasons.length) {
    lines.push('', 'Rejection reasons:');
    for (const r of report.rejectionReasons) lines.push('  ' + r.status + ': ' + r.orders);
  }
  for (const v of report.vaults) {
    if (v.reachedLimit) {
      lines.push('Note: ' + v.name + ' returned the maximum of ' + HISTORY_LIMIT +
        ' status changes. Older orders may be missing.');
    }
  }
  for (const w of report.warnings) lines.push('Warning: ' + w);
  return lines.join(NL);
}

export function formatVaultOrderHistoryCsv(
  report: VaultOrderHistoryReport,
  view: 'summary' | 'orders' = 'orders',
): string {
  const columns = view === 'orders'
    ? ['updatedAt', 'createdAt', 'vaultAddress', 'vaultName', 'orderId', 'clientOrderId',
       'coin', 'side', 'orderType', 'timeInForce', 'isTrigger', 'isPositionTpsl', 'reduceOnly',
       'status', 'outcome', 'limitPrice', 'triggerPrice', 'originalSize', 'remainingSize',
       'lifetimeMs', 'events']
    : ['group', ...Object.keys(summarise([]))];
  const rows: Array<Record<string, string | number | boolean | null>> = view === 'orders'
    ? report.orders.map((o) => ({ ...o, events: JSON.stringify(o.events) }))
    : report.summary.map((s) => ({ ...s }));
  const escape = (v: string | number | boolean | null | undefined): string => {
    if (v === null || v === undefined) return '';
    if (typeof v !== 'string') return String(v);
    const safe = /^[=+@\-\t\r]/.test(v) ? "'" + v : v;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join(NL) + NL;
}
