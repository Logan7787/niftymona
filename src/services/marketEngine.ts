// ==============================================================================
// Pure Quantitative Market Engine: ATM Calculation, Indicators, Signals, Paper
// Runs directly in browser/client or serverless environment without extra servers
// ==============================================================================

import {
  Candle, Moneyness, OptionType, UnderlyingSnapshot, OptionChainSnapshot,
  OptionChainRow, TechnicalIndicatorData, SignalOutput, SignalRuleResult,
  PaperAccountSummary, PaperTradeOrder
} from '../types/market';

export interface ListedInstrument {
  token: string;
  symbol: string;
  name: string;
  expiry: string; // YYYY-MM-DD
  strike: number;
  lotSize: number;
  instrumentType: 'INDEX' | 'CE' | 'PE';
  exchange: 'NSE' | 'NFO' | 'BSE' | 'BFO';
  tickSize: number;
}

// ------------------------------------------------------------------------------
// 1. Dynamic ATM Strike & Instrument Master Service
// ------------------------------------------------------------------------------
export class InstrumentService {
  private instruments: Map<string, ListedInstrument> = new Map();
  private niftyExpiries: string[] = [];
  private strikesByExpiry: Map<string, number[]> = new Map();

  public static calculateATMStrike(spotPrice: number, availableStrikes: number[]): number {
    if (!availableStrikes || availableStrikes.length === 0) {
      const fallbackInterval = 50;
      return Math.round(spotPrice / fallbackInterval) * fallbackInterval;
    }

    const sorted = [...new Set(availableStrikes)].sort((a, b) => a - b);
    let nearestStrike = sorted[0];
    let minDistance = Math.abs(spotPrice - nearestStrike);

    for (let i = 1; i < sorted.length; i++) {
      const strike = sorted[i];
      const dist = Math.abs(spotPrice - strike);
      if (dist < minDistance) {
        minDistance = dist;
        nearestStrike = strike;
      }
    }
    return nearestStrike;
  }

  public static classifyMoneyness(strike: number, atmStrike: number, optionType: OptionType): Moneyness {
    if (strike === atmStrike) return 'ATM';
    if (optionType === 'CE') {
      return strike < atmStrike ? 'ITM' : 'OTM';
    } else {
      return strike > atmStrike ? 'ITM' : 'OTM';
    }
  }

  public static detectStrikeInterval(strikes: number[]): number {
    if (!strikes || strikes.length < 2) return 50;
    const sorted = [...new Set(strikes)].sort((a, b) => a - b);
    const diffs: number[] = [];
    for (let i = 1; i < Math.min(sorted.length, 10); i++) {
      const diff = sorted[i] - sorted[i - 1];
      if (diff > 0) diffs.push(diff);
    }
    return diffs.length > 0 ? Math.min(...diffs) : 50;
  }

  public static getSelectedStrikesWindow(
    atmStrike: number,
    availableStrikes: number[],
    rangeCount: number = 10
  ): number[] {
    const sorted = [...new Set(availableStrikes)].sort((a, b) => a - b);
    const atmIndex = sorted.indexOf(atmStrike);

    if (atmIndex === -1) {
      let closestIdx = 0;
      let minDiff = Infinity;
      for (let i = 0; i < sorted.length; i++) {
        const diff = Math.abs(sorted[i] - atmStrike);
        if (diff < minDiff) {
          minDiff = diff;
          closestIdx = i;
        }
      }
      const start = Math.max(0, closestIdx - rangeCount);
      const end = Math.min(sorted.length, closestIdx + rangeCount + 1);
      return sorted.slice(start, end);
    }

    const start = Math.max(0, atmIndex - rangeCount);
    const end = Math.min(sorted.length, atmIndex + rangeCount + 1);
    return sorted.slice(start, end);
  }

  public static calculatePCR(totalPe: number, totalCe: number): number {
    if (totalCe <= 0) return 0;
    return Number((totalPe / totalCe).toFixed(3));
  }

  public static calculateMaxPain(rows: Array<{ strike: number; ceOi: number; peOi: number }>): number {
    if (!rows || rows.length === 0) return 0;
    let minTotalLoss = Infinity;
    let maxPainStrike = rows[0].strike;

    for (const testStrike of rows) {
      let cumulativeLoss = 0;
      for (const row of rows) {
        if (testStrike.strike > row.strike) {
          cumulativeLoss += (testStrike.strike - row.strike) * row.ceOi;
        }
        if (testStrike.strike < row.strike) {
          cumulativeLoss += (row.strike - testStrike.strike) * row.peOi;
        }
      }
      if (cumulativeLoss < minTotalLoss) {
        minTotalLoss = cumulativeLoss;
        maxPainStrike = testStrike.strike;
      }
    }
    return maxPainStrike;
  }

