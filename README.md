# hyperliquid-vault-tracker

[![CI](https://github.com/harbourlark/hyperliquid-vault-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/harbourlark/hyperliquid-vault-tracker/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/hyperliquid-vault-tracker.svg)](https://www.npmjs.com/package/hyperliquid-vault-tracker)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg)](https://nodejs.org/)

A read-only TypeScript CLI and library for inspecting, ranking, and analysing Hyperliquid vaults: TVL, APR, leader share, parent/child vault breakdowns, period PnL snapshots, equity drawdown, depositor concentration (HHI), top depositors, and wallet vault allocations.

No API keys or private keys are needed. Every query runs through Hyperliquid's public info endpoints via [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) ([Hyperliquid SDK docs](https://docs.siebly.com/hyperliquid/)).

## Architecture

```text
CLI (hyperliquid-vaults) / Library imports
        |
        +---> analytics.ts (zero-network drawdown, HHI concentration, ranking, allocation)
        |
        v
validation.ts (0x address check, dedupe, timeout guard)
        |
        v
clients.ts (lazy mainnet/testnet RestClient cache)
        |
        v
@siebly/hyperliquid-api (public Hyperliquid info endpoints)
```

## Features

- **Inspect any vault** (`inspect <vaultAddress>`): view TVL, APR, leader commission, parent/child vault structure, period snapshots (`day`, `week`, `month`, `allTime`), and top depositors.
- **Break down parent vaults** (`children <parentVaultAddress>`): inspect a parent vault such as HLP and fetch live TVL, APR, and all-time PnL across every child vault in parallel.
- **Compare vaults side by side** (`compare <addr1> <addr2> [...]`): validate, deduplicate, and compare any set of Hyperliquid vaults by TVL, PnL, and APR.
- **Rank and filter vaults** (`rank <addr1> <addr2> [...]`): sort vaults by `tvl`, `apr`, `pnl`, `followers`, or `volume30d`, with optional `--open-only`, `--exclude-closed`, and `--min-tvl <usd>` filters.
- **Check a wallet's vault exposure** (`user <walletAddress>`): list vaults led by a wallet and all active vault deposits.
- **Zero-network analytics subpath** (`hyperliquid-vault-tracker/analytics`): compute peak-to-trough equity drawdown, depositor concentration (top-1/top-5/top-10 shares and HHI), multi-metric vault rankings, and wallet allocation breakdowns on any fetched payload.
- **Machine-readable output and timeouts**: pass `--json` for scripting/agents, `--timeout <ms>` for bounded requests, and `--testnet` for Hyperliquid testnet.

## Install

Run straight away with `npx`:

```bash
npx hyperliquid-vault-tracker --help
```

Install globally for the `hyperliquid-vaults` command:

```bash
npm install -g hyperliquid-vault-tracker
hyperliquid-vaults --help
```

Install as a TypeScript library:

```bash
npm install hyperliquid-vault-tracker
```

## CLI quick start

Inspect the Hyperliquidity Provider (HLP) vault with its top 5 depositors:

```bash
hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
```

Break down all child vaults under HLP:

```bash
hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

Compare multiple vaults side by side:

```bash
hyperliquid-vaults compare 0xVaultOne 0xVaultTwo --timeout 10000
```

Rank vaults by APR while keeping only open-deposit vaults above $100k TVL:

```bash
hyperliquid-vaults rank 0xVaultOne 0xVaultTwo --sort apr --open-only --min-tvl 100000
```

List all vaults a wallet leads or has deposited into:

```bash
hyperliquid-vaults user 0xYourWalletAddress --json
```

Exit codes: `0` on success, `2` on usage or address validation errors, `1` on network or lookup errors.

## Programmatic usage

```ts
import {
  HLP_VAULT_ADDRESS,
  fetchChildVaults,
  fetchUserVaultOverview,
  fetchVaultComparison,
  fetchVaultReport,
} from 'hyperliquid-vault-tracker';
import {
  computeDepositorConcentration,
  computeVaultDrawdown,
  rankVaults,
  summarisePortfolioAllocation,
} from 'hyperliquid-vault-tracker/analytics';

const hlp = await fetchVaultReport(HLP_VAULT_ADDRESS, {
  topFollowers: 10,
  timeoutMs: 10_000,
});

const breakdown = await fetchChildVaults(HLP_VAULT_ADDRESS);

const compared = await fetchVaultComparison(
  breakdown?.children.slice(0, 3).map((c) => c.vaultAddress) ?? [],
);

const rankedByApr = rankVaults(compared, {
  sortBy: 'apr',
  onlyOpenDeposits: true,
});

const concentration = hlp
  ? computeDepositorConcentration(hlp.topFollowers, hlp.totalEquityUsd)
  : null;

const overview = await fetchUserVaultOverview('0xYourWalletAddress');
const allocation = summarisePortfolioAllocation(overview);
```

`hyperliquid-vault-tracker/analytics` also exports `computeVaultDrawdown(history)` and `analyseVaultDetails(details)` for raw `@siebly/hyperliquid-api` `VaultDetails` responses with zero network calls.

## Local development, tests, and live smoke check

```bash
npm install
npm run typecheck
npm test
npm run smoke
```

- `npm test` runs the deterministic zero-network `node:test` unit suite across analytics, formatting, and address validation.
- `npm run smoke` runs 5 live read-only checks against Hyperliquid mainnet (no API keys required).

## Security and API key hygiene

This package is strictly read-only and never asks for private keys, API wallets, or exchange credentials. If you extend it with authenticated signing or order workflows using [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) or other Siebly SDKs:

- Use a dedicated Hyperliquid API wallet (agent wallet) rather than your main account private key.
- For centralised exchange API keys, always enforce strict IP whitelists and grant only the minimum permissions required (never enable withdrawals on bot keys).
- Never commit secrets to git; load credentials from environment variables or a secret manager.

See [SECURITY.md](./SECURITY.md) for reporting vulnerabilities.

## Siebly TypeScript SDK ecosystem

Built with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) ([GitHub](https://github.com/sieblyio/hyperliquid-api) | [Docs](https://docs.siebly.com/hyperliquid/)). The full [Siebly](https://siebly.io) ([siebly.com](https://siebly.com) | [all docs](https://docs.siebly.com/)) suite covers 10 active exchange SDKs in TypeScript:

| Exchange | npm package | GitHub |
| --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | [tiagosiebler/binance](https://github.com/tiagosiebler/binance) |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | [tiagosiebler/bybit-api](https://github.com/tiagosiebler/bybit-api) |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | [tiagosiebler/okx-api](https://github.com/tiagosiebler/okx-api) |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | [tiagosiebler/bitget-api](https://github.com/tiagosiebler/bitget-api) |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | [tiagosiebler/kucoin-api](https://github.com/tiagosiebler/kucoin-api) |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | [tiagosiebler/gateio-api](https://github.com/tiagosiebler/gateio-api) |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | [tiagosiebler/coinbase-api](https://github.com/tiagosiebler/coinbase-api) |
| Kraken | [`@siebly/kraken-api`](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| HTX | [`@siebly/htx-api`](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |

## Related Hyperliquid tools

- [hyperliquid-api-mcp](https://github.com/harbourlark/hyperliquid-api-mcp) - MCP server for Hyperliquid market data and account state
- [hyperliquid-cli](https://github.com/harbourlark/hyperliquid-cli) - CLI for Hyperliquid markets, funding, and order books
- [hyperliquid-positions-cli](https://github.com/harbourlark/hyperliquid-positions-cli) - CLI and library for Hyperliquid wallet perp positions and liquidation distance
- [hyperliquid-ws-stream](https://github.com/harbourlark/hyperliquid-ws-stream) - Typed Hyperliquid WebSocket streaming starter
- [hyperliquid-live-chart](https://github.com/harbourlark/hyperliquid-live-chart) - Live Hyperliquid candlestick chart built with Lightweight Charts

## Licence

MIT
