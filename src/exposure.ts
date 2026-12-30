import type { PerpAccountSummaryResponse, VaultDetails } from '@siebly/hyperliquid-api';
import { getRestClient } from './clients.js';
import {
  ValidationError,
  dedupeAddresses,
  normalizeAddress,
  validateTimeoutMs,
  withTimeout,
} from './validation.js';

export interface VaultExposureOptions {
  testnet?: boolean;
  timeoutMs?: number;
  /** Include the child vaults of parent vaults. Default true. */
  includeChildren?: boolean;
  /** HIP-3 DEX names to include alongside the main perpetual DEX. */
  dexs?: string[];
  /** Include every HIP-3 DEX. Default false. */
  allDexs?: boolean;
  /** Keep markets whose combined gross exposure is at least this USD amount. */
  minValueUsd?: number;
  /** Filter by coin. A bare ticker also matches that ticker on HIP-3 DEXs. */
  coins?: string[];
}

export interface VaultExposurePosition {
  rootVault: string;
  vaultAddress: string;
  vaultName: string;
  dex: string;
  coin: string;
  ownershipFraction: number;
  size: number;
  entryPrice: number | null;
  markPrice: number | null;
  liquidationPrice: number | null;
  leverage: number;
  longUsd: number;
  shortUsd: number;
  netUsd: number;
  unrealizedPnlUsd: number;
  marginUsedUsd: number;
}

export interface VaultMarketExposure {
  dex: string;
  coin: string;
  netSize: number;
  longUsd: number;
  shortUsd: number;
  netUsd: number;
  grossUsd: number;
  unrealizedPnlUsd: number;
  marginUsedUsd: number;
  /** Largest position's direction and the positions offsetting it. */
  offsetting: boolean;
  vaults: Array<{ vaultAddress: string; vaultName: string; netUsd: number }>;
}

export interface VaultExposure {
  capturedAt: string;
  network: 'mainnet' | 'testnet';
  scope: 'vaults' | 'wallet';
  wallet: string | null;
  dexs: string[];
  vaults: Array<{
    vaultAddress: string;
    name: string;
    ownershipFraction: number;
    equityUsd: number | null;
  }>;
  positions: VaultExposurePosition[];
  markets: VaultMarketExposure[];
  totals: {
    longUsd: number;
    shortUsd: number;
    netUsd: number;
    grossUsd: number;
    unrealizedPnlUsd: number;
    marginUsedUsd: number;
  };
  complete: boolean;
  warnings: string[];
}

export interface ExposureAccount {
  rootVault: string;
  vaultAddress: string;
  vaultName: string;
  dex: string;
  ownershipFraction: number;
  state: PerpAccountSummaryResponse;
}

function num(value: string, label: string): number {
  const n = Number(value);
  if (value.trim() === '' || !Number.isFinite(n)) {
    throw new Error('Invalid numeric value for ' + label + '.');
  }
  return n;
}

