import { NextRequest, NextResponse } from 'next/server';
import { parseDseIndexCode, parseDseIndexRange } from '@/lib/dseIndices';

export const dynamic = 'force-dynamic';

const DSE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = parseDseIndexCode(searchParams.get('code'));
  const rawRange = searchParams.get('range');
  const range = rawRange ? parseDseIndexRange(rawRange) : '1M';

  if (!code) {
    return NextResponse.json(
      { error: 'Invalid index code. Expected DSEX, DS30, or DSES.' },
      { status: 400 }
    );
  }

  if (!range) {
    return NextResponse.json(
      { error: 'Invalid range. Expected 1W, 1M, 3M, or 1Y.' },
      { status: 400 }
    );
  }

  const hosts = ['https://www.dsebd.org', 'https://dsebd.org'];
  for (const host of hosts) {
    try {
      const url = `${host}/api/live/index-history?code=${encodeURIComponent(code)}&range=${encodeURIComponent(range)}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': DSE_USER_AGENT,
          Accept: 'application/json',
          Referer: 'https://www.dsebd.org/',
        },
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) continue;

      const data = await res.json();
      if (!data || !Array.isArray(data.points)) continue;

      return NextResponse.json(data, {
        headers: {
          'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=360',
        },
      });
    } catch (err) {
      console.warn(`[index-history] Fetch failed for ${code}/${range} on ${host}:`, err);
    }
  }

  return NextResponse.json(
    { error: 'Unable to retrieve DSE index history right now' },
    { status: 503 }
  );
}
