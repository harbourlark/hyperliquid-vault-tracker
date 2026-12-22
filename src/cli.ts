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

Examples:
  hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
  hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
  hyperliquid-vaults rank 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a --sort apr
  hyperliquid-vaults user 0x677d831aef5328190852e24f13c46cac05f984e7 --json
`;

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const next = args[idx + 1];
  if (!next || next.startsWith('-')) {
    throw new ValidationError(`Missing value for ${flag}.`);
  }
  return next;
}

function collectPositionalAddresses(args: string[], startIndex: number): string[] {
  const valueFlags = new Set(['--timeout', '--sort', '--min-tvl', '--user', '--top']);
  const out: string[] = [];
  for (let i = startIndex; i < args.length; i += 1) {
    const token = args[i]!;
    if (valueFlags.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      continue;
    }
    out.push(token);
  }
  return out;
}

export async function runCli(args: string[]): Promise<void> {
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return;
  }

  if (args.includes('--version') || args.includes('-v')) {
    console.log(`${pkg.name} v${pkg.version}`);
    return;
  }

  const testnet = args.includes('--testnet');
  const json = args.includes('--json');
  const timeoutRaw = parseFlagValue(args, '--timeout');
  const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
  const cmd = args[0];

  if (cmd === 'children') {
    const parentAddr = args[1];
    if (!isValidAddress(parentAddr)) {
      throw new ValidationError(
        'Provide a valid 0x parent vault address after "children".',
      );
    }
    const result = await fetchChildVaults(parentAddr, { testnet, timeoutMs });
    if (!result) {
      console.error(`Vault not found: ${parentAddr}`);
      process.exitCode = 1;
      return;
    }
    if (json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(
      `${result.parent.name} (${result.parent.vaultAddress}) - ${result.children.length} child vault(s)`,
    );
    console.log('');
    console.log(formatVaultTable(result.children));
    return;
  }

  if (cmd === 'compare') {
    const addresses = collectPositionalAddresses(args, 1);
    if (addresses.length < 2) {
      throw new ValidationError(
        'Provide at least two valid 0x vault addresses after "compare".',
      );
    }
    const reports = await fetchVaultComparison(addresses, {
      testnet,
      timeoutMs,
    });
    console.log(
      json ? JSON.stringify(reports, null, 2) : formatVaultTable(reports),
    );
    return;
  }

  if (cmd === 'rank') {
    const addresses = collectPositionalAddresses(args, 1);
    if (addresses.length < 1) {
      throw new ValidationError(
        'Provide at least one valid 0x vault address after "rank".',
      );
    }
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
    const reports = await fetchVaultComparison(addresses, {
      testnet,
      timeoutMs,
    });
    const ranked = rankVaults(reports, {
      sortBy: sortRaw as VaultSortMetric,
      onlyOpenDeposits: args.includes('--open-only'),
      excludeClosed: args.includes('--exclude-closed'),
      minTvlUsd,
    });
    console.log(
      json ? JSON.stringify(ranked, null, 2) : formatRankedVaults(ranked),
    );
    return;
  }

  if (cmd === 'user') {
    const wallet = args[1];
    if (!isValidAddress(wallet)) {
      throw new ValidationError(
        'Provide a valid 0x wallet address after "user".',
      );
    }
    const overview = await fetchUserVaultOverview(wallet, {
      testnet,
      timeoutMs,
    });
    console.log(
      json
        ? JSON.stringify(overview, null, 2)
        : formatUserVaultOverview(overview),
    );
    return;
  }

  const vaultAddress = cmd === 'inspect' ? args[1] : cmd;
  if (!isValidAddress(vaultAddress)) {
    throw new ValidationError(
      'Unknown command or invalid 0x vault address. Run with --help for usage.',
    );
  }

  const user = parseFlagValue(args, '--user');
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

  console.log(
    json ? JSON.stringify(report, null, 2) : formatVaultReport(report),
  );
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
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exitCode = err instanceof ValidationError ? 2 : 1;
  });
}