function nullable(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function aggregateVaultExposure(
  accounts: ExposureAccount[],
  filter: Pick<VaultExposureOptions, 'coins' | 'minValueUsd'> = {},
): Pick<VaultExposure, 'positions' | 'markets' | 'totals'> {
  const positions: VaultExposurePosition[] = [];
  const markets = new Map<string, VaultMarketExposure>();
  const coins = new Set((filter.coins ?? []).map((c) => c.toLowerCase()));
  for (const account of accounts) {
    for (const { position: p } of account.state.assetPositions) {
      if (coins.size > 0) {
        const coin = p.coin.toLowerCase();
        const ticker = coin.includes(':') ? coin.slice(coin.indexOf(':') + 1) : coin;
        if (!coins.has(coin) && !(ticker !== coin && coins.has(ticker))) continue;
      }
      const rawSize = num(p.szi, p.coin + ' size');
      if (rawSize === 0) continue;
      const rawValue = Math.abs(num(p.positionValue, p.coin + ' position value'));
      const weight = account.ownershipFraction;
      const size = rawSize * weight;
      const value = rawValue * weight;
      const row: VaultExposurePosition = {
        rootVault: account.rootVault,
        vaultAddress: account.vaultAddress,
        vaultName: account.vaultName,
        dex: account.dex,
        coin: p.coin,
        ownershipFraction: weight,
        size,
        entryPrice: nullable(p.entryPx),
        markPrice: rawValue / Math.abs(rawSize),
        liquidationPrice: nullable(p.liquidationPx),
        leverage: p.leverage.value,
        longUsd: size > 0 ? value : 0,
        shortUsd: size < 0 ? value : 0,
        netUsd: size > 0 ? value : -value,
        unrealizedPnlUsd: num(p.unrealizedPnl, p.coin + ' unrealised PnL') * weight,
        marginUsedUsd: num(p.marginUsed, p.coin + ' margin') * weight,
      };
      positions.push(row);
      const key = account.dex + ':' + p.coin;
      const m = markets.get(key) ?? {
        dex: account.dex,
        coin: p.coin,
        netSize: 0,
        longUsd: 0,
        shortUsd: 0,
        netUsd: 0,
        grossUsd: 0,
        unrealizedPnlUsd: 0,
        marginUsedUsd: 0,
        offsetting: false,
        vaults: [],
      };
      m.netSize += row.size;
      m.longUsd += row.longUsd;
      m.shortUsd += row.shortUsd;
      m.netUsd += row.netUsd;
      m.grossUsd += row.longUsd + row.shortUsd;
      m.unrealizedPnlUsd += row.unrealizedPnlUsd;
      m.marginUsedUsd += row.marginUsedUsd;
      m.offsetting = m.longUsd > 0 && m.shortUsd > 0;
      m.vaults.push({
        vaultAddress: row.vaultAddress,
        vaultName: row.vaultName,
        netUsd: row.netUsd,
      });
      markets.set(key, m);
    }
  }
  const minimum = filter.minValueUsd ?? 0;
  const kept = [...markets.values()]
    .filter((m) => m.grossUsd >= minimum)
    .sort((a, b) => b.grossUsd - a.grossUsd || a.coin.localeCompare(b.coin));
  const keptKeys = new Set(kept.map((m) => m.dex + ':' + m.coin));
  const keptPositions = positions
    .filter((p) => keptKeys.has(p.dex + ':' + p.coin))
    .sort((a, b) => Math.abs(b.netUsd) - Math.abs(a.netUsd));
  for (const m of kept) m.vaults.sort((a, b) => Math.abs(b.netUsd) - Math.abs(a.netUsd));
  const totals = {
    longUsd: 0,
    shortUsd: 0,
    netUsd: 0,
    grossUsd: 0,
    unrealizedPnlUsd: 0,
    marginUsedUsd: 0,
  };
  for (const m of kept) {
    totals.longUsd += m.longUsd;
    totals.shortUsd += m.shortUsd;
    totals.netUsd += m.netUsd;
    totals.grossUsd += m.grossUsd;
    totals.unrealizedPnlUsd += m.unrealizedPnlUsd;
    totals.marginUsedUsd += m.marginUsedUsd;
  }
  return { positions: keptPositions, markets: kept, totals };
}

interface Root {
  address: string;
  details: VaultDetails;
  ownershipFraction: number;
  equityUsd: number | null;
}

function vaultEquity(details: VaultDetails): number | null {
  for (const period of ['day', 'week', 'month', 'allTime']) {
    const snapshot = details.portfolio.find(([p]) => p === period)?.[1];
    const latest = snapshot?.accountValueHistory.at(-1);
    if (latest) {
      const n = nullable(latest[1]);
      if (n !== null && n > 0) return n;
    }
  }
  return null;
}

async function collect(
  rootsInput: Array<{ address: string; equity?: number }>,
  scope: 'vaults' | 'wallet',
  wallet: string | null,
  options: VaultExposureOptions,
): Promise<VaultExposure> {
  const timeoutMs = options.timeoutMs;
  const client = getRestClient(options.testnet ?? false);
  const call = <T>(promise: Promise<T>): Promise<T> => withTimeout(promise, timeoutMs, 'Hyperliquid request');
  const warnings: string[] = [];
  let complete = true;

  const dexs: string[] = [''];
  if (options.allDexs || options.dexs?.length) {
    const known = new Set(
      (await call(client.getPerpDexs())).flatMap((d) => (d ? [d.name] : [])),
    );
    if (options.allDexs) dexs.push(...known);
    for (const dex of options.dexs ?? []) {
      if (dex === '' || dex === 'main') continue;
      if (!known.has(dex)) throw new ValidationError('Unknown HIP-3 DEX: ' + dex + '.');
      if (!dexs.includes(dex)) dexs.push(dex);
    }
  }

  const roots: Root[] = [];
  for (const input of rootsInput) {
    try {
      const details = await call(client.getVaultDetails({ vaultAddress: input.address }));
      if (!details) {
        complete = false;
        warnings.push('Vault not found: ' + input.address);
        continue;
      }
      const equity = vaultEquity(details);
      let fraction = 1;
      if (scope === 'wallet') {
        const owned = input.equity ?? 0;
        if (owned === 0) continue;
        if (equity === null || owned < 0) {
          complete = false;
          warnings.push('Cannot calculate wallet ownership for vault ' + input.address + ': missing or invalid equity.');
          continue;
        }
        fraction = Math.min(1, owned / equity);
        if (owned > equity * 1.01) {
          warnings.push('Wallet equity exceeds the sampled equity of vault ' + input.address + '; ownership was capped at 100%.');
        }
      }
      roots.push({ address: input.address, details, ownershipFraction: fraction, equityUsd: equity });
    } catch (error) {
      complete = false;
      warnings.push('Could not read vault ' + input.address + ': ' + message(error));
    }
  }

  interface Member {
    rootVault: string;
    address: string;
    name: string;
    fraction: number;
  }
  const queue: Member[] = roots.map((r) => ({
    rootVault: r.address,
    address: r.address,
    name: r.details.name,
    fraction: r.ownershipFraction,
  }));
  const accounts: ExposureAccount[] = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const batch = queue.splice(0, 3);
    await Promise.all(batch.map(async (member) => {
      const key = scope === 'wallet' ? member.rootVault + ':' + member.address : member.address;
      if (visited.has(key)) return;
      visited.add(key);
      const root = roots.find((r) => r.address === member.address && r.address === member.rootVault);
      let details: VaultDetails | null | undefined = root?.details;
      if (!details) {
        try {
          details = await call(client.getVaultDetails({ vaultAddress: member.address }));
          if (!details) throw new Error('Vault not found');
        } catch (error) {
          complete = false;
          warnings.push('Could not read child vault ' + member.address + ': ' + message(error));
          return;
        }
      }
      if (options.includeChildren !== false && details.relationship.type === 'parent') {
        for (const child of details.relationship.data.childAddresses) {
          queue.push({
            rootVault: member.rootVault,
            address: normalizeAddress(child, 'child vault address').toLowerCase(),
            name: child,
            fraction: member.fraction,
          });
        }
      }
      for (const dex of dexs) {
        try {
          const state = await call(client.getPerpAccountSummary(
            dex ? { user: member.address, dex } : { user: member.address },
          ));
          accounts.push({
            rootVault: member.rootVault,
            vaultAddress: member.address,
            vaultName: details.name,
            dex,
            ownershipFraction: member.fraction,
            state,
          });
        } catch (error) {
          complete = false;
          warnings.push(
            'Could not read positions for ' + member.address +
            ' on ' + (dex || 'main') + ': ' + message(error),
          );
        }
      }
    }));
  }

  accounts.sort((a, b) =>
    a.rootVault.localeCompare(b.rootVault) ||
    a.vaultAddress.localeCompare(b.vaultAddress) ||
    a.dex.localeCompare(b.dex));

  return {
    capturedAt: new Date().toISOString(),
    network: options.testnet ? 'testnet' : 'mainnet',
    scope,
    wallet,
    dexs: dexs.map((d) => d || 'main'),
    vaults: roots.map((r) => ({
      vaultAddress: r.address,
      name: r.details.name,
      ownershipFraction: r.ownershipFraction,
      equityUsd: r.equityUsd,
    })),
    ...aggregateVaultExposure(accounts, options),
    complete,
    warnings,
  };
}

