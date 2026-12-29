import type { VaultFlows, VaultHistory, VaultFlowTotals } from './history.js';

type Cell = string | number | null;

function csvCell(value: Cell): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  const safe = /^[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

function toCsv(rows: Cell[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

function money(value: number | null): string {
  if (value === null) return 'n/a';
  return (value <= -0.005 ? '-' : '') + '$' + Math.abs(value).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i]!.length)),
  );
  const line = (row: string[]) => row.map((cell, i) =>
    i === 0 ? cell.padEnd(widths[i]!) : cell.padStart(widths[i]!),
  ).join('  ').trimEnd();
  return [line(header), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)];
}

function totalsRow(label: string, t: VaultFlowTotals): string[] {
  return [
    label,
    String(t.count),
    money(t.depositsUsd),
    money(t.withdrawalsUsd),
    money(t.distributionsUsd),
    money(t.netFlowUsd),
  ];
}

export function formatVaultFlowsCsv(flows: VaultFlows): string {
  return toCsv([
    ['time', 'timestampMs', 'vaultAddress', 'type', 'amountUsd', 'user', 'basisUsd', 'commissionUsd', 'hash'],
    ...flows.entries.map((e): Cell[] => [
      new Date(e.time).toISOString(), e.time, e.vaultAddress, e.type,
      e.amountUsd, e.user, e.basisUsd, e.commissionUsd, e.hash,
    ]),
  ]);
}

export function formatVaultHistoryCsv(history: VaultHistory): string {
  return toCsv([
    ['time', 'timestampMs', 'vaultAddress', 'period', 'equityUsd', 'pnlUsd', 'impliedNetFlowUsd'],
    ...history.points.map((p): Cell[] => [
      new Date(p.time).toISOString(), p.time, history.vaultAddress, history.period,
      p.equityUsd, p.pnlUsd, p.impliedNetFlowUsd,
    ]),
  ]);
}

export function formatVaultFlows(flows: VaultFlows, limit = 20): string {
  const lines = [
    (flows.name ?? (flows.scope === 'wallet' ? 'Wallet' : 'Vault')) + ' (' + flows.address + ')',
    'Range: ' + flows.start + ' to ' + flows.end,
    'Amounts are from the vault perspective: deposits are positive, withdrawals and distributions are negative.',
  ];
  for (const warning of flows.warnings) lines.push('Warning: incomplete data. ' + warning);
  const header = ['Transactions', 'Deposits', 'Withdrawals', 'Distributions', 'Net flow'];
  lines.push('');

  if (flows.entries.length === 0) {
    lines.push('No matching vault transactions found.');
    return lines.join('\n');
  }

  lines.push(...table(['Total', ...header], [totalsRow('All', flows.totals)]));
  if (flows.scope === 'wallet') {
    lines.push('', 'By vault:');
    lines.push(...table(['Vault', ...header], flows.byVault.map((v) => totalsRow(v.vaultAddress, v))));
  }

  const days = flows.daily.slice(-31);
  lines.push('', days.length < flows.daily.length
    ? 'Daily summary (latest ' + days.length + ' of ' + flows.daily.length + ' UTC days):'
    : 'Daily summary (UTC):');
  lines.push(...table(['Date', ...header], days.map((d) => totalsRow(d.date, d))));

  if (limit > 0) {
    const recent = flows.entries.slice(-limit);
    lines.push('', 'Latest ' + recent.length + ' of ' + flows.entries.length + ' transactions:');
    lines.push(...table(
      ['Time (UTC)', 'Type', 'Amount', 'User'],
      recent.map((e) => [
        new Date(e.time).toISOString(), e.type, money(e.amountUsd), e.user ?? 'n/a',
      ]),
    ));
  }
  return lines.join('\n');
}

export function formatVaultHistory(history: VaultHistory, limit = 20): string {
  const s = history.summary;
  const lines = [
    history.name + ' (' + history.vaultAddress + ')',
    'Period: ' + history.period + ' | Samples: ' + history.points.length + ' | Volume: ' + money(history.volumeUsd),
    '',
    'Start equity: ' + money(s.startEquityUsd),
    'End equity: ' + money(s.endEquityUsd),
    'Equity change: ' + money(s.equityChangeUsd),
    'PnL change: ' + money(s.pnlChangeUsd),
    'Implied net capital flow: ' + money(s.impliedNetFlowUsd),
    'Compounded return: ' + (s.compoundedReturn === null ? 'n/a' : (s.compoundedReturn * 100).toFixed(2) + '%'),
    'Maximum PnL drawdown: ' + money(s.maxPnlDrawdownUsd),
    'Maximum equity drawdown: ' + (history.points.length === 0
      ? 'n/a'
      : s.equityDrawdown.maxDrawdownPct.toFixed(2) + '%'),
  ];
  if (history.points.length > 0 && limit > 0) {
    const recent = history.points.slice(-limit);
    lines.push('', 'Latest ' + recent.length + ' of ' + history.points.length + ' samples:');
    lines.push(...table(
      ['Time (UTC)', 'Equity', 'PnL', 'Implied net flow'],
      recent.map((p) => [
        new Date(p.time).toISOString(), money(p.equityUsd), money(p.pnlUsd), money(p.impliedNetFlowUsd),
      ]),
    ));
  }
  return lines.join('\n');
}
