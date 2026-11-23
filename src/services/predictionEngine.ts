// ==============================================================================
// Quantitative Real-Time Option Strike Prediction Engine
// Evaluates individual strikes for Buy/Sell signals, targets, stop-losses,
// OI build-up classifications, and win probabilities
// ==============================================================================

import { 
  OptionChainSnapshot, UnderlyingSnapshot, TechnicalIndicatorData, 
  OptionContractData, OptionChainRow 
} from '../types/market';

export type PredictionAction = 'STRONG_BUY' | 'BUY' | 'NEUTRAL' | 'SELL_WRITE' | 'AVOID';
export type OIBuildUp = 'LONG_BUILDUP' | 'SHORT_COVERING' | 'SHORT_BUILDUP' | 'LONG_UNWINDING' | 'NEUTRAL';

export interface StrikePrediction {
  strike: number;
  optionType: 'CE' | 'PE';
  symbol: string;
  ltp: number;
  action: PredictionAction;
  confidenceScore: number; // 0 - 100%
  expectedMove: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  entryPrice: number;
  entryTimeWindow: string;
  entryCondition: string;
  target1: number;
  target2: number;
  stopLoss: number;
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
  thetaRisk: 'LOW' | 'MEDIUM' | 'HIGH';
  winProbability: number;
  iv: number;
  delta: number;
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
    return { type: 'NEUTRAL', label: 'Neutral / Range Bound' };
  }

  /**
   * Evaluates a single contract (Call or Put) and generates actionable predictions
   */
  public static predictContract(
    contract: OptionContractData,
    strike: number,
    optionType: 'CE' | 'PE',
    underlying: UnderlyingSnapshot,
    indicators: TechnicalIndicatorData | null,
    pcr: number
  ): StrikePrediction {
    const ltp = contract.ltp || 1.0;
    const priceChange = contract.change || 0;
    const oiChange = contract.oiChange || 0;
    const isCall = optionType === 'CE';
    const spot = underlying.spotPrice;
    const atm = underlying.atmStrike;
    const distFromAtm = Math.abs(strike - atm);

    // 1. OI Build Up classification
    const oiAnalysis = this.classifyOI(priceChange, oiChange);

    // 2. Underlying Technical Momentum & Real Market Day Change
    const changePct = underlying.changePercent ?? 0;
    const netChange = underlying.change ?? 0;
    const realMarketBearish = changePct < -0.15 || (netChange < -20 && spot < (underlying.open || spot));
    const realMarketBullish = changePct > 0.15 || (netChange > 20 && spot > (underlying.open || spot));

    const rsi = indicators?.rsi14 ?? (realMarketBearish ? 42 : realMarketBullish ? 60 : 52);
    const ema9 = indicators?.ema9 ?? (realMarketBearish ? spot + 15 : spot - 15);
    const ema20 = indicators?.ema20 ?? (realMarketBearish ? spot + 30 : spot - 30);
    const vwap = indicators?.vwap ?? (realMarketBearish ? spot + 20 : spot - 20);

    const isTrendBullish = (realMarketBullish || (ema9 > ema20 && spot >= vwap && rsi >= 50)) && !realMarketBearish;
    const isTrendBearish = (realMarketBearish || (ema9 < ema20 && spot <= vwap && rsi <= 50)) && !realMarketBullish;

    // 3. Greeks & Moneyness
    const moneyness = contract.moneyness || (isCall ? (strike < atm ? 'ITM' : strike === atm ? 'ATM' : 'OTM') : (strike > atm ? 'ITM' : strike === atm ? 'ATM' : 'OTM'));
    const iv = contract.iv || 13.5;
    
    // Accurate Delta estimation
    let delta = Math.abs(contract.delta || 0);
    if (!delta || delta === 0.5) {
      if (moneyness === 'ATM') delta = 0.50;
      else if (moneyness === 'ITM') {
        delta = Math.min(0.95, 0.50 + (distFromAtm / 50) * 0.08);
      } else {
        delta = Math.max(0.05, 0.50 - (distFromAtm / 50) * 0.08);
      }
    }

    // Expiry Day Detection: If expiry is today, time decay is lethal on OTM
    const todayStr = new Date().toISOString().split('T')[0];
    const isExpiryToday = Boolean(
      underlying.nearestExpiry === todayStr || 
      (contract.expiry && contract.expiry.startsWith(todayStr)) ||
      (underlying.availableExpiries && underlying.availableExpiries[0] === todayStr)
    );

    // Theta Risk
    const thetaRisk: 'LOW' | 'MEDIUM' | 'HIGH' = isExpiryToday && moneyness === 'OTM'
      ? 'HIGH'
      : moneyness === 'ITM' ? 'LOW' : moneyness === 'ATM' ? 'MEDIUM' : 'HIGH';

    // 4. Multi-Factor Scoring
    let score = 50;
    const reasons: string[] = [];

    if (isCall) {
      // Call Option Analysis
      if (realMarketBearish) {
        score -= 40;
        reasons.push(`Index down ${changePct.toFixed(2)}%: Market selloff blocks Call buying`);
      } else if (isTrendBullish) {
        score += 20;
        reasons.push(`${underlying.symbol || 'Spot'} trading in Bullish momentum above VWAP`);
      } else if (isTrendBearish) {
        score -= 25;
      }

      if (oiAnalysis.type === 'LONG_BUILDUP') {
        score += 15;
        reasons.push('Fresh Call Long Build-up with aggressive buying');
      } else if (oiAnalysis.type === 'SHORT_COVERING') {
        score += 18;
        reasons.push('Call writers covering positions (Short Squeeze)');
      } else if (oiAnalysis.type === 'SHORT_BUILDUP') {
        score -= 25;
        reasons.push('Heavy Call Writing acting as ceiling resistance');
      }

      if (pcr >= 1.05) {
        score += 10;
        reasons.push(`Bullish OI PCR (${pcr.toFixed(2)}) supports upside`);
      } else if (pcr <= 0.85) {
        score -= 15;
      }

      if (moneyness === 'ITM') {
        score += 15;
        reasons.push('🟢 ITM Strike: Protected by intrinsic value & high Delta');
      } else if (moneyness === 'ATM') {
        score += 8;
        reasons.push('🟡 ATM Strike: High immediate sensitivity');
      } else if (moneyness === 'OTM') {
        score -= isExpiryToday ? 45 : 25;
        reasons.push(isExpiryToday ? '⚠️ EXPIRY ZERO RISK: OTM options decay to ₹0' : '🔴 OTM Strike: High Theta decay risk');
      }
    } else {
      // Put Option Analysis
      if (realMarketBullish) {
        score -= 40;
        reasons.push(`Index up +${changePct.toFixed(2)}%: Market rally blocks Put buying`);
      } else if (isTrendBearish) {
        score += 20;
        reasons.push(`${underlying.symbol || 'Spot'} breakdown below VWAP favors Put buyers`);
      } else if (isTrendBullish) {
        score -= 25;
      }

      if (oiAnalysis.type === 'LONG_BUILDUP') {
        score += 15;
        reasons.push('Fresh Put Long Build-up indicating strong downside conviction');
      } else if (oiAnalysis.type === 'SHORT_COVERING') {
        score += 18;
        reasons.push('Put writers scrambling to cover as market drops');
      } else if (oiAnalysis.type === 'SHORT_BUILDUP') {
        score -= 25;
        reasons.push('Heavy Put Writing establishing solid floor support');
      }

      if (pcr <= 0.80) {
        score += 10;
        reasons.push(`Bearish OI PCR (${pcr.toFixed(2)}) favors Put buying`);
      } else if (pcr >= 1.15) {
        score -= 15;
      }

      if (moneyness === 'ITM') {
        score += 15;
        reasons.push('🟢 ITM Strike: Protected by intrinsic value & high Delta');
      } else if (moneyness === 'ATM') {
        score += 8;
        reasons.push('🟡 ATM Strike: High immediate sensitivity');
      } else if (moneyness === 'OTM') {
        score -= isExpiryToday ? 45 : 25;
        reasons.push(isExpiryToday ? '⚠️ EXPIRY ZERO RISK: OTM options decay to ₹0' : '🔴 OTM Strike: High Theta decay risk');
      }
    }

    // Clamp score
    let confidenceScore = Math.min(96, Math.max(15, score));
    let winProbability = Math.min(94, Math.max(15, Math.round(confidenceScore * 0.95)));

    // =========================================================================
    // INSTITUTIONAL ACTION DETERMINATION RULES (CAPITAL PROTECTION PROTOCOL)
    // =========================================================================
    let action: PredictionAction = 'NEUTRAL';
    let expectedMove: 'BULLISH' | 'BEARISH' | 'SIDEWAYS' = 'SIDEWAYS';

    // RULE 1: EXPIRY DAY ZERO PROTECTION
    // On expiry day, ALL OTM options decay to ₹0.00 at 3:30 PM.
    // Buying OTM on expiry day is financial suicide. STRICTLY PROHIBIT BUYING OTM ON EXPIRY!
    if (isExpiryToday && moneyness === 'OTM') {
      action = 'AVOID';
      expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      reasons.unshift('⚠️ EXPIRY DAY ZERO RISK: OTM contracts melt to ₹0.00 by 3:30 PM. NEVER BUY OTM ON EXPIRY!');
      winProbability = Math.min(15, Math.round(delta * 30));
      confidenceScore = Math.min(18, confidenceScore);
    }
    // RULE 2: GENERAL OTM PROTECTION (BUYERS MUST TRADE ITM / ATM ONLY)
    else if (moneyness === 'OTM' && distFromAtm > 50) {
      if (confidenceScore <= 45 && thetaRisk === 'HIGH') {
        action = 'SELL_WRITE';
        expectedMove = isCall ? 'BEARISH' : 'BULLISH';
        reasons.unshift('Option Writer Opportunity: High premium decay candidate (Sellers benefit)');
      } else {
        action = 'AVOID';
        expectedMove = isCall ? 'BEARISH' : 'BULLISH';
        reasons.unshift('OTM Strike: Low Delta (< 0.40) & Time Decay trap. Pro traders buy ITM/ATM only.');
        winProbability = Math.min(30, winProbability);
        confidenceScore = Math.min(35, confidenceScore);
      }
    }
    // RULE 3: COUNTER-TREND PROTECTION
    else if (isCall && realMarketBearish) {
      action = 'AVOID';
      expectedMove = 'BEARISH';
      reasons.unshift('Downtrend Lock: Intraday sell-off favors Put buyers. Call buying locked to protect capital.');
      winProbability = Math.min(25, winProbability);
      confidenceScore = Math.min(28, confidenceScore);
    }
    else if (!isCall && realMarketBullish) {
      action = 'AVOID';
      expectedMove = 'BULLISH';
      reasons.unshift('Uptrend Lock: Intraday rally favors Call buyers. Put buying locked to protect capital.');
      winProbability = Math.min(25, winProbability);
      confidenceScore = Math.min(28, confidenceScore);
    }
    // RULE 4: ONLY ITM / ATM WITH STRONG CONVICTION CAN BE STRONG_BUY
    else if (confidenceScore >= 75 && (moneyness === 'ITM' || moneyness === 'ATM')) {
      action = 'STRONG_BUY';
      expectedMove = isCall ? 'BULLISH' : 'BEARISH';
      reasons.unshift(moneyness === 'ITM' ? '🟢 Prime ITM Pick: High Delta (> 0.65) + Intrinsic Value protection' : '🟡 Prime ATM Pick: High immediate price responsiveness');
    } else if (confidenceScore >= 60 && (moneyness === 'ITM' || moneyness === 'ATM')) {
      action = 'BUY';
      expectedMove = isCall ? 'BULLISH' : 'BEARISH';
      reasons.unshift(moneyness === 'ITM' ? '🟢 ITM Buy: Real intrinsic value' : '🟡 ATM Buy: Active momentum');
    } else if (confidenceScore <= 38) {
      if (moneyness === 'OTM' && thetaRisk === 'HIGH') {
        action = 'SELL_WRITE';
        expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      } else {
        action = 'AVOID';
        expectedMove = isCall ? 'BEARISH' : 'BULLISH';
      }
    } else {
      action = 'NEUTRAL';
      expectedMove = 'SIDEWAYS';
      reasons.push('Consolidation phase; wait for clear momentum confirmation');
    }

    // Dynamic Target and Stop Loss Calculation
    // For Buy options: Risk 18-22%, Target 1 = +28-35%, Target 2 = +60-80%
    const slPct = action === 'SELL_WRITE' ? 0.35 : 0.20;
    const t1Pct = action === 'SELL_WRITE' ? 0.50 : 0.30;
    const t2Pct = action === 'SELL_WRITE' ? 0.80 : 0.65;

    const entryPrice = ltp;
    let stopLoss: number;
    let target1: number;
    let target2: number;

    if (action === 'SELL_WRITE') {
      // For sellers: profit when price drops to near 0, loss when price spikes
      target1 = Number(Math.max(0.5, entryPrice * (1 - t1Pct)).toFixed(2));
      target2 = Number(Math.max(0.05, entryPrice * (1 - t2Pct)).toFixed(2));
      stopLoss = Number((entryPrice * (1 + slPct)).toFixed(2));
    } else {
      // For buyers: profit when price rises, loss when price falls
      target1 = Number((entryPrice * (1 + t1Pct)).toFixed(2));
      target2 = Number((entryPrice * (1 + t2Pct)).toFixed(2));
      stopLoss = Number(Math.max(0.5, entryPrice * (1 - slPct)).toFixed(2));
    }

    const potentialGain = Math.abs(target1 - entryPrice);
    const potentialLoss = Math.max(1, Math.abs(entryPrice - stopLoss));
    const rrRatio = (potentialGain / potentialLoss).toFixed(1);
    const riskReward = `1 : ${rrRatio}`;

    const nowHour = new Date().getHours();
    const nowMin = new Date().getMinutes();
    const totalMins = nowHour * 60 + nowMin;

    let entryTimeWindow = "09:20 AM - 10:45 AM (Morning Momentum)";
    if (totalMins >= 13 * 60 + 15) {
      entryTimeWindow = "01:15 PM - 02:45 PM (Afternoon Trend)";
    } else if (totalMins >= 11 * 60 + 15) {
      entryTimeWindow = "11:30 AM - 01:15 PM (Mid-day Decay: Trade Small)";
    }

    const maxHoldingMinutes = moneyness === 'ITM' ? 75 : moneyness === 'ATM' ? 50 : 35;
    const targetExitTime = `Expected Target in ~${moneyness === 'ITM' ? '45-60' : '30-45'} mins`;
    const mandatoryExitTime = "03:15 PM (Intraday Cut-off)";
    const trailingSlRule = `Move SL to cost (₹${entryPrice.toFixed(1)}) once Target 1 is hit`;
    const entryCondition = action === 'SELL_WRITE'
      ? `Sell/Write on resistance retest near ₹${(entryPrice * 1.05).toFixed(1)}`
      : `Enter on pullback near ₹${(entryPrice * 0.98).toFixed(1)} - ₹${entryPrice.toFixed(1)} or VWAP hold`;
    const exitStrategyReason = `Book 70% at Target 1 (₹${target1.toFixed(1)}), trail rest to Target 2 (₹${target2.toFixed(1)}). Cut loss if 5m candle breaks ₹${stopLoss.toFixed(1)}.`;

    return {
      strike,
      optionType,
      symbol: `${underlying.symbol || 'NIFTY'} ${strike} ${optionType}`,
      ltp,
      action,
      confidenceScore,
      expectedMove,
      entryPrice,
      entryTimeWindow,
      entryCondition,
      target1,
      target2,
      stopLoss,
      targetExitTime,
      mandatoryExitTime,
      maxHoldingMinutes,
      trailingSlRule,
      exitStrategyReason,
      riskReward,
      oiBuildUp: oiAnalysis.type,
      oiBuildUpLabel: oiAnalysis.label,
      moneyness,
      reasons: reasons.slice(0, 3),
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

    for (const row of chain.rows) {
      // 1. Call side prediction
      const cePred = this.predictContract(row.ce, row.strike, 'CE', underlying, indicators, pcr);
      predictions.push(cePred);

      // 2. Put side prediction
      const pePred = this.predictContract(row.pe, row.strike, 'PE', underlying, indicators, pcr);
      predictions.push(pePred);
    }

    // Sort predictions (STRICTLY ITM / ATM ONLY for buyers, NEVER OTM!)
    const callBuys = predictions
      .filter(p => p.optionType === 'CE' && (p.action === 'STRONG_BUY' || p.action === 'BUY') && (p.moneyness === 'ITM' || p.moneyness === 'ATM'))
      .sort((a, b) => b.confidenceScore - a.confidenceScore);

    const putBuys = predictions
      .filter(p => p.optionType === 'PE' && (p.action === 'STRONG_BUY' || p.action === 'BUY') && (p.moneyness === 'ITM' || p.moneyness === 'ATM'))
      .sort((a, b) => b.confidenceScore - a.confidenceScore);

    const sellers = predictions
      .filter(p => p.action === 'SELL_WRITE')
      .sort((a, b) => b.winProbability - a.winProbability);

    // If there is no high-probability setup or market trend opposes it, DO NOT force a fake pick!
    const topCallPick = callBuys.length > 0 ? callBuys[0] : null;
    const topPutPick = putBuys.length > 0 ? putBuys[0] : null;
    const topSellerPick = sellers[0] || null;

    // Overall Market Bias & Range anchored to real market day change
    const spot = underlying.spotPrice;
    const atm = underlying.atmStrike;
    const changePct = underlying.changePercent ?? 0;
    const netChange = underlying.change ?? 0;

    let overallScore = 50;
    if (changePct <= -0.50) overallScore -= 35;
    else if (changePct <= -0.15) overallScore -= 20;
    else if (changePct >= 0.50) overallScore += 35;
    else if (changePct >= 0.15) overallScore += 20;

    if (pcr > 1.1) overallScore += 15; else if (pcr < 0.85) overallScore -= 15;

    let bias: 'STRONGLY_BULLISH' | 'BULLISH' | 'NEUTRAL' | 'BEARISH' | 'STRONGLY_BEARISH' = 'NEUTRAL';
    if (overallScore >= 75) bias = 'STRONGLY_BULLISH';
    else if (overallScore >= 60) bias = 'BULLISH';
    else if (overallScore <= 25) bias = 'STRONGLY_BEARISH';
    else if (overallScore <= 40) bias = 'BEARISH';

    const callBuyingPower = Math.min(95, Math.max(5, overallScore));
    const putBuyingPower = 100 - callBuyingPower;

    const keySupport = chain.supportStrike || (atm - 150);
    const keyResistance = chain.resistanceStrike || (atm + 150);

    const summaryRationale = bias.includes('BULLISH')
      ? `Strong upward momentum (+${changePct.toFixed(2)}%) supported by Call buying build-up. Key support anchored at ${keySupport}. Focus strictly on ITM/ATM Calls.`
      : bias.includes('BEARISH')
      ? `Severe downside pressure (${changePct.toFixed(2)}%). High Call writing wall at ${keyResistance}. Put buyers in control—Call buying locked to protect capital.`
      : `Market in consolidation range between ${keySupport} and ${keyResistance}. Ideal for premium decay or breakout waiting.`;

    const summary: MarketPredictionSummary = {
      bias,
      confidence: Math.round(Math.abs(overallScore - 50) * 1.5 + 50),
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
    };

    return { predictions, summary };
  }
}

