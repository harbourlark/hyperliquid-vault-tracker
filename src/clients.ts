import { RestClient } from '@siebly/hyperliquid-api';

/** Upper bound accepted for timeoutMs / --timeout. */
export const MAX_TIMEOUT_MS = 120_000;

const restClients = new Map<'mainnet' | 'testnet', RestClient>();

export function getRestClient(testnet = false): RestClient {
  const key = testnet ? 'testnet' : 'mainnet';
  let client = restClients.get(key);
  if (!client) {
    // The SDK default request timeout is 10 s; raise it so timeoutMs values
    // above 10 s are honoured. Each call is still bounded by withTimeout().
    client = new RestClient({ testnet }, { timeout: MAX_TIMEOUT_MS });
    restClients.set(key, client);
  }
  return client;
}

export function clearClientCache(): void {
  restClients.clear();
}
