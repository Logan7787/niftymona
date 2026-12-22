// ==============================================================================
// Live Real-Time Option Strike, Threshold & Auto-Signal Alert Engine
// Real-time audio chimes, browser desktop notifications, reversal warnings,
// custom spot/PCR/ATM thresholds, and persistent triggered alert log
// ==============================================================================

import { PredictionAction } from './predictionEngine';
import { SignalOutput } from '../types/market';

export type AlertStatus =
  | 'ARMED'
  | 'ENTRY_TRIGGERED'
  | 'TARGET1_HIT'
  | 'TARGET2_HIT'
  | 'STOPLOSS_HIT'
  | 'REVERSAL_WARNING'
  | 'TIME_EXPIRED';

export interface LiveAlert {
  id: string;
  strike: number;
  optionType: 'CE' | 'PE';
  symbol: string;
  action: PredictionAction;
  entryPrice: number;
  target1: number;
  target2: number;
  stopLoss: number;
  spotInvalidation?: number;
  maxHoldMinutes: number;
  createdAt: number;
  currentLtp: number;
  status: AlertStatus;
  lastTriggeredEvent?: string;
  lastTriggeredTime?: string;
  soundEnabled: boolean;
  notifiedEvents: { [key: string]: boolean };
}

export type ThresholdMetric =
  | 'SPOT_ABOVE'
  | 'SPOT_BELOW'
  | 'PCR_ABOVE'
  | 'PCR_BELOW'
  | 'ATM_CHANGE';

export interface ThresholdAlert {
  id: string;
  name: string;
  metric: ThresholdMetric;
  target: number;
  isActive: boolean;
  triggered: boolean;
  triggeredAt?: string;
  triggeredValue?: number;
  lastObservedAtm?: number;
}

export interface AlertLogEntry {
  id: string;
  timestamp: string;
  title: string;
  message: string;
  type: 'success' | 'warning' | 'info';
}

export interface AlertToast {
  title: string;
  message: string;
  type: 'success' | 'warning' | 'info';
}

export type AlertListener = (
  alerts: LiveAlert[],
  lastNotification?: AlertToast,
  thresholds?: ThresholdAlert[],
  alertLog?: AlertLogEntry[]
) => void;

class SoundSynthesizer {
  private ctx: AudioContext | null = null;

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx) this.ctx = new AudioCtx();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  /**
   * Play melodic chimes using Web Audio API synthesis
   */
  public play(type: 'ENTRY' | 'TARGET' | 'STOPLOSS' | 'TIME' | 'CHIME'): void {
    const ctx = this.getContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.connect(gain);
      gain.connect(ctx.destination);

      if (type === 'TARGET') {
        osc.type = 'triangle';
        gain.gain.setValueAtTime(0.01, now);
        gain.gain.linearRampToValueAtTime(0.3, now + 0.05);
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.12);
        osc.frequency.setValueAtTime(783.99, now + 0.24);
        osc.frequency.setValueAtTime(1046.50, now + 0.36);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
        osc.start(now);
        osc.stop(now + 0.85);
      } else if (type === 'ENTRY') {
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.01, now);
        gain.gain.linearRampToValueAtTime(0.25, now + 0.04);
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(554.37, now + 0.15);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
        osc.start(now);
        osc.stop(now + 0.55);
      } else if (type === 'STOPLOSS') {
        osc.type = 'sawtooth';
        gain.gain.setValueAtTime(0.01, now);
        gain.gain.linearRampToValueAtTime(0.22, now + 0.05);
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(311.13, now + 0.18);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
        osc.start(now);
        osc.stop(now + 0.65);
      } else if (type === 'TIME') {
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.setValueAtTime(0.001, now + 0.1);
        gain.gain.setValueAtTime(0.2, now + 0.18);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
        osc.frequency.setValueAtTime(650, now);
        osc.start(now);
        osc.stop(now + 0.4);
      } else {
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.2, now);
        osc.frequency.setValueAtTime(880, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        osc.start(now);
        osc.stop(now + 0.35);
      }
    } catch (e) {
      console.warn('[Audio] Failed to synthesize chime:', e);
    }
  }
}