  public loadInstruments(list: ListedInstrument[]): void {
    this.instruments.clear();
    const expiriesSet = new Set<string>();
    const strikesMap = new Map<string, Set<number>>();

    for (const inst of list) {
      this.instruments.set(inst.token, inst);
      if (inst.name === 'NIFTY' && inst.expiry) {
        expiriesSet.add(inst.expiry);
        if (!strikesMap.has(inst.expiry)) {
          strikesMap.set(inst.expiry, new Set<number>());
        }
        if (inst.strike > 0) {
          strikesMap.get(inst.expiry)!.add(inst.strike);
        }
      }
    }

    this.niftyExpiries = Array.from(expiriesSet).sort();
    this.strikesByExpiry.clear();
    for (const [exp, strikesSet] of strikesMap.entries()) {
      this.strikesByExpiry.set(exp, Array.from(strikesSet).sort((a, b) => a - b));
    }
  }

  public getAvailableExpiries(): string[] {
    return this.niftyExpiries;
  }

  public getStrikesForExpiry(expiry: string): number[] {
    return this.strikesByExpiry.get(expiry) || [];
  }

  public getInstrument(token: string): ListedInstrument | undefined {
    return this.instruments.get(token);
  }

  public findContract(strike: number, type: 'CE' | 'PE', expiry: string): ListedInstrument | undefined {
    for (const inst of this.instruments.values()) {
      if (inst.strike === strike && inst.instrumentType === type && (!expiry || inst.expiry === expiry)) {
        return inst;
      }
    }
    return undefined;
  }

  public getNiftyLotSize(expiry?: string): number {
    if (expiry && this.strikesByExpiry.has(expiry)) {
      for (const inst of this.instruments.values()) {
        if (inst.name === 'NIFTY' && inst.expiry === expiry && inst.lotSize > 0) {
          return inst.lotSize;
        }
      }
    }
    return 65; // 1 lot = 65 nos (NSE standard)
  }
}

// ------------------------------------------------------------------------------
// 2. Technical Indicators Service
// ------------------------------------------------------------------------------
export class IndicatorService {
  public static calculateEMA(values: number[], period: number): number {
    if (values.length === 0) return 0;
    if (values.length < period) period = values.length;
    const k = 2 / (period + 1);
    let ema = values[0];
    for (let i = 1; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
    }
    return Number(ema.toFixed(2));
  }

  public static calculateRSI(closes: number[], period: number = 14): number {
    if (closes.length <= period) return 50.0;
    let gains = 0;
    let losses = 0;

    for (let i = 1; i <= period; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gains += diff;
      else losses += Math.abs(diff);
    }

    let avgGain = gains / period;
    let avgLoss = losses / period;

    for (let i = period + 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? Math.abs(diff) : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }

    if (avgLoss === 0) return 100.0;
    const rs = avgGain / avgLoss;
    return Number((100 - (100 / (1 + rs))).toFixed(2));
  }

  private static getIstDateKey(ts: string, epochSec: number): string {
    try {
      const d = ts ? new Date(ts) : new Date(epochSec * 1000);
      if (!isNaN(d.getTime())) {
        // Shift UTC by +5:30 to group candles into IST trading sessions
        const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
        return ist.toISOString().slice(0, 10);
      }
    } catch { }
    return '';
  }

  public static getSessionCandles(candles: Candle[]): Candle[] {
    if (candles.length === 0) return [];
    const last = candles[candles.length - 1];
    const latestDay = this.getIstDateKey(last.timestamp, last.time);
    if (!latestDay) return candles;
    const session = candles.filter((c) => this.getIstDateKey(c.timestamp, c.time) === latestDay);
    return session.length > 0 ? session : candles;
  }

  public static calculateVWAP(candles: Candle[]): number {
    if (candles.length === 0) return 0;
    const sessionCandles = this.getSessionCandles(candles);
    let cumVolPrice = 0;
    let cumVol = 0;
    for (const c of sessionCandles) {
      const tp = (c.high + c.low + c.close) / 3;
      const vol = c.volume > 0 ? c.volume : 1;
      cumVolPrice += tp * vol;
      cumVol += vol;
    }
    return cumVol > 0 ? Number((cumVolPrice / cumVol).toFixed(2)) : sessionCandles[sessionCandles.length - 1].close;
  }

  public static calculateMACD(closes: number[]): { macdLine: number; signalLine: number; histogram: number } {
    if (closes.length < 26) return { macdLine: 0, signalLine: 0, histogram: 0 };
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    const k9 = 2 / 10;

    let ema12 = closes[0];
    let ema26 = closes[0];
    const macdSeries: number[] = [];

    for (let i = 0; i < closes.length; i++) {
      const price = closes[i];
      if (i > 0) {
        ema12 = price * k12 + ema12 * (1 - k12);
        ema26 = price * k26 + ema26 * (1 - k26);
      }
      if (i >= 25) {
        macdSeries.push(ema12 - ema26);
      }
    }

    if (macdSeries.length === 0) return { macdLine: 0, signalLine: 0, histogram: 0 };
    let signal = macdSeries[0];
    for (let i = 1; i < macdSeries.length; i++) {
      signal = macdSeries[i] * k9 + signal * (1 - k9);
    }

    const macdLine = macdSeries[macdSeries.length - 1];
    const histogram = macdLine - signal;
    return {
      macdLine: Number(macdLine.toFixed(2)),
      signalLine: Number(signal.toFixed(2)),
      histogram: Number(histogram.toFixed(2)),
    };
  }

