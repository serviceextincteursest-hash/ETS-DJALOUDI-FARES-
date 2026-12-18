import { formatCentimesFr, parsePriceInputToCentimes, parseQuantityInt } from './invoiceMath';

export type DebtReceivableType = 'debt' | 'receivable';
export type DebtReceivableStatus = 'active' | 'settled';

export interface DebtReceivableItem {
  uid: string;
  name: string;
  quantity: number;
  unitPriceCentimes: number | null;
  lineTotalCentimes: number | null;
}

export interface DebtReceivableRecord {
  id: string;
  entry_type: DebtReceivableType;
  party_name: string;
  entry_date: string;
  entry_date_dmy: string;
  items: DebtReceivableItem[];
  items_count: number;
  total_quantity: number;
  known_total_centimes: number;
  unpriced_items_count: number;
  status: DebtReceivableStatus;
  is_edited: boolean;
  created_by_name: string | null;
  settled_at: string | null;
  settled_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface DebtReceivableSummary {
  total_count: number;
  active_debt_count: number;
  active_debt_known_centimes: number;
  active_debt_unpriced_records: number;
  active_receivable_count: number;
  active_receivable_known_centimes: number;
  active_receivable_unpriced_records: number;
  settled_count: number;
}

export function cleanDebtReceivableText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getAlgeriaTodayYmd(now = new Date()): string {
  const dz = new Date(now.getTime() + 60 * 60 * 1000);
  const yyyy = dz.getUTCFullYear();
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatYmdToDmy(ymd: string): string {
  const clean = String(ymd || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return clean;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * Parses an optional unit price field:
 * - blank / whitespace / null / undefined => { ok: true, centimes: null }
 * - non-empty => must parse via strict positive integer-centimes parser
 */
export function parseOptionalPriceInputToCentimes(
  raw: unknown
): { ok: true; centimes: number | null } | { ok: false } {
  if (raw === null || raw === undefined) {
    return { ok: true, centimes: null };
  }
  if (typeof raw === 'number') {
    const parsed = parsePriceInputToCentimes(raw);
    return parsed === null ? { ok: false } : { ok: true, centimes: parsed };
  }
  if (typeof raw !== 'string') {
    return { ok: false };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, centimes: null };
  }
  const parsed = parsePriceInputToCentimes(trimmed);
  return parsed === null ? { ok: false } : { ok: true, centimes: parsed };
}

export function parseDebtReceivableQuantity(raw: unknown): number | null {
  return parseQuantityInt(raw);
}

export function computeDebtReceivableAggregates(items: DebtReceivableItem[]): {
  itemsCount: number;
  totalQuantity: number;
  knownTotalCentimes: number;
  unpricedItemsCount: number;
} {
  let totalQuantity = 0;
  let knownTotalCentimes = 0;
  let unpricedItemsCount = 0;

  for (const item of items) {
    totalQuantity += item.quantity;
    if (item.lineTotalCentimes !== null && Number.isFinite(item.lineTotalCentimes)) {
      knownTotalCentimes += item.lineTotalCentimes;
    } else {
      unpricedItemsCount += 1;
    }
  }

  return {
    itemsCount: items.length,
    totalQuantity,
    knownTotalCentimes,
    unpricedItemsCount,
  };
}

export function formatDebtReceivableTotalSummary(
  knownTotalCentimes: number,
  unpricedItemsCount: number,
  itemsCount: number,
  lang: 'ar' | 'fr'
): string {
  const isAr = lang === 'ar';
  if (itemsCount > 0 && unpricedItemsCount >= itemsCount) {
    return isAr ? 'الأسعار غير محددة' : 'Prix non définis';
  }
  const formatted = `\u2066${formatCentimesFr(knownTotalCentimes)} DZD\u2069`;
  if (unpricedItemsCount > 0) {
    return isAr
      ? `${formatted} (+ ${unpricedItemsCount} بدون سعر)`
      : `${formatted} (+ ${unpricedItemsCount} sans prix)`;
  }
  return formatted;
}
