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

- **Inspect any vault** (`inspect <vaultAddress>`): view TVL, APR, leader commission, parent/child vault structure, period snapshots (`day`, `week`, `month`, `allTime`), and top depositors. Add `--user <wallet>` to include that wallet's own vault position.
- **Break down parent vaults** (`children <parentVaultAddress>`): inspect a parent vault such as HLP and fetch TVL, APR, and all-time PnL across every child vault in parallel.
- **Compare vaults side by side** (`compare <addr1> <addr2> [...]`): validate, deduplicate, and compare any set of Hyperliquid vaults by TVL, PnL, and APR.
- **Rank and filter vaults** (`rank <addr1> <addr2> [...]`): sort vaults by `tvl`, `apr`, `pnl`, `followers`, or `volume30d`, with optional `--open-only`, `--exclude-closed`, and `--min-tvl <usd>` filters.
- **Check a wallet's vault positions** (`user <walletAddress>`): list vaults led by a wallet and its vault deposits.
- **Track vault capital flows** (`flows <address>`): fetch deposits, withdrawals and distributions for a vault or a depositor wallet, with daily UTC and per-vault totals.
- **Export vault performance history** (`history <vaultAddress>`): separate equity changes into PnL and capital flows, and export equity and PnL samples.
- **Zero-network analytics subpath** (`hyperliquid-vault-tracker/analytics`): compute peak-to-trough equity drawdown, depositor concentration (top-1/top-5/top-10 shares and HHI), multi-metric vault rankings, and wallet allocation breakdowns on any fetched payload.
- **Machine-readable output and timeouts**: pass `--json` for scripting and agents, `--timeout <ms>` for bounded requests, and `--testnet` for Hyperliquid testnet.

## Install

Run straight away with `npx`:

```bash
npx hyperliquid-vault-tracker inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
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

Requires Node.js 20 or newer. The package is ESM only.

## CLI quick start

Inspect the Hyperliquidity Provider (HLP) vault with its top 5 depositors:

```bash
hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
```

Break down all child vaults under HLP:

```bash
hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

Compare HLP with two of its child vaults:

```bash
hyperliquid-vaults compare 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a 0x469f690213c467c39a23efacfd2816896009d7d8
```

Rank vaults by the APR value reported by Hyperliquid, keeping only vaults that accept deposits and have at least $1m TVL:

```bash
hyperliquid-vaults rank 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a 0x469f690213c467c39a23efacfd2816896009d7d8 0xb0a55f13d22f66e6d495ac98113841b2326e9540 --sort apr --open-only --min-tvl 1000000
```

List all vaults a wallet leads or has deposited into:

```bash
hyperliquid-vaults user 0x677d831aef5328190852e24f13c46cac05f984e7 --json
```

A bare vault address is treated as `inspect`, so `hyperliquid-vaults 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303` works too.

## Command and flag reference

| Command | Description |
| --- | --- |
| `inspect <vaultAddress>` | Vault details, period snapshots, and top depositors |
| `children <parentVaultAddress>` | Parent vault and a table of its child vaults, sorted by TVL |
| `compare <vaultAddress1> <vaultAddress2> [...]` | Side-by-side table of two or more vaults, sorted by TVL |
| `rank <vaultAddress1> [...]` | Ranked table of one or more vaults with filters |
| `user <walletAddress>` | Vaults led by a wallet and its vault deposits |
| `flows <address>` | Vault deposits, withdrawals and distributions over a time range |
| `history <vaultAddress>` | Sampled equity and PnL history for one period |
| `funding <vaultAddress1> [...]` | Funding payments received and paid, optionally combined with closed trading PnL |
| `exposure <vaultAddress> [...]` | Combined perpetual positions across vaults and child vaults, or proportional wallet exposure |
| `orders <vaultAddress1> [...]` | Open limit and trigger orders across vaults, child vaults and HIP-3 DEXs |
| `order-history <vaultAddress1> [...]` | Filled, cancelled and rejected orders, rejection reasons and order lifetimes |
| `<vaultAddress>` | Same as `inspect <vaultAddress>` |
| `watch <vaultAddress> [...] --state <file>` | Monitor TVL, deposit status, leader and depositor changes across runs |