  private static normCdf(x: number): number {
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const d = 0.3989423 * Math.exp((-x * x) / 2);
    const prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return x > 0 ? 1 - prob : prob;
  }

  private static normPdf(x: number): number {
    return 0.3989422804014327 * Math.exp(-0.5 * x * x);
  }

  /**
   * Computes Black-Scholes IV (from live LTP if valid) and Delta/Theta/Gamma/Vega.
   */
  public static calculateOptionGreeks(params: {
    spot: number;
    strike: number;
    expiry: string;
    ltp: number;
    optionType: OptionType;
    fallbackIvPercent?: number;
  }): { iv: number; delta: number; theta: number; gamma: number; vega: number } {
    const { spot, strike, expiry, ltp, optionType, fallbackIvPercent = 13.8 } = params;
    const nowMs = Date.now();
    // Expiry close is 15:30 IST (10:00 UTC)
    let expMs = nowMs + 3 * 24 * 3600 * 1000;
    if (expiry) {
      const parsed = Date.parse(`${expiry}T10:00:00.000Z`);
      if (!isNaN(parsed)) expMs = parsed;
    }
    const minYearFraction = 1 / (365 * 24); // >= 1 hour remaining to avoid division by 0
    const T = Math.max(minYearFraction, (expMs - nowMs) / (365 * 24 * 3600 * 1000));
    const r = 0.07; // India 91d T-bill risk-free proxy
    const sqrtT = Math.sqrt(T);

    const bsPrice = (sigma: number) => {
      const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
      const d2 = d1 - sigma * sqrtT;
      const discK = strike * Math.exp(-r * T);
      return optionType === 'CE'
        ? spot * this.normCdf(d1) - discK * this.normCdf(d2)
        : discK * this.normCdf(-d2) - spot * this.normCdf(-d1);
    };

    const intrinsic = optionType === 'CE' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
    let sigma = Math.max(0.05, Math.min(1.2, fallbackIvPercent / 100));

    // Bisection IV solver when LTP has meaningful time value
    if (ltp > intrinsic + 0.5 && spot > 0 && strike > 0) {
      let low = 0.04;
      let high = 1.20;
      const lowPrice = bsPrice(low);
      const highPrice = bsPrice(high);
      if (ltp >= lowPrice && ltp <= highPrice) {
        for (let iter = 0; iter < 18; iter++) {
          const mid = 0.5 * (low + high);
          const p = bsPrice(mid);
          if (p > ltp) high = mid;
          else low = mid;
        }
        sigma = 0.5 * (low + high);
      }
    }

    const d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
    const d2 = d1 - sigma * sqrtT;
    const pdfD1 = this.normPdf(d1);

    const delta = optionType === 'CE' ? this.normCdf(d1) : this.normCdf(d1) - 1;
    const gamma = pdfD1 / (spot * sigma * sqrtT);
    const vega = (spot * pdfD1 * sqrtT) / 100; // per 1% IV change
    const thetaAnnual = optionType === 'CE'
      ? -(spot * pdfD1 * sigma) / (2 * sqrtT) - r * strike * Math.exp(-r * T) * this.normCdf(d2)
      : -(spot * pdfD1 * sigma) / (2 * sqrtT) + r * strike * Math.exp(-r * T) * this.normCdf(-d2);
    const thetaPerDay = thetaAnnual / 365;

    return {
      iv: Number((sigma * 100).toFixed(1)),
      delta: Number(delta.toFixed(3)),
      theta: Number(thetaPerDay.toFixed(2)),
      gamma: Number(gamma.toFixed(5)),
      vega: Number(vega.toFixed(2)),
    };
  }

  public static calculateATR(candles: Candle[], period: number = 14): number {
    if (candles.length < 2) return 0;
    const trs: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;
      const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
      trs.push(tr);
    }
    return this.calculateEMA(trs, period);
  }

  public static calculatePivots(high: number, low: number, close: number) {
    const pp = Number(((high + low + close) / 3).toFixed(2));
    const r1 = Number((2 * pp - low).toFixed(2));
    const s1 = Number((2 * pp - high).toFixed(2));
    const r2 = Number((pp + (high - low)).toFixed(2));
    const s2 = Number((pp - (high - low)).toFixed(2));
    return { pp, r1, s1, r2, s2 };
  }

  public static computeIndicatorSnapshot(
    candles: Candle[],
    timeframe: '1m' | '3m' | '5m' | '15m' = '5m',
    prevClose: number = 0,
    symbol: string = 'NIFTY 50'
  ): TechnicalIndicatorData {
    const closes = candles.map(c => c.close);
    const sessionCandles = this.getSessionCandles(candles);
    const last = candles[candles.length - 1] || { close: prevClose, high: prevClose, low: prevClose };
    const sessionHigh = sessionCandles.length > 0 ? Math.max(...sessionCandles.map(c => c.high)) : last.high;
    const sessionLow = sessionCandles.length > 0 ? Math.min(...sessionCandles.map(c => c.low)) : last.low;
    const openingSlice = sessionCandles.slice(0, 3);
    const openingHigh = openingSlice.length > 0 ? Math.max(...openingSlice.map(c => c.high)) : last.high;
    const openingLow = openingSlice.length > 0 ? Math.min(...openingSlice.map(c => c.low)) : last.low;

    const ema9 = this.calculateEMA(closes, 9);
    const ema20 = this.calculateEMA(closes, 20);
    const ema50 = this.calculateEMA(closes, 50);
    const vwap = this.calculateVWAP(candles);
    const rsi14 = this.calculateRSI(closes, 14);
    const macd = this.calculateMACD(closes);
    const atr14 = this.calculateATR(candles, 14);
    const pivots = this.calculatePivots(sessionHigh, sessionLow, last.close);

    return {
      timeframe,
      candles,
      ema9,
      ema20,
      ema50,
      vwap,
      rsi14,
      macd: {
        macdLine: macd.macdLine,
        signalLine: macd.signalLine,
        histogram: macd.histogram,
      },
      atr14,
      dayHigh: sessionHigh,
      dayLow: sessionLow,
      prevClose,
      openingRange: {
        high: openingHigh,
        low: openingLow,
      },
      support: pivots.s1,
      resistance: pivots.r1,
      sourceInstrument: symbol,
      lastUpdate: new Date().toISOString(),
    };
  }
}

