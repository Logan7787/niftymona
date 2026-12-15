// ==============================================================================
// Standalone Pro Intraday Strategy Engine (Read-Only Advisory Lab)
// Completely isolated from existing prediction, signals, and paper-trading state.
// Evaluates ORB + VWAP, Pullback Continuation, Expiry Deep-ITM Shield,
// OI Short-Covering Squeeze, and Position Size / Max-Loss Guardrails.
// ==============================================================================

import {
  UnderlyingSnapshot, OptionChainSnapshot, TechnicalIndicatorData, OptionChainRow
} from '../types/market';

export type StrategyStatus = 'TRIGGERED' | 'READY' | 'WAITING' | 'BLOCKED';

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

    // Trend & Chop scoring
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
    } else if (trendScore >= 75) {
      verdict = 'HIGH PROBABILITY TREND';
      verdictColor = 'emerald';
    }

    const expiryDangerLevel: StrategyLabReport['expiryDangerLevel'] = isExpiryToday
      ? 'HIGH (EXPIRY DAY)'
      : maxPainDist <= 40 ? 'MODERATE' : 'LOW';

    const deepBull = findBestDeepItmContract(chain.rows, atm, 'CE', 2);
    const deepBear = findBestDeepItmContract(chain.rows, atm, 'PE', 2);

    const buildTargets = (ltp: number | null, delta: number, slMaxPct = 0.10) => {
      if (!ltp || ltp <= 0) return { sl: null, t1: null, t2: null };
      const slPts = Math.min(ltp * slMaxPct, Math.max(ltp * 0.07, atr * 0.9 * delta));
      const t1Pts = Math.max(slPts * 1.6, atr * 1.6 * delta);
      const t2Pts = Math.max(t1Pts * 1.6, atr * 2.8 * delta);
      return {
        sl: Number(Math.max(0.5, ltp - slPts).toFixed(2)),
        t1: Number((ltp + t1Pts).toFixed(2)),
        t2: Number((ltp + t2Pts).toFixed(2)),
      };
    };

    const strategies: IntradayStrategyIdea[] = [];

    // 1. 15-Minute Opening Range Breakout (ORB) + VWAP Confirmation
    const orbBullBreak = spot > orbHigh && spot > vwap && ema9 > ema20 && macdHist > 0;
    const orbBearBreak = spot < orbLow && spot < vwap && ema9 < ema20 && macdHist < 0;
    const orbPick = orbBearBreak ? deepBear : deepBull;
    const orbLevels = buildTargets(orbPick.ltp, orbPick.delta, isExpiryToday ? 0.09 : 0.11);
    const orbAfter930 = istMins >= 9 * 60 + 30 || isMarketClosed;
    strategies.push({
      id: 'orb-vwap',
      name: '1. 15m Opening Range Breakout + VWAP',
      subtitle: 'Waits past 9:30 AM opening chaos; enters only on real range expansion',
      status: isMarketClosed ? 'BLOCKED' : !orbAfter930 ? 'WAITING' : (orbBullBreak || orbBearBreak) ? 'TRIGGERED' : 'WAITING',
      bias: orbBullBreak ? 'CALL (CE)' : orbBearBreak ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: (orbBullBreak || orbBearBreak) ? `NIFTY ${orbPick.strike} ${orbBearBreak ? 'PE' : 'CE'} (Deep ITM)` : 'Wait for ORB Break',
      contractLtp: (orbBullBreak || orbBearBreak) ? orbPick.ltp : null,
      entryTrigger: `5m close above ORB High (₹${orbHigh.toFixed(0)}) + VWAP for CE, or below ORB Low (₹${orbLow.toFixed(0)}) + VWAP for PE`,
      spotStopLoss: orbBearBreak ? `Close above ₹${Math.min(vwap, orbLow + atr).toFixed(1)}` : `Close below ₹${Math.max(vwap, orbHigh - atr).toFixed(1)}`,
      optionStopLoss: orbLevels.sl,
      optionTarget1: orbLevels.t1,
      optionTarget2: orbLevels.t2,
      holdingRule: 'Book 60% at Target 1, move SL to entry cost, hard exit by 2:45 PM',
      whyItWorks: 'Avoids 9:15–9:30 AM fake whipsaws and uses Deep ITM (Delta ~0.70) so minor pullbacks do not crush option value.',
      riskNote: 'Skip if spot immediately stalls inside an OI resistance/support wall.',
    });

    // 2. VWAP + EMA9 Pullback Continuation
    const bullPullback = ema9 > ema20 && spot >= vwap && Math.abs(spot - Math.max(vwap, ema9)) <= atr * 0.85 && rsi >= 50 && rsi <= 64;
    const bearPullback = ema9 < ema20 && spot <= vwap && Math.abs(spot - Math.min(vwap, ema9)) <= atr * 0.85 && rsi <= 50 && rsi >= 36;
    const pbPick = bearPullback ? deepBear : deepBull;
    const pbLevels = buildTargets(pbPick.ltp, pbPick.delta, 0.09);
    strategies.push({
      id: 'vwap-pullback',
      name: '2. VWAP / EMA9 Pullback Rider (Anti-Chasing)',
      subtitle: 'Enters on controlled pullbacks to VWAP/EMA9 instead of chasing extended candles',
      status: isMarketClosed ? 'BLOCKED' : isChop ? 'BLOCKED' : (bullPullback || bearPullback) ? 'TRIGGERED' : (bullAlign >= 65 || bearAlign >= 65) ? 'READY' : 'WAITING',
      bias: bullPullback || bullAlign >= 65 ? 'CALL (CE)' : bearPullback || bearAlign >= 65 ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: `NIFTY ${pbPick.strike} ${bearPullback || bearAlign >= 65 ? 'PE' : 'CE'} (Deep ITM)`,
      contractLtp: pbPick.ltp,
      entryTrigger: `Wait for Spot pullback within ±${Math.round(atr * 0.8)} pts of VWAP (₹${vwap.toFixed(0)}) / EMA9 (₹${ema9.toFixed(0)}) and bounce candle`,
      spotStopLoss: (bearPullback || bearAlign >= 65) ? `Close above VWAP ₹${(vwap + 12).toFixed(0)}` : `Close below VWAP ₹${(vwap - 12).toFixed(0)}`,
      optionStopLoss: pbLevels.sl,
      optionTarget1: pbLevels.t1,
      optionTarget2: pbLevels.t2,
      holdingRule: 'Very tight 7–9% option SL because entry is right next to institutional VWAP support',
      whyItWorks: 'Prevents buying the top of a rally or bottom of a selloff — the #1 cause of sudden ₹2,500–₹6,600 SL hits.',
      riskNote: 'Never enter if the pullback candle breaks cleanly through BOTH VWAP and EMA20.',
    });

    // 3. Expiry-Day Deep-ITM & Max-Pain Pin Shield
    const expiryPinned = isExpiryToday && maxPainDist <= 40 && atr < 30;
    const expBiasBear = spot < vwap && ema9 < ema20;
    const expBiasBull = spot > vwap && ema9 > ema20;
    const expPick = expBiasBear ? deepBear : deepBull;
    const expLevels = buildTargets(expPick.ltp, expPick.delta, 0.085);
    strategies.push({
      id: 'expiry-shield',
      name: '3. Expiry-Day Deep-ITM & Pinning Shield',
      subtitle: 'Special Tuesday expiry protocol: Deep ITM (100+ pts) only, 0% OTM/ATM afternoon exposure',
      status: isMarketClosed ? 'BLOCKED' : expiryPinned ? 'BLOCKED' : (isExpiryToday && (expBiasBull || expBiasBear) && trendScore >= 75) ? 'READY' : isExpiryToday ? 'WAITING' : 'READY',
      bias: expiryPinned ? 'NO TRADE' : expBiasBull ? 'CALL (CE)' : expBiasBear ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: expiryPinned ? 'PIN ZONE — STAY IN CASH' : `NIFTY ${expPick.strike} ${expBiasBear ? 'PE' : 'CE'} (2-Step ITM)`,
      contractLtp: expiryPinned ? null : expPick.ltp,
      entryTrigger: isExpiryToday
        ? `Only trade 1 lot before 2:15 PM IST when Spot is > 40 pts away from Max Pain (₹${chain.maxPainStrike})`
        : `Active on Expiry Day; currently ${Math.round(maxPainDist)} pts from Max Pain (₹${chain.maxPainStrike})`,
      spotStopLoss: expBiasBear ? `Close above ₹${(ema9 + 10).toFixed(0)}` : `Close below ₹${(ema9 - 10).toFixed(0)}`,
      optionStopLoss: expLevels.sl,
      optionTarget1: expLevels.t1,
      optionTarget2: expLevels.t2,
      holdingRule: '15–20 min max hold on expiry day; cut immediately if momentum stalls',
      whyItWorks: 'Protects capital from expiry-day ATM/OTM theta melt and writer pinning around Max Pain.',
      riskNote: 'On expiry days, trade 1 lot max until +1 trade is green — never average down losing expiry options.',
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
      subtitle: 'Detects option writers getting trapped near major Call/Put OI walls',
      status: isMarketClosed ? 'BLOCKED' : (squeezeBull || squeezeBear) ? 'TRIGGERED' : (nearCeWall || nearPeWall) ? 'READY' : 'WAITING',
      bias: squeezeBull ? 'CALL (CE)' : squeezeBear ? 'PUT (PE)' : 'NO TRADE',
      recommendedContract: `NIFTY ${sqPick.strike} ${squeezeBear ? 'PE' : 'CE'}`,
      contractLtp: sqPick.ltp,
      entryTrigger: `Spot breaking Call OI wall ₹${chain.resistanceStrike} with Volume PCR > 1.15, or breaking Put wall ₹${chain.supportStrike} with Volume PCR < 0.85`,
      spotStopLoss: squeezeBear ? `Reclaim above ₹${chain.supportStrike}` : `Fail back below ₹${chain.resistanceStrike}`,
      optionStopLoss: sqLevels.sl,
      optionTarget1: sqLevels.t1,
      optionTarget2: sqLevels.t2,
      holdingRule: 'Trail SL aggressively every 15 pts on NIFTY spot during squeezes',
      whyItWorks: 'Trapped option sellers covering shorts create fast directional candles with minimal pullback.',
      riskNote: 'Wait for a confirmed 5m close beyond the OI wall — never anticipate a breakout before it happens.',
    });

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
      strategies,
    };
  }
}