| Flag | Applies to | Default | Description |
| --- | --- | --- | --- |
| `--top <n>` | `inspect`, `flows`, `history`, `exposure` | `10` for `inspect`, `20` for `flows`, `history` and `exposure` | Number of rows to list, `0` to `1000`. `0` hides the list |
| `--days <n>` | `flows` | `7` | Days before the end time, `1` to `3650`. Cannot be combined with `--start` |
| `--start <time>` | `flows` | 7 days before end | Inclusive start time |
| `--end <time>` | `flows` | now | Inclusive end time |
| `--wallet` | `flows`, `exposure` | off | Read a depositor wallet instead of a vault |
| `--vault <address>` | `flows --wallet` | off | Restrict wallet transactions to one vault |
| `--type <type>` | `flows` | all | Filter by `deposit`, `withdrawal` or `distribution` |
| `--max-pages <n>` | `flows` | `20` | Maximum ledger pages, `1` to `100` |
| `--period <period>` | `history` | `month` | `day`, `week`, `month`, `allTime`, `perpDay`, `perpWeek`, `perpMonth` or `perpAllTime` |
| `--csv` | `flows`, `history`, `exposure` | off | Export all collected rows as CSV |
| `--output <file>` | `flows`, `history`, `exposure` | off | Save JSON, or CSV with `--csv`, to a new file. Existing files are not overwritten |
| `--user <wallet>` | `inspect` | off | Include the vault position of this wallet (`followerState`) |
| `--sort <metric>` | `rank` | `tvl` | Sort metric: `tvl`, `apr`, `pnl`, `followers`, or `volume30d` |
| `--open-only` | `rank` | off | Keep only vaults that currently allow deposits |
| `--exclude-closed` | `rank` | off | Drop closed vaults |
| `--min-tvl <usd>` | `rank` | off | Drop vaults whose TVL is below this USD amount |
| `--dex <name,...>`, `--all-dexs` | `exposure` | main DEX only | Also read selected or all HIP-3 DEXs |
| `--coin <coin,...>` | `exposure` | all | Filter markets by coin |
| `--min-value <usd>` | `exposure` | `0` | Minimum combined gross exposure per market |
| `--no-children` | `exposure` | off | Exclude child vaults |
| `--timeout <ms>` | all | SDK default (10 s) | Per-request timeout in milliseconds, `1` to `120000` |
| `--testnet` | all | off | Query Hyperliquid testnet instead of mainnet |
| `--json` | all | off | Print JSON instead of tables |
| `--version`, `-v` | | | Print the package version |
| `--help`, `-h` | | | Show usage |

Flags that take a value accept `--flag value` or `--flag=value`, and flags may appear before or after the addresses. Unknown flags are rejected. No environment variables are read. Addresses are `0x` followed by 40 hex characters and are deduplicated case-insensitively in `compare` and `rank`.

Exit codes: `0` on success, `2` on usage, unknown flag, or address validation errors, `1` on network errors, timeouts, or when no requested vault was found. `compare` and `rank` still print the vaults that were found and list missing addresses on stderr.

## Example output

Example output from public read-only Hyperliquid mainnet endpoints on 27 December 2026, around 16:18 UK. Values change over time.

### Inspect HLP

```bash
hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --top 5
```

```text
Hyperliquidity Provider (HLP) (0xdfc24b077bc1425ad1dea75bcb6f8158e10df303)
Description: This community-owned vault provides liquidity to Hyperliquid through multiple market making strategies, performs liquidations, and accrues platform fees.
Leader: 0xcccccccccccccccccccccccccccccccccccccccc | Leader share: 0.26% | Commission: 0.00%
TVL: $140,274,751.12 | APR: 7.60% | Followers: 100 | Deposits: open | Status: active
Structure: parent vault (7 child vaults)

Performance snapshots:
Period                 Equity                PnL               Volume
---------------------------------------------------------------------
day           $140,274,751.12         $15,562.69                $0.00
week          $140,274,751.12         $88,192.73                $0.00
month         $140,274,751.12        $817,893.23                $0.00
allTime       $140,274,751.12    $141,993,080.08                $0.00

Note: Hyperliquid returns at most 100 follower entries per vault, so the follower count and top depositors may be capped.

Top 5 depositors:
User                         Equity              PnL   Days
-----------------------------------------------------------
0x983666...39b6b9     $3,098,410.57      $299,126.79    334
0xfbad3f...19dfb1     $2,745,572.21      $567,980.43    674
0xd7de50...8c9a66     $2,589,504.86          $832.49      2
0xd9b0a1...ba400e     $2,579,505.84       $96,485.25    571
0xfcecc2...a510ed     $2,348,461.15       $54,664.78     55
```

The HLP parent vault reports `0.00` volume because trading volume is recorded on its child vaults. With `--user <wallet>`, a `Queried user (...)` line shows that wallet's equity, PnL, all-time PnL, and days following.

### Child vault of HLP

```bash
hyperliquid-vaults inspect 0x010461c14e146ac35fe42271bdc1134ee31c703a --top 3
```

```text
HLP Strategy A (0x010461c14e146ac35fe42271bdc1134ee31c703a)
Description: A component market making strategy included in the HLP vault.
Leader: 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 | Leader share: 100.00% | Commission: 0.00%
TVL: $3,256,983.46 | APR: 27.26% | Followers: 1 | Deposits: open | Status: active
Structure: child vault (leader: 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303)

Performance snapshots:
Period                 Equity                PnL               Volume
---------------------------------------------------------------------
day             $3,256,983.46         -$3,467.11        $2,066,364.12
week            $3,256,983.46        -$16,618.28       $17,203,136.79
month           $3,256,983.46        $114,433.49      $170,935,435.22
allTime         $3,256,983.46      $4,447,416.98  $194,345,046,780.59

Top 1 depositor:
User                         Equity              PnL   Days
-----------------------------------------------------------
Leader                $3,256,983.46      -$49,716.99   1332
```

For HLP child vaults the leader is the HLP parent vault address, and the only follower entry is labelled `Leader`.

### Child vaults of HLP

```bash
hyperliquid-vaults children 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

```text
Hyperliquidity Provider (HLP) (0xdfc24b077bc1425ad1dea75bcb6f8158e10df303) - 7 child vault(s)