function validateOptions(options: VaultExposureOptions): void {
  if (options.timeoutMs !== undefined) validateTimeoutMs(options.timeoutMs);
  if (
    options.minValueUsd !== undefined &&
    (!Number.isFinite(options.minValueUsd) || options.minValueUsd < 0)
  ) {
    throw new ValidationError('--min-value must be a non-negative number.');
  }
  if (options.coins?.some((c) => c.trim() === '')) {
    throw new ValidationError('--coin must contain non-empty market names.');
  }
  if (options.dexs?.some((d) => d.trim() === '')) {
    throw new ValidationError('--dex must contain non-empty DEX names.');
  }
}

/** Read and combine perpetual positions across vaults and their child vaults. */
export async function fetchVaultExposure(
  addresses: string[],
  options: VaultExposureOptions = {},
): Promise<VaultExposure> {
  validateOptions(options);
  if (addresses.length === 0) throw new ValidationError('Provide at least one vault address.');
  const unique = dedupeAddresses(addresses).map((a) => a.toLowerCase());
  return collect(unique.map((address) => ({ address })), 'vaults', null, options);
}

/** Estimate a depositor's proportional exposure through every vault it holds. */
export async function fetchWalletVaultExposure(
  wallet: string,
  options: VaultExposureOptions = {},
): Promise<VaultExposure> {
  validateOptions(options);
  const user = normalizeAddress(wallet, 'wallet address').toLowerCase();
  const client = getRestClient(options.testnet ?? false);
  const deposits = await withTimeout(
    client.getUserVaultDeposits({ user }),
    options.timeoutMs,
    'Hyperliquid request',
  );
  const equity = new Map<string, number>();
  for (const d of deposits) {
    const address = normalizeAddress(d.vaultAddress, 'vault address').toLowerCase();
    equity.set(address, (equity.get(address) ?? 0) + num(d.equity, 'vault deposit equity'));
  }
  return collect(
    [...equity].map(([address, value]) => ({ address, equity: value })),
    'wallet',
    user,
    options,
  );
}

