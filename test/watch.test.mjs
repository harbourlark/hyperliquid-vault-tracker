import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkVaultChanges, readVaultWatchState, formatVaultWatchReport } from '../dist/index.js';

const a = '0x' + 'a'.repeat(40);
const b = '0x' + 'b'.repeat(40);
const depositor = '0x' + 'c'.repeat(40);
const other = '0x' + 'd'.repeat(40);

function vault(address, overrides = {}) {
  return {
    vaultAddress: address, name: 'Vault', description: '', leader: b,
    apr: 0.1, leaderFraction: 0.1, leaderCommission: 0.1,
    allowDeposits: true, isClosed: false, relationshipType: 'normal',
    childAddresses: [], totalEquityUsd: 1000, allTimePnlUsd: 10,
    followerCount: 1,
    topFollowers: [{ user: depositor, vaultEquity: '500' }],
    followerState: null, periods: [], ...overrides,
  };
}

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vault-watch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { stateFile: join(dir, 'state.json'), recordFile: join(dir, 'records.ndjson') };
}

test('watch saves a baseline, accumulates changes and records polls', async (t) => {
  const files = await temp(t);
  let current = vault(a);
  const options = { ...files, fetchReport: async () => current };
  const first = await checkVaultChanges([a, a.toUpperCase().replace('0X', '0x')], options);
  assert.equal(first.results.length, 1);
  assert.deepEqual(first.results[0].events.map((e) => e.type), ['initial']);

  current = vault(a, { totalEquityUsd: 970 });
  const small = await checkVaultChanges([a], options);
  assert.deepEqual(small.results[0].events, []);
  assert.equal(formatVaultWatchReport(small, true), '');

  current = vault(a, {
    totalEquityUsd: 940, allTimePnlUsd: -20, allowDeposits: false,
    leaderCommission: 0.2, topFollowers: [{ user: other, vaultEquity: '100' }],
  });
  const changed = await checkVaultChanges([a], options);
  assert.deepEqual(changed.results[0].events.map((e) => e.type),
    ['tvl', 'deposits', 'commission', 'depositor-entered', 'depositor-left']);
  assert.equal(changed.results[0].equityChangeUsd, -60);
  assert.equal(changed.results[0].pnlChangeUsd, -30);

  const same = await checkVaultChanges([a], options);
  assert.deepEqual(same.results[0].events, []);
  const lines = (await readFile(files.recordFile, 'utf8')).trim().split('\n');
  assert.equal(lines.length, 4);
});

test('watch preserves baselines after partial failures and rejects mismatched or corrupt state', async (t) => {
  const files = await temp(t);
  await checkVaultChanges([a, b], { ...files, fetchReport: async (address) => vault(address) });
  const before = await readVaultWatchState(files.stateFile);
  const partial = await checkVaultChanges([a, b], {
    ...files,
    fetchReport: async (address) => address === a ? null : vault(b, { isClosed: true }),
  });
  assert.equal(partial.complete, false);
  assert.match(partial.results[0].error, /Vault not found/);
  assert.deepEqual(partial.results[1].events.map((e) => e.type), ['closed']);
  const after = await readVaultWatchState(files.stateFile);
  assert.deepEqual(after.vaults[a], before.vaults[a]);

  await assert.rejects(checkVaultChanges([a], { ...files, testnet: true }), /belongs to mainnet/);
  await assert.rejects(checkVaultChanges([a], { ...files, recordFile: files.stateFile }), /must be different/);
  await mkdir(files.stateFile + '.lock');
  await assert.rejects(checkVaultChanges([a], files), /Another watch/);
  await rm(files.stateFile + '.lock', { recursive: true });
  await writeFile(files.stateFile, '{broken');
  await assert.rejects(checkVaultChanges([a], files), /not valid JSON/);
  assert.equal(await readFile(files.stateFile, 'utf8'), '{broken');
});

test('watch CLI rejects invalid options before requesting data', () => {
  const run = (...args) => spawnSync(process.execPath, ['dist/cli.js', ...args], { encoding: 'utf8' });
  for (const args of [
    ['watch', a],
    ['watch', a, '--state', 'unused.json', '--interval', '1'],
    ['watch', a, '--state', 'unused.json', '--tvl-change', '0'],
    ['watch', a, '--state', 'unused.json', '--csv'],
    ['inspect', a, '--state', 'unused.json'],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, result.stderr);
  }
});
