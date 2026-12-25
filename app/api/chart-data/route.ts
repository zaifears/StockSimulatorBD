import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebaseAdmin';
import { DSE_COMPANY_NAMES } from '@/lib/dseCompanyNames';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

interface ChartCandle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const DSE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

function buildChartScrapeUrl(symbol: string): string {
  const encoded = encodeURIComponent(symbol);
  const envUrl = process.env.PYTHON_API_URL?.trim();
  if (envUrl) {
    if (envUrl.includes('/dse_chart')) {
      return `${envUrl}?symbol=${encoded}`;
    }
    const cleanBase = envUrl.replace(/\/api\/?$/, '').replace(/\/+$/, '');
    return `${cleanBase}/api/dse_chart?symbol=${encoded}`;
  }
  return `https://dse.shahoriar.bd/api/dse_chart?symbol=${encoded}`;
}

/**
 * Direct fallback parser for DSE's Next.js RSC flight payload on dsebd.org/company/<SYMBOL>.
 * Mirrors api/dse_chart.py so /api/chart-data still succeeds even when the VPS scraper is down.
 */
interface DirectFetchResult {
  candles: ChartCandle[];
  upstreamFailed: boolean;
}

async function fetchChartDirectFromDse(symbol: string): Promise<DirectFetchResult> {
  const baseUrls = ['https://www.dsebd.org/company', 'https://dsebd.org/company'];
  const nextFRe = /self\.__next_f\.push\(\[1,\s*"([\s\S]*?)"\]\)/g;
  const candleRe = /\[\{"t":[^\]]*?"date":"\d{4}-\d{2}-\d{2}"[^\]]*?\}\]/;
  let sawCleanResponse = false;

  for (const baseUrl of baseUrls) {
    try {
      const res = await fetch(`${baseUrl}/${encodeURIComponent(symbol)}`, {
        headers: {
          'User-Agent': DSE_USER_AGENT,
          Referer: 'https://www.dsebd.org/',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 404) {
        sawCleanResponse = true;
        continue;
      }
      if (!res.ok) continue;
      sawCleanResponse = true;
      const html = await res.text();

      let rawCandles: Array<Record<string, unknown>> | null = null;
      const parts: string[] = [];
      let match: RegExpExecArray | null;
      nextFRe.lastIndex = 0;

      while ((match = nextFRe.exec(html)) !== null) {
        const chunk = match[1];
        try {
          const decoded = JSON.parse(`"${chunk}"`) as string;
          parts.push(decoded);
          if (!rawCandles && decoded.includes('"date":"') && decoded.includes('"t":')) {
            const found = decoded.match(candleRe);
            if (found) {
              rawCandles = JSON.parse(found[0]);
              break;
            }
          }
        } catch {
          parts.push(chunk);
        }
      }

      if (!rawCandles) {
        const fullFlight = parts.join('');
        const found = fullFlight.match(candleRe);
        if (found) {
          rawCandles = JSON.parse(found[0]);
        }
      }

      if (!Array.isArray(rawCandles) || rawCandles.length === 0) continue;

      const candles: ChartCandle[] = [];
      for (const item of rawCandles) {
        const date = typeof item.date === 'string' ? item.date : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

        const open = Number(item.open ?? 0) || 0;
        const high = Number(item.high ?? 0) || 0;
        const low = Number(item.low ?? 0) || 0;
        const close = Number(item.price ?? item.close ?? 0) || 0;
        const volume = Math.trunc(Number(item.volume ?? 0) || 0);

        if ((volume <= 0 && open <= 0) || close <= 0) continue;
        candles.push({ date, open, high, low, close, volume });
      }

      if (candles.length > 0) return { candles, upstreamFailed: false };
    } catch {
      // Try next host
    }
  }

  return { candles: [], upstreamFailed: !sawCleanResponse };
}

// Daily OHLCV candles only change once per trading day, so edge + browser caching can be generous.
const CHART_CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=300, s-maxage=1800, stale-while-revalidate=21600',
};

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const DEADLOCK_MS = 20 * 1000;

