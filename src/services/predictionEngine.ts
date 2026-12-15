// ==============================================================================
// Quantitative Real-Time Option Strike Prediction Engine
// Evaluates intraday candle structure, VWAP/EMA/MACD confluence, OI walls,
// Black-Scholes Greeks, and ATR-anchored Targets / Tight Capital Protection SL
// ==============================================================================

import {
  OptionChainSnapshot, UnderlyingSnapshot, TechnicalIndicatorData,
  OptionContractData, Candle
} from '../types/market';

export type PredictionAction = 'STRONG_BUY' | 'BUY' | 'NEUTRAL' | 'SELL_WRITE' | 'AVOID';
export type OIBuildUp = 'LONG_BUILDUP' | 'SHORT_COVERING' | 'SHORT_BUILDUP' | 'LONG_UNWINDING' | 'NEUTRAL';

export interface StrikePrediction {
  strike: number;
  optionType: 'CE' | 'PE';
  symbol: string;
  ltp: number;
  action: PredictionAction;
  confidenceScore: number; // Setup strength 0 - 92% (capped, never guaranteed)
  confluencePassed: number;
  confluenceTotal: number;
  expectedMove: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  entryPrice: number;
  entryTimeWindow: string;
  entryCondition: string;
  target1: number;
  target2: number;
  stopLoss: number;
  target1Percent: number;
  target2Percent: number;
  stopLossPercent: number;
  spotInvalidation: number;
  targetExitTime: string;
  mandatoryExitTime: string;
  maxHoldingMinutes: number;
  trailingSlRule: string;
  exitStrategyReason: string;
  riskReward: string;
  oiBuildUp: OIBuildUp;
  oiBuildUpLabel: string;
  moneyness: 'ITM' | 'ATM' | 'OTM';
  reasons: string[];
  riskWarnings: string[];
  thetaRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  winProbability: number;
  iv: number;
  delta: number;
}

export interface MarketRegimeAnalysis {
  isChoppy: boolean;
  callBuyingLocked: boolean;
  putBuyingLocked: boolean;
  lockReasonCall: string;
  lockReasonPut: string;
  intradayTrend: 'BULLISH' | 'BEARISH' | 'CHOPPY';
  candleMomentum: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  spotAtr: number;
  vwap: number;
  ema9: number;
  ema20: number;
  rsi: number;
  macdHist: number;
  recentRejection: 'BEARISH_REJECTION' | 'BULLISH_REJECTION' | 'NONE';
}

export interface MarketPredictionSummary {
  bias: 'STRONGLY_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONGLY_BEARISH';
  confidence: number;
  predictedRange: {
    min: number;
    max: number;
    center: number;
  };
  topCallPick: StrikePrediction | null;
  topPutPick: StrikePrediction | null;
  topSellerPick: StrikePrediction | null;
  callBuyingPower: number; // 0 - 100
  putBuyingPower: number; // 0 - 100
  keySupport: number;
  keyResistance: number;
  summaryRationale: string;
  regime: MarketRegimeAnalysis;
}

export class PredictionEngine {
  /**
   * Determine Open Interest Build-Up Phase from Price change & OI change
   */
  public static classifyOI(priceChange: number, oiChange: number): { type: OIBuildUp; label: string } {
    if (priceChange > 0 && oiChange > 0) {
      return { type: 'LONG_BUILDUP', label: 'Long Build-up (Bullish Accumulation)' };
    }
    if (priceChange > 0 && oiChange < 0) {
      return { type: 'SHORT_COVERING', label: 'Short Covering (Bullish Squeeze)' };
    }
    if (priceChange < 0 && oiChange > 0) {
      return { type: 'SHORT_BUILDUP', label: 'Short Build-up (Bearish Writing)' };
    }
    if (priceChange < 0 && oiChange < 0) {
      return { type: 'LONG_UNWINDING', label: 'Long Unwinding (Profit Booking)' };
    }
    return { type: 'NEUTRAL', label: 'Neutral / Unchanged OI' };
  }

