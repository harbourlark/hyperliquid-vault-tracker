import type { AllMidsResponse, FrontendOpenOrder, RestClient } from '@siebly/hyperliquid-api';
import { getRestClient } from './clients.js';
import {
  ValidationError,
  dedupeAddresses,
  normalizeAddress,
  validateTimeoutMs,
  withTimeout,
} from './validation.js';

type Client = Pick<RestClient, 'getVaultDetails' | 'getFrontendOpenOrders' | 'getAllMids' | 'getPerpDexs'>;

export interface VaultOrdersOptions {
  testnet?: boolean;
  timeoutMs?: number;
  /** Include child vaults. Default true. */
  includeChildren?: boolean;
  /** Additional HIP-3 DEXs. The default perp DEX is always included. */
  dexs?: string[];
  allDexs?: boolean;
  /** A bare ticker also matches that ticker on HIP-3 DEXs. */
  coins?: string[];
  side?: 'buy' | 'sell';
  type?: 'limit' | 'trigger' | 'reduce-only';
  minValueUsd?: number;
  /** Maximum absolute distance from the mid price, in percent. */
  maxDistancePct?: number;
  group?: 'coin' | 'vault';
}

export interface VaultOrder {
  vaultAddress: string;
  vaultName: string;
  dex: string;
  coin: string;
  orderId: number;
  clientOrderId: string | null;
  parentOrderId: number | null;
  time: number;
  side: 'buy' | 'sell';
  orderType: string;
  limitPrice: number;
  triggerPrice: number | null;
  triggerCondition: string | null;
  isTrigger: boolean;
  isPositionTpsl: boolean;
  reduceOnly: boolean;
  timeInForce: string | null;
  originalSize: number;
  remainingSize: number;
  /** Remaining size multiplied by the limit price or, for triggers, the trigger price. Null when the size is zero. */
  valueUsd: number | null;
  midPrice: number | null;
  distancePct: number | null;
}

export interface VaultOrderSummary {
  group: string;
  vaultAddress: string | null;
  orders: number;
  limitOrders: number;
  triggerOrders: number;
  reduceOnlyOrders: number;
  buyLimitValueUsd: number;
  sellLimitValueUsd: number;
  buyTriggerValueUsd: number;
  sellTriggerValueUsd: number;
  unsizedOrders: number;
}

export interface VaultOrdersReport {
  network: 'mainnet' | 'testnet';
  fetchedAt: string;
  dexs: string[];
  group: 'coin' | 'vault';
  vaults: Array<{ vaultAddress: string; name: string }>;
  orders: VaultOrder[];
  summary: VaultOrderSummary[];
  totals: Omit<VaultOrderSummary, 'group' | 'vaultAddress'>;
  complete: boolean;
  warnings: string[];
}

function numeric(value: string, label: string): number {
  const n = Number(value);
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Invalid numeric value for ' + label + '.');
  }
  return n;
}

type Totals = VaultOrdersReport['totals'];
const empty = (): Totals => ({
  orders: 0, limitOrders: 0, triggerOrders: 0, reduceOnlyOrders: 0,
  buyLimitValueUsd: 0, sellLimitValueUsd: 0,
  buyTriggerValueUsd: 0, sellTriggerValueUsd: 0, unsizedOrders: 0,
});

function accumulate(t: Totals, o: VaultOrder): void {
  t.orders++;
  if (o.isTrigger) t.triggerOrders++;
  else t.limitOrders++;
  if (o.reduceOnly) t.reduceOnlyOrders++;
  if (o.valueUsd === null) {
    t.unsizedOrders++;
  } else if (o.isTrigger) {
    if (o.side === 'buy') t.buyTriggerValueUsd += o.valueUsd;
    else t.sellTriggerValueUsd += o.valueUsd;
  } else if (o.side === 'buy') t.buyLimitValueUsd += o.valueUsd;
  else t.sellLimitValueUsd += o.valueUsd;
}

