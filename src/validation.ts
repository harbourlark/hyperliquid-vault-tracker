import { MAX_TIMEOUT_MS } from './clients.js';
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export function isValidAddress(value: string | undefined): value is string {
  return Boolean(value && EVM_ADDRESS_RE.test(value.trim()));
}

export function normalizeAddress(
  value: string | undefined,
  label = 'address',
): string {
  if (!value || typeof value !== 'string') {
    throw new ValidationError(`Missing ${label}: expected a 0x EVM address.`);
  }
  const trimmed = value.trim();
  if (!EVM_ADDRESS_RE.test(trimmed)) {
    throw new ValidationError(
      `Invalid ${label} "${trimmed}": expected a 42-character 0x hex address.`,
    );
  }
  return trimmed;
}

export function dedupeAddresses(
  values: string[],
  label = 'vaultAddress',
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const normalized = normalizeAddress(raw, label);
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(normalized);
    }
  }
  return out;
}

export function validateTopFollowers(value: number | undefined): number {
  if (value === undefined) return 10;
  if (!Number.isInteger(value) || value < 0 || value > 1000) {
    throw new ValidationError(
      'topFollowers must be an integer between 0 and 1000.',
    );
  }
  return value;
}

export function validateTimeoutMs(
  value: number | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new ValidationError(
      `timeoutMs must be a finite number between 1 and ${MAX_TIMEOUT_MS}.`,
    );
  }
  return Math.floor(value);
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number | undefined,
  label: string,
): Promise<T> {
  if (timeoutMs === undefined) {
    return promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
