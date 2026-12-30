const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  trailingZeroDisplay: 'stripIfInteger',
});

/**
 * For display only. Calculations always stay in integer paise.
 * @param {number} paise
 * @returns {string}
 */
export function formatPaise(paise) {
  return rupees.format(paise / 100);
}

/**
 * Reads a typed rupee amount without floating point maths.
 * @param {string} input for example "499" or "499.50"
 * @returns {number | null} integer paise, or null if it is not a valid amount
 */
export function rupeesToPaise(input) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}
