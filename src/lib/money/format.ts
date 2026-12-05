const CENTS_PATTERN = /^-?(0|[1-9]\d*)$/;

/** Format canonical USD cents as a currency string without floating point. */
export function formatMoney(cents: string): string {
  if (
    typeof cents !== "string" ||
    cents === "-0" ||
    !CENTS_PATTERN.test(cents)
  ) {
    throw new TypeError("Cents must be a canonical signed decimal integer string.");
  }

  const amount = BigInt(cents);
  const negative = amount < 0n;
  const absolute = negative ? -amount : amount;
  const whole = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  const sign = negative ? "-" : "";

  return `${sign}$${whole.toLocaleString("en-US")}.${fraction}`;
}