  /**
   * Analyze live intraday candle structure, VWAP/EMA alignment, reversal, and chop
   */
  public static analyzeMarketRegime(
    underlying: UnderlyingSnapshot,
    indicators: TechnicalIndicatorData | null
  ): MarketRegimeAnalysis {
    const spot = underlying.spotPrice || 23500;
    const changePct = underlying.changePercent ?? 0;
    const vwap = indicators?.vwap ?? underlying.open ?? spot;
    const ema9 = indicators?.ema9 ?? spot;
    const ema20 = indicators?.ema20 ?? spot;
    const rsi = indicators?.rsi14 ?? 50;
    const macdHist = indicators?.macd?.histogram ?? 0;
    const spotAtr = Math.max(16, Math.min(90, indicators?.atr14 && indicators.atr14 > 0 ? indicators.atr14 : spot * 0.0013));

    const candles: Candle[] = indicators?.candles || [];
    const lastC = candles[candles.length - 1];
    const prevC = candles[candles.length - 2];
    const priorC = candles[candles.length - 3];

    let candleMomentum: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
    let recentRejection: 'BEARISH_REJECTION' | 'BULLISH_REJECTION' | 'NONE' = 'NONE';

    if (lastC && prevC) {
      const lastBearish = lastC.close < lastC.open;
      const prevBearish = prevC.close < prevC.open;
      const lastBullish = lastC.close > lastC.open;
      const prevBullish = prevC.close > prevC.open;

      const breakingDown = lastC.close < prevC.low || (lastBearish && prevBearish && lastC.close < prevC.close);
      const breakingUp = lastC.close > prevC.high || (lastBullish && prevBullish && lastC.close > prevC.close);

      if (breakingDown || (lastBearish && priorC && lastC.close < Math.min(prevC.low, priorC.low))) {
        candleMomentum = 'BEARISH';
      } else if (breakingUp || (lastBullish && priorC && lastC.close > Math.max(prevC.high, priorC.high))) {
        candleMomentum = 'BULLISH';
      }

      // Check wick rejection on recent closed candle
      const checkC = prevC || lastC;
      const body = Math.max(1, Math.abs(checkC.close - checkC.open));
      const upperWick = checkC.high - Math.max(checkC.open, checkC.close);
      const lowerWick = Math.min(checkC.open, checkC.close) - checkC.low;
      if (upperWick > body * 1.6 && upperWick > spotAtr * 0.4) {
        recentRejection = 'BEARISH_REJECTION';
      } else if (lowerWick > body * 1.6 && lowerWick > spotAtr * 0.4) {
        recentRejection = 'BULLISH_REJECTION';
      }
    }

    // Strict chop detector: flat EMAs, RSI stuck in 46-54, spot hugging VWAP
    const vwapDistPct = vwap > 0 ? Math.abs(spot - vwap) / vwap : 0;
    const emaSpreadPct = spot > 0 ? Math.abs(ema9 - ema20) / spot : 0;
    const isChoppy = candles.length >= 10 && rsi >= 46 && rsi <= 54 && vwapDistPct < 0.0007 && emaSpreadPct < 0.00045;

    // Strict Intraday Reversal Locks (never bypass with earlier-day positive change!)
    const belowVwap = spot < vwap;
    const aboveVwap = spot > vwap;
    const emaCrossBearish = ema9 < ema20 && spot <= ema9;
    const emaCrossBullish = ema9 > ema20 && spot >= ema9;

    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const istMinutes = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
    const isMarketClosed = underlying.marketStatus === 'CLOSED';
    const isOpeningNoise = istMinutes >= 9 * 60 + 15 && istMinutes < 9 * 60 + 25;

    let callBuyingLocked = false;
    let lockReasonCall = '';
    if (isMarketClosed) {
      callBuyingLocked = true;
      lockReasonCall = 'NSE Market is CLOSED (post 03:30 PM IST / weekend) — no new Call entries.';
    } else if (isOpeningNoise) {
      callBuyingLocked = true;
      lockReasonCall = 'Opening 10-min volatility trap (09:15–09:25 IST) — wait for 5m stabilization.';
    } else if (belowVwap && spot < ema9) {
      callBuyingLocked = true;
      lockReasonCall = `Spot (₹${spot.toFixed(0)}) broke below VWAP (₹${vwap.toFixed(0)}) & EMA9 — Call buying locked to protect capital.`;
    } else if (candleMomentum === 'BEARISH' && (emaCrossBearish || macdHist < 0)) {
      callBuyingLocked = true;
      lockReasonCall = `Intraday 5m candle breakdown with negative momentum — Call buying locked even if day is green (${changePct.toFixed(2)}%).`;
    } else if (changePct <= -0.25 && belowVwap) {
      callBuyingLocked = true;
      lockReasonCall = `Index down ${changePct.toFixed(2)}% below VWAP — Call buying blocked.`;
    }

    let putBuyingLocked = false;
    let lockReasonPut = '';
    if (isMarketClosed) {
      putBuyingLocked = true;
      lockReasonPut = 'NSE Market is CLOSED (post 03:30 PM IST / weekend) — no new Put entries.';
    } else if (isOpeningNoise) {
      putBuyingLocked = true;
      lockReasonPut = 'Opening 10-min volatility trap (09:15–09:25 IST) — wait for 5m stabilization.';
    } else if (aboveVwap && spot > ema9) {
      putBuyingLocked = true;
      lockReasonPut = `Spot (₹${spot.toFixed(0)}) holding above VWAP (₹${vwap.toFixed(0)}) & EMA9 — Put buying locked to protect capital.`;
    } else if (candleMomentum === 'BULLISH' && (emaCrossBullish || macdHist > 0)) {
      putBuyingLocked = true;
      lockReasonPut = `Intraday 5m candle breakout with positive momentum — Put buying locked.`;
    } else if (changePct >= 0.25 && aboveVwap) {
      putBuyingLocked = true;
      lockReasonPut = `Index up +${changePct.toFixed(2)}% above VWAP — Put buying blocked.`;
    }

    const intradayTrend: 'BULLISH' | 'BEARISH' | 'CHOPPY' = isChoppy
      ? 'CHOPPY'
      : aboveVwap && ema9 >= ema20 && !callBuyingLocked
        ? 'BULLISH'
        : belowVwap && ema9 <= ema20 && !putBuyingLocked
          ? 'BEARISH'
          : 'CHOPPY';

    return {
      isChoppy,
      callBuyingLocked,
      putBuyingLocked,
      lockReasonCall,
      lockReasonPut,
      intradayTrend,
      candleMomentum,
      spotAtr: Number(spotAtr.toFixed(2)),
      vwap,
      ema9,
      ema20,
      rsi,
      macdHist,
      recentRejection,
    };
  }

