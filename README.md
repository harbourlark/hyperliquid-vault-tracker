# hyperliquid-vault-tracker

A read-only TypeScript CLI and library for inspecting Hyperliquid vaults: TVL, APR, leader share, parent/child vault breakdowns, period PnL snapshots, top depositors, and wallet vault positions.

No API keys or private keys are needed. Every query uses Hyperliquid's public info endpoints through [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api).

## Features

- **Inspect any vault** (`inspect <vaultAddress>`): view TVL, APR, leader commission, parent/child vault structure, period snapshots (`day`, `week`, `month`, `allTime`), and top depositors.
- **Break down parent vaults** (`children <parentVaultAddress>`): inspect a parent vault such as HLP and fetch live TVL, APR, and all-time PnL across every child vault in parallel.
- **Compare vaults side by side** (`compare <addr1> <addr2> [...]`): rank any set of Hyperliquid vaults by TVL, PnL, and APR.
- **Check a wallet's vault exposure** (`user <walletAddress>`): list vaults led by a wallet and all active vault deposits.
- **Machine-readable output**: pass `--json` on any command for scripting, dashboards, or agents.
- **Mainnet and testnet**: pass `--testnet` to query Hyperliquid testnet.

## Install from npm

Run it straight away with `npx`:

```bash
npx hyperliquid-vault-tracker --help
```

Or install it globally to get the `hyperliquid-vaults` command:

```bash
npm install -g hyperliquid-vault-tracker
hyperliquid-vaults --help
```

Use it as a library in your own project:

```bash
npm install hyperliquid-vault-tracker
```

## Quick start

```bash
npm install
npm run build
```

Inspect the Hyperliquidity Provider (HLP) vault with its top 5 depositors:

```bash
node dist/cli.js inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
```

Break down all child vaults under HLP:

```bash
node dist/cli.js children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

Compare multiple vaults side by side:

```bash
node dist/cli.js compare 0xVaultOne 0xVaultTwo
```

List all vaults a wallet leads or has deposited into:

```bash
node dist/cli.js user 0xYourWalletAddress --json
```

## Programmatic usage

```ts
import {
  fetchChildVaults,
  fetchUserVaultOverview,
  fetchVaultComparison,
  fetchVaultReport,
} from 'hyperliquid-vault-tracker';

const hlp = await fetchVaultReport(
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
  { topFollowers: 5 },
);

const breakdown = await fetchChildVaults(
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
);

const overview = await fetchUserVaultOverview('0xYourWalletAddress');
```

## Underlying SDK

Built with [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) ([docs](https://docs.siebly.com/hyperliquid/) | [siebly.com](https://siebly.com)).

## Licence

MIT
