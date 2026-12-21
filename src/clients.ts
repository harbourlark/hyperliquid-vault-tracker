import { RestClient } from '@siebly/hyperliquid-api';

const restClients = new Map<'mainnet' | 'testnet', RestClient>();

export function getRestClient(testnet = false): RestClient {
  const key = testnet ? 'testnet' : 'mainnet';
  let client = restClients.get(key);
  if (!client) {
    client = new RestClient({ testnet });
    restClients.set(key, client);
  }
  return client;
}

export function clearClientCache(): void {
  restClients.clear();
}