class AlertManager {
  private alerts: Map<string, LiveAlert> = new Map();
  private thresholds: ThresholdAlert[] = [];
  private alertLog: AlertLogEntry[] = [];
  private listeners: Set<AlertListener> = new Set();
  private sound = new SoundSynthesizer();

  private autoSignalEnabled: boolean = true;
  private lastSignalDirection: string = 'NEUTRAL';
  private lastSignalAlertTimeMs: number = 0;
  private lastConfirmedDir: 'BULLISH_BIAS' | 'BEARISH_BIAS' | null = null;
  private lastConfirmedAtByDir: Record<'BULLISH_BIAS' | 'BEARISH_BIAS', number> = {
    BULLISH_BIAS: 0,
    BEARISH_BIAS: 0,
  };

  private STORAGE_KEY = 'nifty_live_option_alerts_v1';
  private THRESHOLD_KEY = 'nifty_threshold_alerts_v1';
  private LOG_KEY = 'nifty_alert_log_v1';
  private AUTO_SIG_KEY = 'nifty_auto_signal_alerts_v1';

  constructor() {
    this.restoreFromStorage();
  }

  private restoreFromStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (raw) {
        const parsed: LiveAlert[] = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach((a) => this.alerts.set(a.id, a));
        }
      }
      const rawThresh = localStorage.getItem(this.THRESHOLD_KEY);
      if (rawThresh) {
        const parsedT = JSON.parse(rawThresh);
        if (Array.isArray(parsedT)) this.thresholds = parsedT;
      }
      const rawLog = localStorage.getItem(this.LOG_KEY);
      if (rawLog) {
        const parsedL = JSON.parse(rawLog);
        if (Array.isArray(parsedL)) this.alertLog = parsedL;
      }
      const rawAuto = localStorage.getItem(this.AUTO_SIG_KEY);
      if (rawAuto !== null) {
        this.autoSignalEnabled = rawAuto === 'true';
      }
    } catch (e) {
      console.warn('[AlertManager] Could not restore alerts from storage:', e);
    }
  }

  private saveToStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(Array.from(this.alerts.values())));
      localStorage.setItem(this.THRESHOLD_KEY, JSON.stringify(this.thresholds));
      localStorage.setItem(this.LOG_KEY, JSON.stringify(this.alertLog.slice(0, 30)));
      localStorage.setItem(this.AUTO_SIG_KEY, String(this.autoSignalEnabled));
    } catch (e) {
      console.warn('[AlertManager] Could not save alerts to storage:', e);
    }
  }

  public subscribe(listener: AlertListener): () => void {
    this.listeners.add(listener);
    listener(
      Array.from(this.alerts.values()),
      undefined,
      [...this.thresholds],
      [...this.alertLog]
    );
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(lastNotification?: AlertToast, recordInLog = true): void {
    if (lastNotification && recordInLog) {
      const entry: AlertLogEntry = {
        id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        title: lastNotification.title,
        message: lastNotification.message,
        type: lastNotification.type,
      };
      this.alertLog = [entry, ...this.alertLog].slice(0, 30);
    }
    const list = Array.from(this.alerts.values());
    const threshCopy = [...this.thresholds];
    const logCopy = [...this.alertLog];
    this.listeners.forEach((l) => l(list, lastNotification, threshCopy, logCopy));
    this.saveToStorage();
  }

  public requestNotificationPermission(): Promise<NotificationPermission> {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.requestPermission();
    }
    return Promise.resolve('denied');
  }

  private triggerDesktopNotification(title: string, body: string): void {
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, {
          body,
          icon: '/favicon.ico',
        });
      } catch (e) {
        console.warn('[AlertManager] Desktop notification error:', e);
      }
    }
  }

  // --------------------------------------------------------------------------
  // Auto-Signal Watcher Controls & Log
  // --------------------------------------------------------------------------
  public getAutoSignalAlerts(): boolean {
    return this.autoSignalEnabled;
  }

  public setAutoSignalAlerts(enabled: boolean): void {
    this.autoSignalEnabled = enabled;
    this.notify();
  }

  public getAlertLog(): AlertLogEntry[] {
    return [...this.alertLog];
  }

  public clearAlertLog(): void {
    this.alertLog = [];
    this.notify();
  }

  // --------------------------------------------------------------------------
  // Custom Threshold Alerts (Spot, PCR, ATM Shift)
  // --------------------------------------------------------------------------
  public getThresholdAlerts(): ThresholdAlert[] {
    return [...this.thresholds];
  }

  public addThresholdAlert(params: { name: string; metric: ThresholdMetric; target: number }): ThresholdAlert {
    const item: ThresholdAlert = {
      id: `thr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: params.name.trim(),
      metric: params.metric,
      target: params.target,
      isActive: true,
      triggered: false,
    };
    this.thresholds = [item, ...this.thresholds];
    this.sound.play('CHIME');
    this.notify({
      title: `Threshold Armed: ${item.name}`,
      message: `Monitoring live feed for ${this.formatThresholdRule(item)}`,
      type: 'info',
    }, false);
    return item;
  }

  private formatThresholdRule(t: ThresholdAlert): string {
    switch (t.metric) {
      case 'SPOT_ABOVE': return `NIFTY Spot >= ₹${t.target}`;
      case 'SPOT_BELOW': return `NIFTY Spot <= ₹${t.target}`;
      case 'PCR_ABOVE': return `OI PCR >= ${t.target}`;
      case 'PCR_BELOW': return `OI PCR <= ${t.target}`;
      case 'ATM_CHANGE': return `ATM Strike shifts from ${t.target}`;
    }
  }

  public toggleThresholdAlert(id: string): void {
    this.thresholds = this.thresholds.map(t => t.id === id ? { ...t, isActive: !t.isActive } : t);
    this.notify();
  }

  public rearmThresholdAlert(id: string): void {
    this.thresholds = this.thresholds.map(t =>
      t.id === id ? { ...t, isActive: true, triggered: false, triggeredAt: undefined, triggeredValue: undefined } : t
    );
    this.notify();
  }

  public removeThresholdAlert(id: string): void {
    this.thresholds = this.thresholds.filter(t => t.id !== id);
    this.notify();
  }

  // --------------------------------------------------------------------------
  // Strike Option Alerts
  // --------------------------------------------------------------------------
  public setAlert(params: {
    strike: number;
    optionType: 'CE' | 'PE';
    symbol: string;
    action: PredictionAction;
    entryPrice: number;
    target1: number;
    target2: number;
    stopLoss: number;
    spotInvalidation?: number;
    maxHoldMinutes?: number;
    soundEnabled?: boolean;
  }): LiveAlert {
    const id = `alert_${params.strike}_${params.optionType}`;
    const existing = this.alerts.get(id);

    const alert: LiveAlert = {
      id,
      strike: params.strike,
      optionType: params.optionType,
      symbol: params.symbol,
      action: params.action,
      entryPrice: params.entryPrice,
      target1: params.target1,
      target2: params.target2,
      stopLoss: params.stopLoss,
      spotInvalidation: params.spotInvalidation,
      maxHoldMinutes: params.maxHoldMinutes || 60,
      createdAt: existing ? existing.createdAt : Date.now(),
      currentLtp: existing ? existing.currentLtp : params.entryPrice,
      status: existing ? existing.status : 'ARMED',
      soundEnabled: params.soundEnabled !== undefined ? params.soundEnabled : true,
      notifiedEvents: existing ? existing.notifiedEvents : {},
    };

    this.alerts.set(id, alert);
    this.sound.play('CHIME');
    this.notify({
      title: `Alert Set: ${params.symbol}`,
      message: `Monitoring real-time ticks for Entry ₹${params.entryPrice}, Target ₹${params.target1}, SL ₹${params.stopLoss}`,
      type: 'info',
    }, false);
    return alert;
  }

  public removeAlert(id: string): void {
    if (this.alerts.delete(id)) {
      this.notify();
    }
  }

  public clearAllAlerts(): void {
    this.alerts.clear();
    this.notify();
  }

  public toggleSound(id: string): void {
    const a = this.alerts.get(id);
    if (a) {
      a.soundEnabled = !a.soundEnabled;
      this.notify();
    }
  }

  public testSound(type: 'ENTRY' | 'TARGET' | 'STOPLOSS' | 'TIME'): void {
    this.sound.play(type);
  }

  public getAlert(strike: number, optionType: 'CE' | 'PE'): LiveAlert | undefined {
    return this.alerts.get(`alert_${strike}_${optionType}`);
  }

  public getAllAlerts(): LiveAlert[] {
    return Array.from(this.alerts.values());
  }

  public getTotalActiveCount(): number {
    const activeStrikes = Array.from(this.alerts.values()).filter(
      a => a.status !== 'TARGET2_HIT' && a.status !== 'STOPLOSS_HIT' && a.status !== 'TIME_EXPIRED'
    ).length;
    const activeThresh = this.thresholds.filter(t => t.isActive && !t.triggered).length;
    return activeStrikes + activeThresh;
  }

  /**
   * Evaluates live prices across all active strike alerts
   */
  public evaluateTick(strike: number, optionType: 'CE' | 'PE', currentLtp: number): void {
    const id = `alert_${strike}_${optionType}`;
    const alert = this.alerts.get(id);
    if (!alert || currentLtp <= 0) return;

    alert.currentLtp = currentLtp;
    const now = Date.now();
    const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const isSeller = alert.action === 'SELL_WRITE';

    const isT2Hit = isSeller ? currentLtp <= alert.target2 : currentLtp >= alert.target2;
    if (isT2Hit && !alert.notifiedEvents['TARGET2_HIT']) {
      alert.status = 'TARGET2_HIT';
      alert.lastTriggeredEvent = 'TARGET 2 REACHED';
      alert.lastTriggeredTime = timeStr;
      alert.notifiedEvents['TARGET2_HIT'] = true;

      if (alert.soundEnabled) this.sound.play('TARGET');
      const title = `🎯 Target 2 Reached: ${alert.symbol}`;
      const msg = `Price reached ₹${currentLtp.toFixed(2)} (Target 2: ₹${alert.target2}). Max profits achieved!`;
      this.triggerDesktopNotification(title, msg);
      this.notify({ title, message: msg, type: 'success' });
      return;
    }

    const isT1Hit = isSeller ? currentLtp <= alert.target1 : currentLtp >= alert.target1;
    if (isT1Hit && !alert.notifiedEvents['TARGET1_HIT']) {
      alert.status = 'TARGET1_HIT';
      alert.lastTriggeredEvent = 'TARGET 1 REACHED';
      alert.lastTriggeredTime = timeStr;
      alert.notifiedEvents['TARGET1_HIT'] = true;

      if (alert.soundEnabled) this.sound.play('TARGET');
      const title = `🎯 Target 1 Reached: ${alert.symbol}`;
      const msg = `Price reached ₹${currentLtp.toFixed(2)} (Target 1: ₹${alert.target1}). Book 70% profit & trail SL to cost!`;
      this.triggerDesktopNotification(title, msg);
      this.notify({ title, message: msg, type: 'success' });
      return;
    }

    const isSLHit = isSeller ? currentLtp >= alert.stopLoss : currentLtp <= alert.stopLoss;
    if (isSLHit && !alert.notifiedEvents['STOPLOSS_HIT']) {
      alert.status = 'STOPLOSS_HIT';
      alert.lastTriggeredEvent = 'STOP LOSS HIT';
      alert.lastTriggeredTime = timeStr;
      alert.notifiedEvents['STOPLOSS_HIT'] = true;

      if (alert.soundEnabled) this.sound.play('STOPLOSS');
      const title = `🛡️ Stop Loss Triggered: ${alert.symbol}`;
      const msg = `Price breached SL at ₹${currentLtp.toFixed(2)} (SL: ₹${alert.stopLoss}). Exit position to cut loss!`;
      this.triggerDesktopNotification(title, msg);
      this.notify({ title, message: msg, type: 'warning' });
      return;
    }

    if (alert.status === 'ARMED' && !alert.notifiedEvents['ENTRY_TRIGGERED']) {
      const distFromEntry = Math.abs(currentLtp - alert.entryPrice) / alert.entryPrice;
      if (distFromEntry <= 0.02) {
        alert.status = 'ENTRY_TRIGGERED';
        alert.lastTriggeredEvent = 'ENTRY ZONE REACHED';
        alert.lastTriggeredTime = timeStr;
        alert.notifiedEvents['ENTRY_TRIGGERED'] = true;

        if (alert.soundEnabled) this.sound.play('ENTRY');
        const title = `🔔 Entry Price Triggered: ${alert.symbol}`;
        const msg = `Current LTP ₹${currentLtp.toFixed(2)} is in entry zone ₹${alert.entryPrice.toFixed(2)}!`;
        this.triggerDesktopNotification(title, msg);
        this.notify({ title, message: msg, type: 'info' });
        return;
      }
    }

    const elapsedMinutes = (now - alert.createdAt) / 60000;
    if (elapsedMinutes >= alert.maxHoldMinutes && !alert.notifiedEvents['TIME_EXPIRED']) {
      alert.status = 'TIME_EXPIRED';
      alert.lastTriggeredEvent = 'MAX HOLD TIME EXCEEDED';
      alert.lastTriggeredTime = timeStr;
      alert.notifiedEvents['TIME_EXPIRED'] = true;

      if (alert.soundEnabled) this.sound.play('TIME');
      const title = `⏰ Max Hold Duration Exceeded: ${alert.symbol}`;
      const msg = `Position held for ${Math.round(elapsedMinutes)} mins. Consider squaring off before time decay accelerates.`;
      this.triggerDesktopNotification(title, msg);
      this.notify({ title, message: msg, type: 'warning' });
      return;
    }

    this.saveToStorage();
  }

  /**
   * Monitors NIFTY spot against VWAP/EMA9/invalidation level to warn early on sudden reversals
   */
  public evaluateSpotReversal(params: {
    spotPrice: number;
    vwap: number | null;
    ema9: number | null;
    macdHist: number | null;
  }): void {
    const { spotPrice, vwap, ema9, macdHist } = params;
    if (!spotPrice || spotPrice <= 0) return;

    const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    for (const alert of this.alerts.values()) {
      if (alert.action === 'SELL_WRITE') continue;
      if (alert.status === 'STOPLOSS_HIT' || alert.status === 'TARGET2_HIT' || alert.status === 'TIME_EXPIRED') {
        continue;
      }
      if (alert.notifiedEvents['REVERSAL_WARNING']) continue;

      const isCall = alert.optionType === 'CE';
      const invalidationBreached = alert.spotInvalidation
        ? (isCall ? spotPrice < alert.spotInvalidation : spotPrice > alert.spotInvalidation)
        : false;
      const structureBroken = vwap && ema9
        ? (isCall
            ? spotPrice < vwap && spotPrice < ema9 && (macdHist === null || macdHist < 0)
            : spotPrice > vwap && spotPrice > ema9 && (macdHist === null || macdHist > 0))
        : false;

      if (invalidationBreached || structureBroken) {
        alert.status = 'REVERSAL_WARNING';
        alert.lastTriggeredEvent = 'REVERSAL EXIT WARNING';
        alert.lastTriggeredTime = timeStr;
        alert.notifiedEvents['REVERSAL_WARNING'] = true;

        if (alert.soundEnabled) this.sound.play('STOPLOSS');
        const title = `⚠️ Reversal Exit Warning: ${alert.symbol}`;
        const msg = isCall
          ? `NIFTY spot (₹${spotPrice.toFixed(1)}) broke below VWAP/EMA9 support. Exit CE early to protect capital!`
          : `NIFTY spot (₹${spotPrice.toFixed(1)}) broke above VWAP/EMA9 resistance. Exit PE early to protect capital!`;
        this.triggerDesktopNotification(title, msg);
        this.notify({ title, message: msg, type: 'warning' });
        return;
      }
    }
  }

  /**
   * Evaluates global threshold alerts (Spot Breakout/Breakdown, PCR Shift, ATM Shift) and reversal warnings
   */
  public evaluateMarketSnapshot(params: {
    spotPrice: number;
    atmStrike: number;
    oiPcr: number;
    vwap: number | null;
    ema9: number | null;
    macdHist: number | null;
  }): void {
    const { spotPrice, atmStrike, oiPcr } = params;
    this.evaluateSpotReversal({
      spotPrice,
      vwap: params.vwap,
      ema9: params.ema9,
      macdHist: params.macdHist,
    });

    if (!spotPrice || spotPrice <= 0) return;

    const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    let anyTriggered = false;

    for (const t of this.thresholds) {
      if (!t.isActive || t.triggered) continue;

      let hit = false;
      let observedVal = spotPrice;

      switch (t.metric) {
        case 'SPOT_ABOVE':
          observedVal = spotPrice;
          hit = spotPrice >= t.target;
          break;
        case 'SPOT_BELOW':
          observedVal = spotPrice;
          hit = spotPrice <= t.target;
          break;
        case 'PCR_ABOVE':
          observedVal = oiPcr;
          hit = oiPcr > 0 && oiPcr >= t.target;
          break;
        case 'PCR_BELOW':
          observedVal = oiPcr;
          hit = oiPcr > 0 && oiPcr <= t.target;
          break;
        case 'ATM_CHANGE':
          observedVal = atmStrike;
          if (atmStrike > 0 && atmStrike !== t.target) {
            hit = true;
          }
          break;
      }

      if (hit) {
        t.triggered = true;
        t.triggeredAt = timeStr;
        t.triggeredValue = observedVal;
        anyTriggered = true;

        this.sound.play(t.metric === 'SPOT_BELOW' || t.metric === 'PCR_BELOW' ? 'STOPLOSS' : 'ENTRY');
        const title = `🔔 Threshold Alert: ${t.name}`;
        const msg = `${this.formatThresholdRule(t)} (Live: ${observedVal})`;
        this.triggerDesktopNotification(title, msg);
        this.notify({
          title,
          message: msg,
          type: t.metric === 'SPOT_BELOW' || t.metric === 'PCR_BELOW' ? 'warning' : 'success',
        });
      }
    }

    if (anyTriggered) {
      this.saveToStorage();
    }
  }

  /**
   * Auto-alerts when the quantitative signal confirms a strong Bullish or Bearish setup.
   * Uses a 10-minute anti-churn cooldown per direction so NEUTRAL flickers don't re-fire after SL hits.
   */
  public evaluateSignalChange(signal: SignalOutput | null): void {
    if (!this.autoSignalEnabled || !signal) return;
    const dir = signal.direction;

    if (dir !== 'BULLISH_BIAS' && dir !== 'BEARISH_BIAS') {
      this.lastSignalDirection = 'NEUTRAL';
      return;
    }

    const now = Date.now();
    const minSameDirCooldownMs = 10 * 60 * 1000;
    const dirFlipped = this.lastConfirmedDir !== null && this.lastConfirmedDir !== dir;
    const sameDirCooldownPassed = now - (this.lastConfirmedAtByDir[dir] || 0) >= minSameDirCooldownMs;

    if ((dirFlipped || sameDirCooldownPassed) && signal.rulesPassed.length >= 4 && (signal.confidence ?? 0) >= 65 && signal.contractLtp > 0) {
      this.lastSignalDirection = dir;
      this.lastConfirmedDir = dir;
      this.lastSignalAlertTimeMs = now;
      this.lastConfirmedAtByDir[dir] = now;

      const isBull = dir === 'BULLISH_BIAS';
      this.sound.play(isBull ? 'ENTRY' : 'STOPLOSS');
      const title = isBull
        ? `📈 Bullish Signal Confirmed: ${signal.suggestedContract}`
        : `📉 Bearish Signal Confirmed: ${signal.suggestedContract}`;
      const msg = `${signal.rulesPassed.length}/5 rules passed • LTP ₹${signal.contractLtp.toFixed(2)} • Target ₹${signal.targetPrice.toFixed(1)} • SL ₹${signal.stopLossPrice.toFixed(1)}`;
      this.triggerDesktopNotification(title, msg);
      this.notify({
        title,
        message: msg,
        type: isBull ? 'success' : 'warning',
      });
    }
  }
}

export const alertManager = new AlertManager();
