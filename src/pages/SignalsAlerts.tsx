// ==============================================================================
// Signals & Alerts Live Command Center
// Symmetric Bullish/Bearish Signal Engine, Global Threshold & Reversal Alerts,
// Browser Desktop Push + Audio Chimes, and Live Triggered Event History
// ==============================================================================

import React, { useState, useEffect } from 'react';
import {
  SignalOutput, OptionChainSnapshot, UnderlyingSnapshot, TechnicalIndicatorData
} from '../types/market';
import {
  alertManager, LiveAlert, ThresholdAlert, ThresholdMetric, AlertLogEntry
} from '../services/alertManager';
import {
  Bell, BellRing, Compass, CheckCircle2, XCircle, ShieldAlert,
  Zap, Plus, Trash2, Volume2, VolumeX, RotateCcw, Check, Activity
} from 'lucide-react';

interface SignalsAlertsProps {
  signal: SignalOutput | null;
  optionChain: OptionChainSnapshot | null;
  underlying?: UnderlyingSnapshot | null;
  indicators?: TechnicalIndicatorData | null;
  onQuickTrade: (symbol: string, strike: number, type: 'CE' | 'PE', price: number) => void;
}

const METRIC_LABELS: Record<ThresholdMetric, string> = {
  SPOT_ABOVE: 'NIFTY Spot Crosses Above (₹)',
  SPOT_BELOW: 'NIFTY Spot Crosses Below (₹)',
  PCR_ABOVE: 'OI PCR Rises Above',
  PCR_BELOW: 'OI PCR Drops Below',
  ATM_CHANGE: 'ATM Strike Shifts From',
};

