// ==============================================================================
// Pro Strategy Lab — Separate Intraday NIFTY 50 Options Playbook
// Completely isolated read-only menu: does not interact with or modify
// Prediction, Signals & Alerts, Option Chain, or Paper Trading state.
// ==============================================================================

import React, { useMemo, useState } from 'react';
import {
  UnderlyingSnapshot, OptionChainSnapshot, TechnicalIndicatorData
} from '../types/market';
import {
  IntradayStrategyEngine, StrategyStatus
} from '../services/intradayStrategyEngine';
import {
  Lightbulb, ShieldCheck, Calculator, CheckCircle2,
  Layers, Gauge, History, TrendingUp, TrendingDown
} from 'lucide-react';

interface ProIntradayStrategiesProps {
  underlying: UnderlyingSnapshot | null;
  optionChain: OptionChainSnapshot | null;
  indicators: TechnicalIndicatorData | null;
}

export const ProIntradayStrategies: React.FC<ProIntradayStrategiesProps> = ({
  underlying,
  optionChain,
  indicators,
}) => {
  // Standalone read-only risk calculator state
  const [capital, setCapital] = useState<number>(30000);
  const [maxLossPerTrade, setMaxLossPerTrade] = useState<number>(1500);
  const [optionPremium, setOptionPremium] = useState<number>(220);
  const [slPercent, setSlPercent] = useState<number>(10);

  const report = useMemo(() => {
    return IntradayStrategyEngine.analyze(underlying, optionChain, indicators);
  }, [underlying, optionChain, indicators]);

  // Position Sizing Math (1 NIFTY lot = 65 qty)
  const riskCalc = useMemo(() => {
    const lotSize = 65;
    const slPoints = Math.max(1, Number(((optionPremium * slPercent) / 100).toFixed(2)));
    const riskPerLot = Number((slPoints * lotSize).toFixed(0));
    const costPerLot = Number((optionPremium * lotSize).toFixed(0));
    const maxLotsByRisk = riskPerLot > 0 ? Math.floor(maxLossPerTrade / riskPerLot) : 0;
    const maxLotsByCapital = costPerLot > 0 ? Math.floor(capital / costPerLot) : 0;
    const safeLots = Math.max(0, Math.min(maxLotsByRisk, maxLotsByCapital));
    const t1Price = Number((optionPremium + slPoints * 1.8).toFixed(2));
    const t2Price = Number((optionPremium + slPoints * 3.0).toFixed(2));
    return {
      slPoints,
      slPrice: Number(Math.max(0.5, optionPremium - slPoints).toFixed(2)),
      riskPerLot,
      costPerLot,
      safeLots,
      t1Price,
      t2Price,
      profitAtT1OneLot: Number((slPoints * 1.8 * lotSize).toFixed(0)),
    };
  }, [capital, maxLossPerTrade, optionPremium, slPercent]);

  const getStatusBadge = (status: StrategyStatus) => {
    switch (status) {
      case 'TRIGGERED':
        return <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40">ACTIVE TRIGGER</span>;
      case 'READY':
        return <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/40">SETUP READY</span>;
      case 'BLOCKED':
        return <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/40">LOCKED / AVOID</span>;
      default:
        return <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">WAITING</span>;
    }
  };

  if (!report || !underlying || !optionChain) {
    return (
      <div className="p-8 text-center text-slate-500 dark:text-slate-400 font-mono">
        Waiting for NIFTY 50 snapshot to evaluate intraday strategies...
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4 font-mono max-w-7xl mx-auto">
      {/* =================================================================== */}
      {/* 1. ISOLATED MENU HEADER & MARKET SESSION SCORECARD                  */}
      {/* =================================================================== */}
      <div className="rounded-2xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4 pb-4 border-b border-terminal-800">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
              <Lightbulb className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
                <span>Pro Intraday Strategy Lab</span>
                <span className="px-2 py-0.5 rounded text-[10px] bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/30 font-bold">
                  INDEPENDENT READ-ONLY MENU
                </span>
              </h1>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                15m+5m Multi-Timeframe Confluence, Defined-Risk Debit Spreads, Daily Exhaustion Meter, Profit Ladder &amp; Candle Replay.
              </p>
            </div>
          </div>

          <div className={`px-3.5 py-2 rounded-xl border text-xs font-extrabold ${
            report.verdictColor === 'emerald'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
              : report.verdictColor === 'rose'
                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40'
                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
          }`}>
            VERDICT: {report.verdict}
          </div>
        </div>

        {/* Live Intraday Regime Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-terminal-850 border border-terminal-700/80">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">TREND STRENGTH</span>
            <span className="text-base font-extrabold text-slate-900 dark:text-white">{report.trendScore}/100</span>
          </div>
          <div className="p-3 rounded-xl bg-terminal-850 border border-terminal-700/80">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">CHOP / WHIPSAW RISK</span>
            <span className={`text-base font-extrabold ${report.chopRisk === 'HIGH' ? 'text-rose-500' : report.chopRisk === 'MODERATE' ? 'text-amber-500' : 'text-emerald-500'}`}>
              {report.chopRisk}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-terminal-850 border border-terminal-700/80">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">EXPIRY DANGER</span>
            <span className={`text-sm font-extrabold ${report.isExpiryToday ? 'text-rose-500' : 'text-emerald-500'}`}>
              {report.expiryDangerLevel}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-terminal-850 border border-terminal-700/80">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">15m ORB RANGE</span>
            <span className="text-sm font-bold text-slate-900 dark:text-white">
              {report.orbLow.toFixed(0)} – {report.orbHigh.toFixed(0)}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-terminal-850 border border-terminal-700/80">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">VWAP / 5m ATR</span>
            <span className="text-sm font-bold text-blue-600 dark:text-blue-400">
              ₹{report.vwap.toFixed(0)} / {report.atr} pts
            </span>
          </div>
          <div className="p-3 rounded-xl bg-terminal-850 border border-terminal-700/80">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">MAX PAIN DIST</span>
            <span className="text-sm font-bold text-slate-900 dark:text-white">
              {report.maxPainDistance} pts (₹{optionChain.maxPainStrike})
            </span>
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* 2. MULTI-TIMEFRAME CONFLUENCE (15m + 5m) & DAILY EXHAUSTION METER   */}
      {/* =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* MTF Confluence */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-4 shadow-lg space-y-3">
          <div className="flex items-center justify-between border-b border-terminal-800 pb-2.5">
            <span className="text-xs font-extrabold uppercase text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="h-4 w-4 text-blue-500" />
              15m + 5m Multi-Timeframe Filter
            </span>
            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
              report.mtf.aligned
                ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
            }`}>
              {report.mtf.aligned ? 'ALIGNED' : 'UNALIGNED'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs text-center">
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">5m ENTRY TREND</span>
              <span className={`font-extrabold ${report.mtf.trend5m === 'BULLISH' ? 'text-emerald-500' : report.mtf.trend5m === 'BEARISH' ? 'text-rose-500' : 'text-amber-500'}`}>
                {report.mtf.trend5m}
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">15m BIG TREND</span>
              <span className={`font-extrabold ${report.mtf.trend15m === 'BULLISH' ? 'text-emerald-500' : report.mtf.trend15m === 'BEARISH' ? 'text-rose-500' : 'text-amber-500'}`}>
                {report.mtf.trend15m}
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">15m RSI(14)</span>
              <span className="font-extrabold text-slate-900 dark:text-white">{report.mtf.rsi15m.toFixed(1)}</span>
            </div>
          </div>
          <div className="text-[11px] text-slate-700 dark:text-slate-300 font-semibold">
            {report.mtf.verdictText} (15m EMA 9/20: {report.mtf.ema9_15m.toFixed(0)} / {report.mtf.ema20_15m.toFixed(0)})
          </div>
        </div>

        {/* Straddle Expected-Move & Exhaustion Meter */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-4 shadow-lg space-y-3">
          <div className="flex items-center justify-between border-b border-terminal-800 pb-2.5">
            <span className="text-xs font-extrabold uppercase text-slate-900 dark:text-white flex items-center gap-2">
              <Gauge className="h-4 w-4 text-purple-500" />
              ATM Straddle Expected-Move &amp; Exhaustion Meter
            </span>
            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
              report.exhaustion.isExhausted
                ? 'bg-rose-500/20 text-rose-500'
                : 'bg-emerald-500/20 text-emerald-500'
            }`}>
              {report.exhaustion.rangeUsedPercent}% USED
            </span>
          </div>
          <div className="h-2.5 w-full bg-terminal-850 rounded-full overflow-hidden border border-terminal-700">
            <div
              className={`h-full transition-all ${
                report.exhaustion.isExhausted ? 'bg-rose-500' : report.exhaustion.rangeUsedPercent >= 60 ? 'bg-amber-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.min(100, report.exhaustion.rangeUsedPercent)}%` }}
            />
          </div>
          <div className="grid grid-cols-3 gap-2 text-[11px] text-slate-600 dark:text-slate-300">
            <div>ATM Straddle: <strong className="text-slate-900 dark:text-white">₹{report.exhaustion.straddlePremium}</strong></div>
            <div>Implied Move: <strong className="text-blue-500">±{report.exhaustion.impliedDailyMovePts} pts</strong></div>
            <div>Today Range: <strong className="text-slate-900 dark:text-white">{report.exhaustion.dayRangeUsedPts} pts</strong></div>
          </div>
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
            {report.exhaustion.statusLabel}
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* 3. DEFINED-RISK VERTICAL DEBIT SPREADS (EXPIRY & VOLATILITY SHIELD) */}
      {/* =================================================================== */}
      <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-terminal-800">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white uppercase flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              Defined-Risk Vertical Debit Spreads (Cuts Loss &amp; Theta by ~35–50%)
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Buy 1-step ITM + Sell 2-step OTM simultaneously — caps max loss even on sudden market crashes.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {report.spreads.map((sp) => (
            <div key={sp.id} className="p-4 rounded-xl bg-terminal-850 border border-terminal-700/80 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-slate-900 dark:text-white flex items-center gap-1.5">
                  {sp.id.includes('bull') ? <TrendingUp className="h-4 w-4 text-emerald-500" /> : <TrendingDown className="h-4 w-4 text-rose-500" />}
                  {sp.name}
                </span>
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${sp.id.includes('bull') ? 'bg-emerald-500/15 text-emerald-500' : 'bg-rose-500/15 text-rose-500'}`}>
                  {sp.riskReward}
                </span>
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">{sp.buyLegSymbol}</span>
                  <span className="font-bold text-slate-900 dark:text-white">{sp.buyLegLtp !== null ? `₹${sp.buyLegLtp.toFixed(2)}` : 'Waiting quote'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-rose-600 dark:text-rose-400 font-semibold">{sp.sellLegSymbol}</span>
                  <span className="font-bold text-slate-900 dark:text-white">{sp.sellLegLtp !== null ? `-₹${sp.sellLegLtp.toFixed(2)}` : 'Waiting quote'}</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-terminal-700 text-center text-[11px]">
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">MAX LOSS (1 LOT)</span>
                  <span className="font-extrabold text-rose-500">{sp.maxLossPerLot !== null ? `₹${sp.maxLossPerLot.toLocaleString('en-IN')}` : '—'}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">MAX PROFIT (1 LOT)</span>
                  <span className="font-extrabold text-emerald-500">{sp.maxProfitPerLot !== null ? `₹${sp.maxProfitPerLot.toLocaleString('en-IN')}` : '—'}</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">BREAKEVEN SPOT</span>
                  <span className="font-extrabold text-blue-500">{sp.breakevenSpot ? `₹${sp.breakevenSpot}` : '—'}</span>
                </div>
              </div>

              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                ✓ {sp.thetaBenefit} (Spread width: {sp.spreadWidth} pts)
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* =================================================================== */}
      {/* 4. 4 BATTLE-TESTED STRATEGIES WITH 3-STEP PROFIT LADDER             */}
      {/* =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {report.strategies.map((st) => (
          <div key={st.id} className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-lg space-y-3 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-terminal-800">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">{st.name}</h3>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">{st.subtitle}</p>
                </div>
                {getStatusBadge(st.status)}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 bg-terminal-850 p-3 rounded-lg border border-terminal-700/80 text-xs">
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">RECOMMENDED STRIKE</span>
                  <span className="font-extrabold text-slate-900 dark:text-white">{st.recommendedContract}</span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">LIVE OPTION LTP</span>
                  <span className="font-extrabold text-blue-600 dark:text-blue-400">
                    {st.contractLtp ? `₹${st.contractLtp.toFixed(2)}` : '—'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/20">
                  <span className="text-[10px] text-rose-600 dark:text-rose-400 block">TIGHT OPT SL</span>
                  <span className="font-extrabold text-rose-600 dark:text-rose-400">
                    {st.optionStopLoss ? `₹${st.optionStopLoss}` : '—'}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block">TARGET 1</span>
                  <span className="font-extrabold text-emerald-600 dark:text-emerald-400">
                    {st.optionTarget1 ? `₹${st.optionTarget1}` : '—'}
                  </span>
                </div>
                <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block">TARGET 2</span>
                  <span className="font-extrabold text-emerald-600 dark:text-emerald-400">
                    {st.optionTarget2 ? `₹${st.optionTarget2}` : '—'}
                  </span>
                </div>
              </div>

              {/* 3-Step Profit-Lock Ladder */}
              <div className="p-2.5 rounded-lg bg-terminal-850/80 border border-terminal-700/80 space-y-1 text-[10px]">
                <div className="font-bold text-blue-500 uppercase">3-Step Profit-Lock &amp; Time-Stop Ladder</div>
                <div className="text-slate-700 dark:text-slate-300"><strong>1. {st.profitLadder.step1Trigger}:</strong> {st.profitLadder.step1Rule}</div>
                <div className="text-slate-700 dark:text-slate-300"><strong>2. {st.profitLadder.step2Trigger}:</strong> {st.profitLadder.step2Rule}</div>
                <div className="text-amber-600 dark:text-amber-400"><strong>3. Time-Stop:</strong> {st.profitLadder.timeStopRule}</div>
              </div>

              <div className="space-y-1 text-[11px] text-slate-700 dark:text-slate-300">
                <div><strong className="text-blue-600 dark:text-blue-400">Entry Rule:</strong> {st.entryTrigger}</div>
                <div><strong className="text-rose-600 dark:text-rose-400">Spot Invalidation:</strong> {st.spotStopLoss}</div>
              </div>
            </div>

            <div className="p-2 rounded bg-amber-500/10 border border-amber-500/25 text-[10px] text-amber-800 dark:text-amber-300 font-semibold">
              ⚠️ {st.riskNote}
            </div>
          </div>
        ))}
      </div>

      {/* =================================================================== */}
      {/* 5. CANDLE STRATEGY REPLAY BACKTESTER & SAFE LOT-SIZE CALCULATOR     */}
      {/* =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Recent 5m Candle Replay Backtester */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-xl space-y-3">
          <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-blue-500" />
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white uppercase">
                  Recent 5m Candle Replay Backtester
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Walk-forward simulation on loaded {report.backtest.candlesAnalyzed} 5m bars (1.0×ATR SL / 1.75×ATR Target)
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 text-center text-xs">
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">SIGNALS</span>
              <span className="font-extrabold text-slate-900 dark:text-white">{report.backtest.totalSignals}</span>
            </div>
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">WIN RATE</span>
              <span className="font-extrabold text-emerald-500">{report.backtest.winRatePercent}%</span>
            </div>
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">PROFIT FACTOR</span>
              <span className="font-extrabold text-blue-500">{report.backtest.profitFactor}</span>
            </div>
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80">
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">NET SPOT PTS</span>
              <span className={`font-extrabold ${report.backtest.netSpotPoints >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                {report.backtest.netSpotPoints >= 0 ? '+' : ''}{report.backtest.netSpotPoints}
              </span>
            </div>
          </div>

          <div className="space-y-1.5 text-[11px] max-h-48 overflow-y-auto">
            {report.backtest.recentTrades.length === 0 ? (
              <div className="py-6 text-center text-slate-500 italic">
                Connect Angel One live feed to load 100+ real 5m intraday candles for replay stats.
              </div>
            ) : (
              report.backtest.recentTrades.map((t, idx) => (
                <div key={idx} className="flex items-center justify-between p-2 rounded bg-terminal-850 border border-terminal-700/70">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">{t.timeLabel}</span>
                    <span className={`font-bold ${t.side.includes('CE') ? 'text-emerald-500' : 'text-rose-500'}`}>{t.side}</span>
                    <span className="text-slate-600 dark:text-slate-400">{t.entrySpot} → {t.exitSpot}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-400">{t.outcome}</span>
                    <span className={`font-extrabold ${t.pointsPnl >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>
                      {t.pointsPnl >= 0 ? '+' : ''}{t.pointsPnl} pts
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Safe Lot Size Calculator */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-xl space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-terminal-800">
            <Calculator className="h-5 w-5 text-emerald-500" />
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white uppercase">
                Safe Lot-Size &amp; Max-Loss Guard (Stop Big Losses!)
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400">
                Calculate exact lot count BEFORE entering so a sudden SL never costs ₹6,600
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">TRADING CAPITAL (₹)</label>
              <input
                type="number"
                value={capital}
                onChange={(e) => setCapital(Math.max(5000, Number(e.target.value)))}
                className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">MAX LOSS LIMIT / TRADE (₹)</label>
              <input
                type="number"
                value={maxLossPerTrade}
                onChange={(e) => setMaxLossPerTrade(Math.max(200, Number(e.target.value)))}
                className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-rose-600 dark:text-rose-400 font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">OPTION ENTRY PRICE (₹)</label>
              <input
                type="number"
                value={optionPremium}
                onChange={(e) => setOptionPremium(Math.max(10, Number(e.target.value)))}
                className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-bold"
              />
            </div>
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">STOP-LOSS (%)</label>
              <input
                type="number"
                min="5"
                max="25"
                value={slPercent}
                onChange={(e) => setSlPercent(Math.max(5, Math.min(25, Number(e.target.value))))}
                className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-bold"
              />
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-terminal-850 border border-terminal-700 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Safe Allowed Lots (65 qty/lot):</span>
              <span className={`font-extrabold text-sm ${riskCalc.safeLots === 0 ? 'text-rose-500' : 'text-emerald-500'}`}>
                {riskCalc.safeLots} {riskCalc.safeLots === 1 ? 'Lot' : 'Lots'} ({riskCalc.safeLots * 65} qty)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Loss for 1 Lot at {slPercent}% SL (₹{riskCalc.slPrice}):</span>
              <span className="font-bold text-rose-600 dark:text-rose-400">₹{riskCalc.riskPerLot.toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600 dark:text-slate-400">Loss for 2 Lots (130 qty) at same SL:</span>
              <span className="font-bold text-rose-600 dark:text-rose-400">₹{(riskCalc.riskPerLot * 2).toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between pt-1.5 border-t border-terminal-700">
              <span className="text-slate-600 dark:text-slate-400">Target 1 (1:1.8 R:R) / Profit (1 Lot):</span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">₹{riskCalc.t1Price} (+₹{riskCalc.profitAtT1OneLot.toLocaleString('en-IN')})</span>
            </div>
          </div>
        </div>
      </div>

      {/* Golden Intraday Rules */}
      <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-xl space-y-3">
        <div className="flex items-center gap-2 pb-3 border-b border-terminal-800">
          <ShieldCheck className="h-5 w-5 text-blue-500" />
          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white uppercase">
            6 Core Discipline Rules for Consistent NIFTY 50 Intraday Trading
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-700 dark:text-slate-300">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
            <span><strong>Trade 1 Lot on Expiry Day:</strong> Weekly expiry gamma doubles option speed. Use Debit Spreads or 1 lot Deep ITM.</span>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
            <span><strong>5m + 15m Must Agree:</strong> Never take a 5m Call/Put signal that conflicts with the 15m EMA trend.</span>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
            <span><strong>Respect Exhaustion Meter:</strong> When &gt;85% of the ATM Straddle expected move is already done, skip breakouts.</span>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
            <span><strong>Follow the 3-Step Ladder:</strong> Move SL to -4% at +10% gain, and to Breakeven after Target 1.</span>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
            <span><strong>2-Loss Daily Circuit Breaker:</strong> Stop for the day after 2 consecutive SL hits — protects the whole week.</span>
          </div>
          <div className="flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
            <span><strong>20–25 Min Time-Stop:</strong> If the option doesn&apos;t move into profit quickly, exit flat before Theta erodes it.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
