import type {
  PortfolioPeriod,
  UserNonFundingLedgerUpdate,
  VaultDetails,
} from '@siebly/hyperliquid-api';
import { computeVaultDrawdown, type DrawdownMetrics } from './analytics.js';
import { getRestClient } from './clients.js';
import {
  ValidationError,
  normalizeAddress,
  validateTimeoutMs,
  withTimeout,
} from './validation.js';

const DAY = 86_400_000;
const PAGE_SIZE = 2000;

/** Unix milliseconds, a UTC date (YYYY-MM-DD), or an ISO date-time with timezone. */
export type VaultHistoryTime = number | string;

export interface VaultFlowOptions {
  testnet?: boolean;
  timeoutMs?: number;
  /** Days before end. Default 7. Cannot be combined with start. */
  days?: number;
  /** Inclusive start. */
  start?: VaultHistoryTime;
  /** Inclusive end. A date-only value includes that whole UTC day. Default now. */
  end?: VaultHistoryTime;
  /** Read a depositor wallet's vault transactions across vaults. Default 'vault'. */
  scope?: 'vault' | 'wallet';
  /** Wallet scope only: restrict transactions to one vault. */
  vaultAddress?: string;
  /** Restrict transactions to one type. Summaries use the filtered transactions. */
  type?: VaultFlowType;
  /** Maximum ledger pages of 2000 entries. Default 20, maximum 100. */
  maxPages?: number;
}

export type VaultFlowType = 'deposit' | 'withdrawal' | 'distribution';

export interface VaultFlowEntry {
  time: number;
  hash: string;
  vaultAddress: string;
  type: VaultFlowType;
  /** Signed USD amount from the vault's perspective: positive for deposits. */
  amountUsd: number;
  /** Depositor, withdrawal user or distribution recipient, when reported. */
  user: string | null;
  /** Withdrawal basis reported by Hyperliquid, otherwise null. */
  basisUsd: number | null;
  commissionUsd: number | null;
}

export interface VaultFlowTotals {
  count: number;
  depositsUsd: number;
  withdrawalsUsd: number;
  distributionsUsd: number;
  /** Deposits minus net withdrawals and distributions. */
  netFlowUsd: number;
}

export interface VaultFlows {
  address: string;
  name: string | null;
  scope: 'vault' | 'wallet';
  start: string;
  end: string;
  /** Chronological transactions. */
  entries: VaultFlowEntry[];
  totals: VaultFlowTotals;
  daily: Array<VaultFlowTotals & { date: string }>;
  byVault: Array<VaultFlowTotals & { vaultAddress: string }>;
  pages: number;
  complete: boolean;
  warnings: string[];
}

export interface VaultHistoryPoint {
  time: number;
  equityUsd: number | null;
  pnlUsd: number | null;
  /** Change in equity minus change in PnL since the previous sample. */
  impliedNetFlowUsd: number | null;
}

export interface VaultHistory {
  vaultAddress: string;
  name: string;
  period: PortfolioPeriod;
  volumeUsd: number | null;
  points: VaultHistoryPoint[];
  summary: {
    startEquityUsd: number | null;
    endEquityUsd: number | null;
    equityChangeUsd: number | null;
    pnlChangeUsd: number | null;
    impliedNetFlowUsd: number | null;
    /** Compounded sample returns based on PnL changes, as a fraction. */
    compoundedReturn: number | null;
    maxPnlDrawdownUsd: number;
    equityDrawdown: DrawdownMetrics;
  };
}

export const VAULT_HISTORY_PERIODS: readonly PortfolioPeriod[] = [
  'day', 'week', 'month', 'allTime',
  'perpDay', 'perpWeek', 'perpMonth', 'perpAllTime',
];

const FLOW_TYPES: readonly VaultFlowType[] = ['deposit', 'withdrawal', 'distribution'];

export function parseHistoryTime(
  value: VaultHistoryTime,
  label: string,
  endOfDay = false,
): number {
  const invalid = () => new ValidationError(
    label + ' must be Unix milliseconds, a UTC date (YYYY-MM-DD), or an ISO date-time with Z or a UTC offset.',
  );
  let time: number;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw invalid();
    time = value;
  } else if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    time = Number(value);
    if (!Number.isSafeInteger(time)) throw invalid();
  } else if (typeof value === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(value);
    if (!match) throw invalid();
    const day = Date.parse(match[1]! + 'T00:00:00Z');
    if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) {
      throw invalid();
    }
    time = value.length === 10
      ? day + (endOfDay ? DAY - 1 : 0)
      : Date.parse(value);
  } else {
    throw invalid();
  }
  if (!Number.isFinite(time) || time < 0 || !Number.isFinite(new Date(time).getTime())) {
    throw invalid();
  }
  return time;
}

