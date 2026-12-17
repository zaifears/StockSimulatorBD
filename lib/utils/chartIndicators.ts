import type { Time } from 'lightweight-charts';

export interface CandlePoint {
  time: string;
  close: number;
}

export interface LinePoint {
  time: Time;
  value: number;
}

export interface HistogramPoint {
  time: Time;
  value: number;
  color: string;
}

export interface BollingerResult {
  upper: LinePoint[];
  middle: LinePoint[];
  lower: LinePoint[];
}

export interface MacdResult {
  macd: LinePoint[];
  signal: LinePoint[];
  histogram: HistogramPoint[];
}

export function computeSMA(candles: CandlePoint[], period: number): LinePoint[] {
  const result: LinePoint[] = [];
  if (candles.length < period || period <= 0) return result;
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].close;
    if (i >= period) sum -= candles[i - period].close;
    if (i >= period - 1) {
      result.push({
        time: candles[i].time as Time,
        value: Number((sum / period).toFixed(2)),
      });
    }
  }
  return result;
}

export function computeEMA(candles: CandlePoint[], period: number): LinePoint[] {
  const result: LinePoint[] = [];
  if (candles.length < period || period <= 0) return result;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += candles[i].close;
  let ema = sum / period;
  result.push({
    time: candles[period - 1].time as Time,
    value: Number(ema.toFixed(2)),
  });
  for (let i = period; i < candles.length; i++) {
    ema = candles[i].close * k + ema * (1 - k);
    result.push({
      time: candles[i].time as Time,
      value: Number(ema.toFixed(2)),
    });
  }
  return result;
}

/**
 * Standard Bollinger Bands (20, 2) using population standard deviation (matches TradingView).
 */
export function computeBollingerBands(
  candles: CandlePoint[],
  period: number = 20,
  stdDevMult: number = 2
): BollingerResult {
  const upper: LinePoint[] = [];
  const middle: LinePoint[] = [];
  const lower: LinePoint[] = [];
  if (candles.length < period || period <= 0) return { upper, middle, lower };

  for (let i = period - 1; i < candles.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += candles[j].close;
    }
    const mean = sum / period;

    let sqDiffSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mean;
      sqDiffSum += diff * diff;
    }
    const stdDev = Math.sqrt(sqDiffSum / period);
    const time = candles[i].time as Time;

    upper.push({ time, value: Number((mean + stdDevMult * stdDev).toFixed(2)) });
    middle.push({ time, value: Number(mean.toFixed(2)) });
    lower.push({ time, value: Number((mean - stdDevMult * stdDev).toFixed(2)) });
  }

  return { upper, middle, lower };
}

/**
 * Wilder's smoothed RSI (14) — matches TradingView's built-in RSI.
 */
export function computeRSI(candles: CandlePoint[], period: number = 14): LinePoint[] {
  const result: LinePoint[] = [];
  if (candles.length <= period || period <= 0) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const change = candles[i].close - candles[i - 1].close;
    if (change > 0) gainSum += change;
    else lossSum += -change;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const toRsi = (g: number, l: number) => {
    if (l === 0) return g === 0 ? 50 : 100;
    const rs = g / l;
    return Number((100 - 100 / (1 + rs)).toFixed(2));
  };

  result.push({
    time: candles[period].time as Time,
    value: toRsi(avgGain, avgLoss),
  });

  for (let i = period + 1; i < candles.length; i++) {
    const change = candles[i].close - candles[i - 1].close;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;

    result.push({
      time: candles[i].time as Time,
      value: toRsi(avgGain, avgLoss),
    });
  }

  return result;
}

/**
 * Standard MACD (12, 26, 9):
 * MACD line = EMA(12) - EMA(26)
 * Signal line = EMA(9) of MACD line
 * Histogram = MACD - Signal
 */
export function computeMACD(
  candles: CandlePoint[],
  fastPeriod: number = 12,
  slowPeriod: number = 26,
  signalPeriod: number = 9
): MacdResult {
  const macd: LinePoint[] = [];
  const signal: LinePoint[] = [];
  const histogram: HistogramPoint[] = [];
  if (candles.length < slowPeriod + signalPeriod) return { macd, signal, histogram };

  const fastEma = computeEMA(candles, fastPeriod);
  const slowEma = computeEMA(candles, slowPeriod);
  const fastByTime = new Map<string, number>(fastEma.map((p) => [p.time as string, p.value]));

  const macdRaw: { time: string; value: number }[] = [];
  for (const s of slowEma) {
    const t = s.time as string;
    const f = fastByTime.get(t);
    if (f !== undefined) {
      const val = Number((f - s.value).toFixed(4));
      macdRaw.push({ time: t, value: val });
      macd.push({ time: s.time, value: val });
    }
  }

  if (macdRaw.length < signalPeriod) return { macd, signal, histogram };

  const k = 2 / (signalPeriod + 1);
  let sum = 0;
  for (let i = 0; i < signalPeriod; i++) sum += macdRaw[i].value;
  let sig = sum / signalPeriod;

  const pushSigAndHist = (idx: number, sigVal: number) => {
    const t = macdRaw[idx].time as Time;
    const roundedSig = Number(sigVal.toFixed(4));
    const histVal = Number((macdRaw[idx].value - roundedSig).toFixed(4));
    signal.push({ time: t, value: roundedSig });
    histogram.push({
      time: t,
      value: histVal,
      color: histVal >= 0 ? 'rgba(38, 166, 154, 0.7)' : 'rgba(239, 83, 80, 0.7)',
    });
  };

  pushSigAndHist(signalPeriod - 1, sig);
  for (let i = signalPeriod; i < macdRaw.length; i++) {
    sig = macdRaw[i].value * k + sig * (1 - k);
    pushSigAndHist(i, sig);
  }

  return { macd, signal, histogram };
}
