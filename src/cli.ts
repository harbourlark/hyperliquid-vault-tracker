#!/usr/bin/env node
import { realpathSync } from 'node:fs';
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

const VALUE_FLAGS = new Set(['--timeout', '--sort', '--min-tvl', '--user', '--top']);
const BOOLEAN_FLAGS = new Set([
  '--testnet',
  '--json',
  '--open-only',
  '--exclude-closed',
  '--help',
  '-h',
  '--version',
  '-v',
]);
const COMMANDS = new Set(['inspect', 'children', 'compare', 'rank', 'user']);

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
  hyperliquid-vaults --version | -v
  hyperliquid-vaults --help | -h

Flags that take a value accept "--flag value" or "--flag=value". Flags may
appear before or after the addresses.

Examples:
  hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
  hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
  hyperliquid-vaults rank 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a --sort apr
  hyperliquid-vaults user 0x677d831aef5328190852e24f13c46cac05f984e7 --json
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
