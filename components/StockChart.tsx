'use client';

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  createChart,
  createTextWatermark,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  ColorType,
  CrosshairMode,
  type IChartApi,
  type IPaneApi,
  type ISeriesApi,
  type IPriceLine,
  type Time,
} from 'lightweight-charts';
import { useSimulator } from '@/hooks/useSimulator';
import { getDhakaDateKey, isoToDhakaDateKey } from '@/lib/utils/dhakaTime';
import {
  computeSMA,
  computeEMA,
  computeBollingerBands,
  computeRSI,
  computeMACD,
} from '@/lib/utils/chartIndicators';

interface ChartCandle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface ProcessedCandle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  color: string;
  borderColor: string;
  wickColor: string;
}

interface LegendValues {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  changePercent: number;
  sma20?: number;
  ema50?: number;
  bbUpper?: number;
  bbLower?: number;
  rsi14?: number;
  macd?: number;
  macdSignal?: number;
}

type RangeKey = '1M' | '3M' | '6M' | '1Y' | 'ALL';

const RANGES: { key: RangeKey; label: string; months: number | null }[] = [
  { key: '1M', label: '1M', months: 1 },
  { key: '3M', label: '3M', months: 3 },
  { key: '6M', label: '6M', months: 6 },
  { key: '1Y', label: '1Y', months: 12 },
  { key: 'ALL', label: 'ALL', months: null },
];

const UP_COLOR = '#26a69a';
const DOWN_COLOR = '#ef5350';
const UP_VOL_COLOR = 'rgba(38, 166, 154, 0.55)';
const DOWN_VOL_COLOR = 'rgba(239, 83, 80, 0.55)';
const SMA_COLOR = '#f59e0b'; // amber-500
const EMA_COLOR = '#3b82f6'; // blue-500
const BB_COLOR = '#8b5cf6'; // violet-500
const BB_MID_COLOR = 'rgba(139, 92, 246, 0.45)';
const RSI_COLOR = '#a855f7'; // purple-500
const MACD_LINE_COLOR = '#2962ff';
const MACD_SIGNAL_COLOR = '#f97316'; // orange-500
const AVG_BUY_COLOR = '#06b6d4'; // cyan-500

function formatVolume(volume: number): string {
  if (volume >= 1_000_000) return `${(volume / 1_000_000).toFixed(2)}M`;
  if (volume >= 1_000) return `${(volume / 1_000).toFixed(1)}K`;
  return volume.toString();
}

function subtractMonths(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 - months, d));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getThemeOptions(isDark: boolean) {
  return {
    layout: {
      background: { type: ColorType.Solid, color: 'transparent' },
      textColor: isDark ? '#94a3b8' : '#475569',
      fontSize: 12,
      attributionLogo: true,
      panes: {
        separatorColor: isDark ? 'rgba(51, 65, 85, 0.7)' : 'rgba(226, 232, 240, 0.9)',
        separatorHoverColor: isDark ? 'rgba(100, 116, 139, 0.6)' : 'rgba(148, 163, 184, 0.6)',
        enableResize: true,
      },
    },
    grid: {
      vertLines: { color: isDark ? 'rgba(51, 65, 85, 0.35)' : 'rgba(226, 232, 240, 0.7)', style: 1 },
      horzLines: { color: isDark ? 'rgba(51, 65, 85, 0.35)' : 'rgba(226, 232, 240, 0.7)', style: 1 },
    },
    rightPriceScale: {
      borderColor: isDark ? 'rgba(51, 65, 85, 0.7)' : 'rgba(203, 213, 225, 0.9)',
    },
    timeScale: {
      borderColor: isDark ? 'rgba(51, 65, 85, 0.7)' : 'rgba(203, 213, 225, 0.9)',
    },
  };
}

