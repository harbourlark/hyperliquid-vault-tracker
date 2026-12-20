#!/usr/bin/env node
import {
  fetchChildVaults,
  fetchUserVaultOverview,
  fetchVaultComparison,
  fetchVaultReport,
} from './index.js';
import {
  formatUserVaultOverview,
  formatVaultReport,
  formatVaultTable,
} from './format.js';

const HELP = `hyperliquid-vault-tracker

Inspect Hyperliquid vaults, parent/child vault structures, APR, period PnL,
top depositors, and wallet vault positions using read-only public endpoints
(no API keys required).

Usage:
  hyperliquid-vaults inspect <vaultAddress> [--user <wallet>] [--top <n>] [--testnet] [--json]
  hyperliquid-vaults children <parentVaultAddress> [--testnet] [--json]
  hyperliquid-vaults compare <vaultAddress1> <vaultAddress2> [...] [--testnet] [--json]
  hyperliquid-vaults user <walletAddress> [--testnet] [--json]

Examples:
  hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
  hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
  hyperliquid-vaults user 0x677d831aef5328190852e24f13c46cac05f984e7 --json
`;

function isAddress(value: string | undefined): value is string {
  return Boolean(value && /^0x[a-fA-F0-9]{40}$/.test(value));
}

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return;
  }

  const testnet = args.includes('--testnet');
  const json = args.includes('--json');
  const cmd = args[0];

  if (cmd === 'children') {
    const parentAddr = args[1];
    if (!isAddress(parentAddr)) {
      throw new Error('Provide a valid 0x parent vault address after "children".');
    }
    const result = await fetchChildVaults(parentAddr, { testnet });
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
    const addresses = args.slice(1).filter((a) => isAddress(a));
    if (addresses.length < 2) {
      throw new Error('Provide at least two valid 0x vault addresses after "compare".');
    }
    const reports = await fetchVaultComparison(addresses, { testnet });
    console.log(json ? JSON.stringify(reports, null, 2) : formatVaultTable(reports));
    return;
  }

  if (cmd === 'user') {
    const wallet = args[1];
    if (!isAddress(wallet)) {
      throw new Error('Provide a valid 0x wallet address after "user".');
    }
    const overview = await fetchUserVaultOverview(wallet, { testnet });
    console.log(
      json ? JSON.stringify(overview, null, 2) : formatUserVaultOverview(overview),
    );
    return;
  }

  const vaultAddress = cmd === 'inspect' ? args[1] : cmd;
  if (!isAddress(vaultAddress)) {
    throw new Error(
      'Unknown command or invalid 0x vault address. Run with --help for usage.',
    );
  }

  const user = parseFlagValue(args, '--user');
  if (user && !isAddress(user)) {
    throw new Error('--user must be a valid 0x wallet address.');
  }
  const topRaw = parseFlagValue(args, '--top');
  const topFollowers = topRaw ? Number(topRaw) : 10;
  if (!Number.isFinite(topFollowers) || topFollowers < 0) {
    throw new Error('--top must be a non-negative integer.');
  }

  const report = await fetchVaultReport(vaultAddress, {
    testnet,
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

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
