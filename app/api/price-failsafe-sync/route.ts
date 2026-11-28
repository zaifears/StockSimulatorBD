import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebaseAdmin';
import { isMarketOpenCorroborated } from '@/lib/utils/marketHours';
import { sendAdminAlertEmail } from '@/lib/resendAdmin';
import { verifyCronSecret } from '@/lib/utils/cronAuth';
import { fetchDseDirect } from '@/lib/dseDirect';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function buildSyncUrl(): string {
  if (process.env.LANKA_PRICE_SYNC_URL) return process.env.LANKA_PRICE_SYNC_URL;
  const envUrl = process.env.PYTHON_API_URL?.trim();
  const base = envUrl
    ? envUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '')
    : 'https://dse.shahoriar.bd';
  return `${base}/api/lanka_price_sync`;
}

// Primary sync runs roughly every 3 minutes (see AGENTS.md). 15 minutes is
// 5 missed cycles — generous enough that one slow/transient run never
// triggers this, but not so loose that a real outage runs unnoticed for long.
const STALE_THRESHOLD_MS = 15 * 60 * 1000;

// While an outage is ongoing, re-notify at most this often rather than on
// every cron tick (which could be every few minutes).
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

// Redundant floor matching api/lanka_price_sync.py's own MIN_TOTAL_SYMBOLS,
// same "check it here too" pattern as the other *-sync routes.
const MIN_TOTAL_SYMBOLS = 200;

interface FailsafeStatus {
  active?: boolean;
  activatedAt?: string;
  primaryLastUpdated?: string | null;
  lastAlertSentAt?: string;
  lastCheckedAt?: string;
}

function adminPanelLink(): string {
  const domain = process.env.NEXT_PUBLIC_MAIN_DOMAIN || 'https://www.stocksimulator.tech';
  return `${domain.replace(/\/+$/, '')}/admin`;
}

async function fetchLankaPrices(): Promise<unknown[]> {
  const pythonRes = await fetch(buildSyncUrl(), {
    headers: { 'User-Agent': 'StockSimulatorBD-PriceFailsafeSync/1.0' },
    signal: AbortSignal.timeout(8000),
  });

  if (!pythonRes.ok) {
    const body = await pythonRes.text();
    throw new Error(`lanka_price_sync HTTP ${pythonRes.status}: ${body.slice(0, 300)}`);
  }

  const contentType = pythonRes.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const body = await pythonRes.text();
    throw new Error(`lanka_price_sync returned non-JSON (${contentType}). Body: ${body.slice(0, 300)}`);
  }

  const payload = await pythonRes.json();
  const stocks = payload?.stocks;
  if (!Array.isArray(stocks) || stocks.length < MIN_TOTAL_SYMBOLS) {
    throw new Error(
      `lanka_price_sync returned ${Array.isArray(stocks) ? stocks.length : 'non-array'} stocks (need >= ${MIN_TOTAL_SYMBOLS})`
    );
  }
  return stocks;
}

// gRPC status codes Firestore uses for transient, retry-worthy failures:
// 4 DEADLINE_EXCEEDED, 8 RESOURCE_EXHAUSTED, 10 ABORTED, 14 UNAVAILABLE.
const TRANSIENT_FIRESTORE_CODES = new Set([4, 8, 10, 14]);

function isTransientFirestoreError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'number' && TRANSIENT_FIRESTORE_CODES.has(code);
}

// One extra attempt after a short pause. The Admin SDK already retries
// internally; this covers the brief Google-side blips that outlast those.
async function withFirestoreRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isTransientFirestoreError(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return fn();
  }
}

export async function GET(request: NextRequest) {
  try {
    return await handleFailsafe(request);
  } catch (err: any) {
    // A Firestore outage is not a bug in this route: report it as 503 so the
    // cron log reads "upstream unavailable" rather than a crash.
    if (isTransientFirestoreError(err)) {
      console.warn(`[price-failsafe-sync] Firestore unavailable (code ${err.code}): ${err.details ?? err.message}`);
      return NextResponse.json(
        { success: false, action: 'firestore-unavailable', error: err.details ?? err.message },
        { status: 503 }
      );
    }
    console.error('[price-failsafe-sync] Unexpected error:', err);
    return NextResponse.json({ success: false, error: err?.message || 'Internal error' }, { status: 500 });
  }
}