  /**
   * Evaluates a single contract (Call or Put) with 7-point confluence & ATR/Delta risk sizing
   */
  public static predictContract(
    contract: OptionContractData,
    strike: number,
    optionType: 'CE' | 'PE',
    underlying: UnderlyingSnapshot,
    indicators: TechnicalIndicatorData | null,
    pcr: number,
    supportStrike?: number,
    resistanceStrike?: number,
    regimeInput?: MarketRegimeAnalysis
  ): StrikePrediction {
    const ltp = contract.ltp || 1.0;
    const priceChange = contract.change || 0;
    const oiChange = contract.oiChange || 0;
    const isCall = optionType === 'CE';
    const spot = underlying.spotPrice;
    const atm = underlying.atmStrike;
    const distFromAtm = Math.abs(strike - atm);

    const regime = regimeInput || this.analyzeMarketRegime(underlying, indicators);
    const { vwap, ema9, ema20, rsi, macdHist, spotAtr } = regime;
    const oiAnalysis = this.classifyOI(priceChange, oiChange);

    // Moneyness & Real Greeks
    const moneyness = contract.moneyness || (isCall ? (strike < atm ? 'ITM' : strike === atm ? 'ATM' : 'OTM') : (strike > atm ? 'ITM' : strike === atm ? 'ATM' : 'OTM'));
    const iv = contract.iv || underlying.indiaVix || 13.8;
    let delta = Math.abs(contract.delta || 0);
    if (!delta || delta < 0.03) {
      delta = moneyness === 'ATM' ? 0.5 : moneyness === 'ITM' ? Math.min(0.92, 0.5 + (distFromAtm / 50) * 0.08) : Math.max(0.08, 0.5 - (distFromAtm / 50) * 0.08);
    }

    // Expiry Day Detection using IST date
    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayStr = istNow.toISOString().split('T')[0];
    const istTotalMins = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
    const isExpiryToday = Boolean(
      underlying.nearestExpiry === todayStr ||
      (contract.expiry && contract.expiry.startsWith(todayStr)) ||
      (underlying.availableExpiries && underlying.availableExpiries[0] === todayStr)
    );
    const isLateSession = underlying.marketStatus !== 'CLOSED' && (isExpiryToday ? istTotalMins >= 14 * 60 + 15 : istTotalMins >= 14 * 60 + 45);
    const isExpiryAtmAfternoon = isExpiryToday && moneyness === 'ATM' && istTotalMins >= 11 * 60 + 30;

    const thetaRisk: 'LOW' | 'MEDIUM' | 'HIGH' = isExpiryToday && moneyness === 'OTM'
      ? 'HIGH'
      : moneyness === 'ITM' ? 'LOW' : moneyness === 'ATM' ? 'MEDIUM' : 'HIGH';

    // -------------------------------------------------------------------------
    // 7-POINT CONFLUENCE EVALUATION
    // -------------------------------------------------------------------------
    const reasons: string[] = [];
    const riskWarnings: string[] = [];
    let confluencePassed = 0;
    const confluenceTotal = 7;
    let score = 30;

    const effSupport = supportStrike || (atm - 150);
    const effResistance = resistanceStrike || (atm + 150);

    // Check 1: Strict Intraday Trend & VWAP Alignment
    const trendAligned = isCall
      ? spot >= vwap && ema9 >= ema20 && !regime.callBuyingLocked
      : spot <= vwap && ema9 <= ema20 && !regime.putBuyingLocked;

    if (trendAligned) {
      confluencePassed++;
      score += 14;
      reasons.push(isCall
        ? `Spot (₹${spot.toFixed(0)}) holding above VWAP (₹${vwap.toFixed(0)}) & EMA9 > EMA20`
        : `Spot (₹${spot.toFixed(0)}) trading below VWAP (₹${vwap.toFixed(0)}) & EMA9 < EMA20`);
    } else {
      score -= 18;
      riskWarnings.push(isCall ? (regime.lockReasonCall || 'Spot not holding above VWAP + EMA9') : (regime.lockReasonPut || 'Spot not holding below VWAP + EMA9'));
    }

    // Check 2: 5m Candle Momentum & MACD Histogram
    const momentumAligned = isCall
      ? (regime.candleMomentum === 'BULLISH' || macdHist > 0) && regime.candleMomentum !== 'BEARISH' && regime.recentRejection !== 'BEARISH_REJECTION'
      : (regime.candleMomentum === 'BEARISH' || macdHist < 0) && regime.candleMomentum !== 'BULLISH' && regime.recentRejection !== 'BULLISH_REJECTION';

    if (momentumAligned) {
      confluencePassed++;
      score += 12;
      reasons.push(`5m candle structure & MACD (${macdHist.toFixed(2)}) confirm ${isCall ? 'upward' : 'downward'} push`);
    } else {
      score -= 12;
      if (regime.recentRejection !== 'NONE') {
        riskWarnings.push(`Recent 5m candle shows ${regime.recentRejection === 'BEARISH_REJECTION' ? 'upper wick supply rejection' : 'lower wick demand bounce'}`);
      }
    }

    // Check 3: Healthy RSI Zone (Avoid chasing overbought/oversold extremes)
    const rsiHealthy = isCall ? (rsi >= 51 && rsi <= 72) : (rsi <= 49 && rsi >= 28);
    if (rsiHealthy) {
      confluencePassed++;
      score += 10;
      reasons.push(`RSI (${rsi.toFixed(1)}) is in healthy trend zone without exhaustion`);
    } else if ((isCall && rsi > 74) || (!isCall && rsi < 26)) {
      score -= 10;
      riskWarnings.push(`RSI (${rsi.toFixed(1)}) is stretched — high snapback reversal risk`);
    }

    // Check 4: OI Flow & PCR Support
    const oiSupports = isCall
      ? (pcr >= 1.02 || oiAnalysis.type === 'LONG_BUILDUP' || oiAnalysis.type === 'SHORT_COVERING') && oiAnalysis.type !== 'SHORT_BUILDUP'
      : (pcr <= 0.92 || oiAnalysis.type === 'LONG_BUILDUP' || oiAnalysis.type === 'SHORT_COVERING') && oiAnalysis.type !== 'SHORT_BUILDUP';

    if (oiSupports) {
      confluencePassed++;
      score += 10;
      reasons.push(`OI PCR (${pcr.toFixed(2)}) & ${oiAnalysis.type.replace('_', ' ')} align`);
    } else if (oiAnalysis.type === 'SHORT_BUILDUP') {
      score -= 14;
      riskWarnings.push(`Active Short Build-up (option writing) capping this strike`);
    }

    // Check 5: Moneyness Shield (ITM / ATM only for buyers)
    if (moneyness === 'ITM' || moneyness === 'ATM') {
      confluencePassed++;
      score += moneyness === 'ITM' ? 12 : 7;
      reasons.push(moneyness === 'ITM'
        ? `ITM strike (Delta ${delta.toFixed(2)}) cushioned by intrinsic value`
        : `ATM strike (Delta ${delta.toFixed(2)}) with active gamma responsiveness`);
    } else {
      score -= isExpiryToday ? 35 : 22;
      riskWarnings.push(isExpiryToday ? 'Expiry Day OTM options decay toward ₹0.00' : 'OTM option has zero intrinsic value & high theta burn');
    }

    // Check 6: Room to Nearest OI Resistance / Support Wall
    const wallDistancePts = isCall ? (effResistance - spot) : (spot - effSupport);
    const hasWallRoom = wallDistancePts >= spotAtr * 1.15;
    if (hasWallRoom) {
      confluencePassed++;
      score += 8;
      reasons.push(`Clear ${Math.round(wallDistancePts)} pts runway before ${isCall ? `Call wall ${effResistance}` : `Put floor ${effSupport}`}`);
    } else {
      score -= 12;
      riskWarnings.push(`Spot is too close (${Math.round(wallDistancePts)} pts) to ${isCall ? `Resistance ${effResistance}` : `Support ${effSupport}`}`);
    }

    // Check 7: Bid-Ask Spread & Liquidity Quality
    const spread = contract.bid && contract.ask && contract.ask > contract.bid ? contract.ask - contract.bid : 0;
    const spreadPct = ltp > 0 ? (spread / ltp) * 100 : 0;
    const goodLiquidity = spreadPct <= 2.5 && (contract.volume ?? 0) >= 1000;
    if (goodLiquidity) {
      confluencePassed++;
      score += 5;
    } else if (spreadPct > 2.5) {
      score -= 8;
      riskWarnings.push(`Wide Bid-Ask spread (${spreadPct.toFixed(1)}%) increases entry slippage`);
    }

    // -------------------------------------------------------------------------
    // ATR + DELTA + WALL-CAPPED TARGETS & TIGHT STOP-LOSS
    // -------------------------------------------------------------------------
    const entryPrice = ltp;
    const spotStopPts = Math.max(15, Math.min(35, spotAtr * 1.05));
    const spotMoveT1Raw = spotAtr * 1.65;
    const spotMoveT2Raw = spotAtr * 2.85;

    // Cap Target 1 inside OI wall unless already breaking through
    const spotMoveT1 = hasWallRoom
      ? Math.min(spotMoveT1Raw, Math.max(spotAtr * 1.1, wallDistancePts * 0.8))
      : Math.max(spotAtr * 0.7, wallDistancePts * 0.75);
    const spotMoveT2 = Math.max(spotMoveT1 * 1.45, spotMoveT2Raw);

    let stopLoss: number;
    let target1: number;
    let target2: number;

    // Action Determination (Before R:R check)
    let action: PredictionAction = 'NEUTRAL';
    let expectedMove: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' = 'SIDEWAYS';
    let confidenceScore = Math.min(90, Math.max(12, Math.round(score)));

    if (underlying.marketStatus === 'CLOSED') {
      action = 'AVOID';
      expectedMove = 'SIDEWAYS';
      confidenceScore = 0;
      riskWarnings.unshift('NSE Market is CLOSED (post 03:30 PM IST / weekend) — no new intraday trades.');
    } else if (isLateSession) {
      action = 'AVOID';
      expectedMove = 'SIDEWAYS';
      confidenceScore = Math.min(25, confidenceScore);
      riskWarnings.unshift(isExpiryToday
        ? 'Expiry Day cut-off (after 2:15 PM IST) — extreme gamma/theta crush risk.'
        : 'Late session cut-off (after 2:45 PM IST) — avoid fresh option buying.');
    } else if (isExpiryToday && moneyness === 'OTM') {
      action = 'AVOID';
      expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      confidenceScore = Math.min(18, confidenceScore);
    } else if (isExpiryAtmAfternoon) {
      action = 'AVOID';
      expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      confidenceScore = Math.min(34, confidenceScore);
      riskWarnings.unshift('Expiry Day afternoon ATM trap — ATM carries zero intrinsic value; trade ITM only.');
    } else if (moneyness === 'OTM' && distFromAtm > 50) {
      if (confidenceScore <= 42 && thetaRisk === 'HIGH') {
        action = 'SELL_WRITE';
        expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      } else {
        action = 'AVOID';
        expectedMove = isCall ? 'BEARISH' : 'BULLISH';
        confidenceScore = Math.min(32, confidenceScore);
      }
    } else if (regime.isChoppy) {
      action = 'AVOID';
      expectedMove = 'SIDEWAYS';
      confidenceScore = Math.min(38, confidenceScore);
      riskWarnings.unshift('Market is in tight sideways chop around VWAP — avoid buying options.');
    } else if ((isCall && regime.callBuyingLocked) || (!isCall && regime.putBuyingLocked)) {
      action = 'AVOID';
      expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      confidenceScore = Math.min(28, confidenceScore);
    } else if (confluencePassed >= 6 && confidenceScore >= 76 && (moneyness === 'ITM' || (!isExpiryToday && moneyness === 'ATM'))) {
      action = 'STRONG_BUY';
      expectedMove = isCall ? 'BULLISH' : 'BEARISH';
    } else if (confluencePassed >= (isExpiryToday ? 6 : 5) && confidenceScore >= (isExpiryToday ? 70 : 62) && (moneyness === 'ITM' || moneyness === 'ATM')) {
      action = 'BUY';
      expectedMove = isCall ? 'BULLISH' : 'BEARISH';
    } else if (confidenceScore <= 38 && moneyness === 'OTM') {
      action = 'SELL_WRITE';
      expectedMove = isCall ? 'BEARISH' : 'BULLISH';
    } else {
      action = 'NEUTRAL';
      expectedMove = 'SIDEWAYS';
    }

    if (action === 'SELL_WRITE') {
      target1 = Number(Math.max(0.5, entryPrice * 0.60).toFixed(2));
      target2 = Number(Math.max(0.05, entryPrice * 0.25).toFixed(2));
      stopLoss = Number((entryPrice * 1.25).toFixed(2));
    } else {
      // Tight buyer SL: 8%-11% on Expiry Day, 8%-14% on normal days
      const maxSlRatio = isExpiryToday ? 0.11 : 0.14;
      const rawSlPts = spotStopPts * delta;
      const clampedSlPts = Math.min(entryPrice * maxSlRatio, Math.max(entryPrice * 0.08, rawSlPts));
      const rawT1Pts = Math.max(clampedSlPts * 1.5, spotMoveT1 * delta);
      const rawT2Pts = Math.max(rawT1Pts * 1.5, spotMoveT2 * delta);

      stopLoss = Number(Math.max(0.5, entryPrice - clampedSlPts).toFixed(2));
      target1 = Number((entryPrice + Math.min(entryPrice * 0.35, rawT1Pts)).toFixed(2));
      target2 = Number((entryPrice + Math.min(entryPrice * 0.65, rawT2Pts)).toFixed(2));

      // Enforce minimum Risk:Reward >= 1 : 1.35 for any BUY / STRONG_BUY
      const rrNum = (target1 - entryPrice) / Math.max(1, entryPrice - stopLoss);
      if ((action === 'STRONG_BUY' || action === 'BUY') && rrNum < 1.35) {
        action = 'AVOID';
        confidenceScore = Math.min(45, confidenceScore);
        riskWarnings.unshift(`Risk:Reward (1:${rrNum.toFixed(1)}) too tight before ${isCall ? 'resistance' : 'support'} wall.`);
      }
    }

    const target1Percent = entryPrice > 0 ? Math.round(((target1 - entryPrice) / entryPrice) * 100) : 0;
    const target2Percent = entryPrice > 0 ? Math.round(((target2 - entryPrice) / entryPrice) * 100) : 0;
    const stopLossPercent = entryPrice > 0 ? Math.round(((stopLoss - entryPrice) / entryPrice) * 100) : 0;

    const potentialGain = Math.abs(target1 - entryPrice);
    const potentialLoss = Math.max(0.5, Math.abs(entryPrice - stopLoss));
    const rrRatio = (potentialGain / potentialLoss).toFixed(1);
    const riskReward = `1 : ${rrRatio}`;

    // Exact NIFTY Spot Invalidation Level (early exit before option SL gets hit!)
    const spotInvalidation = isCall
      ? Number(Math.max(spot - spotStopPts, Math.min(vwap, ema9) - 5).toFixed(1))
      : Number(Math.min(spot + spotStopPts, Math.max(vwap, ema9) + 5).toFixed(1));

    const winProbability = Math.min(86, Math.max(15, Math.round(confidenceScore * 0.92)));

    const nowHour = new Date().getHours();
    const nowMin = new Date().getMinutes();
    const totalMins = nowHour * 60 + nowMin;

    let entryTimeWindow = '09:20 AM - 10:45 AM (Morning Momentum)';
    if (totalMins >= 13 * 60 + 15) {
      entryTimeWindow = '01:15 PM - 02:45 PM (Afternoon Trend)';
    } else if (totalMins >= 11 * 60 + 15) {
      entryTimeWindow = '11:30 AM - 01:15 PM (Mid-day: Trade Small)';
    }

    const maxHoldingMinutes = moneyness === 'ITM' ? 45 : moneyness === 'ATM' ? 30 : 20;
    const targetExitTime = `Scale out in ~${moneyness === 'ITM' ? '25-40' : '15-30'} mins`;
    const mandatoryExitTime = '03:15 PM (Intraday Cut-off)';
    const trailingSlRule = `Move SL to entry (₹${entryPrice.toFixed(1)}) at +${Math.max(6, Math.round(Math.abs(target1Percent) * 0.5))}% gain; exit immediately if NIFTY ${isCall ? 'breaks below' : 'breaks above'} ₹${spotInvalidation}`;
    const entryCondition = action === 'SELL_WRITE'
      ? `Write only near resistance/support rejection with strict SL ₹${stopLoss.toFixed(1)}`
      : `Enter ONLY if NIFTY holds ${isCall ? 'above' : 'below'} VWAP (₹${vwap.toFixed(0)}) on a 5m close`;
    const exitStrategyReason = `Book 70% at Target 1 (₹${target1.toFixed(1)}), trail SL to cost for Target 2 (₹${target2.toFixed(1)}). Exit immediately if NIFTY Spot breaches ₹${spotInvalidation} or option hits ₹${stopLoss.toFixed(1)}.`;

    const combinedReasons = riskWarnings.length > 0 && (action === 'AVOID' || action === 'NEUTRAL')
      ? [...riskWarnings, ...reasons]
      : [...reasons, ...riskWarnings];

    return {
      strike,
      optionType,
      symbol: `${underlying.symbol || 'NIFTY'} ${strike} ${optionType}`,
      ltp,
      action,
      confidenceScore,
      confluencePassed,
      confluenceTotal,
      expectedMove,
      entryPrice,
      entryTimeWindow,
      entryCondition,
      target1,
      target2,
      stopLoss,
      target1Percent,
      target2Percent,
      stopLossPercent,
      spotInvalidation,
      targetExitTime,
      mandatoryExitTime,
      maxHoldingMinutes,
      trailingSlRule,
      exitStrategyReason,
      riskReward,
      oiBuildUp: oiAnalysis.type,
      oiBuildUpLabel: oiAnalysis.label,
      moneyness,
      reasons: combinedReasons.slice(0, 4),
      riskWarnings,
      thetaRisk,
      winProbability,
      iv: Number(iv.toFixed(1)),
      delta: Number(delta.toFixed(2)),
    };
  }