export async function GET(request: Request) {
  const symbol = new URL(request.url).searchParams.get('symbol')?.trim().toUpperCase();
  if (!symbol) return NextResponse.json({ error: 'Symbol required' }, { status: 400 });

  // 🔒 SEC-004: Strictly validate ticker format (matches lib/dseStocks.ts, including e.g. AMCL(PRAN))
  // and verify presence in authoritative DSE roster
  if (!/^[A-Z0-9().&-]{1,20}$/.test(symbol) || !(symbol in DSE_COMPANY_NAMES)) {
    return NextResponse.json({ error: 'Invalid or unrecognized DSE stock symbol' }, { status: 400 });
  }

  let db, docRef;
  try {
    db = getAdminDb();
    docRef = db.collection('stock_charts').doc(symbol);
  } catch (initError: any) {
    console.error('[Gatekeeper] Firebase init failed:', initError.message);
    return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
  }

  try {
    const docSnap = await docRef.get();
    const now = Date.now();

    let cachedChartData: unknown[] | null = null;
    if (docSnap.exists) {
      const data = docSnap.data()!;
      const hasData = Array.isArray(data.chartData) && data.chartData.length > 0;
      const isStale = !hasData || now - (data.lastUpdated || 0) > SIX_HOURS_MS;
      const isDeadlocked = data.isScraping && now - (data.lockTime || 0) > DEADLOCK_MS;

      if (hasData) cachedChartData = data.chartData;
      if (!isStale) return NextResponse.json(data.chartData, { headers: CHART_CACHE_HEADERS });
      if (data.isScraping && !isDeadlocked && hasData) {
        return NextResponse.json(data.chartData, { headers: CHART_CACHE_HEADERS });
      }
    }

    await docRef.set({ isScraping: true, lockTime: now }, { merge: true });

    try {
      let freshChartData: unknown[] = [];
      let vpsUpstreamFailed = false;

      // 1. Primary: VPS Python scraper
      try {
        const scrapeUrl = buildChartScrapeUrl(symbol);
        const pythonRes = await fetch(scrapeUrl, {
          signal: AbortSignal.timeout(12000),
        });

        if (pythonRes.ok && (pythonRes.headers.get('content-type') || '').includes('application/json')) {
          const parsed = await pythonRes.json();
          if (Array.isArray(parsed) && parsed.length > 0) {
            freshChartData = parsed;
          }
        } else if (pythonRes.status >= 500) {
          vpsUpstreamFailed = true;
        }
      } catch (vpsErr: any) {
        vpsUpstreamFailed = true;
        console.warn(`[Gatekeeper] VPS chart scrape failed for ${symbol}: ${vpsErr.message}`);
      }

      // 2. Secondary fallback: direct DSE scrape from Next.js server
      let directUpstreamFailed = false;
      if (freshChartData.length === 0) {
        const direct = await fetchChartDirectFromDse(symbol);
        freshChartData = direct.candles;
        directUpstreamFailed = direct.upstreamFailed;
      }

      if (freshChartData.length === 0) {
        await docRef.set({ isScraping: false, lockTime: 0 }, { merge: true }).catch(() => {});
        if (cachedChartData) {
          console.warn(
            `[Gatekeeper] Fresh scrape returned empty for ${symbol}; returning cached chart data.`
          );
          return NextResponse.json(cachedChartData, { headers: CHART_CACHE_HEADERS });
        }
        // If both upstreams answered cleanly (e.g. 404 / no chart candles for a thinly traded or delisted symbol),
        // return 404 rather than logging a 500 server error.
        if (!vpsUpstreamFailed && !directUpstreamFailed) {
          return NextResponse.json(
            { error: 'No historical chart data available for this symbol' },
            { status: 404, headers: { 'Cache-Control': 'public, max-age=300, s-maxage=1800' } }
          );
        }
        console.error(`[Gatekeeper] Upstream chart fetch failed for ${symbol}`);
        return NextResponse.json(
          { error: 'Chart data upstream temporarily unavailable' },
          { status: 502 }
        );
      }

      await docRef.set({
        chartData: freshChartData,
        lastUpdated: Date.now(),
        isScraping: false,
        lockTime: 0,
      });

      return NextResponse.json(freshChartData, { headers: CHART_CACHE_HEADERS });
    } catch (scrapeError: any) {
      await docRef.set({ isScraping: false, lockTime: 0 }, { merge: true }).catch(() => {});
      if (cachedChartData) {
        console.warn(
          `[Gatekeeper] Fresh scrape failed for ${symbol} (${scrapeError.message}); returning cached chart data.`
        );
        return NextResponse.json(cachedChartData, { headers: CHART_CACHE_HEADERS });
      }
      throw scrapeError;
    }
  } catch (error: any) {
    console.error('[Gatekeeper] Error:', error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
