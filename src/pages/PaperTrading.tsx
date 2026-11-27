// ==============================================================================
// Isolated Paper Trading Terminal
// Real-time simulated order execution, lot validation, and live MTM P&L tracking
// ==============================================================================

import React, { useState, useEffect, useRef } from 'react';
import {
  PaperAccountSummary, UnderlyingSnapshot, OptionChainSnapshot
} from '../types/market';
import { api } from '../services/api';
import {
  Briefcase, RotateCcw, ShieldAlert, X, Zap, Edit3, Coins, Check
} from 'lucide-react';

interface PaperTradingProps {
  initialTradeTarget?: { symbol: string; strike: number; type: 'CE' | 'PE'; price: number } | null;
  onClearTradeTarget?: () => void;
  underlying?: UnderlyingSnapshot | null;
  optionChain?: OptionChainSnapshot | null;
}

export const PaperTrading: React.FC<PaperTradingProps> = ({
  initialTradeTarget,
  onClearTradeTarget,
  underlying,
  optionChain,
}) => {
  const [account, setAccount] = useState<PaperAccountSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Capital manual update modal state
  const [showCapitalModal, setShowCapitalModal] = useState(false);
  const [manualCapitalInput, setManualCapitalInput] = useState('100000');
  const [capitalUpdateMode, setCapitalUpdateMode] = useState<'adjust' | 'reset'>('adjust');

  const initialAtm = underlying?.atmStrike || optionChain?.atmStrike || 25600;
  const [symbol, setSymbol] = useState(`NIFTY ${initialAtm} CE`);
  const [strike, setStrike] = useState(initialAtm);
  const [optionType, setOptionType] = useState<'CE' | 'PE'>('CE');
  const [action, setAction] = useState<'BUY' | 'SELL'>('BUY');
  const [lotSize, setLotSize] = useState(65); // 1 lot = 65 nos
  const [numLots, setNumLots] = useState(1);
  const [entryPrice, setEntryPrice] = useState(110);
  const [stopLoss, setStopLoss] = useState(95);
  const [target, setTarget] = useState(135);

  const syncedInitialChainRef = useRef(false);
  const manualPriceRef = useRef(false);

  const findChainLtp = (targetStrike: number, type: 'CE' | 'PE'): number | null => {
    const row = optionChain?.rows?.find(r => r.strike === targetStrike);
    if (!row) return null;
    const ltp = type === 'CE' ? row.ce?.ltp : row.pe?.ltp;
    return ltp && ltp > 0 ? Number(ltp.toFixed(2)) : null;
  };

  const applyTargetsFromPrice = (price: number, side: 'BUY' | 'SELL') => {
    if (side === 'BUY') {
      setStopLoss(Number(Math.max(0.5, price * 0.88).toFixed(2)));
      setTarget(Number((price * 1.22).toFixed(2)));
    } else {
      setStopLoss(Number((price * 1.25).toFixed(2)));
      setTarget(Number(Math.max(0.5, price * 0.65).toFixed(2)));
    }
  };

  const fetchAccount = async () => {
    try {
      const data = await api.getPaperAccount();
      setAccount(data);
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    fetchAccount();
    const interval = setInterval(fetchAccount, 1500);
    return () => clearInterval(interval);
  }, []);

  // Sync default order form to live ATM strike & live LTP when opened without quick-trade target
  useEffect(() => {
    if (initialTradeTarget || syncedInitialChainRef.current) return;
    const atm = underlying?.atmStrike || optionChain?.atmStrike;
    if (!atm) return;
    const liveLtp = findChainLtp(atm, optionType);
    setStrike(atm);
    setSymbol(`NIFTY ${atm} ${optionType}`);
    if (liveLtp !== null) {
      setEntryPrice(liveLtp);
      applyTargetsFromPrice(liveLtp, action);
      syncedInitialChainRef.current = true;
    }
  }, [underlying, optionChain, initialTradeTarget]);

  // Apply quick trade target when user clicks Trade from Prediction/Option Chain
  useEffect(() => {
    if (initialTradeTarget) {
      syncedInitialChainRef.current = true;
      manualPriceRef.current = true;
      setSymbol(`NIFTY ${initialTradeTarget.strike} ${initialTradeTarget.type}`);
      setStrike(initialTradeTarget.strike);
      setOptionType(initialTradeTarget.type);
      setEntryPrice(initialTradeTarget.price);
      applyTargetsFromPrice(initialTradeTarget.price, action);
    }
  }, [initialTradeTarget]);

  const handleStrikeChange = (newStrike: number) => {
    setStrike(newStrike);
    setSymbol(`NIFTY ${newStrike} ${optionType}`);
    const liveLtp = findChainLtp(newStrike, optionType);
    if (liveLtp !== null) {
      manualPriceRef.current = false;
      setEntryPrice(liveLtp);
      applyTargetsFromPrice(liveLtp, action);
    }
  };

  const handleTypeChange = (newType: 'CE' | 'PE') => {
    setOptionType(newType);
    setSymbol(`NIFTY ${strike} ${newType}`);
    const liveLtp = findChainLtp(strike, newType);
    if (liveLtp !== null) {
      manualPriceRef.current = false;
      setEntryPrice(liveLtp);
      applyTargetsFromPrice(liveLtp, action);
    }
  };

  const handleActionChange = (newAction: 'BUY' | 'SELL') => {
    setAction(newAction);
    applyTargetsFromPrice(entryPrice, newAction);
  };

  const handleSyncLivePrice = () => {
    const liveLtp = findChainLtp(strike, optionType);
    if (liveLtp !== null) {
      manualPriceRef.current = false;
      setEntryPrice(liveLtp);
      applyTargetsFromPrice(liveLtp, action);
    }
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setLoading(true);

    try {
      const activeExpiry = underlying?.nearestExpiry || optionChain?.selectedExpiry || '';
      const res = await api.placePaperOrder({
        tradingSymbol: symbol,
        instrumentKey: `NIFTY_${strike}_${optionType}`,
        strikePrice: strike,
        optionType,
        expiry: activeExpiry,
        lotSize,
        numLots,
        action,
        entryPrice,
        stopLoss,
        target,
        notes: 'Simulated quantitative terminal order',
      });

      setLoading(false);
      if (res.success) {
        setSuccessMsg(res.message);
        fetchAccount();
        if (onClearTradeTarget) onClearTradeTarget();
      } else {
        setErrorMsg((res as any).error || res.message || 'Failed to place paper order');
      }
    } catch (err: any) {
      setLoading(false);
      setErrorMsg(err.message || 'Server error placing order');
    }
  };

  const handleClosePosition = async (positionId: string, currentLtp: number) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await api.closePaperPosition(positionId, currentLtp);
      if (res.success) {
        setSuccessMsg(res.message);
        fetchAccount();
      } else {
        setErrorMsg((res as any).error || res.message || 'Failed to close position');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Server error closing position');
    }
  };

  const handleUpdateCapital = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = parseFloat(manualCapitalInput);
    if (!amount || isNaN(amount) || amount <= 0) {
      setErrorMsg('Please enter a valid capital amount greater than 0');
      return;
    }

    try {
      if (capitalUpdateMode === 'reset') {
        await api.resetPaperAccount(amount);
        setSuccessMsg(`Virtual portfolio reset to ₹${amount.toLocaleString('en-IN')}`);
      } else {
        const res = await api.updatePaperCapital(amount);
        if (res.success) {
          setSuccessMsg(res.message);
        } else {
          setErrorMsg(res.message);
        }
      }
      setShowCapitalModal(false);
      fetchAccount();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to update capital');
    }
  };

  const handleReset = async () => {
    const currentCap = account?.startingCapital || 100000;
    if (!window.confirm(`Reset virtual paper trading capital to ₹${currentCap.toLocaleString('en-IN')}? All trade history will be cleared.`)) return;
    await api.resetPaperAccount(currentCap);
    fetchAccount();
  };

  const totalQuantity = lotSize * numLots;
  const estimatedMargin = Number((entryPrice * totalQuantity).toFixed(2));
  const liveSelectedLtp = findChainLtp(strike, optionType);

  return (
    <div className="p-4 space-y-4 font-mono">
      {/* Disclaimer Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-blue-500/30 bg-blue-500/10 dark:bg-blue-950/20 text-xs text-blue-800 dark:text-blue-200">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <span>
            <strong>PAPER TRADING ENGINE ACTIVE:</strong> 1 Lot = 65 Nos. Orders are simulated in an isolated virtual execution sandbox.
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setManualCapitalInput(String(account?.startingCapital || 100000));
              setShowCapitalModal(true);
            }}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-[11px] text-white font-semibold transition-colors cursor-pointer"
          >
            <Coins className="h-3 w-3 text-emerald-300" />
            <span>Update Capital</span>
          </button>
          <button
            onClick={handleReset}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-slate-100 dark:bg-terminal-850 hover:bg-slate-200 dark:hover:bg-terminal-800 border border-slate-300 dark:border-terminal-700 text-[11px] text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset Portfolio</span>
          </button>
        </div>
      </div>

      {/* Account Overview Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {/* Virtual Capital */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900 p-3.5 relative">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">STARTING CAPITAL</span>
            <button
              onClick={() => {
                setManualCapitalInput(String(account?.startingCapital || 100000));
                setShowCapitalModal(true);
              }}
              title="Edit Capital Amount"
              className="px-1.5 py-0.5 rounded bg-blue-500/15 hover:bg-blue-500/25 text-[10px] text-blue-600 dark:text-blue-300 border border-blue-500/30 flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Edit3 className="h-2.5 w-2.5" />
              <span>Edit</span>
            </button>
          </div>
          <span className="text-base font-bold text-slate-900 dark:text-white mt-1 block">
            ₹{account?.startingCapital.toLocaleString('en-IN') || '1,00,000'}
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">Virtual Funds</span>
        </div>

        {/* Current Cash */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900 p-3.5">
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">AVAILABLE CASH</span>
          <span className="text-base font-bold text-emerald-600 dark:text-emerald-400 mt-1 block">
            ₹{account?.currentCash.toLocaleString('en-IN', { maximumFractionDigits: 2 }) || '1,00,000'}
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">Unallocated Margin</span>
        </div>

        {/* Portfolio Value */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900 p-3.5">
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">PORTFOLIO VALUE</span>
          <span className="text-base font-bold text-slate-900 dark:text-white mt-1 block">
            ₹{account?.currentPortfolioValue.toLocaleString('en-IN', { maximumFractionDigits: 2 }) || '1,00,000'}
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">Cash + Open Equity</span>
        </div>

        {/* Realized P&L */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900 p-3.5">
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">REALIZED P&L</span>
          <span className={`text-base font-bold mt-1 block ${(account?.totalRealizedPnl || 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
            {(account?.totalRealizedPnl || 0) >= 0 ? '+' : ''}₹{account?.totalRealizedPnl.toFixed(2) || '0.00'}
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">Closed Trades</span>
        </div>

        {/* Unrealized P&L */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900 p-3.5">
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">UNREALIZED P&L</span>
          <span className={`text-base font-bold mt-1 block ${(account?.totalUnrealizedPnl || 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
            {(account?.totalUnrealizedPnl || 0) >= 0 ? '+' : ''}₹{account?.totalUnrealizedPnl.toFixed(2) || '0.00'}
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">Live Mark-to-Market</span>
        </div>

        {/* Win Rate */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900 p-3.5">
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">WIN RATE / DRAWDOWN</span>
          <span className="text-base font-bold text-blue-600 dark:text-blue-400 mt-1 block">
            {account?.winRatePercent.toFixed(1) || '0.0'}%
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
            Max DD: {account?.maxDrawdownPercent || 0}%
          </span>
        </div>
      </div>

      {/* Messages */}
      {successMsg && (
        <div className="p-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg(null)} className="cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
      )}
      {errorMsg && (
        <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button onClick={() => setErrorMsg(null)} className="cursor-pointer"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Order Entry Form & Open Positions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Order Entry Card */}
        <div className="rounded-xl border border-terminal-800 bg-terminal-900/90 p-5 shadow-lg">
          <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white flex items-center gap-2">
              <Zap className="h-4 w-4 text-blue-500 dark:text-blue-400" />
              Simulate Options Order
            </h3>
            {underlying?.atmStrike && (
              <span className="text-[10px] px-2 py-0.5 rounded bg-blue-500/15 text-blue-600 dark:text-blue-300 font-bold">
                ATM: {underlying.atmStrike}
              </span>
            )}
          </div>

          <form onSubmit={handlePlaceOrder} className="mt-4 space-y-3 text-xs">
            {/* Action buttons (Buy/Sell) */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleActionChange('BUY')}
                className={`py-2 rounded-lg font-bold transition-colors cursor-pointer ${
                  action === 'BUY' ? 'bg-emerald-600 text-white' : 'bg-terminal-850 text-slate-500 dark:text-slate-400 border border-terminal-700'
                }`}
              >
                BUY
              </button>
              <button
                type="button"
                onClick={() => handleActionChange('SELL')}
                className={`py-2 rounded-lg font-bold transition-colors cursor-pointer ${
                  action === 'SELL' ? 'bg-rose-600 text-white' : 'bg-terminal-850 text-slate-500 dark:text-slate-400 border border-terminal-700'
                }`}
              >
                SELL
              </button>
            </div>

            {/* Contract Symbol */}
            <div>
              <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">CONTRACT SYMBOL</label>
              <input
                type="text"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-bold"
                required
              />
            </div>

            {/* Strike & Option Type */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">STRIKE</label>
                <input
                  type="number"
                  step="50"
                  value={strike}
                  onChange={(e) => handleStrikeChange(Number(e.target.value))}
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">TYPE</label>
                <select
                  value={optionType}
                  onChange={(e) => handleTypeChange(e.target.value as 'CE' | 'PE')}
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white"
                >
                  <option value="CE">Call (CE)</option>
                  <option value="PE">Put (PE)</option>
                </select>
              </div>
            </div>

            {/* Lots & Lot Size */}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">LOTS (COUNT)</label>
                <input
                  type="number"
                  min="1"
                  max="500"
                  value={numLots}
                  onChange={(e) => setNumLots(Math.max(1, parseInt(e.target.value) || 1))}
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white"
                  required
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">LOT SIZE (1 LOT = 65 NOS)</label>
                <input
                  type="number"
                  min="1"
                  value={lotSize}
                  onChange={(e) => setLotSize(Math.max(1, parseInt(e.target.value) || 65))}
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white font-bold"
                  title="NSE NIFTY Lot Size (Default: 65 nos)"
                />
              </div>
            </div>

            {/* Total Qty & Required Capital Info */}
            <div className="p-2.5 rounded-lg bg-terminal-850 border border-terminal-700/80 text-[11px] text-slate-700 dark:text-slate-300 flex justify-between items-center">
              <span>Total Qty: <strong className="text-slate-900 dark:text-white">{totalQuantity} nos</strong> ({numLots} × {lotSize})</span>
              <span>Req Margin: <strong className="text-emerald-600 dark:text-emerald-400">₹{estimatedMargin.toLocaleString('en-IN')}</strong></span>
            </div>

            {/* Entry Premium, Stop Loss & Target */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] text-slate-500 dark:text-slate-400">ENTRY PREMIUM (₹)</label>
                {liveSelectedLtp !== null && (
                  <button
                    type="button"
                    onClick={handleSyncLivePrice}
                    className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline font-bold cursor-pointer"
                  >
                    Use Live LTP: ₹{liveSelectedLtp.toFixed(2)}
                  </button>
                )}
              </div>
              <input
                type="number"
                step="0.05"
                min="0.05"
                value={entryPrice}
                onChange={(e) => {
                  manualPriceRef.current = true;
                  setEntryPrice(Number(e.target.value));
                }}
                className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">STOP-LOSS (₹)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={stopLoss}
                  onChange={(e) => setStopLoss(Number(e.target.value))}
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1">TARGET (₹)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={target}
                  onChange={(e) => setTarget(Number(e.target.value))}
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3 py-2 text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className={`w-full py-2.5 rounded-lg font-bold text-white shadow-md transition-all cursor-pointer ${
                action === 'BUY' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-rose-600 hover:bg-rose-500'
              }`}
            >
              {loading ? 'Submitting...' : `Execute Simulated ${action} Order`}
            </button>
          </form>
        </div>

        {/* Open Positions Table */}
        <div className="lg:col-span-2 rounded-xl border border-terminal-800 bg-terminal-900/90 p-5 shadow-lg flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-900 dark:text-white flex items-center gap-2">
                <Briefcase className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Active Open Positions ({account?.openPositions?.length || 0})
              </h3>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">Live MTM Updating (+ Auto SL/Target)</span>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left font-mono text-xs border-collapse">
                <thead>
                  <tr className="border-b border-terminal-800 text-[11px] text-slate-500 dark:text-slate-400 bg-terminal-850/60">
                    <th className="py-2 px-2">Instrument</th>
                    <th className="py-2 px-2 text-center">Side</th>
                    <th className="py-2 px-2 text-right">Qty</th>
                    <th className="py-2 px-2 text-right">Avg Entry</th>
                    <th className="py-2 px-2 text-right">LTP</th>
                    <th className="py-2 px-2 text-right">SL / Target</th>
                    <th className="py-2 px-2 text-right">Unrealized P&L</th>
                    <th className="py-2 px-2 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-terminal-800/50">
                  {account?.openPositions?.map((pos) => (
                    <tr key={pos.id} className="hover:bg-terminal-800/40">
                      <td className="py-2.5 px-2 font-bold text-slate-900 dark:text-white">{pos.tradingSymbol}</td>
                      <td className="py-2.5 px-2 text-center">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          pos.action === 'BUY' ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/20 text-rose-600 dark:text-rose-400'
                        }`}>
                          {pos.action}
                        </span>
                      </td>
                      <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">{pos.totalQuantity}</td>
                      <td className="py-2.5 px-2 text-right text-slate-700 dark:text-slate-300">₹{pos.entryPrice.toFixed(2)}</td>
                      <td className="py-2.5 px-2 text-right font-bold text-slate-900 dark:text-white">₹{pos.currentLtp.toFixed(2)}</td>
                      <td className="py-2.5 px-2 text-right text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="text-rose-600 dark:text-rose-400">{pos.stopLoss ? `₹${pos.stopLoss.toFixed(1)}` : '—'}</span>
                        {' / '}
                        <span className="text-emerald-600 dark:text-emerald-400">{pos.target ? `₹${pos.target.toFixed(1)}` : '—'}</span>
                      </td>
                      <td className={`py-2.5 px-2 text-right font-bold ${
                        pos.unrealizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                      }`}>
                        {pos.unrealizedPnl >= 0 ? '+' : ''}₹{pos.unrealizedPnl.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <button
                          onClick={() => handleClosePosition(pos.id, pos.currentLtp)}
                          className="px-2 py-1 rounded bg-rose-600/15 hover:bg-rose-600/25 text-rose-600 dark:text-rose-300 text-[10px] font-bold transition-colors cursor-pointer"
                        >
                          Exit
                        </button>
                      </td>
                    </tr>
                  ))}
                  {(!account?.openPositions || account.openPositions.length === 0) && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500 italic">
                        No active open positions. Execute a trade or click any option in the Option Chain table.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Trade History Preview */}
          <div className="mt-6 pt-4 border-t border-terminal-800">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Recent Trade History ({account?.tradeHistory?.length || 0})
            </h4>
            <div className="max-h-40 overflow-y-auto space-y-1.5 text-[11px]">
              {[...(account?.tradeHistory || [])].reverse().slice(0, 5).map((th) => (
                <div key={th.id} className="flex items-center justify-between p-2 rounded bg-terminal-850/60 border border-terminal-800">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-slate-900 dark:text-white">{th.tradingSymbol}</span>
                    <span className="text-slate-500">({th.action} • {th.totalQuantity} qty)</span>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="text-slate-500 dark:text-slate-400">Entry: ₹{th.entryPrice.toFixed(2)} → Exit: ₹{th.exitPrice?.toFixed(2)}</span>
                    <span className={`font-bold ${th.realizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {th.realizedPnl >= 0 ? '+' : ''}₹{th.realizedPnl.toFixed(2)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Manual Capital Entry & Update Modal */}
      {showCapitalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-terminal-700 bg-terminal-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-terminal-800">
              <div className="flex items-center gap-2 text-slate-900 dark:text-white font-bold text-sm">
                <Coins className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
                <span>Manual Capital Entry & Update</span>
              </div>
              <button
                onClick={() => setShowCapitalModal(false)}
                className="text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateCapital} className="space-y-4 text-xs">
              <div>
                <label className="text-slate-700 dark:text-slate-300 block mb-1 font-semibold">ENTER CAPITAL AMOUNT (₹)</label>
                <input
                  type="number"
                  min="1000"
                  step="1000"
                  value={manualCapitalInput}
                  onChange={(e) => setManualCapitalInput(e.target.value)}
                  placeholder="e.g. 50000, 100000, 200000, 500000"
                  className="w-full rounded-lg border border-terminal-700 bg-terminal-850 px-3.5 py-2.5 text-base text-slate-900 dark:text-white font-bold"
                  required
                />
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-1">
                  Type any custom capital amount you want to simulate
                </span>
              </div>

              {/* Quick Preset Buttons */}
              <div>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-1.5 uppercase font-semibold">Quick Presets</span>
                <div className="grid grid-cols-4 gap-2">
                  {[50000, 100000, 200000, 500000].map((preset) => (
                    <button
                      type="button"
                      key={preset}
                      onClick={() => setManualCapitalInput(String(preset))}
                      className={`px-2 py-1.5 rounded border text-[11px] font-semibold transition-all cursor-pointer ${
                        manualCapitalInput === String(preset)
                          ? 'bg-blue-600 border-blue-500 text-white'
                          : 'bg-terminal-850 border-terminal-700 text-slate-700 dark:text-slate-300 hover:bg-terminal-800'
                      }`}
                    >
                      ₹{(preset / 1000)}k
                    </button>
                  ))}
                </div>
              </div>

              {/* Mode Selection */}
              <div className="space-y-2 pt-2 border-t border-terminal-800/80">
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                  <input
                    type="radio"
                    name="capitalMode"
                    checked={capitalUpdateMode === 'adjust'}
                    onChange={() => setCapitalUpdateMode('adjust')}
                    className="text-blue-500"
                  />
                  <span>Adjust Capital Balance (Keep current open positions)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                  <input
                    type="radio"
                    name="capitalMode"
                    checked={capitalUpdateMode === 'reset'}
                    onChange={() => setCapitalUpdateMode('reset')}
                    className="text-blue-500"
                  />
                  <span className="text-rose-600 dark:text-rose-300">Reset Entire Account to this Capital (Clear history)</span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-terminal-800">
                <button
                  type="button"
                  onClick={() => setShowCapitalModal(false)}
                  className="px-4 py-2 rounded-lg bg-slate-100 dark:bg-terminal-800 hover:bg-slate-200 dark:hover:bg-terminal-750 text-slate-700 dark:text-slate-300 text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-lg shadow-emerald-900/30"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Save & Update Capital</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
