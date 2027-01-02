# Changelog

## Unreleased

- Added the `order-history` command and `fetchVaultOrderHistory` to analyse filled, cancelled and rejected vault orders, including status timelines, rejection reasons, lifetimes and summaries by market, vault or day.
- Added the `orders` command and `fetchVaultOrders` for open limit and trigger orders across vaults, child vaults and HIP-3 DEXs, with distance from mid prices, filters, summaries by market or vault, and JSON and CSV exports.

- Added the `funding` command and `fetchVaultFunding` for paginated funding payments across vaults and child vaults, with market, direction and position filters, summaries by market, vault or UTC day, optional combination with closed trading PnL, and JSON and CSV exports.

- Added the `watch` command and `checkVaultChanges` for monitoring vault TVL, deposit status, closure, leader, commission and depositor changes, with persistent state and NDJSON recordings.

- Added the `trades` command and `fetchVaultTrades` for paginated fills across vaults and child vaults, with market, side and value filters, summaries by market, vault or UTC day, and JSON and CSV exports.


- Added the `exposure` command, `fetchVaultExposure` and `fetchWalletVaultExposure` for combined perpetual positions across vaults, child vaults and HIP-3 DEXs, with proportional depositor exposure and JSON and CSV exports.

- Added the `flows` command and `fetchVaultFlows` for paginated vault deposits, withdrawals and distributions, for vaults or depositor wallets, with daily UTC and per-vault summaries.
- Added the `history` command, `fetchVaultHistory` and `analyseVaultHistory` for equity and PnL time series. Both commands support JSON and CSV exports.

- CLI: accept `--flag=value`, allow flags before addresses, reject unknown flags, and report unknown commands separately from invalid addresses.
- CLI: invalid address errors state the expected format (0x followed by 40 hex characters).
- CLI: `compare` and `rank` list requested addresses that are not vaults on stderr, and exit with 1 when none of them is a vault.
- CLI: `children` on a vault that is not a parent explains its relationship instead of printing "No vaults found.".
- Honour `timeoutMs` / `--timeout` values above 10 s (the SDK default request timeout).
- Show child vault structure in `inspect`, and note when the follower list reaches the 100-entry cap.
- README: command and flag reference, example output from public read-only mainnet endpoints, output field reference, troubleshooting/FAQ, and expanded security notes. llms.txt: command list and security notes.

## 0.2.0 - 2026-12-22

- Added pure zero-network analytics subpath `hyperliquid-vault-tracker/analytics` (also re-exported from root): `computeVaultDrawdown`, `computeDepositorConcentration`, `rankVaults`, `summarisePortfolioAllocation`, and `analyseVaultDetails`.
- Added `hyperliquid-vaults rank` CLI command with `--sort tvl|apr|pnl|followers|volume30d`, `--open-only`, `--exclude-closed`, and `--min-tvl <usd>` flags, plus `formatRankedVaults` and `formatDepositorConcentration` formatters.
- Added package `exports` map (`.`, `./analytics`, `./format`, `./package.json`).
- Added deterministic `node:test` unit test suite (`npm test`) wired into `prepublishOnly` and Node 20/22 GitHub Actions CI, and expanded live mainnet smoke test coverage.

## 0.1.1 - 2026-12-21

- Added lazy per-network `RestClient` cache (`src/clients.ts`) and `clearClientCache()`.
- Added strict EVM address validation, case-insensitive address deduplication, `ValidationError`, and optional `timeoutMs` support (`src/validation.ts`).
- Exported `HLP_VAULT_ADDRESS` constant and hardened CLI with `--version`/`-v`, `--timeout <ms>`, `realpathSync` entrypoint guard, and exit code `2` on usage/validation errors.
- Added live read-only mainnet smoke test (`npm run smoke`), expanded README, and added `SECURITY.md` and `CONTRIBUTING.md`.

## 0.1.0 - 2026-12-19

- Initial release with `inspect`, `children`, `compare`, and `user` CLI commands and TypeScript library exports.
