# Changelog

## 0.1.1 - 2026-12-21

- Added lazy per-network `RestClient` cache (`src/clients.ts`) and `clearClientCache()`.
- Added strict EVM address validation, case-insensitive address deduplication, `ValidationError`, and optional `timeoutMs` support (`src/validation.ts`).
- Exported `HLP_VAULT_ADDRESS` constant and hardened CLI with `--version`/`-v`, `--timeout <ms>`, `realpathSync` entrypoint guard, and exit code `2` on usage/validation errors.
- Added live read-only mainnet smoke test (`npm run smoke`), expanded README, and added `SECURITY.md` and `CONTRIBUTING.md`.

## 0.1.0 - 2026-12-19

- Initial release with `inspect`, `children`, `compare`, and `user` CLI commands and TypeScript library exports.
