import {
  HLP_VAULT_ADDRESS,
  ValidationError,
  fetchChildVaults,
  fetchUserVaultOverview,
  fetchVaultComparison,
  fetchVaultReport,
} from './index.js';

async function main(): Promise<void> {
  let passed = 0;

  // 1. Validation guard
  let threwValidation = false;
  try {
    await fetchVaultReport('not-an-address');
  } catch (err) {
    threwValidation = err instanceof ValidationError;
  }
  if (!threwValidation) {
    throw new Error('Expected ValidationError for invalid vault address');
  }
  passed += 1;
  console.log('[PASS] validation: rejects malformed 0x address with ValidationError');

  // 2. Live mainnet HLP vault report
  const hlp = await fetchVaultReport(HLP_VAULT_ADDRESS, {
    topFollowers: 3,
    timeoutMs: 15_000,
  });
  if (!hlp || !hlp.name || hlp.periods.length === 0) {
    throw new Error('Failed to fetch HLP vault report');
  }
  passed += 1;
  console.log(
    `[PASS] fetchVaultReport(HLP): ${hlp.name} | TVL=${hlp.totalEquityUsd?.toFixed(0)} | followers=${hlp.followerCount}`,
  );

  // 3. Live parent/child vault breakdown
  const breakdown = await fetchChildVaults(HLP_VAULT_ADDRESS, {
    timeoutMs: 15_000,
  });
  if (!breakdown || breakdown.children.length === 0) {
    throw new Error('Expected HLP parent vault to return child vaults');
  }
  passed += 1;
  console.log(
    `[PASS] fetchChildVaults(HLP): ${breakdown.children.length} child vaults fetched`,
  );

  // 4. Live comparison with case-insensitive deduplication
  const sampleChildren = breakdown.children.slice(0, 2).map((c) => c.vaultAddress);
  const firstChild = sampleChildren[0];
  if (!firstChild) {
    throw new Error('Missing child address for comparison check');
  }
  const compared = await fetchVaultComparison(
    [...sampleChildren, firstChild.toUpperCase().replace(/^0X/, '0x')],
    { timeoutMs: 15_000 },
  );
  if (compared.length !== sampleChildren.length) {
    throw new Error(
      `Expected ${sampleChildren.length} deduplicated comparison rows, got ${compared.length}`,
    );
  }
  passed += 1;
  console.log(
    `[PASS] fetchVaultComparison: deduplicated and sorted ${compared.length} vaults`,
  );

  // 5. Live user vault overview on HLP leader
  const overview = await fetchUserVaultOverview(hlp.leader, {
    timeoutMs: 15_000,
  });
  if (overview.user.toLowerCase() !== hlp.leader.toLowerCase()) {
    throw new Error('Unexpected wallet in fetchUserVaultOverview');
  }
  passed += 1;
  console.log(
    `[PASS] fetchUserVaultOverview: leader leads ${overview.leadingVaults.length} vault(s), ${overview.deposits.length} deposit(s)`,
  );

  console.log(`
Smoke check complete: ${passed}/5 passed against live Hyperliquid mainnet.`);
}

main().catch((err: unknown) => {
  console.error('[FAIL]', err);
  process.exitCode = 1;
});