export default function StockChart({ symbol }: { symbol: string }) {
  const { marketInfo, isMarketOpen, simulatorState } = useSimulator();

  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const smaSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const emaSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbUpperSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbMiddleSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bbLowerSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const lastPriceLineRef = useRef<IPriceLine | null>(null);
  const avgBuyPriceLineRef = useRef<IPriceLine | null>(null);

  // Dynamic v5 sub-panes for RSI & MACD
  const rsiPaneRef = useRef<IPaneApi<Time> | null>(null);
  const rsiSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const macdPaneRef = useRef<IPaneApi<Time> | null>(null);
  const macdLineSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const macdSignalSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const macdHistSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);

  const candlesRef = useRef<ProcessedCandle[]>([]);
  const smaMapRef = useRef<Map<string, number>>(new Map());
  const emaMapRef = useRef<Map<string, number>>(new Map());
  const bbUpperMapRef = useRef<Map<string, number>>(new Map());
  const bbLowerMapRef = useRef<Map<string, number>>(new Map());
  const rsiMapRef = useRef<Map<string, number>>(new Map());
  const macdMapRef = useRef<Map<string, number>>(new Map());
  const macdSignalMapRef = useRef<Map<string, number>>(new Map());
  const latestLegendRef = useRef<LegendValues | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [legend, setLegend] = useState<LegendValues | null>(null);
  const [showSma, setShowSma] = useState(true);
  const [showEma, setShowEma] = useState(true);
  const [showBb, setShowBb] = useState(false);
  const [showRsi, setShowRsi] = useState(false);
  const [showMacd, setShowMacd] = useState(false);
  const [showAvgBuy, setShowAvgBuy] = useState(true);
  const [activeRange, setActiveRange] = useState<RangeKey>('6M');
  const [isLivePatched, setIsLivePatched] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  // User's holding avg buy price for this stock (from simulator portfolio)
  const userAvgBuyPrice = useMemo(() => {
    const clean = symbol.trim().toUpperCase();
    const holding = simulatorState.portfolio.find(
      (p) => p.symbol.toUpperCase() === clean && p.quantity > 0 && p.averageBuyPrice > 0
    );
    return holding ? holding.averageBuyPrice : null;
  }, [simulatorState.portfolio, symbol]);

  const applyRange = useCallback((rangeKey: RangeKey, candles?: ProcessedCandle[]) => {
    const chart = chartRef.current;
    const list = candles ?? candlesRef.current;
    if (!chart || list.length === 0) return;

    setActiveRange(rangeKey);
    const rangeDef = RANGES.find((r) => r.key === rangeKey);
    if (!rangeDef || rangeDef.months === null) {
      chart.timeScale().fitContent();
      return;
    }

    const lastDate = list[list.length - 1].time;
    const firstDate = list[0].time;
    const targetFrom = subtractMonths(lastDate, rangeDef.months);
    const clampedFrom = targetFrom < firstDate ? firstDate : targetFrom;

    if (clampedFrom === firstDate) {
      chart.timeScale().fitContent();
    } else {
      try {
        chart.timeScale().setVisibleRange({
          from: clampedFrom as Time,
          to: lastDate as Time,
        });
      } catch {
        chart.timeScale().fitContent();
      }
    }
  }, []);

  // Toggle overlay series visibility without rebuilding the chart
  useEffect(() => {
    smaSeriesRef.current?.applyOptions({ visible: showSma });
  }, [showSma]);

  useEffect(() => {
    emaSeriesRef.current?.applyOptions({ visible: showEma });
  }, [showEma]);

  useEffect(() => {
    bbUpperSeriesRef.current?.applyOptions({ visible: showBb });
    bbMiddleSeriesRef.current?.applyOptions({ visible: showBb });
    bbLowerSeriesRef.current?.applyOptions({ visible: showBb });
  }, [showBb]);

  // Dynamically mount/unmount RSI (14) v5 sub-pane
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || loading) return;

    if (showRsi && !rsiPaneRef.current) {
      const rsiData = computeRSI(candlesRef.current, 14);
      rsiMapRef.current = new Map(rsiData.map((p) => [p.time as string, p.value]));

      const pane = chart.addPane();
      pane.setStretchFactor(0.28);
      const rsiSeries = pane.addSeries(LineSeries, {
        color: RSI_COLOR,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        priceFormat: { type: 'price', precision: 1, minMove: 0.1 },
      });
      rsiSeries.setData(rsiData);
      rsiSeries.createPriceLine({
        price: 70,
        color: 'rgba(239, 83, 80, 0.55)',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: '70',
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: 'rgba(38, 166, 154, 0.55)',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: '30',
      });

      rsiPaneRef.current = pane;
      rsiSeriesRef.current = rsiSeries;
    } else if (!showRsi && rsiPaneRef.current) {
      try {
        chart.removePane(rsiPaneRef.current.paneIndex());
      } catch {
        // Pane already removed during chart teardown
      }
      rsiPaneRef.current = null;
      rsiSeriesRef.current = null;
    }
  }, [showRsi, loading]);

  // Dynamically mount/unmount MACD (12, 26, 9) v5 sub-pane
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || loading) return;

    if (showMacd && !macdPaneRef.current) {
      const macdData = computeMACD(candlesRef.current, 12, 26, 9);
      macdMapRef.current = new Map(macdData.macd.map((p) => [p.time as string, p.value]));
      macdSignalMapRef.current = new Map(macdData.signal.map((p) => [p.time as string, p.value]));

      const pane = chart.addPane();
      pane.setStretchFactor(0.28);

      const histSeries = pane.addSeries(HistogramSeries, {
        priceLineVisible: false,
        lastValueVisible: false,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      });
      histSeries.setData(macdData.histogram);

      const macdLine = pane.addSeries(LineSeries, {
        color: MACD_LINE_COLOR,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: true,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      });
      macdLine.setData(macdData.macd);
      macdLine.createPriceLine({
        price: 0,
        color: 'rgba(148, 163, 184, 0.45)',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: false,
        title: '',
      });

      const signalLine = pane.addSeries(LineSeries, {
        color: MACD_SIGNAL_COLOR,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: true,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      });
      signalLine.setData(macdData.signal);

      macdPaneRef.current = pane;
      macdHistSeriesRef.current = histSeries;
      macdLineSeriesRef.current = macdLine;
      macdSignalSeriesRef.current = signalLine;
    } else if (!showMacd && macdPaneRef.current) {
      try {
        chart.removePane(macdPaneRef.current.paneIndex());
      } catch {
        // Pane already removed during chart teardown
      }
      macdPaneRef.current = null;
      macdHistSeriesRef.current = null;
      macdLineSeriesRef.current = null;
      macdSignalSeriesRef.current = null;
    }
  }, [showMacd, loading]);

  // Sync user's Avg Buy Price line whenever holdings or toggle change
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries || loading) return;

    if (avgBuyPriceLineRef.current) {
      try {
        candleSeries.removePriceLine(avgBuyPriceLineRef.current);
      } catch {
        // Already removed
      }
      avgBuyPriceLineRef.current = null;
    }

    if (showAvgBuy && userAvgBuyPrice != null && userAvgBuyPrice > 0) {
      avgBuyPriceLineRef.current = candleSeries.createPriceLine({
        price: userAvgBuyPrice,
        color: AVG_BUY_COLOR,
        lineWidth: 2,
        lineStyle: 2, // dashed
        axisLabelVisible: true,
        title: 'Avg Buy',
      });
    }
  }, [userAvgBuyPrice, showAvgBuy, loading]);

  // Sync dark/light theme dynamically
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      chartRef.current?.applyOptions(getThemeOptions(e.matches));
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  // Main chart initialization & historical data fetch (Firestore-cached /api/chart-data first)
  useEffect(() => {
    let isMounted = true;
    let resizeObserver: ResizeObserver | null = null;
    setLoading(true);
    setError(null);
    setIsLivePatched(false);

    const initChart = async () => {
      try {
        const encodedSymbol = encodeURIComponent(symbol.trim().toUpperCase());
        const response = await fetch(`/api/chart-data?symbol=${encodedSymbol}`, {
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error('Chart data is temporarily unavailable');

        const raw = await response.json();
        const data: ChartCandle[] = Array.isArray(raw) ? raw : raw.data ?? [];
        if (!isMounted) return;

        // Deduplicate by date and enforce ascending chronological order for Lightweight Charts v5
        const byDate = new Map<string, ChartCandle>();
        for (const d of data) {
          if (d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.close > 0) {
            byDate.set(d.date, d);
          }
        }
        const validData = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
        if (validData.length === 0) throw new Error('No historical data available for this symbol');

        // Sanitize DSE's occasionally-broken high/low against the candle body
        const candleData: ProcessedCandle[] = validData.map((d, index) => {
          const prevClose = index > 0 ? validData[index - 1].close : d.open || d.close;
          const actualOpen = d.open > 0 ? d.open : prevClose;
          const maxBody = Math.max(actualOpen, d.close);
          const minBody = Math.min(actualOpen, d.close);
          const isUp = d.close >= prevClose;
          const trendColor = isUp ? UP_COLOR : DOWN_COLOR;

          return {
            time: d.date,
            open: actualOpen,
            high: d.high > 0 ? Math.max(d.high, maxBody) : maxBody,
            low: d.low > 0 ? Math.min(d.low, minBody) : minBody,
            close: d.close,
            volume: d.volume || 0,
            color: trendColor,
            borderColor: trendColor,
            wickColor: trendColor,
          };
        });

        candlesRef.current = candleData;

        const smaData = computeSMA(candleData, 20);
        const emaData = computeEMA(candleData, 50);
        const bbData = computeBollingerBands(candleData, 20, 2);
        const rsiData = computeRSI(candleData, 14);
        const macdData = computeMACD(candleData, 12, 26, 9);

        smaMapRef.current = new Map(smaData.map((p) => [p.time as string, p.value]));
        emaMapRef.current = new Map(emaData.map((p) => [p.time as string, p.value]));
        bbUpperMapRef.current = new Map(bbData.upper.map((p) => [p.time as string, p.value]));
        bbLowerMapRef.current = new Map(bbData.lower.map((p) => [p.time as string, p.value]));
        rsiMapRef.current = new Map(rsiData.map((p) => [p.time as string, p.value]));
        macdMapRef.current = new Map(macdData.macd.map((p) => [p.time as string, p.value]));
        macdSignalMapRef.current = new Map(macdData.signal.map((p) => [p.time as string, p.value]));

        const volumeData = candleData.map((d) => ({
          time: d.time as Time,
          value: d.volume,
          color: d.color === UP_COLOR ? UP_VOL_COLOR : DOWN_VOL_COLOR,
        }));

        if (!chartContainerRef.current) return;

        const lastCandle = candleData[candleData.length - 1];
        const prevCandle = candleData.length > 1 ? candleData[candleData.length - 2] : lastCandle;
        const initialLegend: LegendValues = {
          date: lastCandle.time,
          open: lastCandle.open,
          high: lastCandle.high,
          low: lastCandle.low,
          close: lastCandle.close,
          volume: lastCandle.volume,
          changePercent: prevCandle.close > 0 ? ((lastCandle.close - prevCandle.close) / prevCandle.close) * 100 : 0,
          sma20: smaMapRef.current.get(lastCandle.time),
          ema50: emaMapRef.current.get(lastCandle.time),
          bbUpper: bbUpperMapRef.current.get(lastCandle.time),
          bbLower: bbLowerMapRef.current.get(lastCandle.time),
          rsi14: rsiMapRef.current.get(lastCandle.time),
          macd: macdMapRef.current.get(lastCandle.time),
          macdSignal: macdSignalMapRef.current.get(lastCandle.time),
        };
        latestLegendRef.current = initialLegend;
        if (isMounted) setLegend(initialLegend);

        const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        const themeOpts = getThemeOptions(isDark);

        const chart = createChart(chartContainerRef.current, {
          ...themeOpts,
          crosshair: {
            mode: CrosshairMode.Normal,
            vertLine: { color: '#64748b', width: 1, style: 3, labelBackgroundColor: '#334155' },
            horzLine: { color: '#64748b', width: 1, style: 3, labelBackgroundColor: '#334155' },
          },
          rightPriceScale: {
            ...themeOpts.rightPriceScale,
            scaleMargins: { top: 0.12, bottom: 0.08 },
          },
          timeScale: {
            ...themeOpts.timeScale,
            timeVisible: false,
            rightOffset: 5,
            barSpacing: 8,
          },
          width: chartContainerRef.current.clientWidth,
          height: chartContainerRef.current.clientHeight,
        });
        chartRef.current = chart;

        // Subtle symbol watermark on main pane (v5 plugin API)
        createTextWatermark(chart.panes()[0], {
          horzAlign: 'center',
          vertAlign: 'center',
          lines: [
            {
              text: symbol.trim().toUpperCase(),
              color: isDark ? 'rgba(148, 163, 184, 0.07)' : 'rgba(100, 116, 139, 0.07)',
              fontSize: 56,
              fontStyle: 'bold',
            },
          ],
        });

        // Pane 0: Candlestick series
        const candleSeries = chart.addSeries(CandlestickSeries, {
          upColor: UP_COLOR,
          downColor: DOWN_COLOR,
          borderVisible: false,
          wickUpColor: UP_COLOR,
          wickDownColor: DOWN_COLOR,
          priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
        });
        candleSeries.setData(
          candleData.map((d) => ({
            time: d.time as Time,
            open: d.open,
            high: d.high,
            low: d.low,
            close: d.close,
            color: d.color,
            borderColor: d.borderColor,
            wickColor: d.wickColor,
          }))
        );
        candleSeriesRef.current = candleSeries;

        lastPriceLineRef.current = candleSeries.createPriceLine({
          price: lastCandle.close,
          color: lastCandle.close >= prevCandle.close ? UP_COLOR : DOWN_COLOR,
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: 'Last',
        });

        // Pane 0: SMA 20 & EMA 50 overlays
        const smaSeries = chart.addSeries(LineSeries, {
          color: SMA_COLOR,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerRadius: 3,
          visible: showSma,
        });
        smaSeries.setData(smaData);
        smaSeriesRef.current = smaSeries;

        const emaSeries = chart.addSeries(LineSeries, {
          color: EMA_COLOR,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerRadius: 3,
          visible: showEma,
        });
        emaSeries.setData(emaData);
        emaSeriesRef.current = emaSeries;

        // Pane 0: Bollinger Bands (20, 2) overlays
        const bbUpper = chart.addSeries(LineSeries, {
          color: BB_COLOR,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: showBb,
        });
        bbUpper.setData(bbData.upper);
        bbUpperSeriesRef.current = bbUpper;

        const bbMiddle = chart.addSeries(LineSeries, {
          color: BB_MID_COLOR,
          lineWidth: 1,
          lineStyle: 2,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: showBb,
        });
        bbMiddle.setData(bbData.middle);
        bbMiddleSeriesRef.current = bbMiddle;

        const bbLower = chart.addSeries(LineSeries, {
          color: BB_COLOR,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          visible: showBb,
        });
        bbLower.setData(bbData.lower);
        bbLowerSeriesRef.current = bbLower;

        // Pane 1: Dedicated v5 Volume sub-pane (zero overlap with candles)
        const volumeSeries = chart.addSeries(
          HistogramSeries,
          {
            priceFormat: { type: 'volume' },
            priceLineVisible: false,
            lastValueVisible: false,
          },
          1
        );
        volumeSeries.setData(volumeData);
        volumeSeriesRef.current = volumeSeries;

        const panes = chart.panes();
        if (panes[1]) {
          panes[1].setStretchFactor(0.22);
        }

        // Default zoom: 6M (or ALL for short histories)
        const defaultRange: RangeKey = candleData.length > 100 ? '6M' : 'ALL';
        applyRange(defaultRange, candleData);

        chart.subscribeCrosshairMove((param) => {
          if (!isMounted) return;
          if (!param.time || !param.seriesData.size) {
            setLegend(latestLegendRef.current);
            return;
          }
          const bar = param.seriesData.get(candleSeries) as
            | { open: number; high: number; low: number; close: number }
            | undefined;
          const vol = param.seriesData.get(volumeSeries) as { value: number } | undefined;
          if (!bar) return;

          const timeKey = param.time as string;
          const list = candlesRef.current;
          const index = list.findIndex((d) => d.time === timeKey);
          const prev = index > 0 ? list[index - 1] : null;
          setLegend({
            date: timeKey,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            volume: vol?.value ?? 0,
            changePercent: prev && prev.close > 0 ? ((bar.close - prev.close) / prev.close) * 100 : 0,
            sma20: smaMapRef.current.get(timeKey),
            ema50: emaMapRef.current.get(timeKey),
            bbUpper: bbUpperMapRef.current.get(timeKey),
            bbLower: bbLowerMapRef.current.get(timeKey),
            rsi14: rsiMapRef.current.get(timeKey),
            macd: macdMapRef.current.get(timeKey),
            macdSignal: macdSignalMapRef.current.get(timeKey),
          });
        });

        setLoading(false);

        resizeObserver = new ResizeObserver((entries) => {
          const entry = entries[0];
          if (!entry || !chartRef.current) return;
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            chartRef.current.applyOptions({ width, height });
          }
        });
        resizeObserver.observe(chartContainerRef.current);
      } catch (err: any) {
        if (isMounted) {
          setError(err?.message || 'Failed to load chart data');
          setLoading(false);
        }
      }
    };

    initChart();

    return () => {
      isMounted = false;
      if (resizeObserver) resizeObserver.disconnect();
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      smaSeriesRef.current = null;
      emaSeriesRef.current = null;
      bbUpperSeriesRef.current = null;
      bbMiddleSeriesRef.current = null;
      bbLowerSeriesRef.current = null;
      lastPriceLineRef.current = null;
      avgBuyPriceLineRef.current = null;
      rsiPaneRef.current = null;
      rsiSeriesRef.current = null;
      macdPaneRef.current = null;
      macdLineSeriesRef.current = null;
      macdSignalSeriesRef.current = null;
      macdHistSeriesRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, retryCount]);

  // Append or update today's live candle & indicators from our live DSE price feed
  useEffect(() => {
    if (loading || !candleSeriesRef.current || !volumeSeriesRef.current) return;
    if (!marketInfo?.stocks?.length || candlesRef.current.length === 0) return;

    const liveStock = marketInfo.stocks.find(
      (s) => s.symbol.toUpperCase() === symbol.trim().toUpperCase()
    );
    if (!liveStock || liveStock.traded === false || !liveStock.ltp || liveStock.ltp <= 0) return;

    const liveDate = marketInfo.lastUpdated
      ? isoToDhakaDateKey(marketInfo.lastUpdated)
      : getDhakaDateKey(0);

    const list = candlesRef.current;
    const last = list[list.length - 1];
    if (!last || liveDate < last.time) return;

    const isSameDay = liveDate === last.time;
    const prevClose = isSameDay
      ? list.length > 1
        ? list[list.length - 2].close
        : liveStock.ycp || last.open
      : last.close;

    const open = isSameDay ? last.open : liveStock.ycp && liveStock.ycp > 0 ? liveStock.ycp : liveStock.ltp;
    const close = liveStock.ltp;
    const rawHigh = Math.max(open, close, liveStock.high || 0, isSameDay ? last.high : 0);
    const lowCandidates = [open, close];
    if (liveStock.low && liveStock.low > 0) lowCandidates.push(liveStock.low);
    if (isSameDay && last.low > 0) lowCandidates.push(last.low);
    const rawLow = Math.min(...lowCandidates);
    const volume = liveStock.volume && liveStock.volume > 0 ? liveStock.volume : isSameDay ? last.volume : 0;

    const isUp = close >= prevClose;
    const trendColor = isUp ? UP_COLOR : DOWN_COLOR;

    const updatedCandle: ProcessedCandle = {
      time: liveDate,
      open,
      high: rawHigh,
      low: rawLow,
      close,
      volume,
      color: trendColor,
      borderColor: trendColor,
      wickColor: trendColor,
    };

    const nextList = isSameDay
      ? [...list.slice(0, -1), updatedCandle]
      : [...list, updatedCandle];
    candlesRef.current = nextList;

    candleSeriesRef.current.update({
      time: liveDate as Time,
      open: updatedCandle.open,
      high: updatedCandle.high,
      low: updatedCandle.low,
      close: updatedCandle.close,
      color: trendColor,
      borderColor: trendColor,
      wickColor: trendColor,
    });

    volumeSeriesRef.current.update({
      time: liveDate as Time,
      value: updatedCandle.volume,
      color: isUp ? UP_VOL_COLOR : DOWN_VOL_COLOR,
    });

    if (lastPriceLineRef.current) {
      lastPriceLineRef.current.applyOptions({
        price: updatedCandle.close,
        color: trendColor,
      });
    }

    // Recompute latest indicator points for today's live candle
    const nextSma = computeSMA(nextList, 20);
    if (nextSma.length > 0 && smaSeriesRef.current) {
      const lastPt = nextSma[nextSma.length - 1];
      smaMapRef.current.set(lastPt.time as string, lastPt.value);
      smaSeriesRef.current.update(lastPt);
    }

    const nextEma = computeEMA(nextList, 50);
    if (nextEma.length > 0 && emaSeriesRef.current) {
      const lastPt = nextEma[nextEma.length - 1];
      emaMapRef.current.set(lastPt.time as string, lastPt.value);
      emaSeriesRef.current.update(lastPt);
    }

    const nextBb = computeBollingerBands(nextList, 20, 2);
    if (nextBb.upper.length > 0) {
      const u = nextBb.upper[nextBb.upper.length - 1];
      const m = nextBb.middle[nextBb.middle.length - 1];
      const l = nextBb.lower[nextBb.lower.length - 1];
      bbUpperMapRef.current.set(u.time as string, u.value);
      bbLowerMapRef.current.set(l.time as string, l.value);
      bbUpperSeriesRef.current?.update(u);
      bbMiddleSeriesRef.current?.update(m);
      bbLowerSeriesRef.current?.update(l);
    }

    const nextRsi = computeRSI(nextList, 14);
    if (nextRsi.length > 0) {
      const lastPt = nextRsi[nextRsi.length - 1];
      rsiMapRef.current.set(lastPt.time as string, lastPt.value);
      rsiSeriesRef.current?.update(lastPt);
    }

    const nextMacd = computeMACD(nextList, 12, 26, 9);
    if (nextMacd.macd.length > 0) {
      const lastM = nextMacd.macd[nextMacd.macd.length - 1];
      macdMapRef.current.set(lastM.time as string, lastM.value);
      macdLineSeriesRef.current?.update(lastM);
    }
    if (nextMacd.signal.length > 0) {
      const lastS = nextMacd.signal[nextMacd.signal.length - 1];
      macdSignalMapRef.current.set(lastS.time as string, lastS.value);
      macdSignalSeriesRef.current?.update(lastS);
    }
    if (nextMacd.histogram.length > 0) {
      macdHistSeriesRef.current?.update(nextMacd.histogram[nextMacd.histogram.length - 1]);
    }

    const nextLegend: LegendValues = {
      date: liveDate,
      open: updatedCandle.open,
      high: updatedCandle.high,
      low: updatedCandle.low,
      close: updatedCandle.close,
      volume: updatedCandle.volume,
      changePercent: prevClose > 0 ? ((updatedCandle.close - prevClose) / prevClose) * 100 : 0,
      sma20: smaMapRef.current.get(liveDate),
      ema50: emaMapRef.current.get(liveDate),
      bbUpper: bbUpperMapRef.current.get(liveDate),
      bbLower: bbLowerMapRef.current.get(liveDate),
      rsi14: rsiMapRef.current.get(liveDate),
      macd: macdMapRef.current.get(liveDate),
      macdSignal: macdSignalMapRef.current.get(liveDate),
    };
    latestLegendRef.current = nextLegend;
    setLegend(nextLegend);
    setIsLivePatched(true);
  }, [marketInfo, symbol, loading]);

  if (error) {
    return (
      <div className="flex h-72 sm:h-96 w-full flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-4 text-center">
        <p className="text-sm text-rose-700 dark:text-rose-400 font-medium">{error}</p>
        <button
          type="button"
          onClick={() => setRetryCount((c) => c + 1)}
          className="rounded-lg bg-slate-900 dark:bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-white dark:text-slate-900 hover:opacity-90 transition-opacity"
        >
          Retry chart
        </button>
      </div>
    );
  }

  const isUp = (legend?.changePercent ?? 0) >= 0;
  const extraPanes = (showRsi ? 1 : 0) + (showMacd ? 1 : 0);
  const canvasHeightClass =
    extraPanes === 2
      ? 'h-[580px] sm:h-[660px] md:h-[700px]'
      : extraPanes === 1
        ? 'h-[480px] sm:h-[560px] md:h-[600px]'
        : 'h-[380px] sm:h-[460px] md:h-[500px]';

  return (
    <div className="relative w-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
      {/* Top Toolbar: Range selector + Indicator toggles */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-slate-800 px-3 py-2 bg-slate-50/70 dark:bg-slate-900/80">
        <div className="flex items-center gap-1" role="group" aria-label="Chart date range">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => applyRange(r.key)}
              disabled={loading}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                activeRange === r.key
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowSma((v) => !v)}
            aria-pressed={showSma}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
              showSma
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            SMA 20
          </button>

          <button
            type="button"
            onClick={() => setShowEma((v) => !v)}
            aria-pressed={showEma}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
              showEma
                ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-blue-500" />
            EMA 50
          </button>

          <button
            type="button"
            onClick={() => setShowBb((v) => !v)}
            aria-pressed={showBb}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
              showBb
                ? 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-violet-500" />
            BB
          </button>

          <button
            type="button"
            onClick={() => setShowRsi((v) => !v)}
            aria-pressed={showRsi}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
              showRsi
                ? 'border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-purple-500" />
            RSI 14
          </button>

          <button
            type="button"
            onClick={() => setShowMacd((v) => !v)}
            aria-pressed={showMacd}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
              showMacd
                ? 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300'
                : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <span className="h-2 w-2 rounded-full bg-orange-500" />
            MACD
          </button>

          {userAvgBuyPrice != null && (
            <button
              type="button"
              onClick={() => setShowAvgBuy((v) => !v)}
              aria-pressed={showAvgBuy}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
                showAvgBuy
                  ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <span className="h-2 w-2 rounded-full bg-cyan-500" />
              Avg ৳{userAvgBuyPrice.toFixed(1)}
            </button>
          )}

          {isLivePatched && isMarketOpen() && (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              LIVE
            </span>
          )}
        </div>
      </div>

      {/* OHLCV + Indicator Legend Strip */}
      {legend && !loading && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 dark:border-slate-800/70 bg-white dark:bg-slate-900 px-3 py-1.5 text-[11px] sm:text-xs font-mono">
          <span className="text-slate-500 dark:text-slate-400 font-sans font-semibold">
            {legend.date}
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            O <b className="text-slate-800 dark:text-slate-100">{legend.open.toFixed(2)}</b>
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            H <b className="text-slate-800 dark:text-slate-100">{legend.high.toFixed(2)}</b>
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            L <b className="text-slate-800 dark:text-slate-100">{legend.low.toFixed(2)}</b>
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            C <b className="text-slate-800 dark:text-slate-100">{legend.close.toFixed(2)}</b>
          </span>
          <span
            className={
              isUp
                ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                : 'text-rose-600 dark:text-rose-400 font-semibold'
            }
          >
            {isUp ? '▲' : '▼'} {Math.abs(legend.changePercent).toFixed(2)}%
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            Vol <b className="text-slate-700 dark:text-slate-300">{formatVolume(legend.volume)}</b>
          </span>
          {showSma && legend.sma20 != null && (
            <span className="text-amber-600 dark:text-amber-400">
              SMA20 <b>{legend.sma20.toFixed(2)}</b>
            </span>
          )}
          {showEma && legend.ema50 != null && (
            <span className="text-blue-600 dark:text-blue-400">
              EMA50 <b>{legend.ema50.toFixed(2)}</b>
            </span>
          )}
          {showBb && legend.bbUpper != null && legend.bbLower != null && (
            <span className="text-violet-600 dark:text-violet-400">
              BB <b>{legend.bbUpper.toFixed(1)}/{legend.bbLower.toFixed(1)}</b>
            </span>
          )}
          {showRsi && legend.rsi14 != null && (
            <span className="text-purple-600 dark:text-purple-400">
              RSI14 <b>{legend.rsi14.toFixed(1)}</b>
            </span>
          )}
          {showMacd && legend.macd != null && (
            <span className="text-orange-600 dark:text-orange-400">
              MACD <b>{legend.macd.toFixed(2)}</b>
              {legend.macdSignal != null ? `/${legend.macdSignal.toFixed(2)}` : ''}
            </span>
          )}
        </div>
      )}

      {/* Chart Canvas Area */}
      <div className="relative w-full">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/70 dark:bg-slate-900/70 backdrop-blur-sm">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-500 border-t-transparent" />
          </div>
        )}
        <div
          ref={chartContainerRef}
          className={`w-full transition-[height] duration-200 ${canvasHeightClass}`}
        />
      </div>
    </div>
  );
}
