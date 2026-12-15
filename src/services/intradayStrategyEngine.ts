// ==============================================================================
// Standalone Pro Intraday Strategy Engine (Read-Only Advisory Lab)
// Completely isolated from existing prediction, signals, and paper-trading state.
// Features:
// 1. 15m + 5m Multi-Timeframe (MTF) Confluence Filter
// 2. Defined-Risk Vertical Debit Spreads (Bull Call & Bear Put Spreads)
// 3. ATM Straddle Expected-Move & Daily Exhaustion Meter
// 4. 3-Step Profit-Lock Ladder & Time-Stop Rules
// 5. Walk-Forward 5m Candle Strategy Replay Backtester
// ==============================================================================

import {
  UnderlyingSnapshot, OptionChainSnapshot, TechnicalIndicatorData,
  OptionChainRow, Candle
} from '../types/market';
import { IndicatorService } from './marketEngine';

export type StrategyStatus = 'TRIGGERED' | 'READY' | 'WAITING' | 'BLOCKED';

export interface ProfitLadder {
  step1Trigger: string;
  step1Rule: string;
  step2Trigger: string;
  step2Rule: string;
  timeStopRule: string;
}

export interface IntradayStrategyIdea {
  id: string;
  name: string;
  subtitle: string;
  status: StrategyStatus;
  bias: 'CALL (CE)' | 'PUT (PE)' | 'NO TRADE';
  recommendedContract: string;
  contractLtp: number | null;
  entryTrigger: string;
  spotStopLoss: string;
  optionStopLoss: number | null;
  optionTarget1: number | null;
  optionTarget2: number | null;
  holdingRule: string;
  whyItWorks: string;
  riskNote: string;
  profitLadder: ProfitLadder;
}

export interface MtfConfluence {
  trend5m: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  trend15m: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  aligned: boolean;
  ema9_15m: number;
  ema20_15m: number;
  rsi15m: number;
  verdictText: string;
}

export interface VerticalSpreadIdea {
  id: string;
  name: string;
  bias: 'BULLISH (CALL SPREAD)' | 'BEARISH (PUT SPREAD)';
  available: boolean;
  buyLegSymbol: string;
  buyLegLtp: number | null;
  sellLegSymbol: string;
  sellLegLtp: number | null;
  spreadWidth: number;
  netDebit: number | null;
  costPerLot: number | null;
  maxLossPerLot: number | null;
  maxProfitPerLot: number | null;
  riskReward: string;
  breakevenSpot: number | null;
  thetaBenefit: string;
}

export interface ExhaustionMeter {
  straddlePremium: number;
  impliedDailyMovePts: number;
  dayRangeUsedPts: number;
  rangeUsedPercent: number;
  isExhausted: boolean;
  statusLabel: string;
}

export interface BacktestTrade {
  timeLabel: string;
  side: 'CE (LONG)' | 'PE (SHORT)';
  entrySpot: number;
  exitSpot: number;
  pointsPnl: number;
  outcome: 'TARGET' | 'STOPLOSS' | 'TIME_EXIT';
}

export interface CandleBacktestSummary {
  candlesAnalyzed: number;
  totalSignals: number;
  wins: number;
  losses: number;
  winRatePercent: number;
  netSpotPoints: number;
  profitFactor: number;
  recentTrades: BacktestTrade[];
}

export interface StrategyLabReport {
  isMarketClosed: boolean;
  isExpiryToday: boolean;
  verdict: 'HIGH PROBABILITY TREND' | 'SELECTIVE SCALP ONLY' | 'NO-TRADE / CHOP ZONE' | 'MARKET CLOSED';
  verdictColor: 'emerald' | 'amber' | 'rose';
  expiryDangerLevel: 'LOW' | 'MODERATE' | 'HIGH (EXPIRY DAY)';
  trendScore: number; // 0 - 100
  chopRisk: 'LOW' | 'MODERATE' | 'HIGH';
  maxPainDistance: number;
  orbHigh: number;
  orbLow: number;
  vwap: number;
  atr: number;
  mtf: MtfConfluence;
  exhaustion: ExhaustionMeter;
  spreads: VerticalSpreadIdea[];
  backtest: CandleBacktestSummary;
  strategies: IntradayStrategyIdea[];
}

