import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebaseAdmin';
import { verifyCronSecret } from '@/lib/utils/cronAuth';
import { fetchDsePricesPayload, parseDseCategories } from '@/lib/dseDirect';
import { DEFAULT_DSE30_SYMBOLS, fetchDs30Constituents } from '@/lib/utils/dse30';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const VPS_TIMEOUT_MS = 8000;

function buildSyncUrl(): string {
  if (process.env.CATEGORY_SYNC_URL) return process.env.CATEGORY_SYNC_URL;
  const envUrl = process.env.PYTHON_API_URL?.trim();
  const base = envUrl
    ? envUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '')
    : 'https://dse.shahoriar.bd';
  return `${base}/api/category_sync`;
}

// Every DSE category board combined sums to ~390-400 symbols on a healthy
// day (verified 2026-08-24: A=195, B=74, G=0, N=0, Z=126, total 395, zero
// symbols in more than one category). A response far short of that means
// the scrape partially failed — reject rather than overwrite a previously-
// good map with a partial one. This is a fixed floor and doesn't adapt if
// DSE's total listing count genuinely grows or shrinks over time — the
// drop-vs-previous check below is the adaptive counterpart to this.
const MIN_CATEGORIZED = 200;

// A day-over-day drop bigger than this fraction is treated as a scrape
// problem, not real DSE activity — real category reassignments are a slow
// trickle (occasional AGM-driven moves), never a mass one-day shift. Guards
// against a scenario the fixed floor above wouldn't catch: DSE narrows the
// page (e.g. drops one category's rows) but the total still clears 200.
const MAX_DROP_FRACTION = 0.15;

