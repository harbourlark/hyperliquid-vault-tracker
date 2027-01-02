#!/usr/bin/env node
import { accessSync, existsSync, realpathSync, writeFileSync } from 'node:fs';
import {
  VAULT_HISTORY_PERIODS,
  fetchVaultFlows,
  fetchVaultHistory,
} from './history.js';
import {
  formatVaultFlows,
  formatVaultFlowsCsv,
  formatVaultHistory,
  formatVaultHistoryCsv,
} from './history-format.js';
import {
  fetchVaultExposure,
  fetchWalletVaultExposure,
  formatVaultExposure,
  formatVaultExposureCsv,
} from './exposure.js';
import {
  fetchVaultTrades,
  formatVaultTrades,
  formatVaultTradesCsv,
  type VaultTradeGroup,
  type VaultTradesOptions,
} from './trades.js';
import { fetchVaultFunding, formatVaultFunding, formatVaultFundingCsv, type VaultFundingGroup, type VaultFundingOptions, type VaultFundingView } from './funding.js';
import { fetchVaultOrders, formatVaultOrders, formatVaultOrdersCsv, type VaultOrdersOptions } from './orders.js';
import { runOrderHistoryCommand } from './order-history-cli.js';
import { checkVaultChanges, formatVaultWatchReport, type VaultWatchOptions } from './watch.js';
import { validateTimeoutMs } from './validation.js';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  ValidationError,
  fetchChildVaults,
  fetchUserVaultOverview,
  fetchVaultComparison,
  fetchVaultReport,
  isValidAddress,
  rankVaults,
  type VaultReport,
  type VaultSortMetric,
} from './index.js';
import {
  formatRankedVaults,
  formatUserVaultOverview,
  formatVaultReport,
  formatVaultTable,
} from './format.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json') as { name: string; version: string };

const VALID_SORT_METRICS = new Set<VaultSortMetric>([
  'tvl',
  'apr',
  'pnl',
  'followers',
  'volume30d',
]);

const VALUE_FLAGS = new Set(['--timeout', '--sort', '--min-tvl', '--user', '--top',
  '--days', '--start', '--end', '--vault', '--type', '--max-pages', '--period', '--output',
  '--dex', '--coin', '--min-value', '--group', '--side', '--view', '--state', '--interval', '--count',
  '--tvl-change', '--record', '--direction', '--position', '--max-distance', '--status']);
const HISTORY_FLAGS = new Set(['--days', '--start', '--end', '--wallet', '--vault',
  '--type', '--max-pages', '--period', '--output', '--csv']);
const BOOLEAN_FLAGS = new Set(['--include-trades',
  '--no-children',
  '--all-dexs',
  '--testnet',
  '--json',
  '--csv',
  '--wallet',
  '--open-only',
  '--exclude-closed',
  '--changes-only',
  '--help',
  '-h',
  '--version',
  '-v',
]);
const COMMANDS = new Set(['inspect', 'children', 'compare', 'rank', 'user', 'flows', 'history', 'exposure', 'trades', 'funding', 'orders', 'order-history', 'watch']);