Name                                        TVL     All-time PnL       APR Address           
---------------------------------------------------------------------------------------------
HLP Strategy X                   $93,158,886.11    $1,146,865.16     2.55% 0x469f69...09d7d8 
HLP Liquidator 2                 $30,000,000.00   $33,884,989.44    42.74% 0xb0a55f...6e9540 
HLP Strategy A                    $3,256,964.68    $4,447,398.20    27.24% 0x010461...1c703a 
HLP Strategy B                    $3,023,537.01   -$4,773,548.06    -2.64% 0x31ca83...fb974b 
HLP Liquidator                    $1,000,000.40   $43,519,750.24     2.29% 0x2e3d94...a8dd14 
HLP Liquidator 3                  $1,000,000.00   -$1,955,609.13   -47.34% 0x5e177e...21cb70 
HLP Liquidator 4                    $999,996.72      $841,695.78     1.91% 0x2ed5c4...b68308 
```

Running `children` on a vault that is not a parent prints a note instead of a table:

```text
HLP Strategy A (0x010461c14e146ac35fe42271bdc1134ee31c703a) - 0 child vault(s)

HLP Strategy A is a child vault, not a parent vault.
```

### Compare and rank

```bash
hyperliquid-vaults compare 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a 0x469f690213c467c39a23efacfd2816896009d7d8
```

```text
Name                                        TVL     All-time PnL       APR Address           
---------------------------------------------------------------------------------------------
Hyperliquidity Provider (HLP)   $140,274,747.23  $141,993,076.19     7.60% 0xdfc24b...0df303 
HLP Strategy X                   $93,158,886.32    $1,146,865.37     2.55% 0x469f69...09d7d8 
HLP Strategy A                    $3,256,983.46    $4,447,416.98    27.26% 0x010461...1c703a 
```

```bash
hyperliquid-vaults rank 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a 0x469f690213c467c39a23efacfd2816896009d7d8 0xb0a55f13d22f66e6d495ac98113841b2326e9540 --sort apr
```

```text
  # Name                                    TVL       APR     All-time PnL  Followers Address           