/** Read open limit and trigger orders for vaults and their child vaults. */
export async function fetchVaultOrders(
  addresses: string[],
  options: VaultOrdersOptions = {},
  client?: Client,
): Promise<VaultOrdersReport> {
  validateTimeoutMs(options.timeoutMs);
  if (!addresses.length) throw new ValidationError('Provide at least one vault address.');
  const roots = dedupeAddresses(addresses).map((a) => a.toLowerCase());
  const group = options.group ?? 'coin';
  if (group !== 'coin' && group !== 'vault') throw new ValidationError('Group must be coin or vault.');
  if (options.side !== undefined && options.side !== 'buy' && options.side !== 'sell') {
    throw new ValidationError('--side must be buy or sell.');
  }
  if (options.type !== undefined && !['limit', 'trigger', 'reduce-only'].includes(options.type)) {
    throw new ValidationError('--type must be limit, trigger or reduce-only.');
  }
  if (options.allDexs && options.dexs?.length) {
    throw new ValidationError('Use either --dex or --all-dexs, not both.');
  }
  const minValue = options.minValueUsd ?? 0;
  if (!Number.isFinite(minValue) || minValue < 0) {
    throw new ValidationError('--min-value must be a non-negative number.');
  }
  const maxDistance = options.maxDistancePct;
  if (maxDistance !== undefined && (!Number.isFinite(maxDistance) || maxDistance < 0)) {
    throw new ValidationError('--max-distance must be a non-negative number.');
  }
  if (options.coins?.some((c) => !c.trim()) || options.dexs?.some((d) => !d.trim())) {
    throw new ValidationError('Market and DEX filters must contain non-empty names.');
  }

  const c: Client = client ?? getRestClient(options.testnet ?? false);
  const call = <T>(p: Promise<T>): Promise<T> => withTimeout(p, options.timeoutMs, 'Hyperliquid request');
  const warnings: string[] = [];
  const message = (e: unknown): string => e instanceof Error ? e.message : String(e);
  const dexs: string[] = [''];
  if (options.allDexs || options.dexs?.length) {
    const known = new Set((await call(c.getPerpDexs())).flatMap((d) => d ? [d.name] : []));
    if (options.allDexs) dexs.push(...known);
    for (const dex of options.dexs ?? []) {
      if (dex === 'main') continue;
      if (!known.has(dex)) throw new ValidationError('Unknown HIP-3 DEX: ' + dex + '.');
      if (!dexs.includes(dex)) dexs.push(dex);
    }
  }

  const queue = [...roots];
  const visited = new Set<string>();
  const vaults: VaultOrdersReport['vaults'] = [];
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
      vaults.push({ vaultAddress: address, name: details.name });
    } catch (e) {
      if (roots.includes(address)) throw new Error('Could not read vault ' + address + ': ' + message(e));
      warnings.push('Could not read child vault ' + address + ': ' + message(e));
    }
  }

  const orders: VaultOrder[] = [];
  for (const dex of dexs) {
    const dexName = dex || 'main';
    let mids: AllMidsResponse = {};
    try {
      mids = await call(c.getAllMids(dex ? { dex } : undefined));
    } catch (e) {
      warnings.push('Could not read mid prices for ' + dexName + ': ' + message(e));
    }
    for (const vault of vaults) {
      try {
        const data = await call(c.getFrontendOpenOrders({
          user: vault.vaultAddress,
          ...(dex ? { dex } : {}),
        }));
        const seen = new Set<number>();
        const normalized: VaultOrder[] = [];
        const visit = (o: FrontendOpenOrder, parentOrderId: number | null): void => {
          if (seen.has(o.oid)) return;
          seen.add(o.oid);
          if (o.side !== 'A' && o.side !== 'B') throw new Error('Invalid side for order ' + o.oid + '.');
          const limitPrice = numeric(o.limitPx, 'limit price');
          const remainingSize = numeric(o.sz, 'remaining size');
          const originalSize = numeric(o.origSz, 'original size');
          const triggerPrice = o.isTrigger ? numeric(o.triggerPx, 'trigger price') : null;
          const reference = triggerPrice !== null && triggerPrice > 0 ? triggerPrice : limitPrice;
          const rawMid = mids[o.coin] ?? (dex && o.coin.startsWith(dex + ':')
            ? mids[o.coin.slice(dex.length + 1)]
            : dex ? mids[dex + ':' + o.coin] : undefined);
          const parsedMid = rawMid === undefined ? NaN : Number(rawMid);
          const midPrice = Number.isFinite(parsedMid) && parsedMid > 0 ? parsedMid : null;
          normalized.push({
            vaultAddress: vault.vaultAddress,
            vaultName: vault.name,
            dex: dexName,
            coin: o.coin,
            orderId: o.oid,
            clientOrderId: o.cloid ?? null,
            parentOrderId,
            time: o.timestamp,
            side: o.side === 'B' ? 'buy' : 'sell',
            orderType: o.orderType,
            limitPrice,
            triggerPrice,
            triggerCondition: o.isTrigger ? o.triggerCondition : null,
            isTrigger: o.isTrigger,
            isPositionTpsl: o.isPositionTpsl,
            reduceOnly: o.reduceOnly,
            timeInForce: o.tif ?? null,
            originalSize,
            remainingSize,
            valueUsd: remainingSize > 0 && reference > 0 ? remainingSize * reference : null,
            midPrice,
            distancePct: midPrice !== null && reference > 0 ? (reference - midPrice) / midPrice * 100 : null,
          });
          for (const child of o.children ?? []) visit(child, o.oid);
        };
        for (const o of data) visit(o, null);
        for (const o of normalized) {
          if (options.side && o.side !== options.side) continue;
          if (options.type === 'limit' && o.isTrigger) continue;
          if (options.type === 'trigger' && !o.isTrigger) continue;
          if (options.type === 'reduce-only' && !o.reduceOnly) continue;
          if (options.coins?.length) {
            const ticker = o.coin.includes(':') ? o.coin.split(':').slice(1).join(':') : o.coin;
            if (!options.coins.some((coin) => coin === o.coin || coin === ticker)) continue;
          }
          if (minValue > 0 && (o.valueUsd === null || o.valueUsd < minValue)) continue;
          if (maxDistance !== undefined && (o.distancePct === null || Math.abs(o.distancePct) > maxDistance)) continue;
          orders.push(o);
        }
      } catch (e) {
        warnings.push('Could not read open orders for ' + vault.name + ' on ' + dexName + ': ' + message(e));
      }
    }
  }

  orders.sort((a, b) =>
    (b.valueUsd ?? -1) - (a.valueUsd ?? -1) ||
    b.time - a.time ||
    a.vaultAddress.localeCompare(b.vaultAddress) ||
    a.orderId - b.orderId);
  const totals = empty();
  const groups = new Map<string, VaultOrderSummary>();
  for (const o of orders) {
    accumulate(totals, o);
    const key = group === 'vault' ? o.vaultAddress : o.coin;
    let s = groups.get(key);
    if (!s) {
      s = {
        group: group === 'vault' ? o.vaultName : o.coin,
        vaultAddress: group === 'vault' ? o.vaultAddress : null,
        ...empty(),
      };
      groups.set(key, s);
    }
    accumulate(s, o);
  }
  const weight = (s: VaultOrderSummary): number =>
    s.buyLimitValueUsd + s.sellLimitValueUsd + s.buyTriggerValueUsd + s.sellTriggerValueUsd;
  const summary = [...groups.values()].sort((a, b) => weight(b) - weight(a) || a.group.localeCompare(b.group));
  return {
    network: options.testnet ? 'testnet' : 'mainnet',
    fetchedAt: new Date().toISOString(),
    dexs: dexs.map((d) => d || 'main'),
    group,
    vaults,
    orders,
    summary,
    totals,
    complete: warnings.length === 0,
    warnings,
  };
}