const HELP = `${pkg.name} v${pkg.version}

Inspect and rank Hyperliquid vaults, parent/child vault structures, APR,
period PnL, top depositors, and wallet vault positions using read-only public
endpoints (no API keys required).

Usage:
  hyperliquid-vaults inspect <vaultAddress> [--user <wallet>] [--top <n>] [--timeout <ms>] [--testnet] [--json]
  hyperliquid-vaults children <parentVaultAddress> [--timeout <ms>] [--testnet] [--json]
  hyperliquid-vaults compare <vaultAddress1> <vaultAddress2> [...] [--timeout <ms>] [--testnet] [--json]
  hyperliquid-vaults rank <vaultAddress1> <vaultAddress2> [...] [--sort tvl|apr|pnl|followers|volume30d] [--open-only] [--exclude-closed] [--min-tvl <usd>] [--timeout <ms>] [--testnet] [--json]
  hyperliquid-vaults user <walletAddress> [--timeout <ms>] [--testnet] [--json]
  hyperliquid-vaults flows <address> [--wallet [--vault <vaultAddress>]] [--days <n> | --start <time>] [--end <time>] [--type deposit|withdrawal|distribution] [--max-pages <n>] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults history <vaultAddress> [--period day|week|month|allTime|perpDay|perpWeek|perpMonth|perpAllTime] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults exposure <vaultAddress> [...] [--wallet] [--no-children] [--dex <name,...> | --all-dexs] [--coin <coin,...>] [--min-value <usd>] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults trades <vaultAddress> [...] [--no-children] [--days <n> | --start <time>] [--end <time>] [--coin <coin,...>] [--side buy|sell] [--min-value <usd>] [--group coin|vault|day] [--view summary|fills] [--max-pages <n>] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults funding <vaultAddress> [...] [--no-children] [--days <n> | --start <time>] [--end <time>] [--coin <coin,...>] [--direction received|paid] [--position long|short] [--group coin|vault|day] [--include-trades] [--view summary|payments|combined] [--max-pages <n>] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults orders <vaultAddress> [...] [--no-children] [--dex <name,...> | --all-dexs] [--coin <coin,...>] [--side buy|sell] [--type limit|trigger|reduce-only] [--min-value <usd>] [--max-distance <percent>] [--group coin|vault] [--view summary|orders] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults order-history <vaultAddress> [...] [--no-children] [--days <n> | --start <time>] [--end <time>] [--coin <coin,...>] [--side buy|sell] [--type limit|trigger|reduce-only] [--state <state,...>] [--status <status,...>] [--group coin|vault|day] [--view summary|orders] [--top <n>] [--timeout <ms>] [--testnet] [--json | --csv] [--output <file>]
  hyperliquid-vaults watch <vaultAddress> [...] --state <file> [--interval <seconds>] [--count <n>] [--tvl-change <percent>] [--changes-only] [--record <file.ndjson>] [--timeout <ms>] [--testnet] [--json]
  hyperliquid-vaults --version | -v
  hyperliquid-vaults --help | -h

Flags that take a value accept "--flag value" or "--flag=value". Flags may
appear before or after the addresses.

Examples:
  hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
  hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
  hyperliquid-vaults rank 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a --sort apr
  hyperliquid-vaults user 0x677d831aef5328190852e24f13c46cac05f984e7 --json
  hyperliquid-vaults flows 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --days 30 --csv
  hyperliquid-vaults history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --period week
`;

/** Split "--flag=value" tokens into "--flag" and "value". */
function expandEqualsFlags(args: string[]): string[] {
  const out: string[] = [];
  for (const token of args) {
    const eq = token.indexOf('=');
    if (token.startsWith('--') && eq > 2) {
      out.push(token.slice(0, eq), token.slice(eq + 1));
    } else {
      out.push(token);
    }
  }
  return out;
}

function checkFlags(args: string[]): void {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-') && !BOOLEAN_FLAGS.has(token)) {
      throw new ValidationError(
        `Unknown flag "${token}". Run with --help for usage.`,
      );
    }
  }
}

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const next = args[idx + 1];
  if (next === undefined || next === '' || next.startsWith('-')) {
    throw new ValidationError(`Missing value for ${flag}.`);
  }
  return next;
}

function collectPositionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) continue;
    out.push(token);
  }
  return out;
}

function requireAddress(value: string | undefined, label: string): string {
  if (value === undefined) {
    throw new ValidationError(
      `Missing ${label}: expected 0x followed by 40 hex characters.`,
    );
  }
  if (!isValidAddress(value)) {
    throw new ValidationError(
      `Invalid ${label} "${String(value).trim()}": expected 0x followed by 40 hex characters.`,
    );
  }
  return value.trim();
}

function requireAddresses(values: string[], minimum: number, command: string): string[] {
  if (values.length < minimum) {
    throw new ValidationError(
      `Provide at least ${minimum === 1 ? 'one' : 'two'} vault address${minimum === 1 ? '' : 'es'} after "${command}" (0x followed by 40 hex characters).`,
    );
  }
  return values.map((value) => requireAddress(value, 'vault address'));
}

/** Report requested vault addresses that returned no vault details. */
function reportMissingVaults(requested: string[], reports: VaultReport[]): void {
  const found = new Set(reports.map((r) => r.vaultAddress.toLowerCase()));
  const missing = [...new Set(requested.map((a) => a.toLowerCase()))].filter(
    (a) => !found.has(a),
  );
  if (missing.length > 0) {
    console.error(`Vault not found: ${missing.join(', ')}`);
  }
}

