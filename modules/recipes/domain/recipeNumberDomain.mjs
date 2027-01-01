// Pure domain logic for WinCC-style Recipe No. and Data Record No. numbering.
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

const MAX_RECIPE_NUMBER = 999999;

/**
 * Validate an optional numeric Recipe No. or Data Record No. assignment.
 * Empty/null/undefined returns { ok: true, value: null } (auto-assign next sequential number).
 *
 * @param {unknown} rawNumber
 * @returns {{ ok: boolean, value: number | null, error?: string }}
 */
export function validateNumberAssignment(rawNumber) {
  if (rawNumber === undefined || rawNumber === null) {
    return { ok: true, value: null };
  }
  if (typeof rawNumber === 'string' && rawNumber.trim() === '') {
    return { ok: true, value: null };
  }
  if (typeof rawNumber === 'boolean' || typeof rawNumber === 'object') {
    return { ok: false, value: null, error: 'Number must be a positive integer between 1 and 999999.' };
  }
  const n = Number(rawNumber);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_RECIPE_NUMBER) {
    return { ok: false, value: null, error: `Number must be a positive integer between 1 and ${MAX_RECIPE_NUMBER}.` };
  }
  return { ok: true, value: n };
}

/**
 * Compute the next sequential positive integer from existing assigned numbers.
 *
 * @param {Array<number | string | null | undefined>} existingNumbers
 * @returns {number}
 */
export function computeNextSequentialNumber(existingNumbers = []) {
  let maxNum = 0;
  if (Array.isArray(existingNumbers)) {
    for (let i = 0; i < existingNumbers.length; i++) {
      const n = Number(existingNumbers[i]);
      if (Number.isSafeInteger(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }
  return maxNum + 1;
}

/**
 * Resolve an item from a collection by exact id or exact numeric identifier.
 *
 * @param {Array<Record<string, any>>} items
 * @param {{ id?: string, number?: number | string, numberField?: string }} [lookup]
 */
export function resolveByNumberOrId(items = [], { id = '', number = null, numberField = 'recordNumber' } = {}) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (cleanId) {
    const byId = items.find((item) => item && item.id === cleanId);
    if (byId) return byId;
  }
  const check = validateNumberAssignment(number);
  if (check.ok && check.value !== null) {
    const byNum = items.find((item) => item && Number(item[numberField]) === check.value);
    if (byNum) return byNum;
  }
  return null;
}
