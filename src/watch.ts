import { appendFile, mkdir, rmdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fetchVaultReport, type VaultReport, type VaultTrackerOptions } from './index.js';
import { ValidationError, dedupeAddresses, validateTimeoutMs } from './validation.js';

export interface VaultWatchSnapshot {
  vaultAddress: string;
  name: string;
  leader: string;
  apr: number | null;
  leaderCommission: number | null;
  allowDeposits: boolean;
  isClosed: boolean;
  totalEquityUsd: number | null;
  allTimePnlUsd: number | null;
  followers: Record<string, number>;
}

export interface VaultWatchBaseline {
  observedAt: string;
  vault: VaultWatchSnapshot;
}

export interface VaultWatchState {
  version: 1;
  network: 'mainnet' | 'testnet';
  vaults: Record<string, VaultWatchBaseline>;
}

export interface VaultWatchEvent {
  type: 'initial' | 'tvl' | 'deposits' | 'closed' | 'leader' | 'commission' | 'depositor-entered' | 'depositor-left';
  message: string;
  previous?: string | number | boolean | null;
  current?: string | number | boolean | null;
}

export interface VaultWatchResult {
  vaultAddress: string;
  name: string | null;
  previousObservedAt: string | null;
  current: VaultWatchSnapshot | null;
  equityChangeUsd: number | null;
  equityChangePercent: number | null;
  pnlChangeUsd: number | null;
  events: VaultWatchEvent[];
  error: string | null;
}

export interface VaultWatchReport {
  observedAt: string;
  network: 'mainnet' | 'testnet';
  complete: boolean;
  results: VaultWatchResult[];
}

export interface VaultWatchOptions extends VaultTrackerOptions {
  stateFile: string;
  /** Minimum absolute TVL change, in percent, since the saved baseline. Default 5. */
  tvlChangePercent?: number;
  /** Append each report as a JSON line to this file. */
  recordFile?: string;
  fetchReport?: (address: string, options: VaultTrackerOptions & { topFollowers?: number }) => Promise<VaultReport | null>;
}

const finite = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function obj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSnapshot(value: unknown): value is VaultWatchSnapshot {
  if (!obj(value)) return false;
  const nullable = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));
  return typeof value.vaultAddress === 'string' && typeof value.name === 'string' &&
    typeof value.leader === 'string' && nullable(value.apr) && nullable(value.leaderCommission) &&
    typeof value.allowDeposits === 'boolean' && typeof value.isClosed === 'boolean' &&
    nullable(value.totalEquityUsd) && nullable(value.allTimePnlUsd) &&
    obj(value.followers) && Object.values(value.followers).every((v) => typeof v === 'number' && Number.isFinite(v));
}

export async function readVaultWatchState(file: string, testnet = false): Promise<VaultWatchState> {
  const network = testnet ? 'testnet' : 'mainnet';
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (obj(error) && error.code === 'ENOENT') return { version: 1, network, vaults: {} };
    throw error;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ValidationError('Watch state file is not valid JSON: ' + file);
  }
  if (!obj(data) || data.version !== 1 || !obj(data.vaults)) {
    throw new ValidationError('Unsupported watch state file: ' + file);
  }
  if (data.network !== network) {
    throw new ValidationError('Watch state file belongs to ' + String(data.network) + ', not ' + network + '. Use a separate state file for each network.');
  }
  for (const [address, entry] of Object.entries(data.vaults)) {
    if (!obj(entry) || typeof entry.observedAt !== 'string' || !validSnapshot(entry.vault) ||
        entry.vault.vaultAddress !== address) {
      throw new ValidationError('Invalid watch state for ' + address + ' in ' + file);
    }
  }
  return data as unknown as VaultWatchState;
}

export function snapshotVault(report: VaultReport): VaultWatchSnapshot {
  const followers: Record<string, number> = Object.create(null);
  for (const f of report.topFollowers) {
    const equity = Number(f.vaultEquity);
    if (Number.isFinite(equity) && equity > 0) followers[f.user.toLowerCase()] = equity;
  }
  return {
    vaultAddress: report.vaultAddress.toLowerCase(),
    name: report.name,
    leader: report.leader.toLowerCase(),
    apr: finite(report.apr),
    leaderCommission: finite(report.leaderCommission),
    allowDeposits: report.allowDeposits,
    isClosed: report.isClosed,
    totalEquityUsd: finite(report.totalEquityUsd),
    allTimePnlUsd: finite(report.allTimePnlUsd),
    followers,
  };
}