async function handleFailsafe(request: NextRequest): Promise<NextResponse> {
  // ── Auth ──────────────────────────────────────────────────────────────────
  const authResult = verifyCronSecret(request);
  if (!authResult.ok) {
    if (authResult.status === 500) {
      console.error('[price-failsafe-sync] CRON_SECRET env var is not set');
    }
    return NextResponse.json({ error: authResult.error }, { status: authResult.status });
  }

  const appId = process.env.NEXT_PUBLIC_SIMULATOR_APP_ID;
  if (!appId) {
    return NextResponse.json({ error: 'NEXT_PUBLIC_SIMULATOR_APP_ID env var is not set' }, { status: 500 });
  }

  const db = getAdminDb();
  const marketInfoCol = db
    .collection('artifacts')
    .doc(appId)
    .collection('public')
    .doc('data')
    .collection('market_info');
  const latestRef = marketInfoCol.doc('latest');
  const statusRef = marketInfoCol.doc('failsafeStatus');

  const now = new Date();
  const nowIso = now.toISOString();

  const [latestSnap, statusSnap] = await withFirestoreRetry(() =>
    Promise.all([latestRef.get(), statusRef.get()])
  );
  const latestData = latestSnap.exists ? latestSnap.data() : undefined;
  const status: FailsafeStatus = statusSnap.exists ? (statusSnap.data() as FailsafeStatus) : {};

  const primaryLastUpdated: string | null =
    typeof latestData?.lastUpdated === 'string' ? latestData.lastUpdated : null;
  const ageMs = primaryLastUpdated ? now.getTime() - new Date(primaryLastUpdated).getTime() : Infinity;
  const isStale = !(ageMs <= STALE_THRESHOLD_MS);

  const { open: marketOpen } = isMarketOpenCorroborated(
    { marketStatus: latestData?.marketStatus, lastUpdated: primaryLastUpdated },
    now
  );

  // Outside trading hours, staleness doesn't mean anything — the primary may
  // legitimately not be writing at all. Leave any existing failsafe state
  // untouched; the next in-hours tick resolves it either way.
  if (!marketOpen) {
    return NextResponse.json({
      success: true,
      action: 'skipped-market-closed',
      isStale,
      marketOpen: false,
    });
  }

  // Right at market open, yesterday's lastUpdated is always many hours old —
  // that's normal (overnight gap), not an outage. Give the primary a grace
  // window to complete its first cycle of the day before judging staleness,
  // so this route's cron (running on the same ~3-minute cadence as
  // stock-sync, ticking at the same moments) doesn't false-alarm every
  // single trading morning at 10:00.
  const MARKET_OPEN_GRACE_MS = 10 * 60 * 1000;
  const bdNow = new Date(now.getTime() + 6 * 60 * 60 * 1000);
  const minutesIntoTradingDay = bdNow.getUTCHours() * 60 + bdNow.getUTCMinutes() - 10 * 60;
  const withinOpenGrace = minutesIntoTradingDay >= 0 && minutesIntoTradingDay * 60 * 1000 < MARKET_OPEN_GRACE_MS;
  if (withinOpenGrace) {
    return NextResponse.json({
      success: true,
      action: 'skipped-market-just-opened',
      isStale,
      marketOpen: true,
    });
  }

  // ── Primary healthy ──────────────────────────────────────────────────────
  if (!isStale) {
    if (status.active) {
      const recoveryHtml = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background: #16a34a; padding: 20px; border-radius: 8px 8px 0 0;">
            <h1 style="color: white; margin: 0;">✅ DSE price scraper recovered</h1>
          </div>
          <div style="background: #f7fafc; padding: 20px; border: 1px solid #e2e8f0;">
            <p style="color: #1a202c;">api/market_sync.py is writing fresh data again as of ${nowIso}.</p>
            <p style="color: #1a202c;">The failsafe has been deactivated. It had been active since ${status.activatedAt ?? 'an earlier check'}.</p>
          </div>
          <div style="background: white; padding: 20px; text-align: center; border: 1px solid #e2e8f0; border-top: none;">
            <a href="${adminPanelLink()}" style="display: inline-block; background: #16a34a; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: bold;">Open Admin Panel</a>
          </div>
        </div>
      `;
      const emailResult = await sendAdminAlertEmail({
        subject: '✅ DSE price scraper recovered — failsafe deactivated',
        html: recoveryHtml,
      });
      if (!emailResult.success) {
        console.error('[price-failsafe-sync] Recovery email failed:', emailResult.error);
      }

      await statusRef.set({ active: false, recoveredAt: nowIso, lastCheckedAt: nowIso }, { merge: true });

      return NextResponse.json({ success: true, action: 'recovered', alertSent: emailResult.success });
    }

    return NextResponse.json({ success: true, action: 'healthy-noop', isStale: false });
  }

  // ── Primary stale during market hours — activate the failsafe ───────────
  console.warn(
    `[price-failsafe-sync] Primary stale (age ${Math.round(ageMs / 60000)}m, lastUpdated=${primaryLastUpdated ?? 'never'}) — trying direct DSE, then lankabd.com failsafe`
  );

  const shouldAlert =
    !status.lastAlertSentAt || now.getTime() - new Date(status.lastAlertSentAt).getTime() > ALERT_COOLDOWN_MS;

  let scrapedStocks: unknown[] | null = null;
  let scrapeError: string | null = null;
  let scrapedSource: 'dse-direct' | 'lankabd-failsafe' = 'lankabd-failsafe';
  let scrapedMarketStatus: string | null = null;

  // Cheapest, most reliable option first: DSE's own feed, fetched from this
  // function. Only if that fails do we try the VPS-hosted lankabd scraper.
  try {
    const direct = await fetchDseDirect();
    scrapedStocks = direct.stocks;
    scrapedSource = 'dse-direct';
    scrapedMarketStatus = direct.marketStatus;
  } catch (err: any) {
    console.warn(`[price-failsafe-sync] ${err.message}; trying lankabd.com failsafe`);
  }

  if (!scrapedStocks) {
    try {
      scrapedStocks = await fetchLankaPrices();
    } catch (err: any) {
      scrapeError = err.message || 'Unknown scrape error';
      console.error('[price-failsafe-sync] lankabd scrape failed:', scrapeError);
    }
  }

  const baseStatus: FailsafeStatus = {
    active: true,
    activatedAt: status.activatedAt ?? nowIso,
    primaryLastUpdated,
    lastCheckedAt: nowIso,
    lastAlertSentAt: status.lastAlertSentAt,
  };

  // Both the primary AND the failsafe are down — the more urgent case. Leave
  // market_info/latest untouched (stale-but-real data beats no data).
  if (!scrapedStocks) {
    let alertSent = false;
    if (shouldAlert) {
      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <div style="background: #dc2626; padding: 20px; border-radius: 8px 8px 0 0;">
            <h1 style="color: white; margin: 0;">🆘 DSE price scraper down — failsafe also failed</h1>
          </div>
          <div style="background: #f7fafc; padding: 20px; border: 1px solid #e2e8f0;">
            <p style="color: #1a202c;">api/market_sync.py hasn't written fresh data since ${primaryLastUpdated ?? 'unknown'} (~${Math.round(ageMs / 60000)} minutes ago), and both the direct DSE fetch and the lankabd.com failsafe just failed too:</p>
            <p style="color: #991b1b; font-family: monospace; background: #fef2f2; padding: 10px; border-radius: 4px;">${scrapeError}</p>
            <p style="color: #1a202c;">Prices shown in the app are currently stale. This needs manual attention.</p>
          </div>
          <div style="background: white; padding: 20px; text-align: center; border: 1px solid #e2e8f0; border-top: none;">
            <a href="${adminPanelLink()}" style="display: inline-block; background: #dc2626; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: bold;">Open Admin Panel</a>
          </div>
        </div>
      `;
      const emailResult = await sendAdminAlertEmail({
        subject: '🆘 DSE price scraper down AND all failsafes failed',
        html,
      });
      alertSent = emailResult.success;
      if (emailResult.success) baseStatus.lastAlertSentAt = nowIso;
      else console.error('[price-failsafe-sync] Dual-failure email failed:', emailResult.error);
    }

    await statusRef.set(baseStatus, { merge: true });

    return NextResponse.json(
      { success: false, action: 'failsafe-scrape-failed', error: scrapeError, alertSent },
      { status: 502 }
    );
  }

  // Failsafe scrape succeeded — write it as the live market data.
  await latestRef.set({
    stocks: scrapedStocks,
    lastUpdated: nowIso,
    totalStocks: scrapedStocks.length,
    marketStatus: scrapedMarketStatus, // null for lankabd: it doesn't publish DSE's open/closed banner
    source: scrapedSource,
    primaryLastUpdated,
  });

  let alertSent = false;
  if (shouldAlert) {
    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #ea580c; padding: 20px; border-radius: 8px 8px 0 0;">
          <h1 style="color: white; margin: 0;">🚨 DSE price scraper down — failsafe active</h1>
        </div>
        <div style="background: #f7fafc; padding: 20px; border: 1px solid #e2e8f0;">
          <p style="color: #1a202c;">api/market_sync.py hasn't written fresh data since ${primaryLastUpdated ?? 'unknown'} (~${Math.round(ageMs / 60000)} minutes ago).</p>
          <p style="color: #1a202c;">The app is now running on ${scrapedSource === 'dse-direct' ? 'a direct DSE fetch from Vercel (the VPS path is not producing data)' : 'the lankabd.com backup source (Scraper B)'} — ${scrapedStocks.length} symbols synced as of ${nowIso}. Trading continues normally on this data, but the primary DSE scraper (dsebd.org) needs to be checked.</p>
          <p style="color: #718096; font-size: 12px;">You'll get another email if this is still ongoing in an hour, and a recovery email once the primary starts writing again.</p>
        </div>
        <div style="background: white; padding: 20px; text-align: center; border: 1px solid #e2e8f0; border-top: none;">
          <a href="${adminPanelLink()}" style="display: inline-block; background: #ea580c; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: bold;">Open Admin Panel</a>
        </div>
      </div>
    `;
    const emailResult = await sendAdminAlertEmail({
      subject: `🚨 DSE price scraper down — ${scrapedSource === 'dse-direct' ? 'direct DSE fallback' : 'lankabd failsafe'} active (${scrapedStocks.length} stocks)`,
      html,
    });
    alertSent = emailResult.success;
    if (emailResult.success) baseStatus.lastAlertSentAt = nowIso;
    else console.error('[price-failsafe-sync] Activation email failed:', emailResult.error);
  }

  await statusRef.set(baseStatus, { merge: true });

  console.log(`[price-failsafe-sync] ✓ Failsafe active — wrote ${scrapedStocks.length} stocks from ${scrapedSource}`);

  return NextResponse.json({
    success: true,
    action: 'failsafe-activated',
    symbolCount: scrapedStocks.length,
    primaryLastUpdated,
    alertSent,
  });
}
