# Contributing

Contributions, bug reports, and improvements are welcome.

## Development workflow

1. Install dependencies: `npm install`
2. Run typechecks and build: `npm run typecheck && npm run build`
3. Verify live read-only mainnet queries: `npm run smoke`

## Guidelines

- Keep TypeScript strict and reuse exported types from `@siebly/hyperliquid-api`.
- Do not hardcode Hyperliquid REST or WebSocket URLs; let `@siebly/hyperliquid-api` manage endpoints and transport.
- Keep pull requests focused and clean.
