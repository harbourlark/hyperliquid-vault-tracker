# Security Policy

## Scope

`hyperliquid-vault-tracker` is a read-only CLI and TypeScript library that queries Hyperliquid's public info endpoints via `@siebly/hyperliquid-api`. It does not handle private keys, API keys, or signed transactions.

## Best practices when extending this repo

If you build on this code to add authenticated account actions or order placement:

- Test on Hyperliquid testnet first.
- On Hyperliquid, use a dedicated API wallet (agent wallet) rather than your main wallet key, and never grant withdrawal permission.
- Grant only the minimum permissions required for your workload.
- On centralised exchanges, enforce strict IP whitelists and grant only the minimum API key permissions required.
- Store credentials in environment variables or a secret manager, never in source files.

## Reporting a vulnerability

Please open a private security advisory on GitHub or report issues at https://github.com/harbourlark/hyperliquid-vault-tracker/issues without posting sensitive data publicly.