  /**
   * Generates comprehensive predictions for all strikes and overarching market summary
   */
  public static generateMarketPredictions(
    chain: OptionChainSnapshot,
    underlying: UnderlyingSnapshot,
    indicators: TechnicalIndicatorData | null
  ): {
    predictions: StrikePrediction[];
    summary: MarketPredictionSummary;
  } {
    const predictions: StrikePrediction[] = [];
    const pcr = chain.oiPcr || 1.0;
    const atm = underlying.atmStrike;
    const keySupport = chain.supportStrike || (atm - 150);
    const keyResistance = chain.resistanceStrike || (atm + 150);
    const regime = this.analyzeMarketRegime(underlying, indicators);

    for (const row of chain.rows) {
      if (row.ce.ltp !== null && row.ce.ltp > 0) {
        const cePred = this.predictContract(
          row.ce, row.strike, 'CE', underlying, indicators, pcr, keySupport, keyResistance, regime
        );
        predictions.push(cePred);
      }

      if (row.pe.ltp !== null && row.pe.ltp > 0) {
        const pePred = this.predictContract(
          row.pe, row.strike, 'PE', underlying, indicators, pcr, keySupport, keyResistance, regime
        );
        predictions.push(pePred);
      }
    }

    // Strict Buyer Picks: ITM / ATM ONLY, high confluence, never forced in chop/reversal
    const callBuys = predictions
      .filter(p => p.optionType === 'CE' && (p.action === 'STRONG_BUY' || p.action === 'BUY') && (p.moneyness === 'ITM' || p.moneyness === 'ATM'))
      .sort((a, b) => (b.confluencePassed - a.confluencePassed) || (b.confidenceScore - a.confidenceScore));

    const putBuys = predictions
      .filter(p => p.optionType === 'PE' && (p.action === 'STRONG_BUY' || p.action === 'BUY') && (p.moneyness === 'ITM' || p.moneyness === 'ATM'))
      .sort((a, b) => (b.confluencePassed - a.confluencePassed) || (b.confidenceScore - a.confidenceScore));

    const sellers = predictions
      .filter(p => p.action === 'SELL_WRITE')
      .sort((a, b) => b.confidenceScore - a.confidenceScore);

    const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayIstStr = istNow.toISOString().split('T')[0];
    const isExpiryToday = underlying.nearestExpiry === todayIstStr;
    const isExpiryPinned = isExpiryToday && chain.maxPainStrike > 0 && Math.abs(underlying.spotPrice - chain.maxPainStrike) <= 40 && regime.spotAtr < 30;
    const isMarketClosed = underlying.marketStatus === 'CLOSED';

    const topCallPick = (!isMarketClosed && !isExpiryPinned && callBuys.length > 0) ? callBuys[0] : null;
    const topPutPick = (!isMarketClosed && !isExpiryPinned && putBuys.length > 0) ? putBuys[0] : null;
    const topSellerPick = !isMarketClosed ? (sellers[0] || null) : null;

    // Overall Market Bias from intraday structure + PCR + spot change
    const spot = underlying.spotPrice;
    const changePct = underlying.changePercent ?? 0;

    let overallScore = 50;
    if (spot >= regime.vwap) overallScore += 15; else overallScore -= 15;
    if (regime.ema9 > regime.ema20) overallScore += 12; else if (regime.ema9 < regime.ema20) overallScore -= 12;
    if (regime.macdHist > 0) overallScore += 8; else if (regime.macdHist < 0) overallScore -= 8;
    if (changePct <= -0.4) overallScore -= 12; else if (changePct >= 0.4) overallScore += 12;
    if (pcr > 1.08) overallScore += 10; else if (pcr < 0.85) overallScore -= 10;
    if (regime.isChoppy || isMarketClosed) overallScore = 50;

    let bias: 'STRONGLY_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONGLY_BEARISH' = 'NEUTRAL';
    if (!isMarketClosed) {
      if (overallScore >= 75) bias = 'STRONGLY_BULLISH';
      else if (overallScore >= 60) bias = 'BULLISH';
      else if (overallScore <= 25) bias = 'STRONGLY_BEARISH';
      else if (overallScore <= 40) bias = 'BEARISH';
    }

    const callBuyingPower = Math.min(92, Math.max(8, overallScore));
    const putBuyingPower = 100 - callBuyingPower;

    const summaryRationale = isMarketClosed
      ? 'NSE Market is CLOSED (09:15 AM – 03:30 PM IST). Post-market predictions are paused until market open.'
      : isExpiryPinned
        ? `Expiry Day Max-Pain Pinning Zone (within ±40 pts of ₹${chain.maxPainStrike}). Buyer picks locked to prevent expiry whipsaw losses.`
        : regime.isChoppy
          ? `Sideways chop detected around VWAP (₹${regime.vwap.toFixed(0)}). Buyer setups locked to prevent theta decay—wait for clean 5m breakout.`
          : bias.includes('BULLISH')
            ? `Intraday structure bullish above VWAP (₹${regime.vwap.toFixed(0)}) & EMA9. Support at ${keySupport}, ceiling at ${keyResistance}.`
            : bias.includes('BEARISH')
              ? `Intraday structure bearish below VWAP (₹${regime.vwap.toFixed(0)}). Call buying locked; resistance wall at ${keyResistance}.`
              : `Mixed momentum between ${keySupport} and ${keyResistance}. Only enter on confirmed 5m VWAP alignment.`;

    const summary: MarketPredictionSummary = {
      bias,
      confidence: Math.min(90, Math.round(Math.abs(overallScore - 50) * 1.4 + 48)),
      predictedRange: {
        min: keySupport,
        max: keyResistance,
        center: atm,
      },
      topCallPick,
      topPutPick,
      topSellerPick,
      callBuyingPower,
      putBuyingPower,
      keySupport,
      keyResistance,
      summaryRationale,
      regime,
    };

    return { predictions, summary };
  }
}