export const SignalsAlerts: React.FC<SignalsAlertsProps> = ({
  signal,
  optionChain,
  underlying,
  indicators,
  onQuickTrade,
}) => {
  const [strikeAlerts, setStrikeAlerts] = useState<LiveAlert[]>(() => alertManager.getAllAlerts());
  const [thresholds, setThresholds] = useState<ThresholdAlert[]>(() => alertManager.getThresholdAlerts());
  const [alertLog, setAlertLog] = useState<AlertLogEntry[]>(() => alertManager.getAlertLog());
  const [autoSignalEnabled, setAutoSignalEnabled] = useState<boolean>(() => alertManager.getAutoSignalAlerts());
  const [notifPerm, setNotifPerm] = useState<NotificationPermission>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default'
  );

  const liveSpot = Math.round(underlying?.spotPrice || signal?.underlyingPrice || 25650);
  const liveAtm = underlying?.atmStrike || optionChain?.atmStrike || signal?.atmStrike || 25650;
  const livePcr = optionChain?.oiPcr || 1.0;

  const [newAlertName, setNewAlertName] = useState('');
  const [newMetric, setNewMetric] = useState<ThresholdMetric>('SPOT_ABOVE');
  const [newTarget, setNewTarget] = useState<string>(() => String(liveSpot + 50));

  useEffect(() => {
    return alertManager.subscribe((alerts, _toast, thr, log) => {
      setStrikeAlerts([...alerts]);
      if (thr) setThresholds([...thr]);
      if (log) setAlertLog([...log]);
      setAutoSignalEnabled(alertManager.getAutoSignalAlerts());
    });
  }, []);

  const handleMetricChange = (m: ThresholdMetric) => {
    setNewMetric(m);
    if (m === 'SPOT_ABOVE') setNewTarget(String(Math.round(liveSpot + 40)));
    else if (m === 'SPOT_BELOW') setNewTarget(String(Math.round(liveSpot - 40)));
    else if (m === 'PCR_ABOVE') setNewTarget('1.15');
    else if (m === 'PCR_BELOW') setNewTarget('0.85');
    else if (m === 'ATM_CHANGE') setNewTarget(String(liveAtm));
  };

  const handleAddThreshold = (e: React.FormEvent) => {
    e.preventDefault();
    const targetNum = parseFloat(newTarget);
    if (isNaN(targetNum) || targetNum <= 0) return;
    const autoName = newAlertName.trim() || `${METRIC_LABELS[newMetric].split('(')[0].trim()} ${targetNum}`;
    alertManager.addThresholdAlert({
      name: autoName,
      metric: newMetric,
      target: targetNum,
    });
    setNewAlertName('');
  };

  const handleRequestPush = async () => {
    const perm = await alertManager.requestNotificationPermission();
    setNotifPerm(perm);
  };

  const handleToggleAutoSignal = () => {
    const next = !autoSignalEnabled;
    alertManager.setAutoSignalAlerts(next);
    setAutoSignalEnabled(next);
  };

  const isSignalActionable = Boolean(
    signal && signal.direction !== 'NEUTRAL' && signal.contractLtp > 0
  );
  const sigOptType: 'CE' | 'PE' = signal?.optionType || (signal?.direction === 'BEARISH_BIAS' ? 'PE' : 'CE');
  const isSignalArmed = Boolean(signal && alertManager.getAlert(signal.atmStrike, sigOptType));

  const handleArmSignalAlert = () => {
    if (!signal || !isSignalActionable) return;
    const existing = alertManager.getAlert(signal.atmStrike, sigOptType);
    if (existing) {
      alertManager.removeAlert(existing.id);
    } else {
      alertManager.setAlert({
        strike: signal.atmStrike,
        optionType: sigOptType,
        symbol: signal.suggestedContract,
        action: 'BUY',
        entryPrice: signal.contractLtp,
        target1: signal.targetPrice,
        target2: Number((signal.targetPrice * 1.15).toFixed(2)),
        stopLoss: signal.stopLossPrice,
        spotInvalidation: signal.spotInvalidation,
        maxHoldMinutes: 45,
      });
    }
  };

  return (
    <div className="p-4 space-y-4 font-mono max-w-7xl mx-auto">
      {underlying?.marketStatus === 'CLOSED' && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex items-center justify-between gap-3 text-xs text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2 font-bold">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              NSE MARKET CLOSED (Post 03:30 PM IST / Weekend) — Post-market signals and automatic alerts are paused until 09:15 AM IST.
            </span>
          </div>
          <span className="px-2 py-0.5 rounded bg-amber-500/20 text-[10px] font-extrabold shrink-0">MARKET CLOSED</span>
        </div>
      )}

      {/* =================================================================== */}
      {/* 1. GLOBAL AUTO-ALERT & PUSH NOTIFICATION CONTROLS                   */}
      {/* =================================================================== */}
      <div className="rounded-xl border border-blue-500/30 bg-blue-500/10 dark:bg-blue-950/20 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={handleToggleAutoSignal}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border font-bold transition-all cursor-pointer ${
              autoSignalEnabled
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-sm'
                : 'bg-white dark:bg-terminal-850 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-terminal-700'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>Auto-Alert on Signal: {autoSignalEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <span className="text-[11px] text-slate-700 dark:text-slate-300">
            Monitors live ticks globally across all tabs while the app is open
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => alertManager.testSound('ENTRY')}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-bold flex items-center gap-1 cursor-pointer"
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>Test Signal Chime</span>
          </button>
          <button
            onClick={() => alertManager.testSound('STOPLOSS')}
            className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/30 font-bold flex items-center gap-1 cursor-pointer"
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>Test Warning</span>
          </button>

          {notifPerm !== 'granted' ? (
            <button
              onClick={handleRequestPush}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer"
            >
              Enable Browser Push
            </button>
          ) : (
            <span className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 font-bold flex items-center gap-1">
              <Check className="h-3.5 w-3.5" /> Push Enabled
            </span>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* 2. ACTIVE QUANTITATIVE SIGNAL CARD                                  */}
      {/* =================================================================== */}
      <div className="rounded-xl border border-terminal-800 bg-terminal-900/95 p-5 shadow-xl">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between pb-4 border-b border-terminal-800 gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Compass className="h-5 w-5 text-blue-600 dark:text-blue-400" />
              <h3 className="text-base font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Live Rule-Based Market Signal
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              Symmetric 5-factor check (EMA 9/20, VWAP, RSI 14, OI PCR, MACD) with ATR × Delta option levels.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${
              signal?.direction === 'BULLISH_BIAS'
                ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/40'
                : signal?.direction === 'BEARISH_BIAS'
                  ? 'bg-rose-500/20 text-rose-700 dark:text-rose-400 border border-rose-500/40'
                  : 'bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/40'
            }`}>
              {signal?.direction === 'NEUTRAL' ? 'NEUTRAL / NO TRADE' : (signal?.direction?.replace('_', ' ') || 'NEUTRAL')}
            </span>
            {signal?.confidence !== undefined && (
              <span className="px-2.5 py-1 rounded-lg bg-terminal-850 border border-terminal-700 text-xs font-bold text-slate-900 dark:text-white">
                {signal.rulesPassed.length}/5 Rules ({signal.confidence}%)
              </span>
            )}
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {signal?.timestamp ? new Date(signal.timestamp).toLocaleTimeString() : '--:--:--'}
            </span>
          </div>
        </div>

        {/* Signal Key Parameters */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="bg-terminal-850 p-3 rounded-lg border border-terminal-700/80">
            <span className="text-slate-500 dark:text-slate-400 block text-[10px]">SUGGESTED OPTION</span>
            <span className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 block">
              {signal?.suggestedContract || 'WAIT'}
            </span>
            <span className="text-emerald-600 dark:text-emerald-400 text-[11px] font-semibold">
              Option LTP: {signal?.contractLtp && signal.contractLtp > 0 ? `₹${signal.contractLtp.toFixed(2)}` : 'Waiting / No Trade'}
            </span>
          </div>

          <div className="bg-terminal-850 p-3 rounded-lg border border-terminal-700/80">
            <span className="text-slate-500 dark:text-slate-400 block text-[10px]">OPTION TARGET & STOP-LOSS</span>
            <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400 mt-0.5 block">
              Target: {signal?.targetPrice && signal.targetPrice > 0 ? `₹${signal.targetPrice.toFixed(2)}` : '—'}
            </span>
            <span className="text-rose-600 dark:text-rose-400 text-[11px] font-semibold">
              SL: {signal?.stopLossPrice && signal.stopLossPrice > 0 ? `₹${signal.stopLossPrice.toFixed(2)}` : '—'}
            </span>
          </div>

          <div className="bg-terminal-850 p-3 rounded-lg border border-terminal-700/80">
            <span className="text-slate-500 dark:text-slate-400 block text-[10px]">SPOT INVALIDATION & R:R</span>
            <span className="text-sm font-bold text-rose-600 dark:text-rose-400 mt-0.5 block">
              {signal?.spotInvalidation
                ? `Exit if Spot ${signal.direction === 'BEARISH_BIAS' ? '>' : '<'} ₹${signal.spotInvalidation}`
                : 'VWAP Pivot'}
            </span>
            <span className="text-blue-600 dark:text-blue-400 text-[11px] font-semibold">
              R:R {signal?.riskRewardRatio || 'N/A'} • VWAP ₹{indicators?.vwap?.toFixed(1) || '—'}
            </span>
          </div>

          <div className="bg-terminal-850 p-3 rounded-lg border border-terminal-700/80 flex flex-col justify-center gap-2">
            <button
              onClick={handleArmSignalAlert}
              disabled={!isSignalActionable}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg border text-xs font-bold transition-colors ${
                !isSignalActionable
                  ? 'opacity-40 cursor-not-allowed border-terminal-700 text-slate-400'
                  : isSignalArmed
                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/50 cursor-pointer'
                    : 'bg-white dark:bg-terminal-800 text-slate-800 dark:text-slate-200 border-slate-300 dark:border-terminal-700 hover:border-amber-500 cursor-pointer'
              }`}
            >
              <Bell className="h-3.5 w-3.5" />
              <span>{isSignalArmed ? 'Signal Alert Armed' : 'Arm Live Alert'}</span>
            </button>

            <button
              disabled={!isSignalActionable}
              onClick={() => {
                if (!signal || !isSignalActionable) return;
                onQuickTrade(
                  signal.suggestedContract,
                  signal.atmStrike,
                  sigOptType,
                  signal.contractLtp
                );
              }}
              className={`flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg font-bold text-xs shadow-md transition-colors ${
                isSignalActionable
                  ? 'bg-blue-600 hover:bg-blue-500 text-white cursor-pointer'
                  : 'bg-slate-300 dark:bg-terminal-800 text-slate-500 cursor-not-allowed'
              }`}
            >
              <Zap className="h-3.5 w-3.5" />
              <span>{isSignalActionable ? 'Paper Trade Signal' : 'Wait for Confirmation'}</span>
            </button>
          </div>
        </div>

        {/* Primary Rationale & Invalidating Conditions */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-3.5 rounded-lg bg-terminal-850/70 border border-terminal-700">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-300">PRIMARY ANALYTICAL RATIONALE</div>
            <p className="mt-1 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {signal?.primaryReason || 'Waiting for live indicator confirmation.'}
            </p>
          </div>

          <div className="p-3.5 rounded-lg bg-rose-500/10 dark:bg-rose-950/15 border border-rose-500/30">
            <div className="text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
              <ShieldAlert className="h-4 w-4" />
              <span>INVALIDATING CONDITIONS (CAPITAL PROTECTION)</span>
            </div>
            <p className="mt-1 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {signal?.invalidatingConditions || 'Exit immediately if spot crosses against VWAP.'}
            </p>
          </div>
        </div>

        {/* Rules Passed & Failed Checklist */}
        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-3 rounded-lg bg-emerald-500/5 dark:bg-emerald-950/10 border border-emerald-500/30">
            <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 mb-2">
              <CheckCircle2 className="h-4 w-4" />
              <span>RULES PASSED ({signal?.rulesPassed?.length || 0})</span>
            </div>
            <div className="space-y-2">
              {signal?.rulesPassed?.map((rule, idx) => (
                <div key={idx} className="text-xs border-b border-terminal-800/40 pb-1.5 last:border-0">
                  <div className="font-semibold text-slate-900 dark:text-white">{rule.name}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">{rule.actualValue}</div>
                </div>
              ))}
              {(!signal?.rulesPassed || signal.rulesPassed.length === 0) && (
                <div className="text-xs text-slate-500 italic">No rules passed yet.</div>
              )}
            </div>
          </div>

          <div className="p-3 rounded-lg bg-rose-500/5 dark:bg-rose-950/10 border border-rose-500/30">
            <div className="text-xs font-bold text-rose-700 dark:text-rose-400 flex items-center gap-1.5 mb-2">
              <XCircle className="h-4 w-4" />
              <span>RULES FAILED / INHIBITED ({signal?.rulesFailed?.length || 0})</span>
            </div>
            <div className="space-y-2">
              {signal?.rulesFailed?.map((rule, idx) => (
                <div key={idx} className="text-xs border-b border-terminal-800/40 pb-1.5 last:border-0">
                  <div className="font-semibold text-slate-800 dark:text-slate-300">{rule.name}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">{rule.actualValue}</div>
                </div>
              ))}
              {(!signal?.rulesFailed || signal.rulesFailed.length === 0) && (
                <div className="text-xs text-emerald-600 dark:text-emerald-400 italic">All 5 confluence rules satisfied!</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* 3. REAL-TIME THRESHOLD ALERTS & ARMED STRIKE ALERTS                 */}
      {/* =================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Custom Spot / PCR / ATM Threshold Alerts */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/90 p-5 shadow-xl">
          <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
            <div className="flex items-center gap-2">
              <BellRing className="h-5 w-5 text-amber-500" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Live Threshold Alerts
              </h3>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Spot: ₹{liveSpot} • PCR: {livePcr}
            </span>
          </div>

          <form onSubmit={handleAddThreshold} className="mt-4 space-y-2.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <select
                value={newMetric}
                onChange={(e) => handleMetricChange(e.target.value as ThresholdMetric)}
                className="rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-semibold"
              >
                {Object.entries(METRIC_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
              <input
                type="number"
                step={newMetric.startsWith('PCR') ? '0.05' : '1'}
                value={newTarget}
                onChange={(e) => setNewTarget(e.target.value)}
                placeholder="Target value"
                className="rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-bold"
                required
              />
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={newAlertName}
                onChange={(e) => setNewAlertName(e.target.value)}
                placeholder="Optional label (e.g., Breakout Above VWAP)"
                className="flex-1 rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white placeholder-slate-500"
              />
              <button
                type="submit"
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-bold text-white transition-colors cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Arm Alert</span>
              </button>
            </div>
          </form>

          <div className="mt-4 space-y-2 max-h-64 overflow-y-auto">
            {thresholds.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500 italic">
                No threshold alerts yet. Add a Spot breakout, breakdown, or PCR alert above.
              </div>
            ) : (
              thresholds.map((t) => (
                <div
                  key={t.id}
                  className={`flex items-center justify-between p-3 rounded-lg border text-xs ${
                    t.triggered
                      ? 'bg-emerald-500/10 border-emerald-500/40'
                      : 'bg-terminal-850 border-terminal-700/80'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <input
                      type="checkbox"
                      checked={t.isActive}
                      onChange={() => alertManager.toggleThresholdAlert(t.id)}
                      className="rounded border-terminal-700 text-blue-600 h-4 w-4 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className={`font-semibold truncate ${t.isActive ? 'text-slate-900 dark:text-white' : 'text-slate-500 line-through'}`}>
                          {t.name}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          t.triggered
                            ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                            : t.isActive
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-slate-200 dark:bg-terminal-800 text-slate-500'
                        }`}>
                          {t.triggered ? `TRIGGERED (${t.triggeredAt})` : t.isActive ? 'ARMED' : 'PAUSED'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {METRIC_LABELS[t.metric]}: <strong>{t.target}</strong>
                        {t.triggered && t.triggeredValue !== undefined && ` • Hit @ ${t.triggeredValue}`}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {t.triggered && (
                      <button
                        onClick={() => alertManager.rearmThresholdAlert(t.id)}
                        title="Re-arm alert"
                        className="p-1.5 rounded text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 cursor-pointer"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => alertManager.removeThresholdAlert(t.id)}
                      title="Delete alert"
                      className="p-1.5 rounded text-slate-500 hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Armed Option Strike Alerts (from Prediction & Signal pages) */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/90 p-5 shadow-xl">
          <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
            <div className="flex items-center gap-2">
              <Bell className="h-5 w-5 text-blue-500" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                Armed Option Strike Alerts ({strikeAlerts.length})
              </h3>
            </div>
            {strikeAlerts.length > 0 && (
              <button
                onClick={() => alertManager.clearAllAlerts()}
                className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline font-bold cursor-pointer"
              >
                Clear All
              </button>
            )}
          </div>

          <div className="mt-4 space-y-2.5 max-h-80 overflow-y-auto">
            {strikeAlerts.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 italic">
                No strike alerts armed. Click "Arm Live Alert" above or on any strike in the Prediction page.
              </div>
            ) : (
              strikeAlerts.map((a) => (
                <div key={a.id} className="p-3 rounded-lg bg-terminal-850 border border-terminal-700/80 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-900 dark:text-white">{a.symbol}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        a.status.includes('TARGET')
                          ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                          : a.status.includes('STOPLOSS') || a.status.includes('REVERSAL')
                            ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                            : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                      }`}>
                        {a.status.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => alertManager.toggleSound(a.id)}
                        className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        title={a.soundEnabled ? 'Mute sound' : 'Unmute sound'}
                      >
                        {a.soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-emerald-500" /> : <VolumeX className="h-3.5 w-3.5 text-rose-500" />}
                      </button>
                      <button
                        onClick={() => alertManager.removeAlert(a.id)}
                        className="p-1 text-slate-500 hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-400">
                    <span>LTP: <strong className="text-blue-600 dark:text-blue-400">₹{a.currentLtp.toFixed(1)}</strong></span>
                    <span>T1: <strong className="text-emerald-600 dark:text-emerald-400">₹{a.target1.toFixed(1)}</strong></span>
                    <span>SL: <strong className="text-rose-600 dark:text-rose-400">₹{a.stopLoss.toFixed(1)}</strong></span>
                    {a.spotInvalidation && (
                      <span>Spot Exit: <strong className="text-rose-600 dark:text-rose-400">₹{a.spotInvalidation}</strong></span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* 4. LIVE TRIGGERED ALERT LOG                                         */}
      {/* =================================================================== */}
      <div className="rounded-xl border border-terminal-800 bg-terminal-900/90 p-5 shadow-xl">
        <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
            Live Triggered Alert Feed ({alertLog.length})
          </h3>
          {alertLog.length > 0 && (
            <button
              onClick={() => alertManager.clearAlertLog()}
              className="text-xs text-slate-500 hover:text-rose-500 font-bold cursor-pointer"
            >
              Clear Log
            </button>
          )}
        </div>

        <div className="mt-3 space-y-2 max-h-56 overflow-y-auto text-xs">
          {alertLog.length === 0 ? (
            <div className="py-6 text-center text-slate-500 italic">
              No triggered alerts recorded yet. Alerts fire automatically with audio + popup notifications while the app is open.
            </div>
          ) : (
            alertLog.map((item) => (
              <div
                key={item.id}
                className={`p-2.5 rounded-lg border flex items-start justify-between gap-3 ${
                  item.type === 'success'
                    ? 'bg-emerald-500/10 border-emerald-500/30'
                    : item.type === 'warning'
                      ? 'bg-rose-500/10 border-rose-500/30'
                      : 'bg-terminal-850 border-terminal-700/80'
                }`}
              >
                <div>
                  <div className="font-bold text-slate-900 dark:text-white">{item.title}</div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{item.message}</div>
                </div>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 shrink-0">{item.timestamp}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