function fixed(n: number): string {
  return n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatVaultExposure(report: VaultExposure, limit = 20): string {
  const lines: string[] = [
    'Hyperliquid vault exposure (' + report.network + ', ' + report.capturedAt + ')',
    'Vaults: ' + (report.vaults.map((v) =>
      v.name + (report.scope === 'wallet' ? ' (' + (v.ownershipFraction * 100).toFixed(4) + '%)' : ''),
    ).join(', ') || 'none'),
    'DEXs: ' + report.dexs.join(', '),
    '',
  ];
  const cell = (s: string, width: number) => s.padStart(width);
  lines.push('Market'.padEnd(18) + cell('Long USD', 16) + cell('Short USD', 16) +
    cell('Net USD', 16) + cell('Unrealised PnL', 16) + cell('Positions', 11));
  for (const m of report.markets.slice(0, limit)) {
    lines.push(m.coin.padEnd(18) + cell(fixed(m.longUsd), 16) + cell(fixed(m.shortUsd), 16) +
      cell(fixed(m.netUsd), 16) + cell(fixed(m.unrealizedPnlUsd), 16) + cell(String(m.vaults.length), 11));
  }
  if (report.markets.length === 0) lines.push('No matching open positions.');
  if (report.markets.length > limit) {
    lines.push('Showing ' + limit + ' of ' + report.markets.length + ' markets. Use --top, --json or --csv to see more.');
  }
  lines.push(
    '',
    'Total long: $' + fixed(report.totals.longUsd) +
    ' | Total short: $' + fixed(report.totals.shortUsd) +
    ' | Net: $' + fixed(report.totals.netUsd) +
    ' | Gross: $' + fixed(report.totals.grossUsd),
  );
  return lines.join('\n');
}

export function formatVaultExposureCsv(report: VaultExposure): string {
  const columns = [
    'dex', 'coin', 'netSize', 'longUsd', 'shortUsd', 'netUsd', 'grossUsd',
    'unrealizedPnlUsd', 'marginUsedUsd', 'offsetting',
  ] as const;
  const escape = (v: string | number | boolean): string => {
    if (typeof v !== 'string') return String(v);
    const safe = /^[=+@-]/.test(v) ? "'" + v : v;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return [
    columns.join(','),
    ...report.markets.map((m) => columns.map((c) => escape(m[c])).join(',')),
  ].join('\n') + '\n';
}
