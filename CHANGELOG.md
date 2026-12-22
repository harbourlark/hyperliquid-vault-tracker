# Changelog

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