function findBestDeepItmContract(
  rows: OptionChainRow[],
  atm: number,
  type: 'CE' | 'PE',
  stepsItm = 2
): { strike: number; ltp: number | null; delta: number; oiChange: number | null; priceChange: number | null } {
  const targetStrike = type === 'CE' ? atm - stepsItm * 50 : atm + stepsItm * 50;
  const exact = rows.find(r => r.strike === targetStrike);
  const fallback = rows.find(r => r.strike === (type === 'CE' ? atm - 50 : atm + 50)) || rows.find(r => r.strike === atm);
  const row = (exact && (type === 'CE' ? exact.ce.ltp : exact.pe.ltp)) ? exact : fallback;
  const c = row ? (type === 'CE' ? row.ce : row.pe) : null;
  return {
    strike: row?.strike || targetStrike,
    ltp: c?.ltp ?? null,
    delta: Math.abs(c?.delta || 0.7),
    oiChange: c?.oiChange ?? null,
    priceChange: c?.change ?? null,
  };
}

function aggregate15mCandles(candles5m: Candle[]): Candle[] {
  if (!candles5m || candles5m.length === 0) return [];
  const buckets = new Map<number, Candle>();
  for (const c of candles5m) {
    const key = Math.floor(c.time / 900) * 900;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        timestamp: c.timestamp,
        time: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function runWalkForwardBacktest(candles: Candle[]): CandleBacktestSummary {
  if (!candles || candles.length < 30) {
    return {
      candlesAnalyzed: candles?.length || 0,
      totalSignals: 0,
      wins: 0,
      losses: 0,
      winRatePercent: 0,
      netSpotPoints: 0,
      profitFactor: 0,
      recentTrades: [],
    };
  }

  const trades: BacktestTrade[] = [];
  let i = 22;
  while (i < candles.length - 4) {
    const slice = candles.slice(0, i + 1);
    const closes = slice.map(c => c.close);
    const ema9 = IndicatorService.calculateEMA(closes, 9);
    const ema20 = IndicatorService.calculateEMA(closes, 20);
    const vwap = IndicatorService.calculateVWAP(slice);
    const rsi = IndicatorService.calculateRSI(closes, 14);
    const atr = Math.max(15, IndicatorService.calculateATR(slice, 14) || 22);
    const bar = slice[slice.length - 1];
    const prev = slice[slice.length - 2];

    const bullTrigger = bar.close > vwap && ema9 > ema20 && bar.close > prev.close && bar.high > prev.high && rsi >= 52 && rsi <= 74;
    const bearTrigger = bar.close < vwap && ema9 < ema20 && bar.close < prev.close && bar.low < prev.low && rsi <= 48 && rsi >= 26;

    if (!bullTrigger && !bearTrigger) {
      i++;
      continue;
    }

    const isLong = bullTrigger;
    const entry = bar.close;
    const slDist = Math.min(40, Math.max(15, atr * 1.05));
    const tgtDist = slDist * 1.75;
    const slPrice = isLong ? entry - slDist : entry + slDist;
    const tgtPrice = isLong ? entry + tgtDist : entry - tgtDist;

    let exitPrice = candles[Math.min(candles.length - 1, i + 10)].close;
    let outcome: BacktestTrade['outcome'] = 'TIME_EXIT';
    let exitIdx = Math.min(candles.length - 1, i + 10);

    for (let j = i + 1; j <= Math.min(candles.length - 1, i + 10); j++) {
      const f = candles[j];
      if (isLong) {
        if (f.low <= slPrice) {
          exitPrice = slPrice;
          outcome = 'STOPLOSS';
          exitIdx = j;
          break;
        }
        if (f.high >= tgtPrice) {
          exitPrice = tgtPrice;
          outcome = 'TARGET';
          exitIdx = j;
          break;
        }
      } else {
        if (f.high >= slPrice) {
          exitPrice = slPrice;
          outcome = 'STOPLOSS';
          exitIdx = j;
          break;
        }
        if (f.low <= tgtPrice) {
          exitPrice = tgtPrice;
          outcome = 'TARGET';
          exitIdx = j;
          break;
        }
      }
    }

    const pnl = Number((isLong ? exitPrice - entry : entry - exitPrice).toFixed(1));
    const timeLabel = new Date(bar.time * 1000).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'Asia/Kolkata',
    });

    trades.push({
      timeLabel,
      side: isLong ? 'CE (LONG)' : 'PE (SHORT)',
      entrySpot: Number(entry.toFixed(1)),
      exitSpot: Number(exitPrice.toFixed(1)),
      pointsPnl: pnl,
      outcome,
    });

    i = exitIdx + 2; // Cooldown before next trade
  }

  const wins = trades.filter(t => t.pointsPnl > 0).length;
  const losses = trades.filter(t => t.pointsPnl <= 0).length;
  const grossWin = trades.filter(t => t.pointsPnl > 0).reduce((a, t) => a + t.pointsPnl, 0);
  const grossLoss = Math.abs(trades.filter(t => t.pointsPnl < 0).reduce((a, t) => a + t.pointsPnl, 0));
  const netSpotPoints = Number(trades.reduce((a, t) => a + t.pointsPnl, 0).toFixed(1));

  return {
    candlesAnalyzed: candles.length,
    totalSignals: trades.length,
    wins,
    losses,
    winRatePercent: trades.length > 0 ? Number(((wins / trades.length) * 100).toFixed(1)) : 0,
    netSpotPoints,
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? 9.9 : 0),
    recentTrades: trades.slice(-6).reverse(),
  };
}