export async function GET(request: NextRequest) {
  const authResult = verifyCronSecret(request);
  if (!authResult.ok) {
    if (authResult.status === 500) {
      console.error('[category-sync] CRON_SECRET env var is not set');
    }
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const scrapeUrl = buildSyncUrl();
  console.log(`[category-sync] Fetching: ${scrapeUrl}`);

  let categories: Record<string, string>;
  let counts: Record<string, number>;
  let source: 'vps' | 'dse-direct' = 'vps';

  try {
    const pythonRes = await fetch(scrapeUrl, {
      headers: { 'User-Agent': 'StockSimulatorBD-CategorySync/1.0' },
      // A healthy VPS answers in well under a second; don't burn function
      // time on a dead one before falling back to DSE directly.
      signal: AbortSignal.timeout(VPS_TIMEOUT_MS),
    });

    if (!pythonRes.ok) {
      const body = await pythonRes.text();
      throw new Error(`Python scraper HTTP ${pythonRes.status}: ${body.slice(0, 300)}`);
    }

    const contentType = pythonRes.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const body = await pythonRes.text();
      throw new Error(
        `Python scraper returned non-JSON (${contentType}). Route misconfigured? Body: ${body.slice(0, 300)}`
      );
    }

    const payload = await pythonRes.json();
    categories = payload.categories;
    counts = payload.counts;
  } catch (err: any) {
    // Same feed api/category_sync.py reads, fetched from this function instead.
    console.warn(`[category-sync] VPS scrape failed (${err.message}), fetching DSE directly...`);
    try {
      ({ result: { categories, counts } } = await fetchDsePricesPayload(parseDseCategories));
      source = 'dse-direct';
    } catch (directErr: any) {
      console.error('[category-sync] Scrape failed:', err.message, '|', directErr.message);
      return NextResponse.json(
        { error: `Scrape failed: VPS (${err.message}), direct DSE (${directErr.message})` },
        { status: 502 }
      );
    }
  }

  const symbolCount = categories ? Object.keys(categories).length : 0;
  if (!categories || symbolCount < MIN_CATEGORIZED) {
    const msg = `Scraper returned ${symbolCount} categorized symbols (need ≥ ${MIN_CATEGORIZED}) — aborting write`;
    console.error(`[category-sync] ${msg}`);
    return NextResponse.json({ error: msg, counts }, { status: 422 });
  }

  try {
    const db = getAdminDb();
    const appId = process.env.NEXT_PUBLIC_SIMULATOR_APP_ID;

    if (!appId) {
      throw new Error('NEXT_PUBLIC_SIMULATOR_APP_ID env var is not set');
    }

    const categoriesRef = db
      .collection('artifacts')
      .doc(appId)
      .collection('public')
      .doc('data')
      .collection('market_info')
      .doc('categories');

    // Adaptive fail-safe: refuse to overwrite a healthy previous sync with a
    // suspiciously smaller one. Only engages once there's a prior sync large
    // enough to trust as a baseline — the very first run, or one recovering
    // from an already-bad state, has nothing meaningful to compare against.
    const existingSnap = await categoriesRef.get();
    const previousData = existingSnap.exists ? existingSnap.data() : undefined;
    const previousTotal = previousData?.totalCategorized as number | undefined;

    if (typeof previousTotal === 'number' && previousTotal >= MIN_CATEGORIZED) {
      const dropFraction = (previousTotal - symbolCount) / previousTotal;
      if (dropFraction > MAX_DROP_FRACTION) {
        const msg =
          `New sync (${symbolCount} symbols) is ${(dropFraction * 100).toFixed(0)}% below the previous ` +
          `known-good sync (${previousTotal} symbols) — that's a bigger single-day move than real DSE ` +
          `category activity produces. Aborting write; previous data is untouched.`;
        console.error(`[category-sync] ${msg}`);
        return NextResponse.json({ error: msg, previousTotal, newTotal: symbolCount, counts }, { status: 422 });
      }
    }

    // DSE's feed drops some instruments (corporate bonds, debentures) between
    // its pre-open reset and the session start. Keep their last known category
    // rather than deleting it, or a sync in that window would silently move
    // them to the default T+2 settlement. A leftover entry for a delisted
    // symbol is inert: it has no price row, so nothing ever looks it up.
    const previousCategories: Record<string, string> = previousData?.categories || {};
    let carried = 0;
    for (const [symbol, category] of Object.entries(previousCategories)) {
      if (categories[symbol] === undefined && typeof category === 'string') {
        categories[symbol] = category;
        counts[category] = (counts[category] || 0) + 1;
        carried++;
      }
    }
    const totalCategorized = symbolCount + carried;

    // Also sync the live DS30 index constituents so semi-annual DSE rebalancing
    // is picked up automatically without extra Firestore reads or redeploys.
    const freshDs30 = await fetchDs30Constituents();
    const previousDs30 = Array.isArray(previousData?.ds30) ? (previousData.ds30 as string[]) : null;
    const ds30 =
      freshDs30 ??
      (previousDs30 && previousDs30.length >= 20 ? previousDs30 : [...DEFAULT_DSE30_SYMBOLS]);
    const ds30UpdatedAt = freshDs30
      ? new Date().toISOString()
      : (previousData?.ds30UpdatedAt as string | undefined) || new Date().toISOString();

    await categoriesRef.set({
      categories,
      counts,
      ds30,
      ds30UpdatedAt,
      lastUpdated: new Date().toISOString(),
      totalCategorized,
    });

    console.log(
      `[category-sync] ✓ Wrote ${totalCategorized} categories + ${ds30.length} DS30 constituents to ${appId} (source: ${source}, ${carried} carried forward)`,
      counts
    );

    return NextResponse.json({
      success: true,
      source,
      message: `Successfully synced ${symbolCount} stock categories${carried ? ` (+${carried} carried forward)` : ''} and ${ds30.length} DS30 constituents.`,
      counts,
      ds30Count: ds30.length,
      appId,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[category-sync] Firestore write failed:', err.message);
    return NextResponse.json({ error: `DB write failed: ${err.message}` }, { status: 500 });
  }
}
