export interface ParsedExtinguisherSortKey {
  familyRank: number;
  familyKey: string;
  capacityValue: number;
  hasCapacity: boolean;
  normalizedName: string;
}

const GENERIC_PREFIX_REGEX =
  /^(?:extincteurs?|recharge(?:ment)?|v[ée]rification|entretien|vente|appareil(?:s)?(?:\s+d['’]?extincteur)?|قارورة\s+إطفاء|قارورة|قوارير|مطفأة)\b[\s:.\-/]*/i;

const UNIT_PATTERN =
  '(?:kg|kgs|kilo(?:s|grammes?)?|g|gr|grammes?|mg|l|lt|litre(?:s)?|ml|كغ|كلغ|غ|لتر|ل)';

const NUMBER_UNIT_TOKEN_REGEX = new RegExp(
  `^(\\d+(?:[.,]\\d+)?)\\s*(${UNIT_PATTERN})$`,
  'i'
);

const UNIT_ONLY_TOKEN_REGEX = new RegExp(`^(${UNIT_PATTERN})$`, 'i');

const GLUED_NUMBER_UNIT_TOKEN_REGEX = new RegExp(
  `^(?!co$)([A-Za-zÀ-ÖØ-öø-ÿ\u0600-\u06FF]+?)(\\d+(?:[.,]\\d+)?)(${UNIT_PATTERN})$`,
  'i'
);

const PURE_NUMBER_TOKEN_REGEX = /^(\d+(?:[.,]\\d+)?)$/;

const ATTACHED_DOT_CAPACITY_REGEX =
  /^([A-Za-zÀ-ÖØ-öø-ÿ\u0600-\u06FF]+|CO2)\.(\d+(?:[.,]\d+)?.*)$/i;

function normalizeDigitsAndSymbols(raw: string): string {
  return String(raw || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[₀-₉]/g, (d) => String('₀₁₂₃₄₅₆₇₈₉'.indexOf(d)))
    .replace(/\bCO\s+2(?=$|[\s\-./()]|\d)/gi, 'CO2')
    .replace(/[\s\u00A0]+/g, ' ')
    .trim();
}

function getUnitMultiplier(unitRaw: string | undefined): number {
  if (!unitRaw) return 1;
  const u = unitRaw.toLowerCase();
  if (u === 'mg') return 0.000001;
  if (u === 'g' || u === 'gr' || u === 'gramme' || u === 'grammes' || u === 'غ') {
    return 0.001;
  }
  if (u === 'ml') return 0.001;
  return 1;
}

function parseDecimal(raw: string): number {
  const num = Number(raw.replace(',', '.'));
  return Number.isFinite(num) ? num : Number.POSITIVE_INFINITY;
}

function getInvoiceFamilyRank(familyKey: string): number {
  if (!familyKey) return 99;
  const firstToken = familyKey.split(' ')[0] || familyKey;
  if (familyKey === 'PG' || firstToken === 'PG') return 0;
  if (familyKey === 'EP' || firstToken === 'EP') return 1;
  if (familyKey === 'CO2' || firstToken === 'CO2') return 2;
  return 10;
}

function getCylinderCategoryRank(category: string | undefined, familyKey: string): number {
  const cat = String(category || '').trim().toLowerCase();
  if (cat === 'poudre') return 0;
  if (cat === 'co2') return 1;
  if (cat === 'eau') return 2;
  if (cat) return 10;
  return getInvoiceFamilyRank(familyKey);
}

/**
 * Extracts normalized family grouping + numeric capacity from any extinguisher type label.
 * Supports arbitrary existing or future families (PG, EP, CO2, ABC, Mousse, FM200, Arabic names, etc.)
 * and numeric values (integers, decimals, kg/g/l/ml, spaced or attached).
 */
export function parseExtinguisherSortKey(
  rawName: string,
  options?: { explicitCategory?: string }
): ParsedExtinguisherSortKey {
  const normalizedName = normalizeDigitsAndSymbols(rawName);
  let core = normalizedName;

  for (let i = 0; i < 4; i++) {
    const stripped = core.replace(GENERIC_PREFIX_REGEX, '').trim();
    if (stripped === core) break;
    core = stripped;
  }

  // Split spaces/slashes/hyphens/parentheses into tokens while keeping decimal dots/commas intact
  const roughTokens = core
    .replace(/[\/_()+]+/g, ' ')
    .replace(/\s*-\s*/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const tokens: string[] = [];
  for (const tok of roughTokens) {
    const dotMatch = tok.match(ATTACHED_DOT_CAPACITY_REGEX);
    if (dotMatch) {
      tokens.push(dotMatch[1], dotMatch[2]);
    } else {
      tokens.push(tok);
    }
  }

  let capacityValue = Number.POSITIVE_INFINITY;
  let hasCapacity = false;
  const remaining = [...tokens];

  // Pass 1 (highest priority): explicit number + weight/volume unit (attached, spaced, or glued non-CO prefix)
  for (let i = remaining.length - 1; i >= 0; i--) {
    const tok = remaining[i];

    const attachedMatch = tok.match(NUMBER_UNIT_TOKEN_REGEX);
    if (attachedMatch) {
      capacityValue = parseDecimal(attachedMatch[1]) * getUnitMultiplier(attachedMatch[2]);
      hasCapacity = Number.isFinite(capacityValue);
      remaining.splice(i, 1);
      break;
    }

    if (i > 0 && UNIT_ONLY_TOKEN_REGEX.test(tok)) {
      const prevMatch = remaining[i - 1].match(PURE_NUMBER_TOKEN_REGEX);
      if (prevMatch) {
        capacityValue = parseDecimal(prevMatch[1]) * getUnitMultiplier(tok);
        hasCapacity = Number.isFinite(capacityValue);
        remaining.splice(i - 1, 2);
        break;
      }
    }

    const gluedMatch = tok.match(GLUED_NUMBER_UNIT_TOKEN_REGEX);
    if (gluedMatch) {
      capacityValue = parseDecimal(gluedMatch[2]) * getUnitMultiplier(gluedMatch[3]);
      hasCapacity = Number.isFinite(capacityValue);
      remaining.splice(i, 1, gluedMatch[1]);
      break;
    }
  }

  // Pass 2 (fallback when no unit is present): standalone numeric token after the family token
  if (!hasCapacity) {
    for (let i = remaining.length - 1; i >= 1; i--) {
      const numMatch = remaining[i].match(PURE_NUMBER_TOKEN_REGEX);
      if (numMatch) {
        capacityValue = parseDecimal(numMatch[1]);
        hasCapacity = Number.isFinite(capacityValue);
        remaining.splice(i, 1);
        break;
      }
    }
  }

  const familyKey = remaining
    .join(' ')
    .replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '')
    .toUpperCase();

  const familyRank =
    options?.explicitCategory !== undefined
      ? getCylinderCategoryRank(options.explicitCategory, familyKey)
      : getInvoiceFamilyRank(familyKey);

  return {
    familyRank,
    familyKey,
    capacityValue,
    hasCapacity,
    normalizedName,
  };
}

export function compareExtinguisherNames(
  a: { name: string; id?: string; category?: string },
  b: { name: string; id?: string; category?: string }
): number {
  const useCategory = a.category !== undefined || b.category !== undefined;
  const ka = parseExtinguisherSortKey(
    a.name,
    useCategory ? { explicitCategory: a.category || '' } : undefined
  );
  const kb = parseExtinguisherSortKey(
    b.name,
    useCategory ? { explicitCategory: b.category || '' } : undefined
  );

  if (ka.familyRank !== kb.familyRank) {
    return ka.familyRank - kb.familyRank;
  }

  if (useCategory) {
    const catA = String(a.category || '').trim().toLowerCase();
    const catB = String(b.category || '').trim().toLowerCase();
    if (catA !== catB) {
      return catA.localeCompare(catB, 'fr', { sensitivity: 'base' });
    }
    if (ka.familyRank >= 10 && ka.familyKey !== kb.familyKey) {
      return ka.familyKey.localeCompare(kb.familyKey, 'fr', { sensitivity: 'base' });
    }
  } else if (ka.familyKey !== kb.familyKey) {
    return ka.familyKey.localeCompare(kb.familyKey, 'fr', { sensitivity: 'base' });
  }

  if (ka.capacityValue !== kb.capacityValue) {
    if (!Number.isFinite(ka.capacityValue)) return 1;
    if (!Number.isFinite(kb.capacityValue)) return -1;
    return ka.capacityValue - kb.capacityValue;
  }

  if (ka.familyKey !== kb.familyKey) {
    return ka.familyKey.localeCompare(kb.familyKey, 'fr', { sensitivity: 'base' });
  }

  const nameCmp = ka.normalizedName.localeCompare(kb.normalizedName, 'fr', {
    sensitivity: 'base',
    numeric: true,
  });
  if (nameCmp !== 0) return nameCmp;

  return String(a.id || '').localeCompare(String(b.id || ''));
}

export function sortExtinguisherTypes<T extends { id: string; name: string; sort_order?: number }>(
  items: readonly T[]
): T[] {
  return [...items].sort((a, b) => compareExtinguisherNames(a, b));
}

export function sortCylinderCatalog<
  T extends { code?: string; id?: string; name: string; category?: string }
>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    compareExtinguisherNames(
      { name: a.name, id: a.code || a.id, category: a.category },
      { name: b.name, id: b.code || b.id, category: b.category }
    )
  );
}