export class IntradayStrategyEngine {
  public static analyze(
    underlying: UnderlyingSnapshot | null,
    chain: OptionChainSnapshot | null,
    indicators: TechnicalIndicatorData | null
  ): StrategyLabReport | null {
    if (!underlying || !chain) return null;

    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayIstStr = istNow.toISOString().split('T')[0];
    const istMins = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();

    const isMarketClosed = underlying.marketStatus === 'CLOSED';
    const isExpiryToday = underlying.nearestExpiry === todayIstStr;
    const spot = underlying.spotPrice;
    const atm = underlying.atmStrike;
    const vwap = indicators?.vwap ?? spot;
    const ema9 = indicators?.ema9 ?? spot;
    const ema20 = indicators?.ema20 ?? spot;
    const ema50 = indicators?.ema50 ?? spot;
    const rsi = indicators?.rsi14 ?? 50;
    const macdHist = indicators?.macd?.histogram ?? 0;
    const atr = Math.max(16, Math.min(85, indicators?.atr14 && indicators.atr14 > 0 ? indicators.atr14 : spot * 0.0013));
    const orbHigh = indicators?.openingRange?.high ?? underlying.high ?? spot;
    const orbLow = indicators?.openingRange?.low ?? underlying.low ?? spot;
    const maxPainDist = chain.maxPainStrike > 0 ? Math.abs(spot - chain.maxPainStrike) : 100;

    // -----------------------------------------------------------------------
    // METHOD 1: 15m + 5m Multi-Timeframe (MTF) Confluence
    // -----------------------------------------------------------------------
    const candles5m = indicators?.candles || [];
    const candles15m = aggregate15mCandles(candles5m);
    const closes15m = candles15m.map(c => c.close);
    const ema9_15m = closes15m.length >= 2 ? IndicatorService.calculateEMA(closes15m, 9) : ema9;
    const ema20_15m = closes15m.length >= 2 ? IndicatorService.calculateEMA(closes15m, 20) : ema20;
    const rsi15m = closes15m.length >= 15 ? IndicatorService.calculateRSI(closes15m, 14) : rsi;

    const trend5m: MtfConfluence['trend5m'] =
      spot > vwap && ema9 > ema20 ? 'BULLISH' : spot < vwap && ema9 < ema20 ? 'BEARISH' : 'NEUTRAL';
    const trend15m: MtfConfluence['trend15m'] =
      spot > ema20_15m && ema9_15m > ema20_15m ? 'BULLISH' : spot < ema20_15m && ema9_15m < ema20_15m ? 'BEARISH' : 'NEUTRAL';
    const mtfAligned = trend5m !== 'NEUTRAL' && trend5m === trend15m;
    const mtfVerdict = mtfAligned
      ? `5m & 15m BOTH ${trend5m} — High-Conviction Multi-Timeframe Alignment`
      : trend5m === 'NEUTRAL' || trend15m === 'NEUTRAL'
        ? `Mixed timeframe structure (5m: ${trend5m}, 15m: ${trend15m}) — Trade small or wait`
        : `CONFLICT WARNING: 5m is ${trend5m} against 15m ${trend15m} — High trap risk!`;

    const mtf: MtfConfluence = {
      trend5m,
      trend15m,
      aligned: mtfAligned,
      ema9_15m,
      ema20_15m,
      rsi15m,
      verdictText: mtfVerdict,
    };

    // -----------------------------------------------------------------------
    // METHOD 3: ATM Straddle Expected-Move & Daily Exhaustion Meter
    // -----------------------------------------------------------------------
    const atmRow = chain.rows.find(r => r.strike === atm);
    const atmCeLtp = atmRow?.ce?.ltp ?? 0;
    const atmPeLtp = atmRow?.pe?.ltp ?? 0;
    const straddlePremium = Number((atmCeLtp + atmPeLtp).toFixed(2));
    const impliedDailyMovePts = Math.max(80, Math.round(straddlePremium > 0 ? straddlePremium * 0.85 : spot * 0.008));
    const dayHighRef = Math.max(underlying.high || spot, indicators?.dayHigh || spot);
    const dayLowRef = Math.min(underlying.low || spot, indicators?.dayLow || spot);
    const dayRangeUsedPts = Number(Math.max(0, dayHighRef - dayLowRef).toFixed(1));
    const rangeUsedPercent = Math.min(150, Math.round((dayRangeUsedPts / impliedDailyMovePts) * 100));
    const isExhausted = rangeUsedPercent >= 85;
    const exhaustion: ExhaustionMeter = {
      straddlePremium,
      impliedDailyMovePts,
      dayRangeUsedPts,
      rangeUsedPercent,
      isExhausted,
      statusLabel: isExhausted
        ? `EXHAUSTED (${rangeUsedPercent}% of expected move done) — Avoid chasing breakouts!`
        : rangeUsedPercent >= 60
          ? `MATURE MOVE (${rangeUsedPercent}% used) — Tighten trailing stops`
          : `FRESH ROOM (${rangeUsedPercent}% used) — Intraday range still open`,
    };

    // -----------------------------------------------------------------------
    // METHOD 2: Defined-Risk Vertical Debit Spreads (Bull Call & Bear Put)
    // -----------------------------------------------------------------------
    const buildSpread = (isBull: boolean): VerticalSpreadIdea => {
      const longStrike = isBull ? atm - 50 : atm + 50;
      const shortStrike = isBull ? atm + 100 : atm - 100;
      const longRow = chain.rows.find(r => r.strike === longStrike);
      const shortRow = chain.rows.find(r => r.strike === shortStrike);
      const buyLtp = isBull ? (longRow?.ce?.ltp ?? null) : (longRow?.pe?.ltp ?? null);
      const sellLtp = isBull ? (shortRow?.ce?.ltp ?? null) : (shortRow?.pe?.ltp ?? null);
      const width = Math.abs(shortStrike - longStrike);
      const available = buyLtp !== null && sellLtp !== null && buyLtp > sellLtp && buyLtp > 0;
      const netDebit = available ? Number((buyLtp! - sellLtp!).toFixed(2)) : null;
      const costPerLot = netDebit !== null ? Math.round(netDebit * 65) : null;
      const maxLossPerLot = costPerLot;
      const maxProfitPts = netDebit !== null ? Math.max(0, width - netDebit) : null;
      const maxProfitPerLot = maxProfitPts !== null ? Math.round(maxProfitPts * 65) : null;
      const rr = netDebit && maxProfitPts ? `1 : ${(maxProfitPts / netDebit).toFixed(1)}` : 'N/A';
      const breakevenSpot = netDebit !== null
        ? Number((isBull ? longStrike + netDebit : longStrike - netDebit).toFixed(1))
        : null;

      return {
        id: isBull ? 'bull-call-spread' : 'bear-put-spread',
        name: isBull ? 'Bull Call Debit Spread' : 'Bear Put Debit Spread',
        bias: isBull ? 'BULLISH (CALL SPREAD)' : 'BEARISH (PUT SPREAD)',
        available,
        buyLegSymbol: `BUY NIFTY ${longStrike} ${isBull ? 'CE' : 'PE'}`,
        buyLegLtp: buyLtp,
        sellLegSymbol: `SELL NIFTY ${shortStrike} ${isBull ? 'CE' : 'PE'}`,
        sellLegLtp: sellLtp,
        spreadWidth: width,
        netDebit,
        costPerLot,
        maxLossPerLot,
        maxProfitPerLot,
        riskReward: rr,
        breakevenSpot,
        thetaBenefit: sellLtp && buyLtp ? `Short leg offsets ${Math.round((sellLtp / buyLtp) * 100)}% of cost & theta decay` : 'Defined max loss',
      };
    };
    const spreads: VerticalSpreadIdea[] = [buildSpread(true), buildSpread(false)];

    // -----------------------------------------------------------------------
    // Trend & Chop scoring + Strategies with 3-Step Profit Ladder
    // -----------------------------------------------------------------------
    const vwapDistPct = vwap > 0 ? Math.abs(spot - vwap) / vwap : 0;
    const emaSpreadPct = spot > 0 ? Math.abs(ema9 - ema20) / spot : 0;
    const isChop = rsi >= 46 && rsi <= 54 && vwapDistPct < 0.0008 && emaSpreadPct < 0.0005;
    const chopRisk: 'LOW' | 'MODERATE' | 'HIGH' = isChop ? 'HIGH' : vwapDistPct < 0.0012 ? 'MODERATE' : 'LOW';

    const bullAlign = (spot > vwap ? 25 : 0) + (ema9 > ema20 ? 25 : 0) + (ema20 > ema50 ? 15 : 0) + (macdHist > 0 ? 15 : 0) + (rsi >= 52 && rsi <= 72 ? 20 : 0);
    const bearAlign = (spot < vwap ? 25 : 0) + (ema9 < ema20 ? 25 : 0) + (ema20 < ema50 ? 15 : 0) + (macdHist < 0 ? 15 : 0) + (rsi <= 48 && rsi >= 28 ? 20 : 0);
    const trendScore = Math.max(bullAlign, bearAlign);

    let verdict: StrategyLabReport['verdict'] = 'SELECTIVE SCALP ONLY';
    let verdictColor: StrategyLabReport['verdictColor'] = 'amber';
    if (isMarketClosed) {
      verdict = 'MARKET CLOSED';
      verdictColor = 'amber';
    } else if (isChop || (isExpiryToday && maxPainDist <= 35 && atr < 28)) {
      verdict = 'NO-TRADE / CHOP ZONE';
      verdictColor = 'rose';
    } else if (trendScore >= 75 && mtfAligned && !isExhausted) {
      verdict = 'HIGH PROBABILITY TREND';
      verdictColor = 'emerald';
    }

    const expiryDangerLevel: StrategyLabReport['expiryDangerLevel'] = isExpiryToday
      ? 'HIGH (EXPIRY DAY)'
      : maxPainDist <= 40 ? 'MODERATE' : 'LOW';

    const deepBull = findBestDeepItmContract(chain.rows, atm, 'CE', 2);
    const deepBear = findBestDeepItmContract(chain.rows, atm, 'PE', 2);

    const buildTargets = (ltp: number | null, delta: number, slMaxPct = 0.10) => {
      if (!ltp || ltp <= 0) return { sl: null, t1: null, t2: null, ladder: defaultLadder(null, null) };
      const slPts = Math.min(ltp * slMaxPct, Math.max(ltp * 0.07, atr * 0.9 * delta));
      const t1Pts = Math.max(slPts * 1.6, atr * 1.6 * delta);
      const t2Pts = Math.max(t1Pts * 1.6, atr * 2.8 * delta);
      const sl = Number(Math.max(0.5, ltp - slPts).toFixed(2));
      const t1 = Number((ltp + t1Pts).toFixed(2));
      const t2 = Number((ltp + t2Pts).toFixed(2));
      return { sl, t1, t2, ladder: defaultLadder(ltp, t1) };
    };

    const defaultLadder = (ltp: number | null, t1: number | null): ProfitLadder => ({
      step1Trigger: ltp ? `At +10% (₹${(ltp * 1.1).toFixed(1)})` : 'At +10% Gain',
      step1Rule: ltp ? `Move SL up to -4% (₹${(ltp * 0.96).toFixed(1)}) to cut risk in half` : 'Tighten SL to -4% (half risk)',
      step2Trigger: t1 ? `At Target 1 (₹${t1.toFixed(1)})` : 'At Target 1',
      step2Rule: ltp ? `Book 60% qty & move remaining SL to Cost (₹${ltp.toFixed(1)})` : 'Book 60% & trail SL to Breakeven',
      timeStopRule: isExpiryToday
        ? '20-Min Expiry Time-Stop: Exit flat if option stalls < +8% after 20 mins'
        : '30-Min Time-Stop: Exit flat if trade stalls without VWAP expansion',
    });

    const strategies: IntradayStrategyIdea[] = [];

    // 1. 15-Minute Opening Range Breakout (ORB) + MTF + VWAP
    const orbBullBreak = spot > orbHigh && spot > vwap && ema9 > ema20 && macdHist > 0 && mtfAligned && !isExhausted;
    const orbBearBreak = spot < orbLow && spot < vwap && ema9 < ema20 && macdHist < 0 && mtfAligned && !isExhausted;
    const orbPick = orbBearBreak ? deepBear : deepBull;
    const orbLevels = buildTargets(orbPick.ltp, orbPick.delta, isExpiryToday ? 0.09 : 0.11);
    const orbAfter930 = istMins >= 9 * 60 + 30 || isMarketClosed;
    strategies.push({
      id: 'orb-vwap',
      name: '1. 15m ORB + MTF Confluence',
      subtitle: 'Waits past 9:30 AM opening chaos; requires 5m + 15m agreement & fresh daily range',
      status: isMarketClosed || isExhausted ? 'BLOCKED' : !orbAfter930 ? 'WAITING' : (orbBullBreak || orbBearBreak) ? 'TRIGGERED' : 'WAITING',
      bias: orbBullBreak ? 'CALL (CE)' : orbBearBreak ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: (orbBullBreak || orbBearBreak) ? `NIFTY ${orbPick.strike} ${orbBearBreak ? 'PE' : 'CE'} (Deep ITM)` : 'Wait for ORB + MTF Alignment',
      contractLtp: (orbBullBreak || orbBearBreak) ? orbPick.ltp : null,
      entryTrigger: `5m close above ORB High (₹${orbHigh.toFixed(0)}) + 15m Bullish for CE, or below ORB Low (₹${orbLow.toFixed(0)}) + 15m Bearish for PE`,
      spotStopLoss: orbBearBreak ? `Close above ₹${Math.min(vwap, orbLow + atr).toFixed(1)}` : `Close below ₹${Math.max(vwap, orbHigh - atr).toFixed(1)}`,
      optionStopLoss: orbLevels.sl,
      optionTarget1: orbLevels.t1,
      optionTarget2: orbLevels.t2,
      holdingRule: 'Follow 3-step profit ladder; hard intraday exit by 2:45 PM',
      whyItWorks: 'Filters false 5m breakouts using 15m trend + straddle exhaustion guard.',
      riskNote: isExhausted ? 'Blocked: >85% of expected daily move already consumed.' : 'Skip if spot immediately hits an OI resistance/support wall.',
      profitLadder: orbLevels.ladder,
    });

    // 2. VWAP + EMA9 Pullback Continuation
    const bullPullback = ema9 > ema20 && spot >= vwap && Math.abs(spot - Math.max(vwap, ema9)) <= atr * 0.85 && rsi >= 50 && rsi <= 64 && mtf.trend15m === 'BULLISH';
    const bearPullback = ema9 < ema20 && spot <= vwap && Math.abs(spot - Math.min(vwap, ema9)) <= atr * 0.85 && rsi <= 50 && rsi >= 36 && mtf.trend15m === 'BEARISH';
    const pbPick = bearPullback ? deepBear : deepBull;
    const pbLevels = buildTargets(pbPick.ltp, pbPick.delta, 0.09);
    strategies.push({
      id: 'vwap-pullback',
      name: '2. VWAP / EMA9 Pullback Rider (MTF)',
      subtitle: 'Enters on controlled pullbacks aligned with 15m trend instead of chasing spikes',
      status: isMarketClosed || isChop ? 'BLOCKED' : (bullPullback || bearPullback) ? 'TRIGGERED' : (mtfAligned && trendScore >= 65) ? 'READY' : 'WAITING',
      bias: bullPullback || (mtf.trend15m === 'BULLISH' && bullAlign >= 65) ? 'CALL (CE)' : bearPullback || (mtf.trend15m === 'BEARISH' && bearAlign >= 65) ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: `NIFTY ${pbPick.strike} ${bearPullback || mtf.trend15m === 'BEARISH' ? 'PE' : 'CE'} (Deep ITM)`,
      contractLtp: pbPick.ltp,
      entryTrigger: `Pullback within ±${Math.round(atr * 0.8)} pts of VWAP (₹${vwap.toFixed(0)}) / EMA9 (₹${ema9.toFixed(0)}) with 15m trend intact`,
      spotStopLoss: (bearPullback || mtf.trend15m === 'BEARISH') ? `Close above VWAP ₹${(vwap + 12).toFixed(0)}` : `Close below VWAP ₹${(vwap - 12).toFixed(0)}`,
      optionStopLoss: pbLevels.sl,
      optionTarget1: pbLevels.t1,
      optionTarget2: pbLevels.t2,
      holdingRule: 'Tight 7–9% SL right next to institutional VWAP level',
      whyItWorks: 'Prevents buying tops or selling bottoms — dramatically cuts sudden SL hits.',
      riskNote: 'Abort immediately if a 5m candle closes cleanly across BOTH VWAP and EMA20.',
      profitLadder: pbLevels.ladder,
    });

    // 3. Expiry-Day Deep-ITM & Max-Pain Pin Shield
    const expiryPinned = isExpiryToday && maxPainDist <= 40 && atr < 30;
    const expBiasBear = spot < vwap && ema9 < ema20 && mtf.trend15m !== 'BULLISH';
    const expBiasBull = spot > vwap && ema9 > ema20 && mtf.trend15m !== 'BEARISH';
    const expPick = expBiasBear ? deepBear : deepBull;
    const expLevels = buildTargets(expPick.ltp, expPick.delta, 0.085);
    strategies.push({
      id: 'expiry-shield',
      name: '3. Expiry-Day Deep-ITM & Spread Shield',
      subtitle: 'Tuesday expiry protocol: Deep ITM or Vertical Spreads only; zero ATM afternoon traps',
      status: isMarketClosed || expiryPinned ? 'BLOCKED' : (isExpiryToday && (expBiasBull || expBiasBear) && trendScore >= 75 && mtfAligned) ? 'READY' : isExpiryToday ? 'WAITING' : 'READY',
      bias: expiryPinned ? 'NO TRADE' : expBiasBull ? 'CALL (CE)' : expBiasBear ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: expiryPinned ? 'PIN ZONE — STAY IN CASH' : `NIFTY ${expPick.strike} ${expBiasBear ? 'PE' : 'CE'} (or Debit Spread)`,
      contractLtp: expiryPinned ? null : expPick.ltp,
      entryTrigger: isExpiryToday
        ? `Trade 1 lot before 2:15 PM IST when Spot > 40 pts from Max Pain (₹${chain.maxPainStrike}) — or use Vertical Spread below`
        : `Active on Expiry Day; currently ${Math.round(maxPainDist)} pts from Max Pain (₹${chain.maxPainStrike})`,
      spotStopLoss: expBiasBear ? `Close above ₹${(ema9 + 10).toFixed(0)}` : `Close below ₹${(ema9 - 10).toFixed(0)}`,
      optionStopLoss: expLevels.sl,
      optionTarget1: expLevels.t1,
      optionTarget2: expLevels.t2,
      holdingRule: '20-min expiry time-stop; never average down losing expiry options',
      whyItWorks: 'Eliminates expiry ATM theta crush and Max-Pain writer pinning.',
      riskNote: 'Prefer the Bull Call / Bear Put Debit Spread below on expiry afternoon.',
      profitLadder: expLevels.ladder,
    });

    // 4. OI Wall Short-Covering Squeeze Detector
    const nearCeWall = chain.resistanceStrike > 0 && chain.resistanceStrike - spot <= atr * 1.5 && chain.resistanceStrike - spot >= -25;
    const nearPeWall = chain.supportStrike > 0 && spot - chain.supportStrike <= atr * 1.5 && spot - chain.supportStrike >= -25;
    const ceShortCovering = (deepBull.priceChange || 0) > 0 && (deepBull.oiChange || 0) < 0;
    const peShortCovering = (deepBear.priceChange || 0) > 0 && (deepBear.oiChange || 0) < 0;
    const squeezeBull = nearCeWall && spot > vwap && (ceShortCovering || chain.volumePcr >= 1.15);
    const squeezeBear = nearPeWall && spot < vwap && (peShortCovering || chain.volumePcr <= 0.85);
    const sqPick = squeezeBear ? deepBear : deepBull;
    const sqLevels = buildTargets(sqPick.ltp, sqPick.delta, 0.10);
    strategies.push({
      id: 'oi-squeeze',
      name: '4. OI Wall Short-Covering Squeeze',
      subtitle: 'Detects option writers trapped near major Call/Put OI resistance walls',
      status: isMarketClosed ? 'BLOCKED' : (squeezeBull || squeezeBear) ? 'TRIGGERED' : (nearCeWall || nearPeWall) ? 'READY' : 'WAITING',
      bias: squeezeBull ? 'CALL (CE)' : squeezeBear ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: `NIFTY ${sqPick.strike} ${squeezeBear ? 'PE' : 'CE'}`,
      contractLtp: sqPick.ltp,
      entryTrigger: `Spot breaking Call OI wall ₹${chain.resistanceStrike} (Vol PCR > 1.15) or Put wall ₹${chain.supportStrike} (Vol PCR < 0.85)`,
      spotStopLoss: squeezeBear ? `Reclaim above ₹${chain.supportStrike}` : `Fail back below ₹${chain.resistanceStrike}`,
      optionStopLoss: sqLevels.sl,
      optionTarget1: sqLevels.t1,
      optionTarget2: sqLevels.t2,
      holdingRule: 'Trail SL aggressively every 15 pts on NIFTY spot during squeezes',
      whyItWorks: 'Sellers covering shorts fuel fast momentum with low pullback risk.',
      riskNote: 'Wait for a confirmed 5m candle close beyond the OI wall.',
      profitLadder: sqLevels.ladder,
    });

    const backtest = runWalkForwardBacktest(candles5m);

    return {
      isMarketClosed,
      isExpiryToday,
      verdict,
      verdictColor,
      expiryDangerLevel,
      trendScore,
      chopRisk,
      maxPainDistance: Math.round(maxPainDist),
      orbHigh,
      orbLow,
      vwap,
      atr: Number(atr.toFixed(1)),
      mtf,
      exhaustion,
      spreads,
      backtest,
      strategies,
    };
  }
}