function resolveRange(options: VaultFlowOptions): { start: number; end: number } {
  const now = Date.now();
  let end = options.end === undefined ? now : parseHistoryTime(options.end, 'end', true);
  if (
    end > now &&
    typeof options.end === 'string' &&
    options.end === new Date(now).toISOString().slice(0, 10)
  ) {
    end = now;
  }
  if (end > now) throw new ValidationError('end must not be in the future.');

  let start: number;
  if (options.start !== undefined) {
    if (options.days !== undefined) {
      throw new ValidationError('Use either days or start, not both.');
    }
    start = parseHistoryTime(options.start, 'start');
  } else {
    const days = options.days ?? 7;
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw new ValidationError('days must be an integer between 1 and 3650.');
    }
    start = Math.max(0, end - days * DAY);
  }
  if (start > end) throw new ValidationError('start must not be after end.');
  return { start, end };
}

function numeric(raw: string | undefined): number | null {
  if (raw === undefined || raw === null || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function clean(value: number): number {
  const rounded = Math.round(value * 1e8) / 1e8;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normaliseEntry(update: UserNonFundingLedgerUpdate): VaultFlowEntry | null | undefined {
  const delta = update.delta;
  let type: VaultFlowType;
  let amount: number | null;
  let basisUsd: number | null = null;
  let commissionUsd: number | null = null;
  let user: string | null = null;

  switch (delta.type) {
    case 'vaultCreate':
    case 'vaultDeposit':
      type = 'deposit';
      amount = numeric(delta.usdc);
      break;
    case 'vaultWithdraw':
      type = 'withdrawal';
      amount = numeric(delta.netWithdrawnUsd);
      basisUsd = numeric(delta.basis);
      commissionUsd = numeric(delta.commission);
      user = delta.user;
      break;
    case 'vaultDistribution':
      type = 'distribution';
      amount = numeric(delta.usdc);
      break;
    default:
      return undefined;
  }
  if (amount === null) return null;
  amount = Math.abs(amount);
  return {
    time: update.time,
    hash: update.hash,
    vaultAddress: delta.vault.toLowerCase(),
    type,
    amountUsd: type === 'deposit' || amount === 0 ? amount : -amount,
    user,
    basisUsd,
    commissionUsd,
  };
}

function emptyTotals(): VaultFlowTotals {
  return { count: 0, depositsUsd: 0, withdrawalsUsd: 0, distributionsUsd: 0, netFlowUsd: 0 };
}

function add(totals: VaultFlowTotals, entry: VaultFlowEntry): void {
  totals.count += 1;
  if (entry.type === 'deposit') totals.depositsUsd += entry.amountUsd;
  else if (entry.type === 'withdrawal') totals.withdrawalsUsd -= entry.amountUsd;
  else totals.distributionsUsd -= entry.amountUsd;
  totals.netFlowUsd += entry.amountUsd;
}

function roundedTotals<T extends VaultFlowTotals>(totals: T): T {
  return {
    ...totals,
    depositsUsd: clean(totals.depositsUsd),
    withdrawalsUsd: clean(totals.withdrawalsUsd),
    distributionsUsd: clean(totals.distributionsUsd),
    netFlowUsd: clean(totals.netFlowUsd),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Fetch vault deposits, withdrawals and distributions from the public ledger.
 * Returns null if a vault-scoped address is not a vault.
 */
export async function fetchVaultFlows(
  address: string,
  options: VaultFlowOptions = {},
): Promise<VaultFlows | null> {
  const addr = normalizeAddress(address, 'address');
  const key = addr.toLowerCase();
  const range = resolveRange(options);
  const timeoutMs = validateTimeoutMs(options.timeoutMs);
  const scope = options.scope ?? 'vault';
  if (scope !== 'vault' && scope !== 'wallet') {
    throw new ValidationError('scope must be vault or wallet.');
  }
  if (options.type !== undefined && !FLOW_TYPES.includes(options.type)) {
    throw new ValidationError('type must be deposit, withdrawal or distribution.');
  }
  if (options.vaultAddress !== undefined && scope !== 'wallet') {
    throw new ValidationError('vaultAddress filter requires wallet scope.');
  }
  const filterVault = options.vaultAddress !== undefined
    ? normalizeAddress(options.vaultAddress, 'vaultAddress').toLowerCase()
    : scope === 'vault' ? key : undefined;
  const maxPages = options.maxPages ?? 20;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100) {
    throw new ValidationError('maxPages must be an integer between 1 and 100.');
  }

  const client = getRestClient(Boolean(options.testnet));
  let name: string | null = null;
  if (scope === 'vault') {
    const details = await withTimeout(
      client.getVaultDetails({ vaultAddress: addr }),
      timeoutMs,
      'getVaultDetails(' + addr + ')',
    );
    if (!details) return null;
    name = details.name;
  }

  const collected: UserNonFundingLedgerUpdate[] = [];
  const warnings: string[] = [];
  let cursor = range.start;
  let pages = 0;
  let boundary = new Map<string, number>();

  while (true) {
    let page: UserNonFundingLedgerUpdate[];
    try {
      page = await withTimeout(
        client.getUserNonFundingLedgerUpdates({
          user: addr,
          startTime: cursor,
          endTime: range.end,
        }),
        timeoutMs,
        'getUserNonFundingLedgerUpdates(' + addr + ')',
      );
    } catch (error) {
      if (pages === 0) throw error;
      warnings.push('Stopped after ' + pages + ' page(s): ' + errorMessage(error));
      break;
    }
    pages += 1;

    const occurrences = new Map<string, number>();
    let added = 0;
    let lastTime = cursor;
    for (const update of [...page].sort((a, b) => a.time - b.time)) {
      if (update.time > lastTime) lastTime = update.time;
      if (update.time < range.start || update.time > range.end) continue;
      if (pages > 1) {
        if (update.time < cursor) continue;
        if (update.time === cursor) {
          const id = JSON.stringify(update);
          const count = (occurrences.get(id) ?? 0) + 1;
          occurrences.set(id, count);
          if (count <= (boundary.get(id) ?? 0)) continue;
        }
      }
      collected.push(update);
      added += 1;
    }

    if (page.length < PAGE_SIZE) break;
    if (lastTime >= range.end) break;

    if (lastTime === cursor && pages > 1 && added === 0) {
      warnings.push(
        'Pagination could not advance past ' + new Date(cursor).toISOString() + '.',
      );
      break;
    }
    if (pages >= maxPages) {
      warnings.push(
        'Reached the limit of ' + maxPages + ' pages. Narrow the time range or increase maxPages.',
      );
      break;
    }

    if (lastTime !== cursor || pages === 1) boundary = new Map();
    const nextBoundary = new Map<string, number>();
    for (const update of page) {
      if (update.time !== lastTime) continue;
      const id = JSON.stringify(update);
      nextBoundary.set(id, (nextBoundary.get(id) ?? 0) + 1);
    }
    for (const [id, count] of nextBoundary) {
      boundary.set(id, Math.max(boundary.get(id) ?? 0, count));
    }
    cursor = lastTime;
  }

  const entries: VaultFlowEntry[] = [];
  let invalidAmounts = 0;
  for (const update of collected) {
    const delta = update.delta;
    if (
      delta.type === 'vaultCreate' ||
      delta.type === 'vaultDeposit' ||
      delta.type === 'vaultWithdraw' ||
      delta.type === 'vaultDistribution'
    ) {
      if (filterVault !== undefined && delta.vault.toLowerCase() !== filterVault) continue;
      const entry = normaliseEntry(update);
      if (entry === null) invalidAmounts += 1;
      else if (entry && (options.type === undefined || entry.type === options.type)) {
        entries.push(entry);
      }
    }
  }
  if (invalidAmounts > 0) {
    warnings.push('Skipped ' + invalidAmounts + ' vault transaction(s) with invalid amounts.');
  }
  entries.sort((a, b) => a.time - b.time);

  const totals = emptyTotals();
  const daily = new Map<string, VaultFlowTotals & { date: string }>();
  const byVault = new Map<string, VaultFlowTotals & { vaultAddress: string }>();
  for (const entry of entries) {
    add(totals, entry);
    const date = new Date(entry.time).toISOString().slice(0, 10);
    let day = daily.get(date);
    if (!day) {
      day = { date, ...emptyTotals() };
      daily.set(date, day);
    }
    add(day, entry);
    let vault = byVault.get(entry.vaultAddress);
    if (!vault) {
      vault = { vaultAddress: entry.vaultAddress, ...emptyTotals() };
      byVault.set(entry.vaultAddress, vault);
    }
    add(vault, entry);
  }

  return {
    address: addr,
    name,
    scope,
    start: new Date(range.start).toISOString(),
    end: new Date(range.end).toISOString(),
    entries,
    totals: roundedTotals(totals),
    daily: [...daily.values()].map(roundedTotals),
    byVault: [...byVault.values()]
      .map(roundedTotals)
      .sort((a, b) => (b.depositsUsd + b.withdrawalsUsd) - (a.depositsUsd + a.withdrawalsUsd)),
    pages,
    complete: warnings.length === 0,
    warnings,
  };
}

function change(first: number | null | undefined, last: number | null | undefined): number | null {
  return first == null || last == null ? null : clean(last - first);
}

/** Build an equity and PnL time series without making network requests. */
export function analyseVaultHistory(
  details: VaultDetails,
  period: PortfolioPeriod = 'month',
): VaultHistory | null {
  if (!VAULT_HISTORY_PERIODS.includes(period)) {
    throw new ValidationError(
      'Invalid period. Expected one of: ' + VAULT_HISTORY_PERIODS.join(', ') + '.',
    );
  }
  const snapshot = details.portfolio.find(([p]) => p === period)?.[1];
  if (!snapshot) return null;

  const readSeries = (series: Array<[number, string]>): Map<number, number | null> => {
    const values = new Map<number, number | null>();
    for (const [time, raw] of series) {
      if (Number.isFinite(time) && Number.isFinite(new Date(time).getTime())) {
        values.set(time, numeric(raw));
      }
    }
    return values;
  };
  const equity = readSeries(snapshot.accountValueHistory);
  const pnl = readSeries(snapshot.pnlHistory);
  const times = [...new Set([...equity.keys(), ...pnl.keys()])].sort((a, b) => a - b);

  const points: VaultHistoryPoint[] = [];
  let growth = 1;
  let returnIntervals = 0;
  let skippedReturns = 0;
  for (const time of times) {
    const point: VaultHistoryPoint = {
      time,
      equityUsd: equity.get(time) ?? null,
      pnlUsd: pnl.get(time) ?? null,
      impliedNetFlowUsd: null,
    };
    const previous = points[points.length - 1];
    if (previous) {
      const equityChange = change(previous.equityUsd, point.equityUsd);
      const pnlChange = change(previous.pnlUsd, point.pnlUsd);
      if (equityChange !== null && pnlChange !== null) {
        point.impliedNetFlowUsd = clean(equityChange - pnlChange);
      }
      if (pnlChange !== null && previous.equityUsd !== null && previous.equityUsd > 0) {
        growth *= 1 + pnlChange / previous.equityUsd;
        returnIntervals += 1;
      } else {
        skippedReturns += 1;
      }
    }
    points.push(point);
  }

  const first = points[0];
  const last = points[points.length - 1];
  const equityChangeUsd = change(first?.equityUsd, last?.equityUsd);
  const pnlChangeUsd = change(first?.pnlUsd, last?.pnlUsd);

  let peakPnl = -Infinity;
  let maxPnlDrawdownUsd = 0;
  const equitySeries: Array<[number, string]> = [];
  for (const point of points) {
    if (point.pnlUsd !== null) {
      peakPnl = Math.max(peakPnl, point.pnlUsd);
      maxPnlDrawdownUsd = Math.max(maxPnlDrawdownUsd, peakPnl - point.pnlUsd);
    }
    if (point.equityUsd !== null) {
      equitySeries.push([point.time, String(point.equityUsd)]);
    }
  }

  return {
    vaultAddress: details.vaultAddress,
    name: details.name,
    period,
    volumeUsd: numeric(snapshot.vlm),
    points,
    summary: {
      startEquityUsd: first?.equityUsd ?? null,
      endEquityUsd: last?.equityUsd ?? null,
      equityChangeUsd,
      pnlChangeUsd,
      impliedNetFlowUsd:
        equityChangeUsd === null || pnlChangeUsd === null
          ? null
          : clean(equityChangeUsd - pnlChangeUsd),
      compoundedReturn:
        returnIntervals > 0 && skippedReturns === 0
          ? Math.round((growth - 1) * 1e8) / 1e8
          : null,
      maxPnlDrawdownUsd: clean(maxPnlDrawdownUsd),
      equityDrawdown: computeVaultDrawdown(equitySeries),
    },
  };
}

/** Fetch sampled equity and PnL history for one vault and period. */
export async function fetchVaultHistory(
  vaultAddress: string,
  options: { testnet?: boolean; timeoutMs?: number; period?: PortfolioPeriod } = {},
): Promise<VaultHistory | null> {
  const addr = normalizeAddress(vaultAddress, 'vaultAddress');
  const timeoutMs = validateTimeoutMs(options.timeoutMs);
  const period = options.period ?? 'month';
  if (!VAULT_HISTORY_PERIODS.includes(period)) {
    throw new ValidationError(
      'Invalid period. Expected one of: ' + VAULT_HISTORY_PERIODS.join(', ') + '.',
    );
  }
  const details = await withTimeout(
    getRestClient(Boolean(options.testnet)).getVaultDetails({ vaultAddress: addr }),
    timeoutMs,
    'getVaultDetails(' + addr + ')',
  );
  return details ? analyseVaultHistory(details, period) : null;
}
