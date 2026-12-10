/** Keep ordinary values as numbers and preserve every digit of larger ledger totals. */
export type Integer = number | bigint;

export function compactInteger(value: bigint): Integer {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
}

export function isNumeric(value: unknown): value is Integer {
  return typeof value === "number" || typeof value === "bigint";
}

// Node 22 exposes the original numeric token to revivers and supports raw JSON numbers.
export function parseExact(text: string): unknown {
  return JSON.parse(text, (_key, value, context?: { source?: string }) => {
    if (typeof value === "number" && !Number.isSafeInteger(value) &&
        context?.source && /^-?\d+$/.test(context.source)) return BigInt(context.source);
    return value;
  });
}

export function stringifyExact(value: unknown): string {
  const json = JSON as JSON & { rawJSON(token: string): unknown };
  return JSON.stringify(value, (_key, item) =>
    typeof item === "bigint" ? json.rawJSON(item.toString()) : item);
}
