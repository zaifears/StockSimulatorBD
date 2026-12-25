'use client';

import React, { useEffect, useRef, useState, useMemo } from 'react';
import Link from 'next/link';
import {
  createChart,
  AreaSeries,
  ColorType,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import { ArrowUpRight, ArrowDownRight, RefreshCw, Activity } from 'lucide-react';
import {
  DSE_INDEX_CODES,
  DSE_INDEX_RANGES,
  indexHref,
  type DseIndexCode,
  type DseIndexRange,
} from '@/lib/dseIndices';
import { fetchVpsWithFallback } from '@/lib/vpsClient';

interface RawIndexPoint {
  t: string;
  value: number;
  dayLabel?: string;
}

interface IndexHistoryResponse {
  key: DseIndexCode;
  range: DseIndexRange;
  points: RawIndexPoint[];
  session?: {
    isOpen?: boolean;
    phase?: string;
    date?: string;
    sessionDate?: string;
  };
}

interface LiveIndexSummary {
  key: string;
  value: number;
  change: number;
  percent: number;
  prev?: number;
}

const MONTH_MAP: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

/**
 * Parse DSE's human-formatted point labels into monotonic UTC epoch seconds
 * for Lightweight Charts v5:
 *   - 1W intraday: "20 Dec, 10:00"
 *   - 1M / 3M daily: "25 Nov"
 *   - 1Y daily: "28 Dec '25"
 */
function parseDsePoints(
  rawPoints: RawIndexPoint[],
  anchorDateIso?: string
): { seriesData: Array<{ time: UTCTimestamp; value: number }>; labelByTime: Map<number, string> } {
  const anchorDate = anchorDateIso ? new Date(`${anchorDateIso}T12:00:00Z`) : new Date();
  const anchorYear = Number.isNaN(anchorDate.getTime())
    ? new Date().getUTCFullYear()
    : anchorDate.getUTCFullYear();
  const anchorMonth = Number.isNaN(anchorDate.getTime())
    ? new Date().getUTCMonth()
    : anchorDate.getUTCMonth();

  const parsed: Array<{ time: number; value: number; label: string }> = [];

  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    const val = Number(pt?.value);
    if (!Number.isFinite(val) || !pt?.t) continue;

    const label = pt.t.trim();
    let ts: number | null = null;

    // Pattern 1: "20 Dec, 10:00" (1W intraday)
    const intraday = label.match(/^(\d{1,2})\s+([A-Za-z]{3}),\s*(\d{1,2}):(\d{2})$/);
    if (intraday) {
      const day = parseInt(intraday[1], 10);
      const mon = MONTH_MAP[intraday[2].toLowerCase()];
      const hour = parseInt(intraday[3], 10);
      const min = parseInt(intraday[4], 10);
      if (mon !== undefined) {
        const year = mon > anchorMonth + 1 ? anchorYear - 1 : anchorYear;
        ts = Math.floor(Date.UTC(year, mon, day, hour, min) / 1000);
      }
    }

    // Pattern 2: "28 Dec '25" (1Y daily)
    if (ts === null) {
      const withYear = label.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+'(\d{2})$/);
      if (withYear) {
        const day = parseInt(withYear[1], 10);
        const mon = MONTH_MAP[withYear[2].toLowerCase()];
        const year = 2000 + parseInt(withYear[3], 10);
        if (mon !== undefined) {
          ts = Math.floor(Date.UTC(year, mon, day, 14, 30) / 1000);
        }
      }
    }

    // Pattern 3: "25 Nov" (1M / 3M daily)
    if (ts === null) {
      const dayMon = label.match(/^(\d{1,2})\s+([A-Za-z]{3})$/);
      if (dayMon) {
        const day = parseInt(dayMon[1], 10);
        const mon = MONTH_MAP[dayMon[2].toLowerCase()];
        if (mon !== undefined) {
          const year = mon > anchorMonth + 1 ? anchorYear - 1 : anchorYear;
          ts = Math.floor(Date.UTC(year, mon, day, 14, 30) / 1000);
        }
      }
    }

    if (ts === null) continue;
    parsed.push({ time: ts, value: val, label });
  }

  // Ensure strictly ascending unique timestamps (Lightweight Charts requirement)
  parsed.sort((a, b) => a.time - b.time);
  const seriesData: Array<{ time: UTCTimestamp; value: number }> = [];
  const labelByTime = new Map<number, string>();
  let lastTime = -Infinity;

  for (const item of parsed) {
    const t = item.time <= lastTime ? lastTime + 60 : item.time;
    lastTime = t;
    seriesData.push({ time: t as UTCTimestamp, value: item.value });
    labelByTime.set(t, item.label);
  }

  return { seriesData, labelByTime };
}

