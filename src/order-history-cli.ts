import { existsSync, writeFileSync } from 'node:fs';
import {
  VAULT_ORDER_OUTCOMES, fetchVaultOrderHistory, formatVaultOrderHistory,
  formatVaultOrderHistoryCsv, type VaultOrderHistoryOptions,
} from './order-history.js';
import { ValidationError, normalizeAddress } from './validation.js';

const VALUE_FLAGS = ['--days', '--start', '--end', '--coin', '--side', '--type', '--state',
  '--status', '--group', '--view', '--top', '--timeout', '--output'];
const BOOLEAN_FLAGS = ['--no-children', '--testnet', '--json', '--csv'];

export async function runOrderHistoryCommand(args: string[]): Promise<void> {
  const addresses: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (VALUE_FLAGS.includes(arg)) {
      const value = args[++i];
      if (value === undefined || value === '' || value.startsWith('-')) {
        throw new ValidationError('Missing value for ' + arg + '.');
      }
      if (flags.has(arg)) throw new ValidationError(arg + ' may only be used once.');
      flags.set(arg, value);
    } else if (BOOLEAN_FLAGS.includes(arg)) {
      flags.set(arg, 'true');
    } else if (arg.startsWith('-')) {
      throw new ValidationError(arg + ' does not apply to order-history.');
    } else {
      addresses.push(normalizeAddress(arg, 'vaultAddress'));
    }
  }
  if (!addresses.length) throw new ValidationError('Provide at least one vault address after order-history.');
  const json = flags.has('--json');
  const csv = flags.has('--csv');
  if (json && csv) throw new ValidationError('Use either --json or --csv, not both.');

  const numberFlag = (flag: string): number | undefined => {
    const raw = flags.get(flag);
    if (raw === undefined) return undefined;
    if (!/^[0-9]+([.][0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
      throw new ValidationError(flag + ' must be a non-negative number.');
    }
    return Number(raw);
  };
  const timeFlag = (flag: string): number | undefined => {
    const raw = flags.get(flag);
    if (raw === undefined) return undefined;
    if (/^[0-9]+$/.test(raw)) return Number(raw);
    const dateOnly = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(raw);
    const timestamp = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,3})?)?(Z|[+-][0-9]{2}:[0-9]{2})$/.test(raw);
    const day = raw.slice(0, 10);
    const dayValue = Date.parse(day);
    const value = Date.parse(raw);
    if ((!dateOnly && !timestamp) || !Number.isFinite(value) || value < 0 ||
        !Number.isFinite(dayValue) || new Date(dayValue).toISOString().slice(0, 10) !== day) {
      throw new ValidationError(flag + ' must be a UTC date, an ISO timestamp with a time zone, or Unix time in milliseconds.');
    }
    return value;
  };
  const list = (flag: string): string[] | undefined => flags.get(flag)?.split(',').map((s) => s.trim());
  const choose = <T extends string>(flag: string, values: readonly T[], fallback: T): T => {
    const raw = flags.get(flag);
    if (raw === undefined) return fallback;
    if (!(values as readonly string[]).includes(raw)) {
      throw new ValidationError(flag + ' must be ' + values.join(' or ') + '.');
    }
    return raw as T;
  };

  const options: VaultOrderHistoryOptions = {
    testnet: flags.has('--testnet'),
    includeChildren: !flags.has('--no-children'),
    group: choose('--group', ['coin', 'vault', 'day'] as const, 'coin'),
  };
  for (const [flag, key] of [['--days', 'days'], ['--timeout', 'timeoutMs']] as const) {
    const value = numberFlag(flag);
    if (value !== undefined) options[key] = value;
  }
  const start = timeFlag('--start');
  const end = timeFlag('--end');
  if (start !== undefined) options.start = start;
  if (end !== undefined) options.end = end;
  const coins = list('--coin');
  if (coins) options.coins = coins;
  if (flags.has('--side')) options.side = choose('--side', ['buy', 'sell'] as const, 'buy');
  if (flags.has('--type')) options.type = choose('--type', ['limit', 'trigger', 'reduce-only'] as const, 'limit');
  const states = list('--state');
  if (states) {
    options.outcomes = states.map((s) => {
      const state = VAULT_ORDER_OUTCOMES.find((v) => v === s);
      if (!state) throw new ValidationError('--state must contain ' + VAULT_ORDER_OUTCOMES.join(', ') + '.');
      return state;
    });
  }
  const statuses = list('--status');
  if (statuses) options.statuses = statuses as NonNullable<VaultOrderHistoryOptions['statuses']>;

  const view = choose('--view', ['summary', 'orders'] as const, csv ? 'orders' : 'summary');
  const top = numberFlag('--top') ?? 20;
  if (!Number.isInteger(top) || top > 1000) {
    throw new ValidationError('--top must be an integer between 0 and 1000.');
  }
  const output = flags.get('--output');
  if (output !== undefined && existsSync(output)) {
    throw new ValidationError('Output file already exists: ' + output);
  }
  const report = await fetchVaultOrderHistory(addresses, options);
  const nl = String.fromCharCode(10);
  const content = csv
    ? formatVaultOrderHistoryCsv(report, view)
    : json || output !== undefined
      ? JSON.stringify(report, null, 2) + nl
      : formatVaultOrderHistory(report, view, top);
  if (!report.complete) process.exitCode = 1;
  if (output !== undefined) {
    writeFileSync(output, content.endsWith(nl) ? content : content + nl, { flag: 'wx' });
    console.error('Wrote ' + output);
  } else if (csv || json) {
    process.stdout.write(content);
  } else {
    console.log(content);
  }
  if (!report.complete && (csv || json || output !== undefined)) {
    for (const warning of report.warnings) console.error('Warning: ' + warning);
  }
}