--------------------------------------------------------------------------------------------------------
  1 HLP Liquidator 2             $30,000,000.00    42.74%   $33,884,989.44          1 0xb0a55f...6e9540 
  2 HLP Strategy A                $3,256,983.46    27.26%    $4,447,416.98          1 0x010461...1c703a 
  3 Hyperliquidity Provider (H  $140,274,747.33     7.60%  $141,993,076.29        100 0xdfc24b...0df303 
  4 HLP Strategy X               $93,158,886.40     2.55%    $1,146,865.45          1 0x469f69...09d7d8 
```

### Wallet vault positions

```bash
hyperliquid-vaults user 0x677d831aef5328190852e24f13c46cac05f984e7
```

```text
Wallet: 0x677d831aef5328190852e24f13c46cac05f984e7
Total vault equity: $4,712.62 across 1 vault(s)

Vault deposits:
Vault Address                                            Equity
---------------------------------------------------------------
0x63c621a33714ec48660e32f2374895c8026a3a00            $4,712.62
```

The HLP parent vault address leads its child vaults:

```bash
hyperliquid-vaults user 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

```text
Wallet: 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
Total vault equity: $132,439,379.28 across 7 vault(s)

Leading vaults:
  - HLP Strategy A (0x010461c14e146ac35fe42271bdc1134ee31c703a)
  - HLP Liquidator (0x2e3d94f0562703b25c83308a05046ddaf9a8dd14)
  - HLP Liquidator 4 (0x2ed5c4484ea3ff8b57d5f2fb152a40d9f2b68308)
  - HLP Strategy B (0x31ca8395cf837de08b24da3f660e77761dfb974b)
  - HLP Strategy X (0x469f690213c467c39a23efacfd2816896009d7d8)
  - HLP Liquidator 3 (0x5e177e5e39c0f4e421f5865a6d8beed8d921cb70)
  - HLP Liquidator 2 (0xb0a55f13d22f66e6d495ac98113841b2326e9540)

Vault deposits:
Vault Address                                            Equity
---------------------------------------------------------------
0x469f690213c467c39a23efacfd2816896009d7d8       $93,158,886.57
0xb0a55f13d22f66e6d495ac98113841b2326e9540       $30,000,000.00
0x010461c14e146ac35fe42271bdc1134ee31c703a        $3,257,107.43
0x31ca8395cf837de08b24da3f660e77761dfb974b        $3,023,388.15
0x2e3d94f0562703b25c83308a05046ddaf9a8dd14        $1,000,000.40
0x5e177e5e39c0f4e421f5865a6d8beed8d921cb70        $1,000,000.00
0x2ed5c4484ea3ff8b57d5f2fb152a40d9f2b68308          $999,996.72
```

### JSON

```bash
hyperliquid-vaults inspect 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --json --top 2
```

```json
{
  "vaultAddress": "0xdfc24b077bc1425ad1dea75bcb6f8158e10df303",
  "name": "Hyperliquidity Provider (HLP)",
  "description": "This community-owned vault provides liquidity to Hyperliquid through multiple market making strategies, performs liquidations, and accrues platform fees.",
  "leader": "0xcccccccccccccccccccccccccccccccccccccccc",
  "apr": 0.07603062082986663,
  "leaderFraction": 0.0026409955105063695,
  "leaderCommission": 0,
  "allowDeposits": true,
  "isClosed": false,
  "relationshipType": "parent",
  "childAddresses": [
    "0x010461c14e146ac35fe42271bdc1134ee31c703a",
    "0x2e3d94f0562703b25c83308a05046ddaf9a8dd14",
    "0x2ed5c4484ea3ff8b57d5f2fb152a40d9f2b68308",
    "0x31ca8395cf837de08b24da3f660e77761dfb974b",
    "0x469f690213c467c39a23efacfd2816896009d7d8",
    "0x5e177e5e39c0f4e421f5865a6d8beed8d921cb70",
    "0xb0a55f13d22f66e6d495ac98113841b2326e9540"
  ],
  "totalEquityUsd": 140274741.757804,
  "allTimePnlUsd": 141993070.717804,
  "followerCount": 100,
  "topFollowers": [
    {
      "user": "0x9836665bba177a1136453740056d9ac3d939b6b9",
      "vaultEquity": "3098410.359450127",
      "pnl": "299126.5836061272",
      "allTimePnl": "313349.0094501269",
      "daysFollowing": 334,
      "vaultEntryTime": 1769530248043,
      "lockupUntil": 1769875848043
    },
    {
      "user": "0xfbad3f9bafd0b924c1649c068fe1d6873319dfb1",
      "vaultEquity": "2745572.0243369574",
      "pnl": "567980.2483349573",
      "allTimePnl": "976826.2443319573",
      "daysFollowing": 674,
      "vaultEntryTime": 1740147082363,
      "lockupUntil": 1777359868047
    }
  ],
  "followerState": null,
  "periods": [
    { "period": "day", "volumeUsd": 0, "latestEquityUsd": 140274741.757804, "latestPnlUsd": 15553.335897 },
    { "period": "allTime", "volumeUsd": 0, "latestEquityUsd": 140274741.757804, "latestPnlUsd": 141993070.717804 }
  ]
}
```

The `periods` array is shortened here; the full output also includes `week`, `month`, `perpDay`, `perpWeek`, `perpMonth`, and `perpAllTime`.

### Invalid or unknown addresses

```bash
hyperliquid-vaults inspect 0x123
```

```text
Error: Invalid vault address "0x123": expected 0x followed by 40 hex characters.
```

```bash
hyperliquid-vaults inspect 0x0000000000000000000000000000000000000001
```

```text
Vault not found: 0x0000000000000000000000000000000000000001
```

## Vault deposits, withdrawals and performance history

```bash
# Vault transactions over the last 30 days, with daily UTC totals
hyperliquid-vaults flows 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --days 30

# Export withdrawals for a fixed UTC date range
hyperliquid-vaults flows 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --start 2026-12-01 --end 2026-12-15 --type withdrawal --csv --output withdrawals.csv

# A depositor wallet's transactions across all its vaults
hyperliquid-vaults flows 0xdf3c7a2872693f814f0c2a3507869d342927f540 --wallet --start 2025-10-01 --json

# Separate trading PnL from changes caused by deposits and withdrawals
hyperliquid-vaults history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --period month
```

`flows` reads the public ledger through `getUserNonFundingLedgerUpdates` in pages of up to 2000 entries. Deposits include the initial funding recorded when a vault was created. Withdrawals use the net amount received by the depositor, with the leader commission stored separately in `commissionUsd`. Net flow is deposits minus withdrawals and distributions, from the vault's perspective. In wallet mode, a positive net flow means the wallet added capital to vaults on balance. Parent vault results cover that vault only; pass a child address to read a child vault.

Times are inclusive and accept Unix milliseconds, `YYYY-MM-DD`, or an ISO date-time with `Z` or a UTC offset. A date-only `--end` includes the whole UTC day, or stops at the current time if it is today.

If a later page fails or the page limit is reached, the command returns the transactions already collected, sets `complete` to `false` and adds a warning. The result covers only ledger entries retained by Hyperliquid. Tables show the latest 31 UTC days with transactions; use `--top` to change the number of individual transactions displayed. CSV exports of `flows` contain all collected matching transactions, while JSON also includes daily and per-vault totals.

`history` combines the equity and PnL samples returned by `getVaultDetails`. Hyperliquid samples these series, so individual transactions do not appear as separate points. Implied net capital flow is the change in equity minus the change in PnL. Maximum PnL drawdown measures the largest fall in cumulative PnL, excluding the effect of withdrawals. Compounded return multiplies each interval's growth, calculated as one plus the PnL change divided by starting equity. The result is `n/a` if an interval has missing data or starts with zero equity, such as the first interval of a vault's `allTime` history.

```ts
import { HLP_VAULT_ADDRESS, fetchVaultFlows, fetchVaultHistory } from 'hyperliquid-vault-tracker';
import { formatVaultFlowsCsv } from 'hyperliquid-vault-tracker/format';

const flows = await fetchVaultFlows(HLP_VAULT_ADDRESS, {
  days: 30,
  timeoutMs: 15_000,
});
if (flows) {
  console.log(flows.totals, flows.daily);
  console.log(formatVaultFlowsCsv(flows));
}

const history = await fetchVaultHistory(HLP_VAULT_ADDRESS, { period: 'week' });
console.log(history?.summary);
```

## Combined vault positions and wallet exposure

```bash
# Combine HLP positions with those of all its child vaults
hyperliquid-vaults exposure 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303

# Estimate a depositor's proportional positions across every vault it holds
hyperliquid-vaults exposure 0xdf3c7a2872693f814f0c2a3507869d342927f540 --wallet

# Include HIP-3 DEXs and export selected markets
hyperliquid-vaults exposure 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --all-dexs --coin BTC,ETH,TSLA --csv

# Read only the specified vaults, plus one HIP-3 DEX
hyperliquid-vaults exposure 0x010461c14e146ac35fe42271bdc1134ee31c703a --no-children --dex xyz --min-value 1000 --json
```

`exposure` uses `getPerpAccountSummary` to read perpetual positions. It groups long and short positions by DEX and market, showing both gross and net exposure when vaults hold opposite sides. Overlapping parent and child vault addresses are read only once.

With `--wallet`, pass one depositor address. The command divides that wallet's equity in each vault by the vault's latest reported equity and scales the vault's positions by this fraction. Equity samples can lag behind current deposits, so wallet exposure is an estimate. This mode covers positions held through vaults, not the wallet's own trading positions.

The main perpetual DEX is always included. Add `--dex xyz,...` for selected HIP-3 DEXs or `--all-dexs` for all of them. `--coin` accepts an exact name such as `xyz:TSLA`, or a bare ticker to match that ticker across DEXs. `--min-value` removes markets whose combined gross exposure is below the specified USD amount. JSON exports include individual positions, entry prices, estimated mark prices, leverage and liquidation prices. CSV exports contain one row per market.

If a request fails, the command prints the available data, marks the report as incomplete and exits with 1. Requests are sequential snapshots rather than an atomic exchange snapshot.

```ts
import { HLP_VAULT_ADDRESS, fetchVaultExposure, fetchWalletVaultExposure } from 'hyperliquid-vault-tracker';

const exposure = await fetchVaultExposure([HLP_VAULT_ADDRESS], { allDexs: false });
console.log(exposure.markets, exposure.totals);

const wallet = await fetchWalletVaultExposure('0xdf3c7a2872693f814f0c2a3507869d342927f540');
console.log(wallet.vaults, wallet.positions);
```

## Vault trading history

`trades` downloads fills for one or more vaults, including their child vaults, and groups them by market. Each child vault is included only once, even when several requested vaults share it.

```sh
hyperliquid-vaults trades 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --days 1 --top 20
hyperliquid-vaults trades 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --days 7 --coin BTC,ETH --group vault
hyperliquid-vaults trades 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --start 2026-12-29 --end 2026-12-30 --group day
hyperliquid-vaults trades 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --no-children --side sell --min-value 1000 --csv --output vault-trades.csv
```

| Flag | Meaning |
| --- | --- |
| `--days`, `--start`, `--end` | Time range. The default is the last 7 days. Start and end accept ISO dates or Unix milliseconds. |
| `--coin`, `--side`, `--min-value` | Filter fills by market, buy or sell side, and minimum fill value in USD. A bare ticker also matches HIP-3 markets. |
| `--group` | Summarise by `coin` (default), `vault` or UTC `day`. |
| `--view` | Show `summary` or individual `fills`. CSV defaults to individual fills; other output defaults to a summary. |
| `--max-pages` | Maximum number of 2,000-fill pages per vault, default 5. |
| `--no-children` | Read only the requested vaults. |

Closed PnL excludes trading costs and funding. Hyperliquid retains only the 10,000 most recent fills for each address. If a request fails or the page limit is reached, the command reports incomplete data and exits with status 1. Existing output files are not overwritten.

Library usage:

```ts
import { fetchVaultTrades } from 'hyperliquid-vault-tracker';

const report = await fetchVaultTrades(['0xdfc24b077bc1425ad1dea75bcb6f8158e10df303'], {
  days: 1,
  coins: ['BTC', 'ETH'],
  group: 'vault',
});
console.log(report.summary);
```

## Vault funding payments

`funding` downloads funding payments for one or more vaults, including their child vaults, through `getUserFundingHistory()` in `@siebly/hyperliquid-api`. It reads public data and needs no API key. Positive amounts are USDC received and negative amounts are USDC paid.

```sh
hyperliquid-vaults funding 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 7
hyperliquid-vaults funding 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 1 --group day --include-trades
hyperliquid-vaults funding 0x010461c14e146ac35fe42271bdc1134ee31c703a --days 7 --coin BTC,ETH --position short --group vault
hyperliquid-vaults funding 0x010461c14e146ac35fe42271bdc1134ee31c703a --start 2026-12-29 --end 2026-12-30 --csv --output vault-funding.csv
```

| Flag | Description |
| --- | --- |
| `--days`, `--start`, `--end` | Default to the last 7 days. Start and end are inclusive ISO dates or Unix milliseconds. Use plain UTC dates or include a time zone. |
| `--group` | Summarise by `coin` (default), `vault` or UTC `day`. |
| `--coin` | Comma-separated markets. A bare ticker also matches that ticker on HIP-3 DEXs. |
| `--direction` | Keep only `received` or `paid` funding payments. |
| `--position` | Keep only payments for `long` or `short` positions. |
| `--include-trades` | Fetch fills for the same vaults, markets and time range, and add closed trading PnL to net funding. Cannot be combined with `--direction` or `--position`. |
| `--view` | Show `summary`, individual `payments` or `combined` results. CSV defaults to individual payments unless `--include-trades` is set. |
| `--max-pages` | Maximum pages per vault, default 20, maximum 100. Each funding page contains up to 500 payments. |
| `--no-children` | Read only the specified vaults. |
| `--top` | Limit displayed text rows, default 20. JSON and CSV exports contain every matching record. |

The combined result is closed trading PnL plus net funding. It excludes unrealised PnL and other trading costs, and covers the entire vault rather than an individual depositor's share. If a page limit or request failure makes the report incomplete, `complete` is `false`, warnings describe the problem and the command exits with status 1. `--output` writes a new file and refuses to overwrite an existing one.

```ts
import { fetchVaultFunding } from 'hyperliquid-vault-tracker';

const report = await fetchVaultFunding(['0x010461c14e146ac35fe42271bdc1134ee31c703a'], {
  days: 7,
  coins: ['BTC', 'ETH'],
  group: 'day',
  includeTrades: true,
});
console.log(report.totals, report.combined);
```

See the [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/) and [Siebly](https://siebly.com) for other account and market data methods.

## Vault open orders

```bash
hyperliquid-vaults orders 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
hyperliquid-vaults orders 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --view orders --coin BTC,ETH --max-distance 1
hyperliquid-vaults orders 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --type trigger --all-dexs --csv --output vault-orders.csv
```

Read current limit orders, stop orders and take-profit orders for one or more vaults and their child vaults, including any attached trigger orders. The summary groups orders by market; use `--group vault` to group them by vault. Summaries keep limit order values separate from trigger order values.

| Option | Description |
| --- | --- |
| `--dex <name,...>` or `--all-dexs` | Also read selected or all HIP-3 DEXs |
| `--coin <coin,...>` | Filter by market; a bare ticker also matches that ticker on HIP-3 DEXs |
| `--side buy` or `--side sell` | Filter by order side |
| `--type limit`, `--type trigger` or `--type reduce-only` | Filter by order type |
| `--min-value <usd>` | Hide orders below this remaining value |
| `--max-distance <percent>` | Keep orders within this percentage distance of the mid price |
| `--view summary` or `--view orders` | Show grouped totals or individual orders. CSV defaults to individual orders |

Limit order values multiply the remaining size by the limit price. Trigger order values use the trigger price. A position-wide trigger with no fixed size has a null `valueUsd` and is excluded when `--min-value` is greater than zero. `distancePct` is the signed difference between the order's price and the mid price, as a percentage of the mid price.

In TypeScript, import `fetchVaultOrders` from the package and pass an array of vault addresses and `VaultOrdersOptions`. If a child vault or DEX request fails, the report retains the other results, sets complete to false and lists the error in warnings. The CLI exits with 1 for an incomplete report.

## Vault order history

```bash
hyperliquid-vaults order-history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
hyperliquid-vaults order-history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --state rejected --view orders --coin BTC,ETH
hyperliquid-vaults order-history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --start 2026-12-01 --end 2026-12-17 --group day
hyperliquid-vaults order-history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --status perpMarginRejected,openInterestIncreaseRejected --csv --output rejected-orders.csv
```

Read recent filled, cancelled and rejected orders for vaults and their child vaults, including HIP-3 markets returned by Hyperliquid. Each order appears once, with its latest status and the chronological list of its status changes in `events`. The report counts each rejection reason and shows the median time from order creation to the final status of filled, rejected and cancelled orders.

| Option | Description |
| --- | --- |
| `--days <n>`, `--start <time>` and `--end <time>` | Filter by the time of the latest status change. The default includes all returned history. Dates are UTC; timestamps need a time zone. Start is inclusive and end is exclusive |
| `--coin <coin,...>` and `--side buy\|sell` | Filter by market or side; a bare ticker also matches that ticker on HIP-3 DEXs |
| `--type limit\|trigger\|reduce-only` | Filter by order type |
| `--state <state,...>` | Filter by `filled`, `open`, `triggered`, `rejected`, `cancelled` or `unknown` |
| `--status <status,...>` | Filter by exact Hyperliquid status, such as `perpMarginRejected` or `liquidatedCanceled` |
| `--group coin\|vault\|day` | Summarise by market, vault or UTC day of the latest status change |
| `--view summary` or `--view orders` | Show grouped totals or individual orders. CSV defaults to individual orders |

Percentages use all orders matching the filters as their denominator. The `filled` count refers to orders whose latest status is filled; use `trades` for individual executions and partial fills.

Hyperliquid returns at most 2,000 recent status changes per vault or wallet. This command cannot retrieve older changes beyond that limit. JSON output includes each vault's covered time range and marks `reachedLimit` when the response reaches it. Some orders at the oldest end of that range may have an incomplete list of status changes.

In TypeScript, import `fetchVaultOrderHistory` and pass an array of vault addresses and `VaultOrderHistoryOptions`. Use `formatVaultOrderHistory` or `formatVaultOrderHistoryCsv` to format the report. If a child vault or history request fails, the other results are retained and the CLI exits with 1. A rate-limit response stops the request with an error.

```ts
import { fetchVaultOrderHistory } from 'hyperliquid-vault-tracker';

const report = await fetchVaultOrderHistory(['0xdfc24b077bc1425ad1dea75bcb6f8158e10df303'], { outcomes: ['rejected'] });
console.log(report.rejectionReasons);
```

See the [Hyperliquid SDK documentation](https://docs.siebly.com/hyperliquid/) for the underlying `getOrderHistory` method.

## Monitor vault changes

`watch` checks one or more vaults for changes in TVL, deposit availability, closure, leader, leader commission and the depositor list returned by Hyperliquid.

```sh
hyperliquid-vaults watch 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --state vault-state.json
hyperliquid-vaults watch 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 0x010461c14e146ac35fe42271bdc1134ee31c703a --state vault-state.json --interval 300 --tvl-change 2 --changes-only --record vault-events.ndjson
```

By default, `watch` checks once, which makes it suitable for a scheduled job. Use `--interval` to repeat the check every 5 to 86,400 seconds until interrupted with Ctrl+C, and add `--count` to stop after a fixed number of checks. `--tvl-change` sets the absolute percentage change to report (default 5). Each vault is compared with the snapshot saved after its last reported event, so gradual TVL changes are detected once they reach the threshold. Hyperliquid returns a limited depositor list; entering or leaving that list does not necessarily mean a deposit or a full withdrawal.

The state file persists between runs and is replaced atomically. If a request fails, that vault's previous snapshot is retained and the command exits with status 1. State files are specific to Mainnet or Testnet. `--json` prints one JSON line per check, and `--record` appends the same records to an NDJSON file. `--changes-only` suppresses unchanged vaults in text output. The library function `checkVaultChanges` performs the same single check.

## Output fields

### Vault report (`inspect`, and each row of `compare` and `children --json`)

| Field | Meaning |
| --- | --- |
| `vaultAddress`, `name`, `description` | Vault address, name, and description as reported by Hyperliquid |
| `leader` | Leader address. For HLP child vaults this is the HLP parent vault address |
| `apr` | APR value reported by Hyperliquid, as a fraction (`0.076` is shown as `7.60%`) |
| `leaderFraction` | Share of vault equity held by the leader, as a fraction |
| `leaderCommission` | Leader commission rate, as a fraction |
| `allowDeposits` | Whether the vault currently accepts deposits (`Deposits: open` or `closed`) |
| `isClosed` | Whether the vault is closed (`Status: closed` or `active`) |
| `relationshipType` | `parent`, `child`, or `normal` |
| `childAddresses` | Child vault addresses for a parent vault, otherwise empty |
| `totalEquityUsd` | TVL: latest equity in the `allTime` account value history |
| `allTimePnlUsd` | Latest value in the `allTime` PnL history |
| `followerCount` | Number of follower entries returned by Hyperliquid, including the `Leader` entry. Capped at 100 |
| `topFollowers` | Follower entries sorted by `vaultEquity`, limited by `--top` / `topFollowers` |
| `followerState` | The `--user` wallet's own follower entry, or `null` when `--user` is not set or the wallet has no position |
| `periods` | One entry per portfolio period: `period`, `volumeUsd` (period volume), `latestEquityUsd`, and `latestPnlUsd` (latest points of the period histories) |

Follower entries contain `user` (a wallet address, or `Leader`), `vaultEquity`, `pnl`, `allTimePnl`, `daysFollowing`, `vaultEntryTime`, and `lockupUntil` (milliseconds).

### Ranked rows (`rank`)

| Field | Meaning |
| --- | --- |
| `rank` | Position after filtering and sorting, starting at 1 |
| `tvlUsd` | Same as `totalEquityUsd` |
| `apr` | APR value reported by Hyperliquid, as a fraction |
| `allTimePnlUsd` | Latest all-time PnL |
| `volume30dUsd` | Volume reported for the `month` period |
| `followerCount` | Follower entries returned, capped at 100 |

Ties are broken by TVL, then by vault address.

### Wallet overview (`user`)

| Field | Meaning |
| --- | --- |
| `user` | Queried wallet address |
| `leadingVaults` | Vaults led by the wallet (`address`, `name`) |
| `deposits` | Vault deposits sorted by `equity`, with `vaultAddress`, `equity`, and `lockedUntilTimestamp` (withdrawal unlock time in milliseconds) |
| `totalDepositedUsd` | Sum of `equity` across `deposits` |

### Analytics subpath

| Function | Output |
| --- | --- |
| `computeVaultDrawdown(history)` | Peak-to-trough and current drawdown of an account value history, in USD and percent, with peak and trough timestamps |
| `computeDepositorConcentration(followers, totalEquityUsd?)` | Top-1, top-5, and top-10 depositor shares, HHI (0 to 10000), effective depositors, and a tier: `dispersed` (HHI below 1500), `moderate` (1500 to below 2500), `concentrated` (2500 or more) |
| `rankVaults(reports, options)` | Ranked rows, same as the `rank` command |
| `summarisePortfolioAllocation(overview)` | Per-vault share of a wallet's vault equity |
| `analyseVaultDetails(details, period?)` | Drawdown and depositor concentration for a raw `VaultDetails` response |

## Vault addresses and parent/child structure

- HLP (Hyperliquidity Provider) is `0xdfc24b077bc1425ad1dea75bcb6f8158e10df303`, exported as `HLP_VAULT_ADDRESS`. It is a parent vault with child strategy and liquidator vaults.
- `children` reads the child addresses from the parent vault details and fetches each child vault. Child vaults report `relationshipType: "child"`, and their leader is the parent vault.
- This tool works with vault addresses you provide. It does not list every vault on Hyperliquid.
- This tool does not read vault positions or orders, so coin names such as spot `@index` pairs do not appear in its output.

## Library usage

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

`hyperliquid-vault-tracker/analytics` also exports `computeVaultDrawdown(history)` and `analyseVaultDetails(details)` for raw `@siebly/hyperliquid-api` `VaultDetails` responses with zero network calls. `hyperliquid-vault-tracker/format` exports the table formatters used by the CLI.

### Library options

| Function | Options |
| --- | --- |
| `fetchVaultReport(vaultAddress, options)` | `testnet`, `timeoutMs`, `user` (wallet whose `followerState` is included), `topFollowers` (`0` to `1000`, default `10`). Returns `null` if the address is not a vault |
| `fetchVaultComparison(vaultAddresses, options)` | `testnet`, `timeoutMs`. Deduplicates addresses and drops addresses that are not vaults |
| `fetchChildVaults(parentVaultAddress, options)` | `testnet`, `timeoutMs`. Returns `{ parent, children }`, or `null` if the parent is not found |
| `fetchUserVaultOverview(walletAddress, options)` | `testnet`, `timeoutMs` |
| `fetchVaultFlows(address, options)` | `testnet`, `timeoutMs`, `days`, `start`, `end`, `scope` (`vault` or `wallet`), `vaultAddress` (wallet scope), `type`, `maxPages`. Returns `null` if a vault-scoped address is not a vault |
| `fetchVaultHistory(vaultAddress, options)` | `testnet`, `timeoutMs`, `period`. Returns `null` if the vault or requested period is unavailable |

Invalid addresses, `topFollowers`, or `timeoutMs` values throw `ValidationError`.

## Local development, tests, and live smoke check

```bash
npm install
npm run typecheck
npm test
npm run smoke
```

- `npm test` runs the deterministic zero-network `node:test` unit suite across analytics, formatting, and address validation.
- `npm run smoke` runs 5 live read-only checks against Hyperliquid mainnet (no API keys required).

## Troubleshooting and FAQ

| Symptom | Fix |
| --- | --- |
| `Invalid vault address "..."` | Addresses are `0x` followed by 40 hex characters. Names, ENS names, and truncated addresses are not accepted |
| `Unknown command "..."` | Use `inspect`, `children`, `compare`, `rank`, or `user`, or pass a bare vault address |
| `Unknown flag "..."` | Check the flag reference above. Flags are case-sensitive |
| `Missing value for --timeout.` | Pass a value, for example `--timeout 30000` or `--timeout=30000` |
| `Vault not found: 0x...` | The address is well formed but Hyperliquid returned no vault details for it. Check that it is a vault address, and that `--testnet` matches the network where the vault exists |
| `topFollowers must be an integer between 0 and 1000.` | `--top` needs a whole number from 0 to 1000 |
| `timeoutMs must be a finite number between 1 and 120000.` | `--timeout` is in milliseconds |
| `... timed out after ...ms` | A request took longer than the timeout. Retry, or raise `--timeout` |
| `Followers: 100` for a large vault | Hyperliquid returns at most 100 follower entries per vault, so the count and top depositors can be capped |
| Volume is `$0.00` for HLP | The HLP parent vault reports no volume; its child vaults report the trading volume |
| `rank --sort volume30d` puts HLP low | Same reason: the parent vault's `month` volume is 0 |
| `compare` needs at least two addresses | Use `inspect` for a single vault, or `rank` to sort one or more vaults |
| `ERR_REQUIRE_ESM` | The package is ESM only. Use `import`, or `await import('hyperliquid-vault-tracker')` from CommonJS |

**Does it need an API key or wallet?** No. It only reads public vault and account data.

**Can it deposit into, withdraw from, or trade for a vault?** No. It is strictly read-only.

**Can it list all vaults?** No. Pass the vault addresses you want to inspect, compare, or rank.

**Does `--json` change the data?** No. It prints the same report as JSON, with full addresses and unrounded numbers.

## Security and API key hygiene

- Reading vaults and wallet vault positions uses public read-only endpoints and needs no API keys, private keys, or signatures. This package never asks for, stores, or transmits keys.
- If you extend it with authenticated signing, vault transfers, or order workflows using [`@siebly/hyperliquid-api`](https://github.com/sieblyio/hyperliquid-api) or other Siebly SDKs, test on testnet first (`--testnet`).
- On Hyperliquid, use a dedicated approved **API wallet** (agent wallet) rather than your main wallet private key, and keep keys in environment variables or a secret manager, never in source control.
- Grant only the **minimum permissions** required, and never grant **withdrawal permission** to a key or wallet used by a bot or monitoring tool.
- On centralised exchanges, always enforce **strict IP whitelists** on API keys and grant only the minimum permissions required.

See [SECURITY.md](./SECURITY.md) for reporting vulnerabilities.

## Siebly TypeScript SDK ecosystem

Built with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) ([GitHub](https://github.com/sieblyio/hyperliquid-api) | [Docs](https://docs.siebly.com/hyperliquid/)). The full [Siebly](https://siebly.io) ([siebly.com](https://siebly.com) | [all docs](https://docs.siebly.com/)) suite covers 10 active exchange SDKs in TypeScript:

| Exchange | npm package | GitHub |
| --- | --- | --- |
| Hyperliquid | [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| Binance | [`binance`](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| Bybit | [`bybit-api`](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| OKX | [`okx-api`](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| Bitget | [`bitget-api`](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |
| KuCoin | [`kucoin-api`](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| Gate.io | [`gateio-api`](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| Coinbase | [`coinbase-api`](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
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
