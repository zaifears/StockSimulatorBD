// lib/utils/dse30.ts
// Dhaka Stock Exchange DS30 index constituents.
//
// DSE rebalances DS30 semi-annually. Production syncs the live list from DSE's
// official JSON endpoint (/api/live/index-constituents?code=DS30) inside
// app/api/category-sync/route.ts and stores it alongside categories in
// `market_info/categories.ds30`. The static list below is the verified fallback
// used before the first sync or if DSE's endpoint is transiently unreachable.

export const DEFAULT_DSE30_SYMBOLS: readonly string[] = [
  'ACMELAB',
  'BATBC',
  'BEACONPHAR',
  'BRACBANK',
  'BSC',
  'BSCPLC',
  'BSRMLTD',
  'BSRMSTEEL',
  'BXPHARMA',
  'CITYBANK',
  'DELTALIFE',
  'EBL',
  'FINEFOODS',
  'GP',
  'IDLC',
  'JAMUNAOIL',
  'LANKABAFIN',
  'LHB',
  'LOVELLO',
  'MJLBD',
  'MPETROLEUM',
  'OLYMPIC',
  'PADMAOIL',
  'POWERGRID',
  'PRIMEBANK',
  'PUBALIBANK',
  'RENATA',
  'ROBI',
  'SQURPHARMA',
  'WALTONHIL',
] as const;

const DS30_API_URLS = [
  'https://www.dsebd.org/api/live/index-constituents?code=DS30',
  'https://www.dse.com.bd/api/live/index-constituents?code=DS30',
];

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/**
 * Resolve a Firestore-synced DS30 array into an uppercase lookup Set, falling
 * back to DEFAULT_DSE30_SYMBOLS if the synced list is missing or malformed.
 */
export function resolveDs30Set(ds30?: readonly string[] | null): Set<string> {
  if (Array.isArray(ds30) && ds30.length >= 20) {
    return new Set(
      ds30
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().toUpperCase())
    );
  }
  return new Set(DEFAULT_DSE30_SYMBOLS);
}

/**
 * Fetch the live DS30 constituent symbols from DSE's official JSON API.
 * Returns null if the upstream call fails or returns an implausible count
 * (so callers can safely preserve the previously synced list).
 */
export async function fetchDs30Constituents(timeoutMs: number = 10000): Promise<string[] | null> {
  for (const url of DS30_API_URLS) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          Referer: 'https://www.dse.com.bd/indices/DS30',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) continue;

      const data = await res.json();
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      const symbols = Array.from(
        new Set(
          rows
            .map((r: { code?: unknown; symbol?: unknown }) =>
              typeof r?.code === 'string'
                ? r.code.trim().toUpperCase()
                : typeof r?.symbol === 'string'
                  ? r.symbol.trim().toUpperCase()
                  : ''
            )
            .filter((s: string) => /^[A-Z0-9&-]{1,20}$/.test(s))
        )
      ) as string[];

      // DS30 always has ~30 constituents; reject partial/corrupt responses.
      if (symbols.length >= 20 && symbols.length <= 40) {
        symbols.sort();
        return symbols;
      }
    } catch {
      // Try next host
    }
  }
  return null;
}