const difference = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a - b;

export function compareVaultSnapshots(
  previous: VaultWatchBaseline | undefined,
  current: VaultWatchSnapshot,
  tvlChangePercent: number,
): { result: VaultWatchResult; save: boolean } {
  const result: VaultWatchResult = {
    vaultAddress: current.vaultAddress,
    name: current.name,
    previousObservedAt: previous?.observedAt ?? null,
    current,
    equityChangeUsd: null,
    equityChangePercent: null,
    pnlChangeUsd: null,
    events: [],
    error: null,
  };
  if (!previous) {
    result.events.push({ type: 'initial', message: 'Saved the initial vault snapshot.' });
    return { result, save: true };
  }
  const old = previous.vault;
  result.equityChangeUsd = difference(current.totalEquityUsd, old.totalEquityUsd);
  result.pnlChangeUsd = difference(current.allTimePnlUsd, old.allTimePnlUsd);
  if (result.equityChangeUsd !== null && old.totalEquityUsd !== null && old.totalEquityUsd !== 0) {
    result.equityChangePercent = result.equityChangeUsd / Math.abs(old.totalEquityUsd) * 100;
  }
  const pct = result.equityChangePercent;
  if ((pct !== null && Math.abs(pct) >= tvlChangePercent && result.equityChangeUsd !== 0) ||
      (old.totalEquityUsd === 0 && current.totalEquityUsd !== null && current.totalEquityUsd !== 0)) {
    result.events.push({
      type: 'tvl',
      message: 'TVL changed from ' + (old.totalEquityUsd ?? 0).toFixed(2) + ' to ' + (current.totalEquityUsd ?? 0).toFixed(2) + ' USD.',
      previous: old.totalEquityUsd,
      current: current.totalEquityUsd,
    });
  }
  if (old.allowDeposits !== current.allowDeposits) {
    result.events.push({
      type: 'deposits',
      message: current.allowDeposits ? 'Vault opened for deposits.' : 'Vault stopped accepting deposits.',
      previous: old.allowDeposits,
      current: current.allowDeposits,
    });
  }
  if (old.isClosed !== current.isClosed) {
    result.events.push({
      type: 'closed',
      message: current.isClosed ? 'Vault closed.' : 'Vault reopened.',
      previous: old.isClosed,
      current: current.isClosed,
    });
  }
  if (old.leader !== current.leader) {
    result.events.push({
      type: 'leader',
      message: 'Vault leader changed from ' + old.leader + ' to ' + current.leader + '.',
      previous: old.leader,
      current: current.leader,
    });
  }
  if (old.leaderCommission !== current.leaderCommission) {
    result.events.push({
      type: 'commission',
      message: 'Leader commission changed from ' + old.leaderCommission + ' to ' + current.leaderCommission + '.',
      previous: old.leaderCommission,
      current: current.leaderCommission,
    });
  }
  for (const [user, equity] of Object.entries(current.followers)) {
    if (!Object.hasOwn(old.followers, user)) {
      result.events.push({
        type: 'depositor-entered',
        message: user + ' entered the reported depositor list with ' + equity + ' USD.',
        current: user,
      });
    }
  }
  for (const [user, equity] of Object.entries(old.followers)) {
    if (!Object.hasOwn(current.followers, user)) {
      result.events.push({
        type: 'depositor-left',
        message: user + ' left the reported depositor list (previous equity ' + equity + ' USD).',
        previous: user,
      });
    }
  }
  return { result, save: result.events.length > 0 };
}

async function saveState(file: string, state: VaultWatchState): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  } finally {
    await unlink(temp).catch((error: unknown) => {
      if (!obj(error) || error.code !== 'ENOENT') throw error;
    });
  }
}

