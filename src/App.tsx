// ==============================================================================
// NIFTY ATM ANALYZER - Main Terminal Root Application
// Enforces username login on application open
// ==============================================================================

import React, { useState, useEffect } from 'react';
import { BellRing } from 'lucide-react';
import { useAuth, AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { useMarketData } from './hooks/useMarketData';
import { alertManager, AlertToast } from './services/alertManager';
import { Header } from './components/Header';
import { TopMarketCards } from './components/TopMarketCards';
import { Navbar, PageId } from './components/Navbar';
import { LoginModal } from './components/LoginModal';

// Pages
import { Dashboard } from './pages/Dashboard';
import { StrikeMonitor } from './pages/StrikeMonitor';
import { LiveOptionChain } from './pages/LiveOptionChain';
import { ATMStrikeAnalysis } from './pages/ATMStrikeAnalysis';
import { SignalsAlerts } from './pages/SignalsAlerts';
import { PaperTrading } from './pages/PaperTrading';
import { HistoricalAnalysis } from './pages/HistoricalAnalysis';
import { OptionPrediction } from './pages/OptionPrediction';
import { ProIntradayStrategies } from './pages/ProIntradayStrategies';
import { BrokerSettings } from './pages/BrokerSettings';
import { GeneralSettings } from './pages/GeneralSettings';
import { ConnectionDiagnostics } from './pages/ConnectionDiagnostics';

function MainTerminal() {
  const { user, isAuthenticated, isLoading } = useAuth();

  const isRestrictedUser = Boolean(
    user?.username?.toLowerCase().trim() === 'monapadmavathi@gmail.com' ||
    user?.username?.toLowerCase().trim() === 'monapadmavathi' ||
    user?.email?.toLowerCase().trim() === 'monapadmavathi@gmail.com'
  );

  const [activePage, setActivePage] = useState<PageId>(() => {
    return isRestrictedUser ? 'strike-monitor' : 'dashboard';
  });

  const [quickTradeTarget, setQuickTradeTarget] = useState<{
    symbol: string;
    strike: number;
    type: 'CE' | 'PE';
    price: number;
  } | null>(null);

  const market = useMarketData();
  const [globalToast, setGlobalToast] = useState<AlertToast | null>(null);
  const [activeAlertsCount, setActiveAlertsCount] = useState<number>(() => alertManager.getTotalActiveCount());

  // Global real-time alert subscription (works across every page while app is open)
  useEffect(() => {
    let toastTimer: any = null;
    const unsub = alertManager.subscribe((_alerts, notif) => {
      setActiveAlertsCount(alertManager.getTotalActiveCount());
      if (notif) {
        setGlobalToast(notif);
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => setGlobalToast(null), 7000);
      }
    });
    return () => {
      if (toastTimer) clearTimeout(toastTimer);
      unsub();
    };
  }, []);

  // Global live tick, threshold, reversal, and auto-signal alert evaluator
  // Strictly gated to active market hours (09:15 - 15:30 IST) so closed/post-market sessions never trigger alerts
  useEffect(() => {
    if (market.underlying?.marketStatus !== 'OPEN') {
      return;
    }
    if (market.optionChain?.rows) {
      for (const row of market.optionChain.rows) {
        if (row.ce?.ltp && row.ce.ltp > 0) {
          alertManager.evaluateTick(row.strike, 'CE', row.ce.ltp);
        }
        if (row.pe?.ltp && row.pe.ltp > 0) {
          alertManager.evaluateTick(row.strike, 'PE', row.pe.ltp);
        }
      }
    }
    if (market.underlying?.spotPrice) {
      alertManager.evaluateMarketSnapshot({
        spotPrice: market.underlying.spotPrice,
        atmStrike: market.underlying.atmStrike,
        oiPcr: market.optionChain?.oiPcr || 1.0,
        vwap: market.indicators?.vwap ?? null,
        ema9: market.indicators?.ema9 ?? null,
        macdHist: market.indicators?.macd?.histogram ?? null,
      });
    }
    if (market.signal) {
      alertManager.evaluateSignalChange(market.signal);
    }
  }, [market.optionChain, market.underlying, market.indicators, market.signal]);

  // If restricted user is logged in, ensure they stay on allowed pages only
  React.useEffect(() => {
    const ALLOWED_RESTRICTED_PAGES: PageId[] = [
      'strike-monitor',
      'broker-settings',
      'general-settings',
      'diagnostics',
    ];
    if (isRestrictedUser && !ALLOWED_RESTRICTED_PAGES.includes(activePage)) {
      setActivePage('strike-monitor');
    }
  }, [isRestrictedUser, activePage]);

  const handleQuickTrade = (symbol: string, strike: number, type: 'CE' | 'PE', price: number) => {
    if (isRestrictedUser) {
      return;
    }
    setQuickTradeTarget({ symbol, strike, type, price });
    setActivePage('paper-trading');
  };

  return (
    <div className="min-h-screen bg-terminal-950 text-slate-900 dark:text-slate-100 flex flex-col font-sans transition-colors duration-200">
      {/* Global Real-Time Alert Toast Banner */}
      {globalToast && (
        <div className="fixed top-16 right-4 z-50 max-w-md w-full shadow-2xl">
          <div className={`p-4 rounded-2xl border-2 shadow-2xl flex items-start gap-3.5 transition-all ${
            globalToast.type === 'success'
              ? 'bg-white dark:bg-slate-900 border-emerald-500 shadow-emerald-500/20'
              : globalToast.type === 'warning'
                ? 'bg-white dark:bg-slate-900 border-rose-500 shadow-rose-500/20'
                : 'bg-white dark:bg-slate-900 border-blue-500 dark:border-blue-400 shadow-blue-500/20'
          }`}>
            <div className={`p-2.5 rounded-xl shrink-0 ${
              globalToast.type === 'success'
                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : globalToast.type === 'warning'
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
            }`}>
              <BellRing className="h-5 w-5 animate-pulse" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="font-extrabold text-sm text-slate-900 dark:text-white tracking-tight">
                {globalToast.title}
              </div>
              <div className="text-xs text-slate-700 dark:text-slate-300 mt-1 leading-relaxed font-medium">
                {globalToast.message}
              </div>
            </div>
            <button
              onClick={() => setGlobalToast(null)}
              className="text-slate-400 hover:text-slate-900 dark:hover:text-white p-1 text-base font-bold rounded-lg transition-colors cursor-pointer"
              title="Dismiss notification"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* 
        Mandatory Username Login Dialog
        Enforces login when opening the application
      */}
      {!isAuthenticated && !isLoading && <LoginModal />}

      {/* Terminal Header */}
      <Header
        marketStatus={market.underlying?.marketStatus}
        selectedBroker={market.activeProvider}
        connectionStatus={market.connectionStatus}
        lastUpdate={market.lastTickTime}
        onRefresh={market.manualRefresh}
        onOpenSettings={() => setActivePage('broker-settings')}
        latencyMs={market.latencyMs}
      />

      {/* Top Spot Overview & ATM Cards */}
      <TopMarketCards
        underlying={market.underlying}
        onSelectExpiry={market.changeExpiry}
      />

      {/* Module Navigation Tabs */}
      <Navbar
        activePage={activePage}
        onSelectPage={setActivePage}
        activeAlertsCount={activeAlertsCount}
      />

      {/* Active Page View */}
      <main className="flex-1 pb-12">
        {activePage === 'dashboard' && (
          <Dashboard
            underlying={market.underlying}
            optionChain={market.optionChain}
            indicators={market.indicators}
            signal={market.signal}
            onNavigateToChain={() => setActivePage('option-chain')}
            onNavigateToSignals={() => setActivePage('signals')}
            onQuickTrade={handleQuickTrade}
          />
        )}

        {activePage === 'strike-monitor' && (
          <StrikeMonitor
            underlying={market.underlying}
            optionChain={market.optionChain}
            onTradeClick={handleQuickTrade}
            onSelectExpiry={market.changeExpiry}
            onNavigateToPage={setActivePage}
          />
        )}

        {activePage === 'prediction' && (
          <OptionPrediction
            underlying={market.underlying}
            optionChain={market.optionChain}
            indicators={market.indicators}
            onTradeClick={handleQuickTrade}
            onNavigateToChain={() => setActivePage('option-chain')}
          />
        )}

        {activePage === 'pro-strategies' && (
          <ProIntradayStrategies
            underlying={market.underlying}
            optionChain={market.optionChain}
            indicators={market.indicators}
          />
        )}

        {activePage === 'option-chain' && (
          <LiveOptionChain
            optionChain={market.optionChain}
            selectedExpiry={market.selectedExpiry}
            strikeRange={market.strikeRange}
            onSelectExpiry={market.changeExpiry}
            onSelectStrikeRange={market.changeStrikeRange}
            onTradeClick={handleQuickTrade}
          />
        )}

        {activePage === 'atm-analysis' && (
          <ATMStrikeAnalysis
            underlying={market.underlying}
            optionChain={market.optionChain}
            onTradeClick={handleQuickTrade}
          />
        )}

        {activePage === 'signals' && (
          <SignalsAlerts
            signal={market.signal}
            optionChain={market.optionChain}
            underlying={market.underlying}
            indicators={market.indicators}
            onQuickTrade={handleQuickTrade}
          />
        )}

        {activePage === 'paper-trading' && (
          <PaperTrading
            initialTradeTarget={quickTradeTarget}
            onClearTradeTarget={() => setQuickTradeTarget(null)}
            underlying={market.underlying}
            optionChain={market.optionChain}
          />
        )}

        {activePage === 'historical' && (
          <HistoricalAnalysis
            underlying={market.underlying}
            indicators={market.indicators}
          />
        )}

        {activePage === 'broker-settings' && (
          <BrokerSettings
            activeProvider={market.activeProvider}
            onSelectBroker={(_provider) => {
              market.manualRefresh();
            }}
          />
        )}

        {activePage === 'general-settings' && (
          <GeneralSettings />
        )}

        {activePage === 'diagnostics' && (
          <ConnectionDiagnostics
            activeProvider={market.activeProvider}
            connectionStatus={market.connectionStatus}
            latencyMs={market.latencyMs}
            lastTickTime={market.lastTickTime}
          />
        )}
      </main>

      {/* Bottom Global Status Bar */}
      <footer className="fixed bottom-0 left-0 right-0 h-6 border-t border-terminal-800 bg-terminal-900/95 px-4 flex items-center justify-between text-[11px] font-mono text-slate-400 z-30">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
            FEED: {market.activeProvider.toUpperCase()}
          </span>
          <span>|</span>
          <span>ATM: {market.underlying?.atmStrike || '24,450'}</span>
          <span>|</span>
          <span>EXPIRY: {market.underlying?.nearestExpiry || '2026-10-29'}</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-slate-400">PAPER TRADING ONLY - AUTOMATIC LIVE ORDER PLACEMENT DISABLED</span>
        </div>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <MainTerminal />
      </AuthProvider>
    </ThemeProvider>
  );
}