// ------------------------------------------------------------------------------
// 3. Automated Rule-Based Signal Engine
// ------------------------------------------------------------------------------
export class SignalService {
  public static evaluateSignal(input: {
    underlyingPrice: number;
    atmStrike: number;
    expiry: string;
    indicators: TechnicalIndicatorData | null;
    chain: OptionChainSnapshot;
    feedFreshness: 'LIVE' | 'SIMULATED';
  }): SignalOutput {
    const ind = input.indicators;
    const price = input.underlyingPrice;
    const pcr = input.chain.oiPcr || 1.0;
    const ema9 = ind?.ema9 ?? null;
    const ema20 = ind?.ema20 ?? null;
    const vwap = ind?.vwap ?? null;
    const rsi = ind?.rsi14 ?? null;
    const macdHist = ind?.macd?.histogram ?? null;
    const candles = ind?.candles || [];
    const atr = Math.max(18, Math.min(85, ind?.atr14 && ind.atr14 > 0 ? ind.atr14 : price * 0.0013));

    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayIstStr = istNow.toISOString().split('T')[0];
    const istTotalMins = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
    const isLive = input.feedFreshness === 'LIVE';
    const isExpiryToday = Boolean(
      input.expiry === todayIstStr ||
      input.chain.underlying?.nearestExpiry === todayIstStr
    );

    const buildBlockedSignal = (reason: string, inv: string, label = `WAIT (${input.atmStrike} ATM)`): SignalOutput => ({
      id: `sig_${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction: 'NEUTRAL',
      underlyingPrice: price,
      atmStrike: input.atmStrike,
      expiry: input.expiry,
      suggestedContract: label,
      optionType: 'CE',
      contractLtp: 0,
      targetPrice: 0,
      stopLossPrice: 0,
      spotInvalidation: vwap ?? price,
      confidence: 0,
      riskRewardRatio: 'N/A',
      indicators: { ema9, ema20, vwap, rsi, macdHist, pcr },
      rulesPassed: [],
      rulesFailed: [],
      primaryReason: reason,
      invalidatingConditions: inv,
      dataFreshness: isLive ? 'LIVE' : 'SIMULATED',
    });

    if (input.chain.underlying?.marketStatus === 'CLOSED') {
      return buildBlockedSignal(
        'NSE Market is CLOSED (trading hours: 09:15 AM – 03:30 PM IST). Post-market signals & alerts are paused.',
        'Wait for next market open at 09:15 AM IST before entering intraday trades.',
        'MARKET CLOSED'
      );
    }

    if (isLive && istTotalMins >= 9 * 60 + 15 && istTotalMins < 9 * 60 + 25) {
      return buildBlockedSignal(
        'Opening 10-min volatility trap (09:15–09:25 AM IST) — waiting for 5m VWAP stabilization.',
        'Do not trade first 10 minutes; wait until 09:25 AM IST.'
      );
    }

    if (isLive && ((isExpiryToday && istTotalMins >= 14 * 60 + 15) || (!isExpiryToday && istTotalMins >= 14 * 60 + 45))) {
      return buildBlockedSignal(
        isExpiryToday
          ? 'Expiry Day cut-off (after 02:15 PM IST) — extreme gamma/theta crush risk. Buying signals paused.'
          : 'Late session cut-off (after 02:45 PM IST) — fresh option buying signals paused.',
        'Protect capital; avoid late-session option buying whipsaws.',
        'SESSION CUT-OFF'
      );
    }

    if (isExpiryToday && input.chain.maxPainStrike > 0 && Math.abs(price - input.chain.maxPainStrike) <= 45 && atr < 32) {
      return buildBlockedSignal(
        `Expiry Day Max-Pain Pinning Zone (within ±45 pts of ₹${input.chain.maxPainStrike}) — buyer signals locked to avoid whipsaw.`,
        'Wait for clean breakout >50 pts away from Max-Pain with expanding ATR.'
      );
    }

    const vwapDistPct = vwap && vwap > 0 ? Math.abs(price - vwap) / vwap : 0;
    const emaSpreadPct = ema9 && ema20 && price > 0 ? Math.abs(ema9 - ema20) / price : 0;
    const isChoppy = candles.length >= 10 && rsi !== null && rsi >= 46 && rsi <= 54 && vwapDistPct < 0.0007 && emaSpreadPct < 0.00045;
    if (isChoppy) {
      return buildBlockedSignal(
        `Sideways chop detected around VWAP (₹${vwap?.toFixed(0) ?? 0}) — buyer signals paused to prevent theta bleed.`,
        'Wait for clean 5m breakout away from VWAP + EMA9/EMA20 expansion.'
      );
    }

    const bullishRules: SignalRuleResult[] = [
      {
        name: 'EMA Trend Alignment (Bullish)',
        description: 'EMA 9 > EMA 20 and Spot >= EMA 9',
        passed: ema9 != null && ema20 != null ? ema9 > ema20 && price >= ema9 : false,
        actualValue: `Spot: ${price.toFixed(1)}, EMA9: ${ema9 ?? 0}, EMA20: ${ema20 ?? 0}`,
        requiredCondition: 'EMA9 > EMA20 & Spot >= EMA9',
      },
      {
        name: 'VWAP Intraday Bias (Bullish)',
        description: 'Spot price trading above intraday VWAP',
        passed: vwap != null && vwap > 0 ? price > vwap : false,
        actualValue: `Spot: ${price.toFixed(1)}, VWAP: ${vwap ?? 0}`,
        requiredCondition: 'Spot > VWAP',
      },
      {
        name: 'RSI Momentum Zone (Bullish)',
        description: 'RSI in healthy bullish trend zone (51–72)',
        passed: rsi != null ? rsi >= 51 && rsi <= 72 : false,
        actualValue: `RSI(14): ${rsi ?? 50}`,
        requiredCondition: '51 <= RSI <= 72',
      },
      {
        name: 'Put-Call Ratio Support',
        description: 'OI PCR shows put writing floor (>= 1.05)',
        passed: pcr >= 1.05,
        actualValue: `OI PCR: ${pcr}`,
        requiredCondition: 'PCR >= 1.05',
      },
      {
        name: 'MACD Momentum (Bullish)',
        description: 'MACD histogram is positive',
        passed: macdHist != null ? macdHist > 0 : false,
        actualValue: `MACD Hist: ${macdHist ?? 0}`,
        requiredCondition: 'Histogram > 0',
      },
    ];

    const bearishRules: SignalRuleResult[] = [
      {
        name: 'EMA Trend Alignment (Bearish)',
        description: 'EMA 9 < EMA 20 and Spot <= EMA 9',
        passed: ema9 != null && ema20 != null ? ema9 < ema20 && price <= ema9 : false,
        actualValue: `Spot: ${price.toFixed(1)}, EMA9: ${ema9 ?? 0}, EMA20: ${ema20 ?? 0}`,
        requiredCondition: 'EMA9 < EMA20 & Spot <= EMA9',
      },
      {
        name: 'VWAP Intraday Bias (Bearish)',
        description: 'Spot price trading below intraday VWAP',
        passed: vwap != null && vwap > 0 ? price < vwap : false,
        actualValue: `Spot: ${price.toFixed(1)}, VWAP: ${vwap ?? 0}`,
        requiredCondition: 'Spot < VWAP',
      },
      {
        name: 'RSI Momentum Zone (Bearish)',
        description: 'RSI in healthy bearish trend zone (28–49)',
        passed: rsi != null ? rsi >= 28 && rsi <= 49 : false,
        actualValue: `RSI(14): ${rsi ?? 50}`,
        requiredCondition: '28 <= RSI <= 49',
      },
      {
        name: 'Put-Call Ratio Resistance',
        description: 'OI PCR shows call writing ceiling (<= 0.90)',
        passed: pcr <= 0.90,
        actualValue: `OI PCR: ${pcr}`,
        requiredCondition: 'PCR <= 0.90',
      },
      {
        name: 'MACD Momentum (Bearish)',
        description: 'MACD histogram is negative',
        passed: macdHist != null ? macdHist < 0 : false,
        actualValue: `MACD Hist: ${macdHist ?? 0}`,
        requiredCondition: 'Histogram < 0',
      },
    ];

    const bullPassedCount = bullishRules.filter(r => r.passed).length;
    const bearPassedCount = bearishRules.filter(r => r.passed).length;

    let direction: 'BULLISH_BIAS' | 'BEARISH_BIAS' | 'NEUTRAL' | 'WATCHLIST_ALERT' = 'NEUTRAL';
    let activeRules = bullishRules;

    const strictBullAnchor = vwap != null && vwap > 0 && price > vwap && ema9 != null && price >= ema9;
    const strictBearAnchor = vwap != null && vwap > 0 && price < vwap && ema9 != null && price <= ema9;

    if (strictBullAnchor && bullPassedCount >= 4 && bullPassedCount > bearPassedCount) {
      direction = 'BULLISH_BIAS';
      activeRules = bullishRules;
    } else if (strictBearAnchor && bearPassedCount >= 4 && bearPassedCount > bullPassedCount) {
      direction = 'BEARISH_BIAS';
      activeRules = bearishRules;
    } else {
      direction = 'NEUTRAL';
      activeRules = bearPassedCount > bullPassedCount ? bearishRules : bullishRules;
    }

    const rulesPassed = activeRules.filter(r => r.passed);
    const rulesFailed = activeRules.filter(r => !r.passed);

    const recType: OptionType = direction === 'BEARISH_BIAS' ? 'PE' : 'CE';
    // Prefer 1-step ITM if live-quoted, else ATM
    const itmStrike = recType === 'CE' ? input.atmStrike - 50 : input.atmStrike + 50;
    const itmRow = input.chain.rows.find(r => r.strike === itmStrike);
    const atmRow = input.chain.rows.find(r => r.strike === input.atmStrike);
    const useItm = Boolean(
      (recType === 'CE' ? itmRow?.ce?.ltp : itmRow?.pe?.ltp) &&
      (recType === 'CE' ? itmRow!.ce.ltp! > 0 : itmRow!.pe.ltp! > 0)
    );
    const recStrike = useItm ? itmStrike : input.atmStrike;
    const chosenContract = useItm
      ? (recType === 'CE' ? itmRow?.ce : itmRow?.pe)
      : (recType === 'CE' ? atmRow?.ce : atmRow?.pe);

    const liveOptionLtp = Number((chosenContract?.ltp || 0).toFixed(2));
    const delta = Math.max(0.35, Math.min(0.85, Math.abs(chosenContract?.delta || 0.55)));

    let optTarget = 0;
    let optSl = 0;
    let rrText = 'N/A';

    if (liveOptionLtp > 0) {
      const rawSlPts = atr * 1.05 * delta;
      const slPts = Math.min(liveOptionLtp * 0.14, Math.max(liveOptionLtp * 0.08, rawSlPts));
      const t1Pts = Math.max(slPts * 1.5, atr * 1.75 * delta);
      optTarget = Number((liveOptionLtp + t1Pts).toFixed(2));
      optSl = Number(Math.max(0.5, liveOptionLtp - slPts).toFixed(2));
      rrText = `1 : ${(t1Pts / Math.max(0.5, slPts)).toFixed(1)}`;
    }

    const spotInvalidation = vwap && vwap > 0
      ? Number((direction === 'BEARISH_BIAS' ? Math.max(vwap, price + Math.min(30, atr)) : Math.min(vwap, price - Math.min(30, atr))).toFixed(1))
      : Number((direction === 'BEARISH_BIAS' ? price + 25 : price - 25).toFixed(1));

    const suggestedContract = direction === 'NEUTRAL'
      ? `WAIT (${input.atmStrike} ATM)`
      : `NIFTY ${recStrike} ${recType}`;

    const confidence = Math.round((Math.max(bullPassedCount, bearPassedCount) / 5) * 90);

    return {
      id: `sig_${Date.now()}`,
      timestamp: new Date().toISOString(),
      direction,
      underlyingPrice: price,
      atmStrike: recStrike,
      expiry: input.expiry,
      suggestedContract,
      optionType: recType,
      contractLtp: liveOptionLtp,
      targetPrice: optTarget,
      stopLossPrice: optSl,
      spotInvalidation,
      confidence,
      riskRewardRatio: rrText,
      indicators: {
        ema9,
        ema20,
        vwap,
        rsi,
        macdHist,
        pcr,
      },
      rulesPassed,
      rulesFailed,
      primaryReason: direction === 'BULLISH_BIAS'
        ? `Confirmed Bullish setup (${rulesPassed.length}/5 rules passed): Spot above VWAP (₹${vwap?.toFixed(1) ?? 0}) & EMA9 > EMA20.`
        : direction === 'BEARISH_BIAS'
          ? `Confirmed Bearish setup (${rulesPassed.length}/5 rules passed): Spot below VWAP (₹${vwap?.toFixed(1) ?? 0}) & EMA9 < EMA20.`
          : `No-Trade / Chop (${bullPassedCount} Bull / ${bearPassedCount} Bear rules). Wait for clean VWAP + EMA breakout.`,
      invalidatingConditions: direction === 'BEARISH_BIAS'
        ? `Exit PE immediately if NIFTY Spot closes above ₹${spotInvalidation} (VWAP/EMA9 reclaim) or option hits ₹${optSl}.`
        : `Exit CE immediately if NIFTY Spot closes below ₹${spotInvalidation} (VWAP/EMA9 breakdown) or option hits ₹${optSl}.`,
      dataFreshness: input.feedFreshness === 'LIVE' ? 'LIVE' : 'SIMULATED',
    };
  }
}

// ------------------------------------------------------------------------------
// 4. Isolated Paper Trading Service
// ------------------------------------------------------------------------------
export class PaperTradingService {
  private startingCapital: number = 500000;
  private currentCash: number = 500000;
  private openPositions: PaperTradeOrder[] = [];
  private tradeHistory: PaperTradeOrder[] = [];

  constructor() {
    this.loadState();
  }

  private loadState(): void {
    try {
      const saved = localStorage.getItem('nifty_paper_trading');
      if (saved) {
        const parsed = JSON.parse(saved);
        this.startingCapital = parsed.startingCapital ?? 500000;
        this.currentCash = parsed.currentCash ?? 500000;
        this.openPositions = parsed.openPositions ?? [];
        this.tradeHistory = parsed.tradeHistory ?? [];
      }
    } catch { }
  }

  private saveState(): void {
    try {
      const data = {
        startingCapital: this.startingCapital,
        currentCash: this.currentCash,
        openPositions: this.openPositions,
        tradeHistory: this.tradeHistory,
      };
      localStorage.setItem('nifty_paper_trading', JSON.stringify(data));
    } catch { }
  }

  public getAccount(): PaperAccountSummary {
    let totalInvested = 0;
    let openPositionEquity = 0;
    let totalUnrealizedPnl = 0;

    for (const pos of this.openPositions) {
      const cost = pos.entryPrice * pos.totalQuantity;
      const isSell = pos.action === 'SELL';
      const pnl = isSell
        ? (pos.entryPrice - pos.currentLtp) * pos.totalQuantity
        : (pos.currentLtp - pos.entryPrice) * pos.totalQuantity;
      const posValue = isSell
        ? cost + pnl
        : pos.currentLtp * pos.totalQuantity;

      totalInvested += cost;
      openPositionEquity += posValue;
      totalUnrealizedPnl += pnl;
    }

    const totalRealizedPnl = this.tradeHistory.reduce((acc, t) => acc + (t.realizedPnl || 0), 0);
    const winningTrades = this.tradeHistory.filter(t => t.realizedPnl > 0).length;
    const losingTrades = this.tradeHistory.filter(t => t.realizedPnl < 0).length;
    const totalTrades = this.tradeHistory.length;
    const winRatePercent = totalTrades > 0 ? Number(((winningTrades / totalTrades) * 100).toFixed(1)) : 0;

    // Total account portfolio value = Available Cash + Current Mark-to-Market Open Equity
    const totalPortfolioValue = this.currentCash + openPositionEquity;

    // Real max drawdown from equity curve
    let peakEquity = this.startingCapital;
    let runningEquity = this.startingCapital;
    let maxDd = 0;
    for (const trade of this.tradeHistory) {
      runningEquity += trade.realizedPnl || 0;
      if (runningEquity > peakEquity) peakEquity = runningEquity;
      if (peakEquity > 0) {
        const dd = ((peakEquity - runningEquity) / peakEquity) * 100;
        if (dd > maxDd) maxDd = dd;
      }
    }
    if (peakEquity > 0 && totalPortfolioValue < peakEquity) {
      const openDd = ((peakEquity - totalPortfolioValue) / peakEquity) * 100;
      if (openDd > maxDd) maxDd = openDd;
    }

    return {
      startingCapital: this.startingCapital,
      currentCash: Number(this.currentCash.toFixed(2)),
      totalInvested: Number(totalInvested.toFixed(2)),
      currentPortfolioValue: Number(totalPortfolioValue.toFixed(2)),
      totalRealizedPnl: Number(totalRealizedPnl.toFixed(2)),
      totalUnrealizedPnl: Number(totalUnrealizedPnl.toFixed(2)),
      netPnl: Number((totalRealizedPnl + totalUnrealizedPnl).toFixed(2)),
      totalTrades,
      winningTrades,
      losingTrades,
      winRatePercent,
      maxDrawdownPercent: Number(maxDd.toFixed(1)),
      brokeragePerOrder: 20,
      openPositions: this.openPositions,
      tradeHistory: this.tradeHistory.slice(-20),
    };
  }

  public placeOrder(order: any): { success: boolean; message: string; position?: PaperTradeOrder } {
    const lotSize = Number(order.lotSize) || 65; // 1 lot = 65 nos (NSE standard)
    const numLots = Number(order.numLots) || 1;
    const totalQuantity = Number(order.totalQuantity) || lotSize * numLots;
    const entryPrice = Number(order.entryPrice);
    const strikePrice = Number(order.strikePrice);
    const action: 'BUY' | 'SELL' = order.action === 'SELL' ? 'SELL' : 'BUY';

    if (!entryPrice || isNaN(entryPrice) || entryPrice <= 0) {
      return { success: false, message: 'Entry premium must be greater than ₹0' };
    }
    if (!strikePrice || isNaN(strikePrice) || strikePrice <= 0) {
      return { success: false, message: 'Please enter a valid strike price' };
    }
    if (totalQuantity <= 0) {
      return { success: false, message: 'Quantity must be greater than 0' };
    }

    const requiredMargin = entryPrice * totalQuantity;
    const totalDebit = requiredMargin + 20;

    if (totalDebit > this.currentCash) {
      return {
        success: false,
        message: `Insufficient cash: requires ₹${totalDebit.toFixed(2)} (incl. ₹20 brokerage), available ₹${this.currentCash.toFixed(2)}`
      };
    }

    const optType = order.optionType === 'PE' ? 'PE' : 'CE';
    const orderObj: PaperTradeOrder = {
      id: `ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: 'active-user',
      tradingSymbol: order.tradingSymbol || `NIFTY ${strikePrice} ${optType}`,
      instrumentKey: order.instrumentKey || `NIFTY_${strikePrice}_${optType}`,
      strikePrice,
      optionType: optType,
      expiry: order.expiry,
      lotSize,
      numLots,
      totalQuantity,
      action,
      orderStatus: 'FILLED',
      entryPrice,
      currentLtp: entryPrice,
      stopLoss: order.stopLoss ? Number(order.stopLoss) : undefined,
      target: order.target ? Number(order.target) : undefined,
      realizedPnl: 0,
      unrealizedPnl: 0,
      brokeragePaid: 20,
      entryTime: new Date().toISOString(),
      notes: order.notes,
    };

    this.currentCash = Number((this.currentCash - totalDebit).toFixed(2));
    this.openPositions.push(orderObj);
    this.saveState();
    return { success: true, message: `Executed ${action} paper order for ${orderObj.tradingSymbol} (${totalQuantity} qty)`, position: orderObj };
  }

  public closePosition(positionId: string, currentMarketPrice?: number): { success: boolean; message: string } {
    const idx = this.openPositions.findIndex(p => p.id === positionId);
    if (idx === -1) return { success: false, message: 'Position not found' };

    const pos = this.openPositions[idx];
    const exitPrice = (currentMarketPrice && currentMarketPrice > 0) ? currentMarketPrice : pos.currentLtp;
    const isSell = pos.action === 'SELL';
    const grossPnl = isSell
      ? (pos.entryPrice - exitPrice) * pos.totalQuantity
      : (exitPrice - pos.entryPrice) * pos.totalQuantity;
    const pnl = grossPnl - 20;

    // Return blocked margin/cost + net P&L
    const cashReturn = isSell
      ? (pos.entryPrice * pos.totalQuantity) + pnl
      : (exitPrice * pos.totalQuantity) - 20;

    this.currentCash = Number(Math.max(0, this.currentCash + cashReturn).toFixed(2));
    pos.currentLtp = exitPrice;
    pos.exitPrice = exitPrice;
    pos.exitTime = new Date().toISOString();
    pos.realizedPnl = Number(pnl.toFixed(2));
    pos.unrealizedPnl = 0;
    pos.orderStatus = 'CLOSED';

    this.tradeHistory.push(pos);
    this.openPositions.splice(idx, 1);
    this.saveState();
    return { success: true, message: `Closed ${pos.tradingSymbol} (${pos.action}) at ₹${exitPrice.toFixed(2)} (Net P&L: ${pnl >= 0 ? '+' : ''}₹${pnl.toFixed(2)})` };
  }

  public updateMarkToMarket(ltpMap: Map<string, number>): void {
    let changed = false;
    // Snapshot array so closing on SL/Target doesn't skip positions during iteration
    for (const pos of [...this.openPositions]) {
      const normalizedKey = `NIFTY_${pos.strikePrice}_${pos.optionType}`;
      const normalizedSym = `NIFTY ${pos.strikePrice} ${pos.optionType}`;
      const ltp =
        ltpMap.get(pos.instrumentKey) ||
        ltpMap.get(pos.tradingSymbol) ||
        ltpMap.get(normalizedKey) ||
        ltpMap.get(normalizedSym);

      if (ltp && ltp > 0) {
        const isSell = pos.action === 'SELL';
        const pnl = isSell
          ? (pos.entryPrice - ltp) * pos.totalQuantity
          : (ltp - pos.entryPrice) * pos.totalQuantity;

        if (pos.currentLtp !== ltp || pos.unrealizedPnl !== Number(pnl.toFixed(2))) {
          pos.currentLtp = ltp;
          pos.unrealizedPnl = Number(pnl.toFixed(2));
          changed = true;
        }

        const slHit = pos.stopLoss && pos.stopLoss > 0 && (isSell ? ltp >= pos.stopLoss : ltp <= pos.stopLoss);
        const targetHit = pos.target && pos.target > 0 && (isSell ? ltp <= pos.target : ltp >= pos.target);

        if (slHit || targetHit) {
          this.closePosition(pos.id, ltp);
          changed = true;
        }
      }
    }
    if (changed) this.saveState();
  }

  public updateCapital(newCapital: number): { success: boolean; message: string } {
    if (!newCapital || isNaN(newCapital) || newCapital <= 0) {
      return { success: false, message: 'Capital amount must be greater than 0' };
    }
    const delta = newCapital - this.startingCapital;
    this.startingCapital = newCapital;
    this.currentCash = Math.max(0, this.currentCash + delta);
    this.saveState();
    return { success: true, message: `Capital updated to ₹${newCapital.toLocaleString('en-IN')}` };
  }

  public resetAccount(capital?: number): void {
    const targetCapital = (capital && capital > 0) ? capital : this.startingCapital;
    this.startingCapital = targetCapital;
    this.currentCash = targetCapital;
    this.openPositions = [];
    this.tradeHistory = [];
    this.saveState();
  }
}
