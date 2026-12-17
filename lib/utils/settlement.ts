// lib/utils/settlement.ts
// DSE settlement cycle by market category, scrip-netting eligibility, and the
// trading-day maths that turns a purchase into an "unlocks for sale on" date.
//
// Fluid policy switches (flip manually after confirming real DSE rollout):
//   DEFAULT_SETTLEMENT_DAYS    -> 2 (T+2 now; flip to 1 for T+1 after confirming 1 day of real trading)
//   Z_CATEGORY_SETTLEMENT_DAYS -> 3 (T+3 for Category Z; kept fluid if DSE changes it)
//   SCRIP_NETTING_ENABLED      -> false (kept off until manually enabled; applies to non-Z DS30 shares)
//
// Shared by the authoritative trade route (app/api/simulator/trade/route.ts)
// and the client UI (lib/utils/portfolio.ts and the trade screens), so both
// sides count the same trading days. Pure and dependency-light on purpose: the
// only imports are the local holiday dataset, which marketHours.ts already
// ships to the client.
//
// "T+N" counts TRADING days, not calendar days: Friday, Saturday and Bangladesh
// public holidays are skipped (a special working Saturday counts as a trading
// day). A purchase on trading day T becomes sellable on the Nth trading day
// after T.
import { getHolidayDetails, isSpecialWorkingDay } from '@/lib/bangladeshHolidays';

export type SettlementDays = 1 | 2 | 3;

/** Standard settlement cycle for Categories A, B, G, N. Flip to 1 when T+1 is live and confirmed. */
export const DEFAULT_SETTLEMENT_DAYS: SettlementDays = 2;

/** Settlement cycle for Category Z. Kept fluid in case DSE adjusts Z-category alongside T+1. */
export const Z_CATEGORY_SETTLEMENT_DAYS: SettlementDays = 3;

/**
 * Master switch for DSE intraday scrip netting (same-day buy & sell on non-Z
 * DS30 constituents). Kept false until manually enabled.
 */
export const SCRIP_NETTING_ENABLED = false;

/** Categories that use Z_CATEGORY_SETTLEMENT_DAYS. Everything else (A, B, G, N) uses DEFAULT_SETTLEMENT_DAYS. */
const Z_CATEGORIES = new Set(['Z']);

/**
 * Settlement length for a DSE category. A missing or unrecognised category
 * falls back to DEFAULT_SETTLEMENT_DAYS, the cycle that applies to the large
 * majority of listed securities, rather than guessing the slower Z cycle.
 */
export function getSettlementDays(category?: string | null): SettlementDays {
  const key = typeof category === 'string' ? category.trim().toUpperCase() : '';
  return Z_CATEGORIES.has(key) ? Z_CATEGORY_SETTLEMENT_DAYS : DEFAULT_SETTLEMENT_DAYS;
}

/**
 * Whether a symbol is currently eligible for same-day intraday scrip netting:
 * must be enabled globally, belong to the DS30 index, and NOT be Category Z.
 */
export function isScripNettingEligible(
  symbol?: string | null,
  category?: string | null,
  ds30?: ReadonlySet<string> | readonly string[] | null
): boolean {
  if (!SCRIP_NETTING_ENABLED) return false;
  if (!symbol || !ds30) return false;
  const cleanCat = typeof category === 'string' ? category.trim().toUpperCase() : '';
  if (Z_CATEGORIES.has(cleanCat)) return false;

  const cleanSym = symbol.trim().toUpperCase();
  return 'has' in ds30 ? ds30.has(cleanSym) : ds30.includes(cleanSym);
}

/** "T+1", "T+2", or "T+3". */
export function formatSettlement(days: number): string {
  return `T+${days}`;
}

/** Asia/Dhaka calendar day of an instant, as YYYY-MM-DD. */
export function dhakaDateKey(input: string | Date): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
}

const holidayCache = new Map<number, Set<string>>();

function holidaysFor(year: number): Set<string> {
  let set = holidayCache.get(year);
  if (!set) {
    set = new Set(getHolidayDetails(year).map((h) => h.date));
    holidayCache.set(year, set);
  }
  return set;
}

function parseKey(key: string): { year: number; dow: number } {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return { year: y, dow: date.getUTCDay() };
}

/** Whether the exchange trades on this Dhaka calendar day (per the local calendar). */
export function isTradingDay(key: string): boolean {
  const { year, dow } = parseKey(key);
  const weekend = dow === 5 || dow === 6; // Friday, Saturday
  if (weekend && !isSpecialWorkingDay(key)) return false;
  return !holidaysFor(year).has(key);
}

