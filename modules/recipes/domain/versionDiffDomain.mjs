// Pure domain logic for side-by-side Recipe-to-Recipe / Version-to-Version comparison.
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

const NUMERIC_EPSILON = 1e-9;

function tryCoerceBool(v) {
  if (typeof v === 'boolean') return { ok: true, value: v };
  if (v === 1) return { ok: true, value: true };
  if (v === 0) return { ok: true, value: false };
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1') return { ok: true, value: true };
    if (s === 'false' || s === '0') return { ok: true, value: false };
  }
  return { ok: false, value: false };
}

function tryCoerceNumber(v) {
  if (typeof v === 'boolean' || v === null || v === undefined || typeof v === 'object') {
    return { ok: false, value: NaN };
  }
  if (typeof v === 'string' && v.trim() === '') {
    return { ok: false, value: NaN };
  }
  const n = Number(v);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, value: NaN };
}

function buildValueLookup(recipe) {
  const byKey = new Map();
  const byTag = new Map();
  if (Array.isArray(recipe?.values)) {
    for (let i = 0; i < recipe.values.length; i++) {
      const entry = recipe.values[i];
      if (!entry || typeof entry !== 'object') continue;
      if (entry.paramKey) byKey.set(entry.paramKey, entry.value);
      if (entry.tagName) byTag.set(entry.tagName, entry.value);
    }
  }
  if (recipe?.valuesMap && typeof recipe.valuesMap === 'object' && !Array.isArray(recipe.valuesMap)) {
    for (const [k, v] of Object.entries(recipe.valuesMap)) {
      if (!byKey.has(k)) byKey.set(k, v);
    }
  }
  return { byKey, byTag };
}

function pickParamValue(lookup, param) {
  if (lookup.byKey.has(param.paramKey)) return lookup.byKey.get(param.paramKey);
  if (lookup.byTag.has(param.tagName)) return lookup.byTag.get(param.tagName);
  return null;
}

/**
 * Compute side-by-side diff between two recipes sharing the same template.
 *
 * @param {Record<string, any>} template
 * @param {Record<string, any>} leftRecipe
 * @param {Record<string, any>} rightRecipe
 */
export function computeRecipeToRecipeDiff(template, leftRecipe, rightRecipe) {
  if (!template || !Array.isArray(template.parameters)) {
    return { ok: false, error: 'Valid recipe template is required.' };
  }
  if (!leftRecipe || !rightRecipe) {
    return { ok: false, error: 'Both leftRecipe and rightRecipe are required.' };
  }
  if (leftRecipe.templateId !== template.id || rightRecipe.templateId !== template.id) {
    return {
      ok: false,
      error: 'Both recipes must belong to the same recipe template to compare.',
    };
  }

  const leftLookup = buildValueLookup(leftRecipe);
  const rightLookup = buildValueLookup(rightRecipe);

  const items = [];
  let identicalCount = 0;
  let changedCount = 0;

  for (let i = 0; i < template.parameters.length; i++) {
    const param = template.parameters[i];
    const leftValue = pickParamValue(leftLookup, param);
    const rightValue = pickParamValue(rightLookup, param);

    let identical = false;
    let delta = null;
    let pctDelta = null;

    if (leftValue === null || leftValue === undefined || rightValue === null || rightValue === undefined) {
      identical = (leftValue === null || leftValue === undefined) && (rightValue === null || rightValue === undefined);
    } else if (param.dataType === 'number' || param.dataType === 'integer') {
      const ln = tryCoerceNumber(leftValue);
      const rn = tryCoerceNumber(rightValue);
      if (ln.ok && rn.ok) {
        const diff = rn.value - ln.value;
        identical = Math.abs(diff) <= NUMERIC_EPSILON;
        delta = Number(diff.toFixed(6));
        if (ln.value !== 0) {
          pctDelta = Number(((diff / ln.value) * 100).toFixed(4));
        }
      } else {
        identical = String(leftValue).trim() === String(rightValue).trim();
      }
    } else if (param.dataType === 'boolean') {
      const lb = tryCoerceBool(leftValue);
      const rb = tryCoerceBool(rightValue);
      if (lb.ok && rb.ok) {
        identical = lb.value === rb.value;
      } else {
        identical = String(leftValue).trim().toLowerCase() === String(rightValue).trim().toLowerCase();
      }
    } else {
      identical = String(leftValue).trim() === String(rightValue).trim();
    }

    if (identical) identicalCount++;
    else changedCount++;

    items.push({
      paramKey: param.paramKey,
      label: param.label,
      tagName: param.tagName,
      unit: param.unit || '',
      dataType: param.dataType,
      leftValue,
      rightValue,
      identical,
      changed: !identical,
      delta,
      pctDelta,
    });
  }

  return {
    ok: true,
    templateId: template.id,
    templateName: template.name,
    left: {
      id: leftRecipe.id,
      name: leftRecipe.name,
      code: leftRecipe.code || '',
      version: Number(leftRecipe.version ?? 1),
      status: String(leftRecipe.status || 'DRAFT'),
    },
    right: {
      id: rightRecipe.id,
      name: rightRecipe.name,
      code: rightRecipe.code || '',
      version: Number(rightRecipe.version ?? 1),
      status: String(rightRecipe.status || 'DRAFT'),
    },
    items,
    summary: {
      totalParams: template.parameters.length,
      identicalCount,
      changedCount,
    },
  };
}