function getIsDarkMode(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.classList.contains('dark')) return true;
  if (document.documentElement.classList.contains('light')) return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export default function IndexHistoryChart({ code }: { code: DseIndexCode }) {
  const [range, setRange] = useState<DseIndexRange>('1M');
  const [history, setHistory] = useState<IndexHistoryResponse | null>(null);
  const [liveSummary, setLiveSummary] = useState<LiveIndexSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isDark, setIsDark] = useState(false);
  const [hoverPoint, setHoverPoint] = useState<{ label: string; value: number } | null>(null);

  const cacheRef = useRef<Map<string, IndexHistoryResponse>>(new Map());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);

  // Track theme changes
  useEffect(() => {
    setIsDark(getIsDarkMode());
    const observer = new MutationObserver(() => setIsDark(getIsDarkMode()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMq = () => setIsDark(getIsDarkMode());
    mq?.addEventListener?.('change', onMq);
    return () => {
      observer.disconnect();
      mq?.removeEventListener?.('change', onMq);
    };
  }, []);

  // Fetch live session summary from existing market-overview endpoint
  useEffect(() => {
    let active = true;
    async function loadSummary() {
      try {
        const res = await fetchVpsWithFallback('/api/market_overview', '/api/market-overview');
        if (!res.ok) return;
        const json = await res.json();
        const found = (json?.indices || []).find(
          (item: LiveIndexSummary) => item.key?.toUpperCase() === code
        );
        if (active && found) setLiveSummary(found);
      } catch {
        // Non-fatal: chart still renders from index-history
      }
    }
    loadSummary();
    return () => {
      active = false;
    };
  }, [code]);

  // Fetch historical points for (code, range) with in-memory tab cache
  useEffect(() => {
    let active = true;
    const cacheKey = `${code}:${range}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setHistory(cached);
      setLoading(false);
      setError(null);
      setHoverPoint(null);
      return;
    }

    setLoading(true);
    setError(null);
    setHoverPoint(null);

    fetch(`/api/index-history?code=${encodeURIComponent(code)}&range=${encodeURIComponent(range)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as IndexHistoryResponse;
      })
      .then((json) => {
        if (!active) return;
        cacheRef.current.set(cacheKey, json);
        setHistory(json);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError('Could not load index history right now. Please try again.');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [code, range]);

  const { seriesData, labelByTime } = useMemo(() => {
    if (!history?.points?.length) {
      return { seriesData: [], labelByTime: new Map<number, string>() };
    }
    return parseDsePoints(history.points, history.session?.sessionDate || history.session?.date);
  }, [history]);

  const stats = useMemo(() => {
    if (seriesData.length === 0) return null;
    const first = seriesData[0].value;
    const last = seriesData[seriesData.length - 1].value;
    let high = -Infinity;
    let low = Infinity;
    for (const p of seriesData) {
      if (p.value > high) high = p.value;
      if (p.value < low) low = p.value;
    }
    const change = last - first;
    const changePct = first > 0 ? (change / first) * 100 : 0;
    return { first, last, high, low, change, changePct };
  }, [seriesData]);

  const isRangeUp = (stats?.change ?? 0) >= 0;

  // Render & update Lightweight Charts v5 AreaSeries
  useEffect(() => {
    const el = containerRef.current;
    if (!el || seriesData.length === 0) return;

    const lineColor = isRangeUp ? '#10b981' : '#f43f5e';
    const topColor = isRangeUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(244, 63, 94, 0.26)';
    const bottomColor = isRangeUp ? 'rgba(16, 185, 129, 0.01)' : 'rgba(244, 63, 94, 0.01)';

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight || 280,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: isDark ? '#9ca3af' : '#6b7280',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)' },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)',
        scaleMargins: { top: 0.12, bottom: 0.12 },
      },
      timeScale: {
        borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)',
        timeVisible: range === '1W',
        secondsVisible: false,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: isDark ? 'rgba(148,163,184,0.4)' : 'rgba(100,116,139,0.4)',
          width: 1,
          style: 2,
        },
        horzLine: {
          color: isDark ? 'rgba(148,163,184,0.4)' : 'rgba(100,116,139,0.4)',
          width: 1,
          style: 2,
        },
      },
      localization: {
        timeFormatter: (time: number) => labelByTime.get(Number(time)) ?? '',
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });

    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor,
      topColor,
      bottomColor,
      lineWidth: 2,
      priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
    });

    areaSeries.setData(seriesData);
    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || !param.point) {
        setHoverPoint(null);
        return;
      }
      const dataPoint = param.seriesData.get(areaSeries) as { value?: number } | undefined;
      if (dataPoint && typeof dataPoint.value === 'number') {
        const label = labelByTime.get(Number(param.time)) ?? '';
        setHoverPoint({ label, value: dataPoint.value });
      }
    });

    chartRef.current = chart;
    seriesRef.current = areaSeries;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          chart.applyOptions({
            width: Math.floor(entry.contentRect.width),
            height: Math.floor(entry.contentRect.height) || 280,
          });
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [seriesData, labelByTime, isDark, isRangeUp, range]);

  const displayValue = hoverPoint?.value ?? liveSummary?.value ?? stats?.last ?? null;
  const dayChange = liveSummary?.change ?? null;
  const dayPct = liveSummary?.percent ?? null;
  const isDayUp = (dayChange ?? 0) > 0;
  const isDayDown = (dayChange ?? 0) < 0;

  return (
    <div className="space-y-4">
      {/* Index Switcher Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-gray-100 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800">
          {DSE_INDEX_CODES.map((idxCode) => {
            const active = idxCode === code;
            return (
              <Link
                key={idxCode}
                href={indexHref(idxCode)}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex items-center justify-center min-h-[40px] sm:min-h-[34px] px-4 sm:px-3.5 py-2 sm:py-1.5 rounded-lg text-xs font-extrabold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 active:scale-[0.98] ${
                  active
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-white/70 dark:hover:bg-gray-800/70'
                }`}
              >
                {idxCode}
              </Link>
            );
          })}
        </div>

        {/* Range Switcher */}
        <div
          role="tablist"
          aria-label="Chart timeframe"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-gray-100 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800"
        >
          {DSE_INDEX_RANGES.map((r) => {
            const active = r === range;
            return (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={loading && active}
                onClick={() => setRange(r)}
                className={`inline-flex items-center justify-center min-h-[40px] sm:min-h-[34px] min-w-[44px] sm:min-w-[40px] px-3 py-2 sm:py-1.5 rounded-lg text-xs font-bold font-mono transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 active:scale-[0.98] disabled:opacity-60 ${
                  active
                    ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-xs'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                {r}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Chart Card */}
      <div className="rounded-2xl bg-white dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800 shadow-xs overflow-hidden">
        {/* Live Value & Hover Header */}
        <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3 border-b border-gray-100 dark:border-gray-800/80 flex flex-wrap items-end justify-between gap-3 sm:gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
              <Activity className="w-3.5 h-3.5 text-blue-500" />
              <span>
                {hoverPoint
                  ? `${code} at ${hoverPoint.label}`
                  : history?.session?.isOpen
                    ? `${code} live session`
                    : `${code} last session (${history?.session?.sessionDate || 'DSE'})`}
              </span>
            </div>

            <div className="mt-1 flex flex-wrap items-baseline gap-2.5 sm:gap-3">
              {displayValue !== null ? (
                <span className="text-3xl sm:text-4xl font-black font-mono tabular-nums tracking-tight text-gray-900 dark:text-white">
                  {displayValue.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              ) : (
                <div className="h-9 w-36 rounded-lg bg-gray-100 dark:bg-gray-800 animate-pulse motion-reduce:animate-none" />
              )}

              {!hoverPoint && dayChange !== null && dayPct !== null && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-bold font-mono tabular-nums ${
                    isDayUp
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : isDayDown
                        ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400'
                  }`}
                >
                  {isDayUp && <ArrowUpRight className="w-3.5 h-3.5" />}
                  {isDayDown && <ArrowDownRight className="w-3.5 h-3.5" />}
                  {isDayUp ? '+' : ''}
                  {dayChange.toFixed(2)} ({isDayUp ? '+' : ''}
                  {dayPct.toFixed(2)}%) today
                </span>
              )}
            </div>
          </div>

          {/* Selected Range Summary */}
          {stats && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-mono tabular-nums">
              <div>
                <div className="text-xs text-gray-500 dark:text-gray-400 font-sans font-medium">
                  {range} change
                </div>
                <div
                  className={`font-bold ${
                    isRangeUp
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {isRangeUp ? '+' : ''}
                  {stats.change.toFixed(2)} ({isRangeUp ? '+' : ''}
                  {stats.changePct.toFixed(2)}%)
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500 dark:text-gray-400 font-sans font-medium">
                  {range} high
                </div>
                <div className="font-bold text-gray-900 dark:text-gray-100">
                  {stats.high.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500 dark:text-gray-400 font-sans font-medium">
                  {range} low
                </div>
                <div className="font-bold text-gray-900 dark:text-gray-100">
                  {stats.low.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Chart Canvas Area (fixed height per breakpoint prevents CLS and fits above fold on mobile) */}
        <div className="relative h-[280px] sm:h-[360px] w-full px-2 sm:px-4 py-2">
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-white/60 dark:bg-[#161B22]/60 z-10">
              <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                <RefreshCw className="w-4 h-4 animate-spin motion-reduce:animate-none" />
                Loading {code} ({range})…
              </div>
            </div>
          )}

          {error && !loading ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center px-4">
              <p className="text-sm text-gray-600 dark:text-gray-400">{error}</p>
              <button
                type="button"
                onClick={() => {
                  cacheRef.current.delete(`${code}:${range}`);
                  setRange((r) => r);
                  setLoading(true);
                  setError(null);
                  fetch(`/api/index-history?code=${encodeURIComponent(code)}&range=${encodeURIComponent(range)}`)
                    .then(async (res) => {
                      if (!res.ok) throw new Error(`HTTP ${res.status}`);
                      return (await res.json()) as IndexHistoryResponse;
                    })
                    .then((json) => {
                      cacheRef.current.set(`${code}:${range}`, json);
                      setHistory(json);
                      setLoading(false);
                    })
                    .catch(() => {
                      setError('Could not load index history right now. Please try again.');
                      setLoading(false);
                    });
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 active:scale-[0.98]"
              >
                Retry
              </button>
            </div>
          ) : (
            <div ref={containerRef} className="w-full h-full" />
          )}
        </div>
      </div>
    </div>
  );
}