function nextCalendarDay(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

/**
 * The date that is `days` trading days after `fromKey`. A search guard stops a
 * badly broken calendar from looping; in practice a gap of more than a couple
 * of weeks never occurs.
 */
export function addTradingDays(fromKey: string, days: number): string {
  let cursor = fromKey;
  let remaining = days;
  for (let guard = 0; remaining > 0 && guard < 60; guard++) {
    cursor = nextCalendarDay(cursor);
    if (isTradingDay(cursor)) remaining--;
  }
  return cursor;
}

/** The shape this module needs from a purchase lot. */
export interface SettlementLot {
  quantity: number;
  purchaseDate: string;
  /** Recorded when the shares were bought. Older lots do not have it. */
  settlementDays?: number;
}

/**
 * Days a lot settles in. The value stamped at purchase wins; lots from before
 * category settlement existed fall back to the stock's current category.
 */
export function getLotSettlementDays(lot: SettlementLot, fallbackCategory?: string | null): number {
  return typeof lot.settlementDays === 'number' && lot.settlementDays > 0
    ? lot.settlementDays
    : getSettlementDays(fallbackCategory);
}

/**
 * First Dhaka date (YYYY-MM-DD) on which this lot may be sold. A lot with a
 * missing or unparseable purchaseDate returns '' (settled): the old T+1 check
 * treated such lots as sellable, and a bad date must not lock shares forever.
 */
export function getLotUnlockDate(lot: SettlementLot, fallbackCategory?: string | null): string {
  if (Number.isNaN(new Date(lot.purchaseDate).getTime())) return '';
  return addTradingDays(dhakaDateKey(lot.purchaseDate), getLotSettlementDays(lot, fallbackCategory));
}

/** Whether a lot has cleared its T+N settlement cycle (ignoring intraday netting). */
export function isLotSettled(lot: SettlementLot, now: Date, fallbackCategory?: string | null): boolean {
  return dhakaDateKey(now) >= getLotUnlockDate(lot, fallbackCategory);
}

/** Whether a lot was bought in today's Dhaka session and is sellable via scrip netting. */
export function isLotNettableToday(
  lot: SettlementLot,
  now: Date,
  scripNettingEligible: boolean = false
): boolean {
  if (!scripNettingEligible) return false;
  if (Number.isNaN(new Date(lot.purchaseDate).getTime())) return false;
  return dhakaDateKey(lot.purchaseDate) === dhakaDateKey(now);
}

export function isLotSaleable(
  lot: SettlementLot,
  now: Date,
  fallbackCategory?: string | null,
  scripNettingEligible: boolean = false
): boolean {
  return isLotSettled(lot, now, fallbackCategory) || isLotNettableToday(lot, now, scripNettingEligible);
}

/** Total shares across the lots that are eligible to sell today (settled + intraday netted). */
export function getSaleableQuantityFromLots(
  lots: SettlementLot[],
  now: Date = new Date(),
  fallbackCategory?: string | null,
  scripNettingEligible: boolean = false
): number {
  return lots.reduce(
    (sum, lot) => (isLotSaleable(lot, now, fallbackCategory, scripNettingEligible) ? sum + lot.quantity : sum),
    0
  );
}

/**
 * Deduct `quantity` shares from eligible lots only, never touching unsettled
 * prior-day lots (e.g. T-1 shares still in CDBL settlement):
 *   - When `scripNettingEligible` is true, consume today's netted lot(s) first
 *     (matching intraday scrip netting and keeping already-settled shares
 *     unlocked), then oldest settled lots.
 *   - Otherwise, consume oldest settled lots first (standard FIFO).
 *
 * Caller must verify `quantity <= getSaleableQuantityFromLots(...)` first.
 */
export function consumeLotsForSell<T extends SettlementLot>(
  lots: T[],
  quantity: number,
  now: Date,
  fallbackCategory?: string | null,
  scripNettingEligible: boolean = false
): T[] {
  const working = lots.map((lot) => ({ ...lot }));
  let remaining = quantity;

  // Pass 1 (netting only): net out shares bought earlier today first
  if (scripNettingEligible && remaining > 0) {
    for (let i = 0; i < working.length && remaining > 0; i++) {
      const lot = working[i];
      if (!isLotNettableToday(lot, now, true) || lot.quantity <= 0) continue;
      const take = Math.min(lot.quantity, remaining);
      lot.quantity -= take;
      remaining -= take;
    }
  }

  // Pass 2: consume settled lots in FIFO order (oldest first)
  for (let i = 0; i < working.length && remaining > 0; i++) {
    const lot = working[i];
    if (!isLotSettled(lot, now, fallbackCategory) || lot.quantity <= 0) continue;
    const take = Math.min(lot.quantity, remaining);
    lot.quantity -= take;
    remaining -= take;
  }

  return working.filter((lot) => lot.quantity > 0);
}

/** Shares bought before today's Dhaka date, whether or not they have settled. */
export function getQuantityHeldBeforeToday(lots: SettlementLot[], now: Date = new Date()): number {
  const today = dhakaDateKey(now);
  return lots.reduce((sum, lot) => (dhakaDateKey(lot.purchaseDate) === today ? sum : sum + lot.quantity), 0);
}

/** The earliest still-locked lot: when it unlocks and how many shares unlock then. */
export function getNextUnlock(
  lots: SettlementLot[],
  now: Date = new Date(),
  fallbackCategory?: string | null,
  scripNettingEligible: boolean = false
): { date: string; quantity: number } | null {
  const todayKey = dhakaDateKey(now);
  let best: { date: string; quantity: number } | null = null;
  for (const lot of lots) {
    if (isLotNettableToday(lot, now, scripNettingEligible)) continue;
    const date = getLotUnlockDate(lot, fallbackCategory);
    if (date <= todayKey) continue;
    if (!best || date < best.date) best = { date, quantity: lot.quantity };
    else if (date === best.date) best.quantity += lot.quantity;
  }
  return best;
}

/** "Sun 8 Nov" style label for a YYYY-MM-DD key, in a form that reads the same everywhere. */
export function formatUnlockDate(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** One plain sentence describing the rule for a category, for tooltips and notices. */
export function describeSettlement(category?: string | null, scripNettingEligible: boolean = false): string {
  const days = getSettlementDays(category);
  const cat = category ? ` (category ${category.trim().toUpperCase()})` : '';
  const unit = days === 1 ? 'trading day' : 'trading days';
  const base = `${formatSettlement(days)}${cat}: shares settle ${days} ${unit} after the purchase date.`;
  return scripNettingEligible
    ? `${base} Scrip netting enabled: shares bought today can also be sold within the same session.`
    : base;
}