export async function runCli(rawArgs: string[]): Promise<void> {
  const args = expandEqualsFlags(rawArgs);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return;
  }

  if (args.includes('--version') || args.includes('-v')) {
    console.log(`${pkg.name} v${pkg.version}`);
    return;
  }

  checkFlags(args);

  const testnet = args.includes('--testnet');
  const json = args.includes('--json');
  const timeoutRaw = parseFlagValue(args, '--timeout');
  const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
  const positionals = collectPositionals(args);
  const first = positionals[0];
  const cmd = first !== undefined && COMMANDS.has(first) ? first : 'inspect';
  const rest = cmd === 'inspect' && first !== 'inspect' ? positionals : positionals.slice(1);

  if (first !== undefined && cmd === 'inspect' && first !== 'inspect' && !first.startsWith('0x') && !first.startsWith('0X')) {
    throw new ValidationError(
      `Unknown command "${first}". Run with --help for usage.`,
    );
  }

  if (cmd === 'order-history') {
    let commandIndex = -1;
    for (let i = 0; i < args.length; i++) {
      if (VALUE_FLAGS.has(args[i]!)) { i++; continue; }
      if (args[i] === 'order-history') { commandIndex = i; break; }
    }
    await runOrderHistoryCommand(args.filter((_, i) => i !== commandIndex));
    return;
  }

  if (cmd === 'orders') {
    const allowed = new Set([
      '--no-children', '--dex', '--all-dexs', '--coin', '--side', '--type', '--min-value',
      '--max-distance', '--group', '--view', '--top', '--timeout', '--testnet', '--json',
      '--csv', '--output',
    ]);
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]!;
      if (flag.startsWith('-')) {
        if (!allowed.has(flag)) throw new ValidationError(flag + ' does not apply to orders.');
        if (VALUE_FLAGS.has(flag)) i++;
      }
    }
    const addresses = requireAddresses(rest, 1, 'orders');
    const csv = args.includes('--csv');
    if (json && csv) throw new ValidationError('Use either --json or --csv, not both.');
    const numberFlag = (flag: string): number | undefined => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return undefined;
      if (!/^[0-9]+([.][0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
        throw new ValidationError(flag + ' must be a non-negative number.');
      }
      return Number(raw);
    };
    const listFlag = (flag: string): string[] | undefined =>
      parseFlagValue(args, flag)?.split(',').map((s) => s.trim());
    const choices = <T extends string>(flag: string, values: readonly T[], fallback: T): T => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return fallback;
      if (!(values as readonly string[]).includes(raw)) {
        throw new ValidationError(flag + ' must be ' + values.join(' or ') + '.');
      }
      return raw as T;
    };
    const group = choices('--group', ['coin', 'vault'] as const, 'coin');
    const view = choices('--view', ['summary', 'orders'] as const, csv ? 'orders' : 'summary');
    const top = numberFlag('--top') ?? 20;
    if (!Number.isInteger(top) || top > 1000) {
      throw new ValidationError('--top must be an integer between 0 and 1000.');
    }
    const output = parseFlagValue(args, '--output');
    if (output !== undefined && existsSync(output)) {
      throw new ValidationError('Output file already exists: ' + output);
    }
    const options: VaultOrdersOptions = {
      testnet,
      includeChildren: !args.includes('--no-children'),
      allDexs: args.includes('--all-dexs'),
      group,
    };
    if (timeoutMs !== undefined) options.timeoutMs = timeoutMs;
    const dexs = listFlag('--dex');
    const coins = listFlag('--coin');
    if (dexs) options.dexs = dexs;
    if (coins) options.coins = coins;
    if (parseFlagValue(args, '--side') !== undefined) options.side = choices('--side', ['buy', 'sell'] as const, 'buy');
    if (parseFlagValue(args, '--type') !== undefined) {
      options.type = choices('--type', ['limit', 'trigger', 'reduce-only'] as const, 'limit');
    }
    const minValue = numberFlag('--min-value');
    const maxDistance = numberFlag('--max-distance');
    if (minValue !== undefined) options.minValueUsd = minValue;
    if (maxDistance !== undefined) options.maxDistancePct = maxDistance;
    const report = await fetchVaultOrders(addresses, options);
    const content = csv
      ? formatVaultOrdersCsv(report, view)
      : json || output !== undefined
        ? JSON.stringify(report, null, 2) + '\n'
        : formatVaultOrders(report, view, top);
    if (!report.complete) process.exitCode = 1;
    if (output !== undefined) {
      writeFileSync(output, content.endsWith('\n') ? content : content + '\n', { flag: 'wx' });
      console.error('Wrote ' + output);
    } else if (csv || json) {
      process.stdout.write(content);
    } else {
      console.log(content);
    }
    if (!report.complete && (csv || json || output !== undefined)) {
      for (const warning of report.warnings) console.error('Warning: ' + warning);
    }
    return;
  }

  if (cmd === 'funding') {
    const allowed = new Set([
      '--no-children', '--days', '--start', '--end', '--coin', '--direction', '--position',
      '--group', '--view', '--max-pages', '--top', '--timeout', '--testnet', '--json',
      '--csv', '--output', '--include-trades',
    ]);
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]!;
      if (flag.startsWith('-')) {
        if (!allowed.has(flag)) throw new ValidationError(flag + ' does not apply to funding.');
        if (VALUE_FLAGS.has(flag)) i++;
      }
    }
    const addresses = requireAddresses(rest, 1, 'funding');
    const csv = args.includes('--csv');
    if (json && csv) throw new ValidationError('Use either --json or --csv, not both.');
    const numberFlag = (flag: string): number | undefined => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return undefined;
      if (!/^[0-9]+([.][0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
        throw new ValidationError(flag + ' must be a non-negative number.');
      }
      return Number(raw);
    };
    const timeFlag = (flag: string): number | undefined => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return undefined;
      const value = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw new ValidationError(flag + ' must be an ISO date or Unix time in milliseconds.');
      }
      return value;
    };
    const includeTrades = args.includes('--include-trades');
    const group = (parseFlagValue(args, '--group') ?? 'coin') as VaultFundingGroup;
    const direction = parseFlagValue(args, '--direction');
    if (direction !== undefined && direction !== 'received' && direction !== 'paid') {
      throw new ValidationError('--direction must be received or paid.');
    }
    const position = parseFlagValue(args, '--position');
    if (position !== undefined && position !== 'long' && position !== 'short') {
      throw new ValidationError('--position must be long or short.');
    }
    const viewRaw = parseFlagValue(args, '--view');
    if (viewRaw !== undefined && viewRaw !== 'summary' && viewRaw !== 'payments' && viewRaw !== 'combined') {
      throw new ValidationError('--view must be summary, payments or combined.');
    }
    if (viewRaw === 'combined' && !includeTrades) {
      throw new ValidationError('--view combined requires --include-trades.');
    }
    const top = numberFlag('--top') ?? 20;
    if (!Number.isInteger(top) || top > 1000) {
      throw new ValidationError('--top must be an integer between 0 and 1000.');
    }
    const output = parseFlagValue(args, '--output');
    if (output !== undefined && existsSync(output)) {
      throw new ValidationError('Output file already exists: ' + output);
    }
    const options: VaultFundingOptions = {
      testnet,
      includeChildren: !args.includes('--no-children'),
      includeTrades,
      group,
      ...(direction ? { direction } : {}),
      ...(position ? { position } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
    const days = numberFlag('--days');
    const start = timeFlag('--start');
    const end = timeFlag('--end');
    const maxPages = numberFlag('--max-pages');
    if (days !== undefined) options.days = days;
    if (start !== undefined) options.start = start;
    if (end !== undefined) options.end = end;
    if (maxPages !== undefined) options.maxPages = maxPages;
    const coins = parseFlagValue(args, '--coin');
    if (coins !== undefined) options.coins = coins.split(',').map((c) => c.trim());

    const report = await fetchVaultFunding(addresses, options);
    const view: VaultFundingView = viewRaw ?? (includeTrades ? 'combined' : csv ? 'payments' : 'summary');
    const content = csv
      ? formatVaultFundingCsv(report, view)
      : json || output !== undefined
        ? JSON.stringify(report, null, 2) + '\n'
        : formatVaultFunding(report, view, top);
    if (!report.complete) process.exitCode = 1;
    if (output !== undefined) {
      writeFileSync(output, content.endsWith('\n') ? content : content + '\n', { flag: 'wx' });
      console.error('Wrote ' + output);
    } else if (csv || json) {
      process.stdout.write(content);
    } else {
      console.log(content);
    }
    if (!report.complete && (csv || json || output !== undefined)) {
      for (const warning of report.warnings) console.error('Warning: ' + warning);
    }
    return;
  }

  for (const flag of ['--direction', '--position', '--include-trades']) {
    if (args.includes(flag)) throw new ValidationError(flag + ' applies only to funding.');
  }

  const watchFlags = ['--state', '--interval', '--count', '--tvl-change', '--record', '--changes-only'];
  if (cmd !== 'watch') {
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]!;
      if (watchFlags.includes(flag)) throw new ValidationError(flag + ' does not apply to ' + cmd + '.');
      if (VALUE_FLAGS.has(flag)) i++;
    }
  } else {
    const allowed = new Set([...watchFlags, '--timeout', '--testnet', '--json']);
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]!;
      if (flag.startsWith('-')) {
        if (!allowed.has(flag)) throw new ValidationError(flag + ' does not apply to watch.');
        if (VALUE_FLAGS.has(flag)) i++;
      }
    }
    const addresses = requireAddresses(rest, 1, 'watch');
    const stateFile = parseFlagValue(args, '--state');
    if (stateFile === undefined) throw new ValidationError('watch requires --state <file>.');
    const numericFlag = (flag: string, fallback: number): number => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return fallback;
      if (!/^[0-9]+([.][0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
        throw new ValidationError(flag + ' must be a non-negative number.');
      }
      return Number(raw);
    };
    const interval = numericFlag('--interval', 60);
    if (!Number.isInteger(interval) || interval < 5 || interval > 86400) {
      throw new ValidationError('--interval must be an integer between 5 and 86400 seconds.');
    }
    // Without --interval or --count, check once. With --interval only, continue until interrupted.
    const count = numericFlag('--count', args.includes('--interval') ? 0 : 1);
    if (!Number.isInteger(count) || count < 0 || count > 1000000) {
      throw new ValidationError('--count must be an integer between 0 (unlimited) and 1000000.');
    }
    const tvlChangePercent = numericFlag('--tvl-change', 5);
    if (tvlChangePercent <= 0) throw new ValidationError('--tvl-change must be greater than zero.');
    const recordFile = parseFlagValue(args, '--record');
    const options: VaultWatchOptions = {
      stateFile,
      testnet,
      tvlChangePercent,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(recordFile !== undefined ? { recordFile } : {}),
    };
    validateTimeoutMs(timeoutMs);
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    let completed = 0;
    let monitoring = false;
    try {
      do {
        const report = await checkVaultChanges(addresses, options);
        completed++;
        if (!report.complete) process.exitCode = 1;
        else if (monitoring) process.exitCode = 0;
        monitoring = true;
        if (json) {
          process.stdout.write(JSON.stringify(report) + '\n');
        } else {
          const text = formatVaultWatchReport(report, args.includes('--changes-only'));
          if (text) console.log(text);
        }
        if ((count !== 0 && completed >= count) || controller.signal.aborted) break;
        await new Promise<void>((done) => {
          const finish = () => {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', finish);
            done();
          };
          const timer = setTimeout(finish, interval * 1000);
          controller.signal.addEventListener('abort', finish, { once: true });
        });
      } while (!controller.signal.aborted);
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
    return;
  }

  const exposureFlags = ['--dex', '--all-dexs', '--no-children', '--coin', '--min-value'];
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i]!;
    if (cmd !== 'exposure' && !(cmd === 'trades' && ['--no-children', '--coin', '--min-value'].includes(flag)) && exposureFlags.includes(flag)) {
      throw new ValidationError(flag + ' does not apply to ' + cmd + '.');
    }
    if (VALUE_FLAGS.has(flag)) i += 1;
  }

  if (cmd === 'exposure') {
    const allowed = new Set([
      ...exposureFlags, '--wallet', '--top', '--timeout', '--testnet', '--json', '--csv', '--output',
    ]);
    for (let i = 0; i < args.length; i += 1) {
      const flag = args[i]!;
      if (flag.startsWith('-')) {
        if (!allowed.has(flag)) throw new ValidationError(flag + ' does not apply to exposure.');
        if (VALUE_FLAGS.has(flag)) i += 1;
      }
    }
    const wallet = args.includes('--wallet');
    const addresses = wallet
      ? [requireAddress(rest[0], 'wallet address')]
      : requireAddresses(rest, 1, 'exposure');
    if (wallet && rest.length !== 1) throw new ValidationError('exposure --wallet accepts one wallet address.');
    const csv = args.includes('--csv');
    if (json && csv) throw new ValidationError('Use either --json or --csv, not both.');
    const allDexs = args.includes('--all-dexs');
    const dexRaw = parseFlagValue(args, '--dex');
    if (allDexs && dexRaw !== undefined) throw new ValidationError('Use either --dex or --all-dexs, not both.');
    const list = (raw: string | undefined) => raw?.split(',').map((s) => s.trim());
    const numberFlag = (flag: string, fallback: number): number => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return fallback;
      if (!/^[0-9]+([.][0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
        throw new ValidationError(flag + ' must be a non-negative number.');
      }
      return Number(raw);
    };
    const top = numberFlag('--top', 20);
    if (!Number.isInteger(top) || top > 1000) throw new ValidationError('--top must be an integer between 0 and 1000.');
    const output = parseFlagValue(args, '--output');
    if (output !== undefined && existsSync(output)) {
      throw new ValidationError('Output file already exists: ' + output);
    }
    const dexs = list(dexRaw);
    const coins = list(parseFlagValue(args, '--coin'));
    const options = {
      testnet,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      includeChildren: !args.includes('--no-children'),
      allDexs,
      ...(dexs ? { dexs } : {}),
      ...(coins ? { coins } : {}),
      minValueUsd: numberFlag('--min-value', 0),
    };
    const report = wallet
      ? await fetchWalletVaultExposure(addresses[0]!, options)
      : await fetchVaultExposure(addresses, options);
    for (const warning of report.warnings) console.error('Warning: ' + warning);
    if (!report.complete) process.exitCode = 1;
    if (!wallet && report.vaults.length === 0) return;
    const content = csv
      ? formatVaultExposureCsv(report)
      : json || output !== undefined
        ? JSON.stringify(report, null, 2) + '\n'
        : formatVaultExposure(report, top);
    if (output !== undefined) {
      writeFileSync(output, content.endsWith('\n') ? content : content + '\n', { flag: 'wx' });
      console.error('Wrote ' + output);
    } else if (csv || json) {
      process.stdout.write(content);
    } else {
      console.log(content);
    }
    return;
  }

  if (args.includes('--group') || args.includes('--side') || args.includes('--view')) {
    if (cmd !== 'trades') throw new ValidationError('--group, --side and --view apply only to trades.');
  }

  if (cmd === 'trades') {
    const allowed = new Set([
      '--no-children', '--days', '--start', '--end', '--coin', '--side', '--min-value',
      '--group', '--view', '--max-pages', '--top', '--timeout', '--testnet', '--json',
      '--csv', '--output',
    ]);
    for (let i = 0; i < args.length; i++) {
      const flag = args[i]!;
      if (flag.startsWith('-')) {
        if (!allowed.has(flag)) throw new ValidationError(flag + ' does not apply to trades.');
        if (VALUE_FLAGS.has(flag)) i++;
      }
    }
    const addresses = requireAddresses(rest, 1, 'trades');
    const csv = args.includes('--csv');
    if (json && csv) throw new ValidationError('Use either --json or --csv, not both.');
    const numberFlag = (flag: string): number | undefined => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return undefined;
      if (!/^[0-9]+([.][0-9]+)?$/.test(raw) || !Number.isFinite(Number(raw))) {
        throw new ValidationError(flag + ' must be a non-negative number.');
      }
      return Number(raw);
    };
    const timeFlag = (flag: string): number | undefined => {
      const raw = parseFlagValue(args, flag);
      if (raw === undefined) return undefined;
      const value = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw new ValidationError(flag + ' must be an ISO date or Unix time in milliseconds.');
      }
      return value;
    };
    const group = (parseFlagValue(args, '--group') ?? 'coin') as VaultTradeGroup;
    const side = parseFlagValue(args, '--side');
    if (side !== undefined && side !== 'buy' && side !== 'sell') {
      throw new ValidationError('--side must be buy or sell.');
    }
    const viewRaw = parseFlagValue(args, '--view');
    if (viewRaw !== undefined && viewRaw !== 'summary' && viewRaw !== 'fills') {
      throw new ValidationError('--view must be summary or fills.');
    }
    const top = numberFlag('--top') ?? 20;
    if (!Number.isInteger(top) || top > 1000) {
      throw new ValidationError('--top must be an integer between 0 and 1000.');
    }
    const output = parseFlagValue(args, '--output');
    if (output !== undefined && existsSync(output)) {
      throw new ValidationError('Output file already exists: ' + output);
    }
    const options: VaultTradesOptions = {
      testnet,
      includeChildren: !args.includes('--no-children'),
      group,
    };
    if (timeoutMs !== undefined) options.timeoutMs = timeoutMs;
    const fields = {
      days: numberFlag('--days'),
      start: timeFlag('--start'),
      end: timeFlag('--end'),
      maxPages: numberFlag('--max-pages'),
      minValueUsd: numberFlag('--min-value'),
    };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) Object.assign(options, { [key]: value });
    }
    const coins = parseFlagValue(args, '--coin');
    if (coins !== undefined) options.coins = coins.split(',').map((c) => c.trim());
    if (side !== undefined) options.side = side;
    const report = await fetchVaultTrades(addresses, options);
    const view = viewRaw ?? (csv ? 'fills' : 'summary');
    const content = csv
      ? formatVaultTradesCsv(report, view)
      : json || output !== undefined
        ? JSON.stringify(report, null, 2) + '\n'
        : formatVaultTrades(report, view, top);
    if (!report.complete) process.exitCode = 1;
    if (output !== undefined) {
      writeFileSync(output, content.endsWith('\n') ? content : content + '\n', { flag: 'wx' });
      console.error('Wrote ' + output);
    } else if (csv || json) {
      process.stdout.write(content);
    } else {
      console.log(content);
    }
    if (!report.complete && (csv || json || output !== undefined)) {
      for (const warning of report.warnings) console.error('Warning: ' + warning);
    }
    return;
  }

  if (cmd !== 'flows' && cmd !== 'history') {
    for (let i = 0; i < args.length; i += 1) {
      const flag = args[i]!;
      if (HISTORY_FLAGS.has(flag)) throw new ValidationError(flag + ' does not apply to ' + cmd + '.');
      if (VALUE_FLAGS.has(flag)) i += 1;
    }
  }

  if (cmd === 'flows' || cmd === 'history') {
    const address = requireAddress(rest[0], cmd === 'flows' && args.includes('--wallet') ? 'wallet address' : 'vault address');
    if (rest.length > 1) {
      throw new ValidationError(cmd + ' accepts one address.');
    }
    if (json && args.includes('--csv')) {
      throw new ValidationError('Use either --json or --csv, not both.');
    }
    const csv = args.includes('--csv');
    const flowOnly = ['--days', '--start', '--end', '--wallet', '--vault', '--type', '--max-pages'];
    const unsupported = cmd === 'history' ? flowOnly : ['--period'];
    for (const flag of [...unsupported, '--sort', '--min-tvl', '--user', '--open-only', '--exclude-closed']) {
      if (args.includes(flag)) throw new ValidationError(flag + ' does not apply to ' + cmd + '.');
    }
    const topRaw = parseFlagValue(args, '--top');
    const limit = topRaw === undefined ? 20 : Number(topRaw);
    if (!Number.isInteger(limit) || limit < 0 || limit > 1000) {
      throw new ValidationError('--top must be an integer between 0 and 1000.');
    }
    const output = parseFlagValue(args, '--output');
    if (output !== undefined) {
      try {
        accessSync(output);
        throw new ValidationError('Output file already exists: ' + output);
      } catch (error) {
        if (error instanceof ValidationError) throw error;
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      }
    }

    let content: string;
    if (cmd === 'flows') {
      const daysRaw = parseFlagValue(args, '--days');
      const maxPagesRaw = parseFlagValue(args, '--max-pages');
      const type = parseFlagValue(args, '--type');
      if (type !== undefined && type !== 'deposit' && type !== 'withdrawal' && type !== 'distribution') {
        throw new ValidationError('Invalid --type. Expected deposit, withdrawal or distribution.');
      }
      const wallet = args.includes('--wallet');
      const result = await fetchVaultFlows(address, {
        testnet,
        timeoutMs,
        scope: wallet ? 'wallet' : 'vault',
        vaultAddress: parseFlagValue(args, '--vault'),
        days: daysRaw === undefined ? undefined : Number(daysRaw),
        start: parseFlagValue(args, '--start'),
        end: parseFlagValue(args, '--end'),
        type,
        maxPages: maxPagesRaw === undefined ? undefined : Number(maxPagesRaw),
      });
      if (!result) {
        console.error('Vault not found: ' + address);
        process.exitCode = 1;
        return;
      }
      content = csv
        ? formatVaultFlowsCsv(result)
        : json || output !== undefined
          ? JSON.stringify(result, null, 2) + '\n'
          : formatVaultFlows(result, limit);
      if (!result.complete && (csv || output !== undefined)) {
        for (const warning of result.warnings) console.error('Warning: incomplete data. ' + warning);
      }
    } else {
      const periodRaw = parseFlagValue(args, '--period') ?? 'month';
      const period = VAULT_HISTORY_PERIODS.find((p) => p === periodRaw);
      if (!period) {
        throw new ValidationError('Invalid --period. Expected one of: ' + VAULT_HISTORY_PERIODS.join(', ') + '.');
      }
      const result = await fetchVaultHistory(address, { testnet, timeoutMs, period });
      if (!result) {
        console.error('Vault or history period not found: ' + address + ' (' + period + ')');
        process.exitCode = 1;
        return;
      }
      content = csv
        ? formatVaultHistoryCsv(result)
        : json || output !== undefined
          ? JSON.stringify(result, null, 2) + '\n'
          : formatVaultHistory(result, limit);
    }
    if (output !== undefined) {
      writeFileSync(output, content.endsWith('\n') ? content : content + '\n', { flag: 'wx' });
      console.error('Wrote ' + output);
    } else if (csv || json) {
      process.stdout.write(content.endsWith('\n') ? content : content + '\n');
    } else {
      console.log(content);
    }
    return;
  }

  if (cmd === 'children') {
    const parentAddr = requireAddress(rest[0], 'parent vault address');
    const result = await fetchChildVaults(parentAddr, { testnet, timeoutMs });
    if (!result) {
      console.error(`Vault not found: ${parentAddr}`);
      process.exitCode = 1;
      return;
    }
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `${result.parent.name} (${result.parent.vaultAddress}) - ${result.children.length} child vault(s)`,
      );
      console.log('');
      if (result.parent.relationshipType !== 'parent') {
        console.log(
          `${result.parent.name} is a ${result.parent.relationshipType} vault, not a parent vault.`,
        );
      } else {
        console.log(
          result.children.length === 0
            ? 'No child vaults.'
            : formatVaultTable(result.children),
        );
      }
    }
    reportMissingVaults(result.parent.childAddresses, result.children);
    return;
  }

  if (cmd === 'compare' || cmd === 'rank') {
    const addresses = requireAddresses(rest, cmd === 'compare' ? 2 : 1, cmd);
    let ranked: ReturnType<typeof rankVaults> | undefined;
    let rankOptions: Parameters<typeof rankVaults>[1] = {};

    if (cmd === 'rank') {
      const sortRaw = parseFlagValue(args, '--sort') ?? 'tvl';
      if (!VALID_SORT_METRICS.has(sortRaw as VaultSortMetric)) {
        throw new ValidationError(
          'Invalid --sort metric. Expected one of: tvl, apr, pnl, followers, volume30d.',
        );
      }
      const minTvlRaw = parseFlagValue(args, '--min-tvl');
      const minTvlUsd = minTvlRaw !== undefined ? Number(minTvlRaw) : undefined;
      if (minTvlUsd !== undefined && (!Number.isFinite(minTvlUsd) || minTvlUsd < 0)) {
        throw new ValidationError('--min-tvl must be a non-negative number.');
      }
      rankOptions = {
        sortBy: sortRaw as VaultSortMetric,
        onlyOpenDeposits: args.includes('--open-only'),
        excludeClosed: args.includes('--exclude-closed'),
        minTvlUsd,
      };
    }

    const reports = await fetchVaultComparison(addresses, { testnet, timeoutMs });
    if (cmd === 'rank') {
      ranked = rankVaults(reports, rankOptions);
      console.log(json ? JSON.stringify(ranked, null, 2) : formatRankedVaults(ranked));
    } else {
      console.log(json ? JSON.stringify(reports, null, 2) : formatVaultTable(reports));
    }
    reportMissingVaults(addresses, reports);
    if (reports.length === 0) process.exitCode = 1;
    return;
  }

  if (cmd === 'user') {
    const wallet = requireAddress(rest[0], 'wallet address');
    const overview = await fetchUserVaultOverview(wallet, { testnet, timeoutMs });
    console.log(
      json ? JSON.stringify(overview, null, 2) : formatUserVaultOverview(overview),
    );
    return;
  }

  const vaultAddress = requireAddress(rest[0], 'vault address');
  const user = parseFlagValue(args, '--user');
  if (user !== undefined) requireAddress(user, 'user wallet address');
  const topRaw = parseFlagValue(args, '--top');
  const topFollowers = topRaw !== undefined ? Number(topRaw) : 10;

  const report = await fetchVaultReport(vaultAddress, {
    testnet,
    timeoutMs,
    user,
    topFollowers,
  });

  if (!report) {
    console.error(`Vault not found: ${vaultAddress}`);
    process.exitCode = 1;
    return;
  }

  console.log(json ? JSON.stringify(report, null, 2) : formatVaultReport(report));
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : JSON.stringify(err) ?? String(err);
    console.error(`Error: ${message}`);
    process.exitCode = err instanceof ValidationError ? 2 : 1;
  });
}