const fixed = (n: number): string =>
  n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  return [header, ...rows].map((r) =>
    r.map((v, i) => i === 0 ? v.padEnd(widths[i]!) : v.padStart(widths[i]!)).join('  ').trimEnd());
}

export function formatVaultOrders(
  report: VaultOrdersReport,
  view: 'summary' | 'orders' = 'summary',
  limit = 20,
): string {
  const lines = [
    'Hyperliquid vault open orders (' + report.network + ')',
    'Fetched: ' + report.fetchedAt,
    'Vaults: ' + report.vaults.map((v) => v.name).join(', '),
    'DEXs: ' + report.dexs.join(', '),
    '',
  ];
  if (view === 'orders') {
    lines.push(...table(
      ['Vault', 'Market', 'Side', 'Type', 'Limit price', 'Trigger price', 'Remaining', 'Value USD', 'From mid %', 'Reduce-only'],
      report.orders.slice(0, limit).map((o) => [
        o.vaultName, o.coin, o.side, o.orderType, String(o.limitPrice),
        o.triggerPrice === null ? '-' : String(o.triggerPrice),
        String(o.remainingSize),
        o.valueUsd === null ? '-' : fixed(o.valueUsd),
        o.distancePct === null ? '-' : fixed(o.distancePct),
        o.reduceOnly ? 'yes' : 'no',
      ]),
    ));
    if (report.orders.length > limit) lines.push('Showing ' + limit + ' of ' + report.orders.length + ' orders.');
  } else {
    lines.push(...table(
      [report.group === 'vault' ? 'Vault' : 'Market', 'Orders', 'Triggers', 'Buy limit USD', 'Sell limit USD', 'Trigger USD'],
      report.summary.slice(0, limit).map((s) => [
        s.group, String(s.orders), String(s.triggerOrders),
        fixed(s.buyLimitValueUsd), fixed(s.sellLimitValueUsd),
        fixed(s.buyTriggerValueUsd + s.sellTriggerValueUsd),
      ]),
    ));
    if (report.summary.length > limit) lines.push('Showing ' + limit + ' of ' + report.summary.length + ' groups.');
  }
  if (!report.orders.length) lines.push('No matching open orders.');
  const t = report.totals;
  lines.push('',
    'Total orders: ' + t.orders +
    ' | Limit orders: ' + t.limitOrders +
    ' | Trigger orders: ' + t.triggerOrders +
    ' | Reduce-only: ' + t.reduceOnlyOrders);
  if (t.unsizedOrders) lines.push('Orders without a fixed value: ' + t.unsizedOrders);
  for (const w of report.warnings) lines.push('Warning: ' + w);
  return lines.join('\n');
}

export function formatVaultOrdersCsv(
  report: VaultOrdersReport,
  view: 'summary' | 'orders' = 'orders',
): string {
  let columns: string[];
  let rows: Array<Record<string, string | number | boolean | null>>;
  if (view === 'orders') {
    columns = [
      'time', 'vaultAddress', 'vaultName', 'dex', 'coin', 'orderId', 'clientOrderId',
      'parentOrderId', 'side', 'orderType', 'limitPrice', 'triggerPrice', 'triggerCondition',
      'isTrigger', 'isPositionTpsl', 'reduceOnly', 'timeInForce', 'originalSize',
      'remainingSize', 'valueUsd', 'midPrice', 'distancePct',
    ];
    rows = report.orders.map((o) => ({ ...o, time: new Date(o.time).toISOString() }));
  } else {
    columns = ['group', 'vaultAddress', ...Object.keys(empty())];
    rows = report.summary.map((s) => ({ ...s }));
  }
  const escape = (v: string | number | boolean | null | undefined): string => {
    if (v === null || v === undefined) return '';
    if (typeof v !== 'string') return String(v);
    const safe = /^[=+@\-\t\r]/.test(v) ? "'" + v : v;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => escape(r[c])).join(','))].join('\n') + '\n';
}