/** Poll vaults once and persist changes. Baselines advance only when a vault reports an event. */
export async function checkVaultChanges(
  addresses: string[],
  options: VaultWatchOptions,
): Promise<VaultWatchReport> {
  const unique = [...new Set(dedupeAddresses(addresses, 'vaultAddress').map((a) => a.toLowerCase()))];
  if (unique.length === 0) throw new ValidationError('Provide at least one vault address.');
  const threshold = options.tvlChangePercent ?? 5;
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new ValidationError('tvlChangePercent must be greater than zero.');
  }
  const timeoutMs = validateTimeoutMs(options.timeoutMs);
  const file = resolve(options.stateFile);
  const record = options.recordFile === undefined ? undefined : resolve(options.recordFile);
  if (record !== undefined && (record === file || record === file + '.lock')) {
    throw new ValidationError('The recording file and watch state file must be different.');
  }
  await mkdir(dirname(file), { recursive: true });
  const lock = file + '.lock';
  try {
    await mkdir(lock);
  } catch (error) {
    if (obj(error) && error.code === 'EEXIST') {
      throw new Error('Another watch is using ' + file + '. If no process is running, remove ' + lock + '.');
    }
    throw error;
  }
  try {
    const state = await readVaultWatchState(file, Boolean(options.testnet));
    const fetchReport = options.fetchReport ?? fetchVaultReport;
    const results: VaultWatchResult[] = new Array(unique.length);
    let next = 0;
    const observedAt = new Date().toISOString();
    const worker = async () => {
      while (next < unique.length) {
        const index = next++;
        const address = unique[index]!;
        try {
          const report = await fetchReport(address, {
            testnet: Boolean(options.testnet),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            topFollowers: 1000,
          });
          if (!report) throw new Error('Vault not found: ' + address);
          const snapshot = snapshotVault(report);
          if (snapshot.vaultAddress !== address) throw new Error('Unexpected vault returned for ' + address);
          const compared = compareVaultSnapshots(state.vaults[address], snapshot, threshold);
          results[index] = compared.result;
          if (compared.save) {
            if (snapshot.totalEquityUsd === null && state.vaults[address] &&
                state.vaults[address].vault.totalEquityUsd !== null) {
              // Keep the last known equity if this response omitted it.
              state.vaults[address] = {
                observedAt,
                vault: { ...snapshot, totalEquityUsd: state.vaults[address].vault.totalEquityUsd },
              };
            } else {
              state.vaults[address] = { observedAt, vault: snapshot };
            }
          }
        } catch (error) {
          results[index] = {
            vaultAddress: address,
            name: null,
            previousObservedAt: state.vaults[address]?.observedAt ?? null,
            current: null,
            equityChangeUsd: null,
            equityChangePercent: null,
            pnlChangeUsd: null,
            events: [],
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, unique.length) }, worker));
    const report: VaultWatchReport = {
      observedAt,
      network: state.network,
      complete: results.every((r) => r.error === null),
      results,
    };
    if (record !== undefined) {
      await mkdir(dirname(record), { recursive: true });
      await appendFile(record, JSON.stringify(report) + '\n', { mode: 0o600 });
    }
    await saveState(file, state);
    return report;
  } finally {
    await rmdir(lock);
  }
}

export function formatVaultWatchReport(report: VaultWatchReport, changesOnly = false): string {
  const lines: string[] = [];
  for (const r of report.results) {
    if (r.error !== null) {
      lines.push(report.observedAt + ' ' + r.vaultAddress + ': ' + r.error);
      continue;
    }
    if (changesOnly && r.events.length === 0) continue;
    const c = r.current!;
    const tvl = c.totalEquityUsd === null ? 'unknown' : c.totalEquityUsd.toFixed(2) + ' USD';
    lines.push(report.observedAt + ' ' + c.name + ' (' + c.vaultAddress + '): TVL ' + tvl +
      ', ' + Object.keys(c.followers).length + (Object.keys(c.followers).length === 1 ? ' reported depositor' : ' reported depositors') +
      (r.events.length === 0 ? ', no changes above threshold' : ''));
    for (const e of r.events) lines.push('  ' + e.type + ': ' + e.message);
  }
  return lines.join('\n');
}
