/**
 * Conversion between what staff type or read (dollars) and the exact cents
 * strings the API uses. No floating-point arithmetic is involved.
 */

const DOLLAR_INPUT_PATTERN = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/**
 * Parse a dollar amount typed by a person ("12", "12.5", "1,250.00", "$3.99")
 * into a canonical cents string. Returns null when the text is not a valid
 * non-negative amount with at most two decimal places.
 */
export function parseDollarsToCents(input: string): string | null {
  const text = input.trim().replace(/^\$\s*/, "");
  const match = DOLLAR_INPUT_PATTERN.exec(text);
  if (!match) return null;

  const whole = match[1].replaceAll(",", "");
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const cents = BigInt(whole) * 100n + BigInt(fraction);
  return cents.toString();
}

/** Format a non-negative cents string such as "125050" as "$1,250.50". */
export function formatCentsAsDollars(cents: string): string {
  if (!/^\d+$/.test(cents)) return cents;
  const value = BigInt(cents);
  const whole = (value / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (value % 100n).toString().padStart(2, "0");
  return `$${whole}.${fraction}`;
}
