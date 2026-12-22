// ==============================================================================
// Unified Broker Data Service: Upstox V2, Angel One & Realistic Mock Sandbox
// Directly talks to broker APIs via Vite proxy (dev) / Vercel rewrites (prod)
// No separate Node.js server required!
// ==============================================================================

import axios from 'axios';
import {
  BrokerProvider, ConnectionStatus, NormalizedMarketTick,
  UnderlyingSnapshot, OptionChainSnapshot, TechnicalIndicatorData,
  SignalOutput, OptionChainRow, Candle, MarketStatus
} from '../types/market';
import {
  InstrumentService, IndicatorService, SignalService,
  PaperTradingService, ListedInstrument
} from './marketEngine';
import { generateTOTP } from './totp';
import { angelScripService, angelToIsoExpiry, isoToAngelExpiry } from './angelScripService';
import { PredictionEngine } from './predictionEngine';

export interface UpstoxStoredCreds {
  apiKey: string;
  apiSecret?: string;
  accessToken: string;
}

export interface AngelOneStoredCreds {
  apiKey: string;
  clientCode: string;
  password?: string;
  totp?: string;
  jwtToken?: string;
  feedToken?: string;
}

export type MarketDataListener = (data: {
  underlying: UnderlyingSnapshot;
  optionChain: OptionChainSnapshot;
  indicators: TechnicalIndicatorData | null;
  signal: SignalOutput | null;
  provider: BrokerProvider;
  status: ConnectionStatus;
  statusMessage?: string;
  latencyMs: number;
  multiIndexSnapshots?: Record<string, UnderlyingSnapshot>;
}) => void;

// Helper to sanitize direct or received Angel One JWT session tokens
export function cleanAngelJwt(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/^bearer\s+/i, '')
    .replace(/^["']|["']$/g, '')
    .replace(/[\r\n\s]/g, '');
}

// Checks if an Angel One JWT token is expired
export function isJwtExpired(token: string): boolean {
  if (!token || typeof token !== 'string') return true;
  try {
    const clean = cleanAngelJwt(token);
    const parts = clean.split('.');
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const jsonStr = atob(base64);
    const payload = JSON.parse(jsonStr);
    if (!payload.exp) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    return nowSec >= (payload.exp - 30);
  } catch {
    return false;
  }
}

export interface JwtExpiryInfo {
  valid: boolean;
  isExpired: boolean;
  expiresAtFormatted?: string;
  minutesLeft?: number;
  clientCode?: string;
}

export function getJwtExpiryInfo(token: string): JwtExpiryInfo {
  if (!token || typeof token !== 'string') return { valid: false, isExpired: false };
  try {
    const clean = cleanAngelJwt(token);
    const parts = clean.split('.');
    if (parts.length !== 3) return { valid: false, isExpired: false };
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const jsonStr = atob(base64);
    const payload = JSON.parse(jsonStr);
    const clientCode = payload.username || payload.clientcode;
    if (!payload.exp) return { valid: true, isExpired: false, clientCode };

    const expDate = new Date(payload.exp * 1000);
    const nowMs = Date.now();
    const diffMs = expDate.getTime() - nowMs;
    const minutesLeft = Math.floor(diffMs / 60000);
    const isExpired = diffMs <= 0;

    return {
      valid: !isExpired,
      isExpired,
      expiresAtFormatted: expDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
      minutesLeft: Math.max(0, minutesLeft),
      clientCode,
    };
  } catch {
    return { valid: false, isExpired: false };
  }
}

// Strictly identifies the NIFTY 50 Index record and prevents option contracts or dummy scrips from being treated as index
function isNiftyIndex(q: any): boolean {
  if (!q) return false;
  const token = String(q.symbolToken || q.token || '').trim();
  const exchange = String(q.exchange || '').toUpperCase().trim();
  const sym = String(q.tradingSymbol || q.tradingsymbol || q.symbol || '').toUpperCase().trim();

  // 1. Explicit Index Token match (99926000 is official Angel One NIFTY 50 AMXIDX token)
  if (token === '99926000') {
    return true;
  }

  // Reject dummy token 26000 which returns erroneous LTP
  if (token === '26000') {
    return false;
  }

  // 2. Options are always on NFO and end with CE or PE -> strictly NEVER the index
  if (exchange === 'NFO' || sym.endsWith('CE') || sym.endsWith('PE')) {
    return false;
  }

  // 3. Exact symbol match on NSE cash/index segment
  if (sym === 'NIFTY 50' || sym === 'NIFTY-I' || sym === 'NIFTY INDEX') {
    return true;
  }

  // 4. Any item from NSE exchange that does not look like an equity stock or option
  if (exchange === 'NSE' && sym === 'NIFTY' && !/\d{4,}/.test(sym)) {
    return true;
  }

  return false;
}

// Identifies if a quote belongs to any major market index (NIFTY 50, BANK NIFTY, SENSEX, MIDCPNIFTY)
function isAnyIndex(q: any): boolean {
  if (!q) return false;
  const token = String(q.symbolToken || q.token || '').trim();
  const exchange = String(q.exchange || '').toUpperCase().trim();
  const sym = String(q.tradingSymbol || q.tradingsymbol || q.symbol || '').toUpperCase().trim();

  // Known Angel One Index Tokens (AMXIDX segment)
  if (token === '99926000' || token === '99926009' || token === '99926074' || token === '99919000' || token === '99926017') {
    return true;
  }

  // Options and derivatives are on NFO / BFO or end with CE/PE or contain strike numbers -> strictly NEVER an index
  if (exchange === 'NFO' || exchange === 'BFO' || sym.endsWith('CE') || sym.endsWith('PE') || /\d{4,}/.test(sym)) {
    return false;
  }

  if (
    sym === 'NIFTY 50' || sym === 'NIFTY INDEX' || sym === 'NIFTY-I' ||
    sym === 'INDIA VIX' ||
    sym === 'NIFTY BANK' || sym === 'BANK NIFTY' || sym === 'BANKNIFTY' || sym === 'BANKNIFTY-I' ||
    sym === 'SENSEX' || sym === 'BSX' || sym === 'BSE SENSEX' ||
    sym === 'MIDCPNIFTY' || sym === 'NIFTY MID SELECT' || sym === 'MIDCAP SELECT' || sym === 'MIDCPNIFTY-I'
  ) {
    return true;
  }

  return false;
}

class BrokerService {
  private activeProvider: BrokerProvider = 'mock';
  private connectionStatus: ConnectionStatus = 'connected';
  private statusMessage: string = 'Demo Sandbox Active';

  // Services
  public instrumentService = new InstrumentService();
  public paperTradingService = new PaperTradingService();

  // Market state (initialized with official prior settlement)
  private spotPrice: number = 23440.80;
  private spotOpen: number = 23222.30;
  private spotHigh: number = 23440.80;
  private spotLow: number = 23207.05;
  private spotPrevClose: number = 23053.10;
  private spotChange: number = 387.70;
  private spotChangePercent: number = 1.68;
  private spotVolume: number = 5500000;
  private indiaVix: number = 13.82;
  private selectedExpiry: string = '';
  private currentAtmStrike: number = 23450;
  private lastUpdate: string = new Date().toISOString();
  private spotCandles: Candle[] = [];
  private indicators: TechnicalIndicatorData | null = null;
  private signal: SignalOutput | null = null;
  private ticksMap: Map<string, NormalizedMarketTick> = new Map();
  private optionBaselineOi: Map<string, number> = new Map();
  private lastHistoricalSyncMs: number = 0;
  private instrumentMetaMap: Map<string, ListedInstrument> = new Map();
  private multiIndexSnapshots: Map<string, UnderlyingSnapshot> = new Map();

  // Polling & Subscriptions
  private pollingTimer: any = null;
  private isRequestInFlight = false;
  private pollIntervalMs = 2500;
  private listeners: Set<MarketDataListener> = new Set();
  private subscribedTokens: Set<string> = new Set();

  constructor() {
    this.initMultiIndexDefaults();
    this.initMockCandles();
    this.restoreSavedSession();
  }

  private initMultiIndexDefaults(): void {
    const now = new Date().toISOString();
    this.multiIndexSnapshots.set('NIFTY', {
      symbol: 'NIFTY',
      spotPrice: 25299.35,
      change: 44.30,
      changePercent: 0.18,
      open: 25255.05,
      high: 25320.40,
      low: 25220.10,
      dayHigh: 25320.40,
      dayLow: 25220.10,
      prevClose: 25255.05,
      atmStrike: 25300,
      nearestExpiry: '2026-11-19',
      availableExpiries: ['2026-11-19', '2026-11-26', '2026-12-03', '2026-12-31'],
      indiaVix: 13.82,
      marketStatus: 'OPEN',
      lastUpdate: now,
      isSimulated: false,
    });
    this.multiIndexSnapshots.set('BANKNIFTY', {
      symbol: 'BANKNIFTY',
      spotPrice: 61518.50,
      change: 726.10,
      changePercent: 1.19,
      open: 60800.00,
      high: 61650.00,
      low: 60750.00,
      dayHigh: 61650.00,
      dayLow: 60750.00,
      prevClose: 60792.40,
      atmStrike: 61500,
      nearestExpiry: '2026-11-19',
      availableExpiries: ['2026-11-19', '2026-11-26', '2026-12-03', '2026-12-31'],
      indiaVix: 13.82,
      marketStatus: 'OPEN',
      lastUpdate: now,
      isSimulated: false,
    });
    this.multiIndexSnapshots.set('SENSEX', {
      symbol: 'SENSEX',
      spotPrice: 81911.01,
      change: 31.61,
      changePercent: 0.04,
      open: 81880.00,
      high: 82050.00,
      low: 81750.00,
      dayHigh: 82050.00,
      dayLow: 81750.00,
      prevClose: 81879.40,
      atmStrike: 81900,
      nearestExpiry: '2026-11-20',
      availableExpiries: ['2026-11-20', '2026-11-27', '2026-12-04', '2026-12-25'],
      indiaVix: 13.82,
      marketStatus: 'OPEN',
      lastUpdate: now,
      isSimulated: false,
    });
    this.multiIndexSnapshots.set('MIDCPNIFTY', {
      symbol: 'MIDCPNIFTY',
      spotPrice: 14251.85,
      change: 58.30,
      changePercent: 0.41,
      open: 14200.00,
      high: 14290.00,
      low: 14180.00,
      dayHigh: 14290.00,
      dayLow: 14180.00,
      prevClose: 14193.55,
      atmStrike: 14250,
      nearestExpiry: '2026-11-17',
      availableExpiries: ['2026-11-17', '2026-11-24', '2026-12-01', '2026-12-29'],
      indiaVix: 13.82,
      marketStatus: 'OPEN',
      lastUpdate: now,
      isSimulated: false,
    });
  }

  public getMultiIndexSnapshot(index: string): UnderlyingSnapshot | undefined {
    return this.multiIndexSnapshots.get(index);
  }

  public getAllMultiIndexSnapshots(): Record<string, UnderlyingSnapshot> {
    const obj: Record<string, UnderlyingSnapshot> = {};
    for (const [k, v] of this.multiIndexSnapshots.entries()) {
      obj[k] = v;
    }
    return obj;
  }

  public parseMultiIndexRecords(items: any[]): void {
    if (!Array.isArray(items) || items.length === 0) return;
    const now = new Date().toISOString();

    for (const q of items) {
      if (!q) continue;
      const token = String(q.symbolToken || q.token || '').trim();
      const sym = String(q.tradingSymbol || q.tradingsymbol || q.symbol || '').toUpperCase().trim();
      const exch = String(q.exchange || '').toUpperCase().trim();

      // STRICT DERIVATIVE/OPTION FILTER:
      // Option contracts have strike prices, end with CE/PE, or belong to NFO/BFO.
      // They must NEVER overwrite an index spot record!
      if (exch === 'NFO' || exch === 'BFO' || sym.endsWith('CE') || sym.endsWith('PE') || /\d{4,}/.test(sym)) {
        continue;
      }

      let indexKey: 'NIFTY' | 'BANKNIFTY' | 'SENSEX' | 'MIDCPNIFTY' | null = null;
      let step = 50;
      let minThreshold = 10000;

      if (token === '99926000' || (exch === 'NSE' && (sym === 'NIFTY 50' || sym === 'NIFTY INDEX' || sym === 'NIFTY-I' || sym === 'NIFTY'))) {
        indexKey = 'NIFTY';
        step = 50;
        minThreshold = 10000;
      } else if (token === '99926009' || (exch === 'NSE' && (sym === 'NIFTY BANK' || sym === 'BANK NIFTY' || sym === 'BANKNIFTY' || sym === 'BANKNIFTY-I'))) {
        indexKey = 'BANKNIFTY';
        step = 100;
        minThreshold = 25000;
      } else if (token === '99919000' || (exch === 'BSE' && (sym === 'SENSEX' || sym === 'BSX' || sym === 'BSE SENSEX'))) {
        indexKey = 'SENSEX';
        step = 100;
        minThreshold = 35000;
      } else if (token === '99926074' || (exch === 'NSE' && (sym === 'NIFTY MID SELECT' || sym === 'MIDCAP SELECT' || sym === 'MIDCPNIFTY' || sym === 'MIDCPNIFTY-I'))) {
        indexKey = 'MIDCPNIFTY';
        step = 25;
        minThreshold = 5000;
      }

      if (!indexKey) continue;

      const ltp = Number(q.ltp ?? q.lastPrice ?? q.close ?? 0);
      if (ltp < minThreshold) continue;

      const open = Number(q.open ?? ltp);
      const high = Number(q.high ?? ltp);
      const low = Number(q.low ?? ltp);
      const close = Number(q.close ?? ltp);
      const netChange = Number(q.netChange ?? (close > 0 ? ltp - close : 0));
      const prevClose = close > 0 && Math.abs(ltp - close) > 0 ? close : (ltp - netChange);
      const changePercent = Number(q.percentChange ?? (prevClose > 0 ? (netChange / prevClose) * 100 : 0));

      const existing = this.multiIndexSnapshots.get(indexKey);
      const atmStrike = Math.round(ltp / step) * step;

      const snapshot: UnderlyingSnapshot = {
        symbol: indexKey,
        spotPrice: ltp,
        change: Number(netChange.toFixed(2)),
        changePercent: Number(changePercent.toFixed(2)),
        open,
        high,
        low,
        dayHigh: high,
        dayLow: low,
        prevClose,
        atmStrike,
        nearestExpiry: existing?.nearestExpiry || (indexKey === 'MIDCPNIFTY' ? '2026-11-17' : indexKey === 'SENSEX' ? '2026-11-20' : '2026-11-19'),
        availableExpiries: existing?.availableExpiries || ['2026-11-19', '2026-11-26', '2026-12-03', '2026-12-31'],
        indiaVix: existing?.indiaVix || 13.82,
        marketStatus: 'OPEN',
        lastUpdate: now,
        isSimulated: false,
      };

      this.multiIndexSnapshots.set(indexKey, snapshot);

      const idxTick: NormalizedMarketTick = {
        provider: 'angelone',
        exchange: exch === 'BSE' ? 'BSE' : 'NSE',
        instrumentKey: token || indexKey,
        tradingSymbol: sym || indexKey,
        instrumentType: 'INDEX',
        strike: 0,
        expiry: '',
        ltp,
        open,
        high,
        low,
        close,
        prevClose,
        priceChange: netChange,
        changePercent,
        volume: Number(q.totTrdQty || q.tradeVolume || 0),
        oi: Number(q.opnInterest || 0),
        exchangeTimestamp: now,
        receivedTimestamp: now,
        isStale: false,
      };
      this.ticksMap.set(indexKey, idxTick);
      if (token) this.ticksMap.set(token, idxTick);
      if (sym) this.ticksMap.set(sym, idxTick);
    }
  }

  private initMockCandles(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    const currentBucket = Math.floor(nowSec / 300) * 300;
    const intervalSec = 300;
    let price = this.spotPrice || 22749.75;
    this.spotCandles = [];
    for (let i = 40; i >= 1; i--) {
      const time = currentBucket - (i * intervalSec);
      const delta = (Math.random() - 0.49) * 12;
      const open = price;
      const close = price + delta;
      const high = Math.max(open, close) + Math.random() * 8;
      const low = Math.min(open, close) - Math.random() * 8;
      price = close;
      this.spotCandles.push({
        timestamp: new Date(time * 1000).toISOString(),
        time,
        open: Number(open.toFixed(2)),
        high: Number(high.toFixed(2)),
        low: Number(low.toFixed(2)),
        close: Number(close.toFixed(2)),
        volume: Math.floor(120000 + Math.random() * 50000),
      });
    }
    this.spotCandles.push({
      timestamp: new Date(currentBucket * 1000).toISOString(),
      time: currentBucket,
      open: this.spotOpen || price,
      high: Math.max(this.spotHigh || price, price),
      low: Math.min(this.spotLow || price, price),
      close: this.spotPrice || price,
      volume: 15000,
    });
    this.recalculateIndicators();
  }

  private restoreSavedSession(): void {
    try {
      const savedProvider = localStorage.getItem('nifty_active_provider') as BrokerProvider;
      const upstoxCreds = this.getUpstoxCredentials();
      const angelCreds = this.getAngelOneCredentials();

      if (savedProvider === 'upstox' && upstoxCreds?.accessToken) {
        this.connectUpstox(upstoxCreds);
      } else if (savedProvider === 'angelone' && angelCreds?.apiKey && angelCreds?.clientCode) {
        if (angelCreds.jwtToken || (angelCreds.password && angelCreds.totp)) {
          this.connectAngelOne(angelCreds);
        } else {
          this.activeProvider = 'angelone';
          this.connectionStatus = 'disconnected';
          this.statusMessage = 'Angel One credentials saved. Enter PIN & TOTP in Settings to connect.';
          this.startMockFeed();
        }
      } else {
        this.startMockFeed();
      }
    } catch {
      this.startMockFeed();
    }
  }

  // ----------------------------------------------------------------------------
  // Upstox Live Feed Connection
  // ----------------------------------------------------------------------------
  public async connectUpstox(creds: UpstoxStoredCreds): Promise<{ success: boolean; message: string }> {
    this.stopPolling();
    this.activeProvider = 'upstox';
    this.connectionStatus = 'authenticating';
    this.statusMessage = 'Connecting to Upstox Live Market Feed...';
    this.saveUpstoxCredentials(creds);
    localStorage.setItem('nifty_active_provider', 'upstox');
    this.notifyListeners();

    try {
      // 1. Fetch Option Contracts
      const contractUrl = `/api/upstox/v2/option/contract?instrument_key=${encodeURIComponent('NSE_INDEX|Nifty 50')}`;
      const contractRes = await axios.get(contractUrl, {
        headers: {
          'Authorization': `Bearer ${creds.accessToken}`,
          'Accept': 'application/json',
        },
        timeout: 10000,
      });

      if (contractRes.data?.data && Array.isArray(contractRes.data.data)) {
        const instruments: ListedInstrument[] = [
          {
            token: 'NSE_INDEX|Nifty 50',
            symbol: 'NIFTY 50',
            name: 'NIFTY',
            expiry: '',
            strike: 0,
            lotSize: 65,
            instrumentType: 'INDEX',
            exchange: 'NSE',
            tickSize: 0.05,
          }
        ];

        for (const c of contractRes.data.data) {
          const inst: ListedInstrument = {
            token: c.instrument_key,
            symbol: c.trading_symbol,
            name: 'NIFTY',
            expiry: c.expiry,
            strike: Number(c.strike_price),
            lotSize: c.lot_size || 65,
            instrumentType: c.instrument_type as any,
            exchange: 'NFO',
            tickSize: 0.05,
          };
          instruments.push(inst);
          this.instrumentMetaMap.set(inst.token, inst);
          this.instrumentMetaMap.set(inst.symbol, inst);
          this.instrumentMetaMap.set(inst.token.replace('|', ':'), inst);
        }

        this.instrumentService.loadInstruments(instruments);
        const expiries = this.instrumentService.getAvailableExpiries();
        if (expiries.length > 0) {
          this.selectedExpiry = expiries[0];
        }
      }

      this.connectionStatus = 'connected';
      this.statusMessage = 'Live Upstox Market Feed Connected.';
      this.startUpstoxPolling(creds.accessToken);
      return { success: true, message: 'Connected to Upstox Live Market Feed!' };
    } catch (err: any) {
      this.connectionStatus = 'error';
      const msg = err.response?.data?.message || err.message || 'Failed to connect to Upstox';
      this.statusMessage = msg;
      this.notifyListeners();
      return { success: false, message: msg };
    }
  }

  private startUpstoxPolling(token: string): void {
    this.stopPolling();
    this.subscribeActiveStrikes();
    this.pollUpstoxQuotes(token);

    this.pollingTimer = setInterval(() => {
      this.pollUpstoxQuotes(token);
    }, this.pollIntervalMs);
  }

  private async pollUpstoxQuotes(token: string): Promise<void> {
    if (this.isRequestInFlight) return;
    this.isRequestInFlight = true;
    const startMs = performance.now();

    try {
      const tokens = ['NSE_INDEX|Nifty 50', ...Array.from(this.subscribedTokens)];
      const batch = tokens.slice(0, 50);
      const encodedTokens = batch.map(t => encodeURIComponent(t)).join(',');
      const url = `/api/upstox/v2/market-quote/quotes?instrument_key=${encodedTokens}`;

      const res = await axios.get(url, {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json',
        },
        timeout: 8000,
      });

      const dataMap = res.data?.data;
      if (dataMap && typeof dataMap === 'object') {
        const now = new Date().toISOString();

        for (const [key, quote] of Object.entries<any>(dataMap)) {
          if (!quote) continue;

          const isIndex = key.toLowerCase().includes('nifty 50') || key.toLowerCase().includes('index');
          const meta = this.instrumentMetaMap.get(key) || this.instrumentMetaMap.get(key.replace(':', '|'));

          const ltp = Number(quote.last_price || quote.ltp || 0);
          if (ltp <= 0) continue;

          const open = Number(quote.ohlc?.open || ltp);
          const high = Number(quote.ohlc?.high || ltp);
          const low = Number(quote.ohlc?.low || ltp);
          const close = Number(quote.ohlc?.close || ltp);
          const prevClose = Number(quote.ohlc?.close || (ltp - (quote.net_change || 0)));
          const netChange = Number(quote.net_change ?? (ltp - prevClose));
          const changePercent = prevClose > 0 ? Number(((netChange / prevClose) * 100).toFixed(2)) : 0;

          const bestBid = quote.depth?.buy?.[0]?.price ? Number(quote.depth.buy[0].price) : null;
          const bestAsk = quote.depth?.sell?.[0]?.price ? Number(quote.depth.sell[0].price) : null;

          const tick: NormalizedMarketTick = {
            provider: 'upstox',
            exchange: isIndex ? 'NSE' : 'NFO',
            instrumentKey: key,
            tradingSymbol: isIndex ? 'NIFTY 50' : (meta?.symbol || key),
            instrumentType: isIndex ? 'INDEX' : (meta?.instrumentType || (key.endsWith('CE') ? 'CE' : 'PE')),
            strike: meta?.strike,
            optionType: meta?.instrumentType as any,
            expiry: meta?.expiry,
            ltp,
            open,
            high,
            low,
            close,
            prevClose,
            priceChange: netChange,
            changePercent,
            volume: Number(quote.volume || 0),
            oi: Number(quote.oi || 0),
            bidPrice: bestBid || undefined,
            askPrice: bestAsk || undefined,
            exchangeTimestamp: now,
            receivedTimestamp: now,
            isStale: false,
          };

          this.ticksMap.set(key, tick);

          if (isIndex) {
            const prevAtm = this.currentAtmStrike;
            this.spotPrice = ltp;
            this.spotOpen = open;
            this.spotHigh = high;
            this.spotLow = low;
            this.spotPrevClose = prevClose;
            this.spotChange = netChange;
            this.spotChangePercent = changePercent;
            this.lastUpdate = now;

            const exp = this.selectedExpiry || this.instrumentService.getAvailableExpiries()[0];
            const strikes = this.instrumentService.getStrikesForExpiry(exp);
            const newAtm = InstrumentService.calculateATMStrike(ltp, strikes);
            if (newAtm !== prevAtm && newAtm > 0) {
              this.currentAtmStrike = newAtm;
              this.subscribeActiveStrikes();
            }

            this.updateSpotCandle(ltp);
            this.recalculateIndicators();
          }
        }

        // Mark to market paper trading
        const ltpMap = new Map<string, number>();
        for (const [k, t] of this.ticksMap.entries()) {
          ltpMap.set(k, t.ltp);
          ltpMap.set(t.tradingSymbol, t.ltp);
        }
        this.paperTradingService.updateMarkToMarket(ltpMap);
      }

      this.connectionStatus = 'connected';
      const latency = Math.round(performance.now() - startMs);
      this.notifyListeners(latency);
    } catch (err: any) {
      if (err.response?.status === 401) {
        this.connectionStatus = 'token_expired';
        this.statusMessage = 'Upstox Access Token has expired. Please update it in Broker Settings.';
      } else if (err.response?.status === 429) {
        console.warn('[Upstox] Rate limit hit. Backing off...');
      }
    } finally {
      this.isRequestInFlight = false;
    }
  }

  // ----------------------------------------------------------------------------
  // Angel One SmartAPI Live Feed Connection
  // ----------------------------------------------------------------------------
  public async connectAngelOne(creds: AngelOneStoredCreds): Promise<{ success: boolean; message: string }> {
    this.stopPolling();
    this.activeProvider = 'angelone';
    this.connectionStatus = 'authenticating';
    this.statusMessage = 'Connecting to Angel One SmartAPI...';
    this.saveAngelOneCredentials(creds);
    localStorage.setItem('nifty_active_provider', 'angelone');
    this.notifyListeners();

    try {
      if (!creds.apiKey || !creds.clientCode) {
        throw new Error('Angel One SmartAPI Key and Client Code are required.');
      }

      // Initialize real instruments for the nearest upcoming expiry
      const nearestExp = angelScripService.getNearestExpiry();
      this.selectedExpiry = nearestExp;
      this.rebuildAngelInstruments(this.currentAtmStrike, nearestExp);

      // 1. If a direct or stored JWT token is provided, verify it first with a live probe
      let isAuthenticated = false;
      if (creds.jwtToken) {
        if (isJwtExpired(creds.jwtToken)) {
          console.warn('[AngelOne] Provided or stored JWT session token has expired, clearing...');
          creds.jwtToken = undefined;
        } else {
          const cleanJwt = cleanAngelJwt(creds.jwtToken);
          creds.jwtToken = cleanJwt;
          try {
            const authHeader = `Bearer ${cleanJwt}`;
            const probeRes = await axios.post(
              '/api/angelone-quote',
              {
                apiKey: creds.apiKey,
                jwtToken: cleanJwt,
                payload: {
                  mode: 'FULL',
                  exchangeTokens: {
                    NSE: ['99926000', '99926009', '99926074'],
                    BSE: ['99919000']
                  }
                },
                clientPublicIp: '223.178.85.220',
              },
              {
                timeout: 10000,
              }
            );
            const isProbeSuccess =
              probeRes.data &&
              probeRes.data.success === true &&
              Array.isArray(probeRes.data?.data?.fetched);

            if (isProbeSuccess) {
              isAuthenticated = true;
              this.saveAngelOneCredentials(creds);

              // Immediately parse all 4 live index quotes from probe response
              const probeItems = probeRes.data.data.fetched;
              if (Array.isArray(probeItems) && probeItems.length > 0) {
                this.parseMultiIndexRecords(probeItems);
                const idxRec = probeItems.find(q => isNiftyIndex(q));
                if (idxRec) {
                  const ltp = Number(idxRec.ltp ?? idxRec.lastPrice ?? idxRec.close ?? 0);
                  if (ltp > 10000) {
                    const open = Number(idxRec.open ?? ltp);
                    const high = Number(idxRec.high ?? ltp);
                    const low = Number(idxRec.low ?? ltp);
                    const close = Number(idxRec.close ?? ltp);
                    const netChange = Number(idxRec.netChange ?? (close > 0 ? ltp - close : 0));
                    const prevClose = close > 0 && Math.abs(ltp - close) > 0 ? close : (ltp - netChange);
                    const changePercent = Number(idxRec.percentChange ?? (prevClose > 0 ? (netChange / prevClose) * 100 : 0));

                    this.spotPrice = ltp;
                    this.spotOpen = open;
                    this.spotHigh = high;
                    this.spotLow = low;
                    this.spotPrevClose = prevClose;
                    this.spotChange = netChange;
                    this.spotChangePercent = Number(changePercent.toFixed(2));
                    this.lastUpdate = new Date().toISOString();

                    const strikes = this.instrumentService.getStrikesForExpiry(this.selectedExpiry);
                    const newAtm = InstrumentService.calculateATMStrike(ltp, strikes);
                    if (newAtm > 0) {
                      this.currentAtmStrike = newAtm;
                    }
                    this.updateSpotCandle(ltp);
                    this.recalculateIndicators();
                  }
                }
              }
            } else {
              console.warn('[AngelOne] Direct JWT token probe rejected by server:', probeRes.data?.message || probeRes.data);
              creds.jwtToken = undefined;
            }
          } catch (probeErr: any) {
            console.warn('[AngelOne] Direct JWT token probe error:', probeErr?.response?.data || probeErr?.message);
            creds.jwtToken = undefined;
          }
        }
      }

      // 2. If JWT token was not provided or failed verification, try PIN + TOTP login via server endpoint
      if (!isAuthenticated) {
        if (creds.password && creds.totp) {
          const genRes = await this.generateAngelOneJwtToken({
            apiKey: creds.apiKey,
            clientCode: creds.clientCode,
            password: creds.password,
            totp: creds.totp,
          });

          if (genRes.success && genRes.jwtToken) {
            creds.jwtToken = genRes.jwtToken;
            creds.feedToken = genRes.feedToken;
            if (creds.totp && /^\d{6}$/.test(creds.totp.trim())) {
              creds.totp = undefined;
            }
            this.saveAngelOneCredentials(creds);
            isAuthenticated = true;
          } else {
            throw new Error(genRes.message || 'Login failed with Angel One credentials.');
          }
        } else {
          throw new Error('Your Angel One session has expired for today. Please enter your 6-digit Authenticator OTP in Broker Settings and click "⚡ Generate JWT Token".');
        }
      }

      this.connectionStatus = 'connected';
      this.statusMessage = 'Angel One SmartAPI Live Market Feed Connected.';
      this.startAngelOnePolling(creds);
      this.notifyListeners();

      return { success: true, message: 'Connected to Angel One SmartAPI Live Feed!' };
    } catch (err: any) {
      this.connectionStatus = 'error';
      const rawData = err.response?.data;
      let msg = err.message || 'Failed to connect to Angel One SmartAPI';
      if (typeof rawData === 'string') {
        msg = rawData;
      } else if (rawData?.message) {
        msg = rawData.errorcode ? `${rawData.message} (${rawData.errorcode})` : rawData.message;
      }
      this.statusMessage = msg;
      this.notifyListeners();
      return { success: false, message: msg };
    }
  }

  /**
   * Directly authenticates with Angel One using PIN and TOTP to generate a fresh JWT session token.
   */
  public async generateAngelOneJwtToken(params: {
    apiKey: string;
    clientCode: string;
    password: string;
    totp: string;
  }): Promise<{
    success: boolean;
    jwtToken?: string;
    feedToken?: string;
    refreshToken?: string;
    message: string;
  }> {
    const { apiKey, clientCode, password, totp } = params;
    if (!apiKey?.trim() || !clientCode?.trim() || !password?.trim() || !totp?.trim()) {
      return {
        success: false,
        message: 'SmartAPI Key, Client Code, PIN, and TOTP are all required to generate a JWT token.',
      };
    }

    const cleanClient = clientCode.trim().toUpperCase();
    const cleanKey = apiKey.trim();
    const cleanPwd = password.trim();
    const cleanTotpInput = totp.trim();

    console.log('[AngelOne SmartAPI] Requesting server-side JWT session generation...');

    try {
      const serverRes = await axios.post(
        '/api/generate-jwt',
        {
          apiKey: cleanKey,
          clientCode: cleanClient,
          password: cleanPwd,
          totp: cleanTotpInput,
          clientPublicIp: '223.178.85.220',
        },
        {
          headers: {
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );

      console.log('[AngelOne SmartAPI] Server response status:', serverRes.data?.success);

      if (serverRes.data?.success === true && serverRes.data?.jwtToken) {
        const cleanJwt = cleanAngelJwt(serverRes.data.jwtToken);
        const feedToken = serverRes.data.feedToken;
        const refreshToken = serverRes.data.refreshToken;

        return {
          success: true,
          jwtToken: cleanJwt,
          feedToken,
          refreshToken,
          message: 'Angel One JWT Session Token generated successfully!',
        };
      } else {
        const errMsg = serverRes.data?.message || 'Failed to generate JWT token from Angel One.';
        console.error('[AngelOne SmartAPI] Server-side login rejected:', errMsg);
        return {
          success: false,
          message: errMsg,
        };
      }
    } catch (err: any) {
      console.error('[AngelOne SmartAPI] Server endpoint error:', err);
      const raw = err.response?.data;
      let msg = err.message || 'Network error while generating JWT token';
      if (typeof raw === 'string') {
        msg = raw;
      } else if (raw?.message) {
        msg = raw.message;
      }
      return {
        success: false,
        message: msg,
      };
    }
  }

  private async reloginAngelOne(creds: AngelOneStoredCreds): Promise<boolean> {
    try {
      if (!creds.apiKey || !creds.clientCode || !creds.password || !creds.totp) return false;
      // 6-digit one-time codes cannot be reused for automatic session renewal
      if (/^\d{6}$/.test(creds.totp.trim())) {
        console.warn('[AngelOne] Cannot auto-renew session with a 6-digit OTP. TOTP Secret Key required.');
        this.connectionStatus = 'token_expired';
        this.statusMessage = 'Angel One session expired. Please re-enter a fresh OTP or TOTP Secret Key in Settings.';
        this.notifyListeners();
        return false;
      }

      const genRes = await this.generateAngelOneJwtToken({
        apiKey: creds.apiKey,
        clientCode: creds.clientCode,
        password: creds.password,
        totp: creds.totp,
      });

      if (genRes.success && genRes.jwtToken) {
        creds.jwtToken = genRes.jwtToken;
        creds.feedToken = genRes.feedToken;
        this.saveAngelOneCredentials(creds);
        this.connectionStatus = 'connected';
        this.statusMessage = 'Angel One session automatically renewed.';
        return true;
      }
      return false;
    } catch (e) {
      console.warn('[AngelOne] Automatic re-login failed:', e);
      return false;
    }
  }

  private rebuildAngelInstruments(atm: number, expiry: string): void {
    const exp = expiry || angelScripService.getNearestExpiry();
    this.selectedExpiry = exp;
    const instruments = angelScripService.getListedInstruments(exp);

    this.instrumentMetaMap.clear();
    for (const inst of instruments) {
      this.instrumentMetaMap.set(inst.token, inst);
      this.instrumentMetaMap.set(inst.symbol, inst);
    }

    this.instrumentService.loadInstruments(instruments);
  }

  private startAngelOnePolling(creds: AngelOneStoredCreds): void {
    this.stopPolling();
    this.syncUpcomingWeeklyContracts(creds);
    this.fetchAngelOneHistoricalCandles(creds);
    this.pollAngelOneQuotes(creds);

    this.pollingTimer = setInterval(() => {
      this.pollAngelOneQuotes(creds);
      if (Date.now() - this.lastHistoricalSyncMs > 5 * 60 * 1000) {
        this.fetchAngelOneHistoricalCandles(creds);
      }
    }, this.pollIntervalMs);
  }

  /**
   * Automatically discovers upcoming Tuesday NIFTY weekly expiry tokens via Angel One searchScrip
   * if the bundled contract list has no expiry within the next 8 days.
   */
  private async syncUpcomingWeeklyContracts(creds: AngelOneStoredCreds): Promise<void> {
    try {
      const jwt = cleanAngelJwt(creds.jwtToken || '');
      if (!jwt || !creds.apiKey) return;

      const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000);
      const todayStr = todayIst.toISOString().split('T')[0];
      const nearest = angelScripService.getNearestExpiry('NIFTY');
      const diffDays = nearest
        ? (Date.parse(`${nearest}T00:00:00Z`) - Date.parse(`${todayStr}T00:00:00Z`)) / (24 * 3600 * 1000)
        : 999;

      // Bundled expiries already cover the current week
      if (diffDays >= 0 && diffDays <= 8) return;

      const MONS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      // Probe next 10 calendar days (Tuesday weekly + Monday/Wednesday holiday shifts)
      const candidates: string[] = [];
      for (let d = 0; d <= 10; d++) {
        const dt = new Date(todayIst.getTime() + d * 24 * 3600 * 1000);
        const dow = dt.getUTCDay();
        if (dow === 2 || dow === 1 || dow === 4) {
          const dd = String(dt.getUTCDate()).padStart(2, '0');
          const mmm = MONS[dt.getUTCMonth()];
          const yy = String(dt.getUTCFullYear()).slice(-2);
          candidates.push(`NIFTY${dd}${mmm}${yy}`);
        }
      }

      const discovered: any[] = [];
      for (const prefix of candidates.slice(0, 4)) {
        const res = await axios.post(
          '/api/angelone-quote',
          {
            apiKey: creds.apiKey,
            jwtToken: jwt,
            target: 'searchscrip',
            payload: { exchange: 'NFO', searchscrip: prefix },
            clientPublicIp: '223.178.85.220',
          },
          { timeout: 8000 }
        );
        const list = res.data?.data;
        if (Array.isArray(list) && list.length > 0) {
          for (const item of list) {
            const sym = String(item.tradingsymbol || item.tradingSymbol || '');
            const m = sym.match(/^NIFTY(\d{2}[A-Z]{3})(\d{2})(\d+)(CE|PE)$/);
            if (!m) continue;
            const expiry = `${m[1]}20${m[2]}`;
            const isoExpiry = angelToIsoExpiry(expiry);
            discovered.push({
              token: String(item.symboltoken || item.token),
              symbol: sym,
              index: 'NIFTY',
              exchange: 'NFO' as const,
              expiry,
              isoExpiry,
              strike: Number(m[3]),
              type: m[4] as 'CE' | 'PE',
              instrumentType: m[4] as 'CE' | 'PE',
              lotSize: 65,
              tickSize: 0.05,
            });
          }
          if (discovered.length > 0) break;
        }
      }

      if (discovered.length > 0) {
        const added = angelScripService.mergeLiveContracts(discovered);
        if (added > 0) {
          const newNearest = angelScripService.getNearestExpiry('NIFTY');
          this.selectedExpiry = newNearest;
          this.rebuildAngelInstruments(this.currentAtmStrike, newNearest);
          this.notifyListeners();
        }
      }
    } catch (err) {
      console.warn('[AngelOne] Upcoming weekly expiry sync skipped:', err);
    }
  }

  private formatIstAngelDateTime(date: Date): string {
    const istMs = date.getTime() + 5.5 * 3600 * 1000;
    const ist = new Date(istMs);
    const yyyy = ist.getUTCFullYear();
    const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(ist.getUTCDate()).padStart(2, '0');
    const hh = String(ist.getUTCHours()).padStart(2, '0');
    const min = String(ist.getUTCMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  }

  private async fetchAngelOneHistoricalCandles(creds: AngelOneStoredCreds): Promise<void> {
    try {
      const jwt = cleanAngelJwt(creds.jwtToken || '');
      if (!jwt || !creds.apiKey) return;
      this.lastHistoricalSyncMs = Date.now();

      const now = new Date();
      const from = new Date(now.getTime() - 4 * 24 * 3600 * 1000);

      const res = await axios.post(
        '/api/angelone-quote',
        {
          apiKey: creds.apiKey,
          jwtToken: jwt,
          target: 'candle',
          payload: {
            exchange: 'NSE',
            symboltoken: '99926000',
            interval: 'FIVE_MINUTE',
            fromdate: this.formatIstAngelDateTime(from),
            todate: this.formatIstAngelDateTime(now),
          },
          clientPublicIp: '223.178.85.220',
        },
        { timeout: 10000 }
      );

      const rows = res.data?.data;
      if (res.data?.success && Array.isArray(rows) && rows.length >= 10) {
        const parsed: Candle[] = rows
          .map((r: any) => {
            if (!Array.isArray(r) || r.length < 5) return null;
            const ts = String(r[0]);
            const epoch = Math.floor(new Date(ts).getTime() / 1000);
            if (!Number.isFinite(epoch)) return null;
            return {
              timestamp: ts,
              time: epoch,
              open: Number(r[1]),
              high: Number(r[2]),
              low: Number(r[3]),
              close: Number(r[4]),
              volume: Number(r[5] || 0),
            };
          })
          .filter((c): c is Candle => c !== null && c.close > 0);

        if (parsed.length >= 10) {
          this.spotCandles = parsed.slice(-150);
          this.recalculateIndicators();
          this.notifyListeners();
        }
      }
    } catch (err) {
      console.warn('[AngelOne] Historical 5m candle sync skipped:', err);
    }
  }

  private async pollAngelOneQuotes(creds: AngelOneStoredCreds): Promise<void> {
    if (this.isRequestInFlight) return;
    this.isRequestInFlight = true;
    const startMs = performance.now();

    try {
      const jwt = cleanAngelJwt(creds.jwtToken || '');
      if (!jwt) throw new Error('No JWT token');
      const authHeader = `Bearer ${jwt}`;
      const quoteUrl = '/api/angelone/rest/secure/angelbroking/market/v1/quote';

      const exp = this.selectedExpiry || angelScripService.getNearestExpiry('NIFTY');

      const nfyAtm = this.spotPrice || 25600;

      // Always include open paper-trading positions first so live MTM updates for any strike
      const paperNfoTokens: string[] = [];
      for (const pos of this.paperTradingService.getAccount().openPositions) {
        const c =
          angelScripService.getContract(pos.strikePrice, pos.optionType, pos.expiry || exp, 'NIFTY') ||
          angelScripService.getContract(pos.strikePrice, pos.optionType, exp, 'NIFTY');
        if (c?.token) paperNfoTokens.push(c.token);
      }

      // Allocate full ±10 NIFTY strikes (21 strikes × 2 = 42 tokens) + up to 5 open paper positions
      // Plus 2 NSE index tokens (NIFTY 50 + INDIA VIX) = max 49 total (under Angel One's 50-token limit)
      const niftyTokens = angelScripService.getAtmTokensForIndex('NIFTY', nfyAtm, exp, 10).tokens;
      const nseIndexTokens = ['99926000', '99926017'];
      const maxNfoCount = Math.max(0, 49 - nseIndexTokens.length);
      const nfoTokenSet = new Set<string>();
      for (const t of [...paperNfoTokens, ...niftyTokens]) {
        if (nfoTokenSet.size >= maxNfoCount) break;
        nfoTokenSet.add(t);
      }
      const nfoTokens = Array.from(nfoTokenSet);

      const payload: any = {
        mode: 'FULL',
        exchangeTokens: {
          NSE: nseIndexTokens,
        }
      };

      if (nfoTokens.length > 0) {
        payload.exchangeTokens.NFO = nfoTokens;
      }

      const res = await axios.post(
        '/api/angelone-quote',
        {
          apiKey: creds.apiKey,
          jwtToken: jwt,
          payload,
          clientPublicIp: '223.178.85.220',
        },
        {
          timeout: 10000,
        }
      );

      // Handle serverless or broker-level error
      if (!res.data || res.data.success !== true) {
        if (res.data?.expired) {
          if (creds.password && creds.totp && !/^\d{6}$/.test(creds.totp.trim())) {
            console.log('[AngelOne] Session expired, auto-renewing session with permanent TOTP key...');
            const renewed = await this.reloginAngelOne(creds);
            if (renewed) return;
          }
          this.connectionStatus = 'token_expired';
          this.statusMessage = 'Angel One JWT session token expired. Please enter a fresh OTP in Broker Settings.';
          this.notifyListeners();
          return;
        }
        console.warn('[AngelOne] Quote API returned error:', res.data?.message || res.data);
        return;
      }

      const items = res.data?.data?.fetched;
      if (Array.isArray(items) && items.length > 0) {
        const now = new Date().toISOString();

        // 1. Process all 4 index records (NIFTY 50, BANK NIFTY, SENSEX, MIDCPNIFTY)
        this.parseMultiIndexRecords(items);

        // 2. Process NIFTY 50 Index record FIRST and EXCLUSIVELY for main engine
        const indexRecord = items.find(q => isNiftyIndex(q));
        if (indexRecord) {
          const ltp = Number(indexRecord.ltp ?? indexRecord.lastPrice ?? indexRecord.close ?? 0);
          if (ltp > 10000) {
            const open = Number(indexRecord.open ?? ltp);
            const high = Number(indexRecord.high ?? ltp);
            const low = Number(indexRecord.low ?? ltp);
            const close = Number(indexRecord.close ?? ltp);
            const netChange = Number(indexRecord.netChange ?? (close > 0 ? ltp - close : 0));
            const prevClose = close > 0 && Math.abs(ltp - close) > 0 ? close : (ltp - netChange);
            const changePercent = Number(indexRecord.percentChange ?? (prevClose > 0 ? (netChange / prevClose) * 100 : 0));

            const prevAtm = this.currentAtmStrike;
            this.spotPrice = ltp;
            this.spotOpen = open;
            this.spotHigh = high;
            this.spotLow = low;
            this.spotPrevClose = prevClose;
            this.spotChange = netChange;
            this.spotChangePercent = Number(changePercent.toFixed(2));
            this.lastUpdate = now;

            const strikes = this.instrumentService.getStrikesForExpiry(this.selectedExpiry);
            const newAtm = InstrumentService.calculateATMStrike(ltp, strikes);
            if (newAtm > 0 && newAtm !== prevAtm) {
              this.currentAtmStrike = newAtm;
            }

            this.updateSpotCandle(ltp);

            const idxTick: NormalizedMarketTick = {
              provider: 'angelone',
              exchange: 'NSE',
              instrumentKey: String(indexRecord.symbolToken || '99926000'),
              tradingSymbol: indexRecord.tradingSymbol || 'Nifty 50',
              instrumentType: 'INDEX',
              strike: 0,
              expiry: '',
              ltp,
              open,
              high,
              low,
              close,
              prevClose,
              priceChange: netChange,
              changePercent,
              volume: Number(indexRecord.totTrdQty || indexRecord.tradeVolume || 0),
              oi: Number(indexRecord.opnInterest || 0),
              exchangeTimestamp: now,
              receivedTimestamp: now,
              isStale: false,
            };
            this.ticksMap.set('99926000', idxTick);
            this.ticksMap.set('NIFTY 50', idxTick);
            this.ticksMap.set('NIFTY', idxTick);
          }
        }

        // 1b. Update live India VIX if returned
        const vixRec = items.find(q => String(q?.symbolToken || q?.token || '').trim() === '99926017');
        if (vixRec) {
          const vixVal = Number(vixRec.ltp ?? vixRec.lastPrice ?? vixRec.close ?? 0);
          if (vixVal > 5 && vixVal < 90) {
            this.indiaVix = Number(vixVal.toFixed(2));
          }
        }

        // 2. Process Option Contracts (strictly excluding index records)
        for (const q of items) {
          if (!q || isAnyIndex(q)) continue;
          const tokenStr = String(q.symbolToken || q.token || '');
          const symStr = String(q.tradingSymbol || q.tradingsymbol || '').toLowerCase();
          const meta = this.instrumentMetaMap.get(tokenStr) || angelScripService.getContractByToken(tokenStr);

          const ltp = Number(q.ltp ?? q.lastPrice ?? q.close ?? 0);
          if (ltp <= 0) continue;

          const open = Number(q.open ?? ltp);
          const high = Number(q.high ?? ltp);
          const low = Number(q.low ?? ltp);
          const close = Number(q.close ?? ltp);
          const netChange = Number(q.netChange ?? (close > 0 ? ltp - close : 0));
          const prevClose = close > 0 && Math.abs(ltp - close) > 0 ? close : (ltp - netChange);
          const changePercent = Number(q.percentChange ?? (prevClose > 0 ? (netChange / prevClose) * 100 : 0));

          const bestBid = q.depth?.buy?.[0]?.price ? Number(q.depth.buy[0].price) : undefined;
          const bestAsk = q.depth?.sell?.[0]?.price ? Number(q.depth.sell[0].price) : undefined;
          const oi = Number(q.opnInterest || 0);
          if (oi > 0 && !this.optionBaselineOi.has(tokenStr)) {
            this.optionBaselineOi.set(tokenStr, oi);
          }
          const baselineOi = this.optionBaselineOi.get(tokenStr);
          const oiChange = baselineOi !== undefined && oi > 0 ? oi - baselineOi : undefined;

          const tick: NormalizedMarketTick = {
            provider: 'angelone',
            exchange: (meta?.exchange as any) || (String(q.exchange).toUpperCase() === 'BFO' ? 'BFO' : 'NFO'),
            instrumentKey: tokenStr,
            tradingSymbol: q.tradingSymbol || meta?.symbol || tokenStr,
            instrumentType: (meta?.instrumentType as any) || (symStr.endsWith('ce') ? 'CE' : 'PE'),
            strike: meta?.strike,
            optionType: (meta?.instrumentType as any) || (symStr.endsWith('ce') ? 'CE' : 'PE'),
            expiry: meta?.expiry || exp,
            ltp,
            open,
            high,
            low,
            close,
            prevClose,
            priceChange: netChange,
            changePercent,
            volume: Number(q.totTrdQty || q.tradeVolume || 0),
            oi,
            oiChange,
            bidPrice: bestBid,
            askPrice: bestAsk,
            exchangeTimestamp: now,
            receivedTimestamp: now,
            isStale: false,
          };

          this.ticksMap.set(tokenStr, tick);
          if (meta?.symbol) {
            this.ticksMap.set(meta.symbol, tick);
          }
          if (q.tradingSymbol) {
            this.ticksMap.set(q.tradingSymbol, tick);
          }
          const angelMeta = angelScripService.getContractByToken(tokenStr);
          if (angelMeta?.index && angelMeta.strike && angelMeta.type) {
            this.ticksMap.set(`${angelMeta.index}_${angelMeta.strike}_${angelMeta.type}_${angelMeta.isoExpiry}`, tick);
          }
        }

        // Recalculate indicators & signal AFTER option chain ticks are updated
        this.recalculateIndicators();

        // Mark to market paper trading
        this.syncPaperMarkToMarket();

        this.connectionStatus = 'connected';
        this.statusMessage = 'Angel One SmartAPI Live Market Feed Active';
        const latency = Math.round(performance.now() - startMs);
        this.notifyListeners(latency);
      }
    } catch (err: any) {
      if (err.response?.status === 401) {
        if (creds.password && creds.totp) {
          const renewed = await this.reloginAngelOne(creds);
          if (renewed) return;
        }
        this.connectionStatus = 'token_expired';
        this.statusMessage = 'Angel One JWT session token expired. Please re-authenticate in Broker Settings.';
        this.notifyListeners();
      } else if (err.response?.status === 429) {
        console.warn('[AngelOne] Rate limit hit. Backing off...');
      }
    } finally {
      this.isRequestInFlight = false;
    }
  }

  // ----------------------------------------------------------------------------
  // Mock Demo Sandbox Feed
  // ----------------------------------------------------------------------------
  public startMockFeed(): void {
    this.stopPolling();
    this.activeProvider = 'mock';
    this.connectionStatus = 'connected';
    this.statusMessage = 'High-Fidelity Demo Sandbox Active';
    localStorage.setItem('nifty_active_provider', 'mock');

    // Generate mock instruments
    const today = new Date();
    const dayOfWeek = today.getDay();
    const daysUntilThursday = (4 - dayOfWeek + 7) % 7 || 7;
    const expiryDate = new Date(today);
    expiryDate.setDate(today.getDate() + daysUntilThursday);
    const mockExpiry = expiryDate.toISOString().split('T')[0];

    const instruments: ListedInstrument[] = [
      {
        token: '99926000',
        symbol: 'NIFTY 50',
        name: 'NIFTY',
        expiry: '',
        strike: 0,
        lotSize: 65,
        instrumentType: 'INDEX',
        exchange: 'NSE',
        tickSize: 0.05,
      }
    ];

    const base = Math.round((this.spotPrice || 23050) / 50) * 50;
    for (let strike = base - 700; strike <= base + 700; strike += 50) {
      instruments.push(
        { token: `MOCK_${strike}_CE`, symbol: `NIFTY ${strike} CE`, name: 'NIFTY', expiry: mockExpiry, strike, lotSize: 65, instrumentType: 'CE', exchange: 'NFO', tickSize: 0.05 },
        { token: `MOCK_${strike}_PE`, symbol: `NIFTY ${strike} PE`, name: 'NIFTY', expiry: mockExpiry, strike, lotSize: 65, instrumentType: 'PE', exchange: 'NFO', tickSize: 0.05 }
      );
    }

    this.instrumentService.loadInstruments(instruments);
    this.selectedExpiry = mockExpiry;

    this.pollingTimer = setInterval(() => {
      // Simulate realistic Brownian motion
      const drift = (Math.random() - 0.49) * 4.5;
      this.spotPrice = Number((this.spotPrice + drift).toFixed(2));
      this.spotHigh = Math.max(this.spotHigh, this.spotPrice);
      this.spotLow = Math.min(this.spotLow, this.spotPrice);
      this.spotChange = Number((this.spotPrice - this.spotPrevClose).toFixed(2));
      this.spotChangePercent = Number(((this.spotChange / this.spotPrevClose) * 100).toFixed(2));
      this.lastUpdate = new Date().toISOString();

      const strikes = this.instrumentService.getStrikesForExpiry(this.selectedExpiry);
      this.currentAtmStrike = InstrumentService.calculateATMStrike(this.spotPrice, strikes);

      // Simulate options prices
      const sBase = Math.round((this.spotPrice || 23050) / 50) * 50;
      for (let s = sBase - 700; s <= sBase + 700; s += 50) {
        const ceIntrinsic = Math.max(0, this.spotPrice - s);
        const peIntrinsic = Math.max(0, s - this.spotPrice);
        const timeVal = Math.max(15, 120 - Math.abs(this.spotPrice - s) * 0.25);

        this.ticksMap.set(`MOCK_${s}_CE`, {
          provider: 'mock', exchange: 'NFO', instrumentKey: `MOCK_${s}_CE`, tradingSymbol: `NIFTY ${s} CE`,
          instrumentType: 'CE', optionType: 'CE', strike: s, expiry: mockExpiry,
          ltp: Number((ceIntrinsic + timeVal + (Math.random() - 0.5) * 2).toFixed(2)),
          volume: Math.floor(50000 + Math.random() * 20000), oi: Math.floor(100000 + (s % 100 === 0 ? 50000 : 20000)),
          exchangeTimestamp: this.lastUpdate, receivedTimestamp: this.lastUpdate, isStale: false,
        });

        this.ticksMap.set(`MOCK_${s}_PE`, {
          provider: 'mock', exchange: 'NFO', instrumentKey: `MOCK_${s}_PE`, tradingSymbol: `NIFTY ${s} PE`,
          instrumentType: 'PE', optionType: 'PE', strike: s, expiry: mockExpiry,
          ltp: Number((peIntrinsic + timeVal + (Math.random() - 0.5) * 2).toFixed(2)),
          volume: Math.floor(45000 + Math.random() * 20000), oi: Math.floor(110000 + (s % 100 === 0 ? 60000 : 25000)),
          exchangeTimestamp: this.lastUpdate, receivedTimestamp: this.lastUpdate, isStale: false,
        });
      }

      // Simulate realistic ticks for multi-index in mock mode
      for (const [idx, snap] of this.multiIndexSnapshots.entries()) {
        const idxStep = idx === 'MIDCPNIFTY' ? 25 : idx === 'NIFTY' ? 50 : 100;
        const idxScale = snap.spotPrice / 25000;
        const idxDrift = (Math.random() - 0.49) * (4.5 * idxScale);
        const newSpot = Number((snap.spotPrice + idxDrift).toFixed(2));
        const newChange = Number((newSpot - snap.prevClose).toFixed(2));
        const newPct = Number(((newChange / snap.prevClose) * 100).toFixed(2));
        this.multiIndexSnapshots.set(idx, {
          ...snap,
          spotPrice: newSpot,
          dayHigh: Math.max(snap.dayHigh ?? newSpot, newSpot),
          dayLow: Math.min(snap.dayLow ?? newSpot, newSpot),
          change: newChange,
          changePercent: newPct,
          atmStrike: Math.round(newSpot / idxStep) * idxStep,
          lastUpdate: this.lastUpdate,
        });
      }

      this.syncPaperMarkToMarket();
      this.updateSpotCandle(this.spotPrice);
      this.recalculateIndicators();
      this.notifyListeners(14);
    }, 1500);
  }

  private syncPaperMarkToMarket(): void {
    const ltpMap = new Map<string, number>();
    for (const [k, t] of this.ticksMap.entries()) {
      if (t.ltp > 0) {
        ltpMap.set(k, t.ltp);
        ltpMap.set(t.tradingSymbol, t.ltp);
        if (t.strike && t.optionType) {
          ltpMap.set(`NIFTY_${t.strike}_${t.optionType}`, t.ltp);
          ltpMap.set(`NIFTY ${t.strike} ${t.optionType}`, t.ltp);
          ltpMap.set(`NIFTY 50 ${t.strike} ${t.optionType}`, t.ltp);
        }
      }
    }
    this.paperTradingService.updateMarkToMarket(ltpMap);
  }

  public subscribeActiveStrikes(): void {
    const exp = this.selectedExpiry || this.instrumentService.getAvailableExpiries()[0];
    const availableStrikes = this.instrumentService.getStrikesForExpiry(exp);
    const atm = InstrumentService.calculateATMStrike(this.spotPrice, availableStrikes);
    this.currentAtmStrike = atm;
    const strikesWindow = InstrumentService.getSelectedStrikesWindow(atm, availableStrikes, 10);

    this.subscribedTokens.clear();
    for (const s of strikesWindow) {
      const ce = this.instrumentService.findContract(s, 'CE', exp);
      const pe = this.instrumentService.findContract(s, 'PE', exp);
      if (ce?.token) this.subscribedTokens.add(ce.token);
      if (pe?.token) this.subscribedTokens.add(pe.token);
    }
  }

  public setExpiry(expiry: string): void {
    this.selectedExpiry = expiry;
    if (this.activeProvider === 'angelone') {
      this.rebuildAngelInstruments(this.currentAtmStrike, expiry);
      const creds = this.getAngelOneCredentials();
      if (creds?.apiKey && creds?.jwtToken) {
        this.pollAngelOneQuotes(creds);
      }
    }
    this.subscribeActiveStrikes();
    this.notifyListeners();
  }

  private updateSpotCandle(spot: number): void {
    if (!spot || spot <= 0) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const bucket = Math.floor(nowSec / 300) * 300;
    const last = this.spotCandles[this.spotCandles.length - 1];

    // If existing candles are from a different price regime (e.g. 23,440 mock startup vs 25,670 live),
    // reset immediately so VWAP, EMAs, and ATR are never corrupted before historical sync completes.
    if (last && last.close > 0 && Math.abs(spot - last.close) / spot > 0.04) {
      const openRef = this.spotOpen > 10000 ? this.spotOpen : spot;
      const highRef = this.spotHigh > 10000 ? Math.max(this.spotHigh, spot) : spot;
      const lowRef = this.spotLow > 10000 ? Math.min(this.spotLow, spot) : spot;
      this.spotCandles = [{
        timestamp: new Date(bucket * 1000).toISOString(),
        time: bucket,
        open: openRef,
        high: highRef,
        low: lowRef,
        close: spot,
        volume: 15000,
      }];
      return;
    }

    if (last && last.time === bucket) {
      last.high = Math.max(last.high, spot);
      last.low = Math.min(last.low, spot);
      last.close = spot;
    } else if (!last || bucket > last.time) {
      this.spotCandles.push({
        timestamp: new Date(bucket * 1000).toISOString(),
        time: bucket,
        open: spot,
        high: spot,
        low: spot,
        close: spot,
        volume: 15000,
      });
      if (this.spotCandles.length > 150) this.spotCandles.shift();
    }
  }

  private recalculateIndicators(): void {
    this.indicators = IndicatorService.computeIndicatorSnapshot(
      this.spotCandles, '5m', this.spotPrevClose, 'NIFTY 50'
    );
    const underlying = this.getUnderlyingSnapshot();
    const chain = this.getOptionChainSnapshot(10);
    const sig = SignalService.evaluateSignal({
      underlyingPrice: this.spotPrice,
      atmStrike: this.currentAtmStrike,
      expiry: chain.selectedExpiry,
      indicators: this.indicators,
      chain,
      feedFreshness: this.activeProvider === 'mock' ? 'SIMULATED' : 'LIVE',
    });

    // Cross-verify Signals & Alerts with PredictionEngine shields so conflicting alerts cannot fire
    const pred = PredictionEngine.generateMarketPredictions(chain, underlying, this.indicators);
    if (sig.direction === 'BULLISH_BIAS') {
      const pick = pred.summary.topCallPick;
      if (!pick) {
        sig.direction = 'NEUTRAL';
        sig.suggestedContract = `WAIT (${this.currentAtmStrike} ATM)`;
        sig.confidence = Math.min(38, sig.confidence ?? 0);
        sig.primaryReason = pred.summary.regime.lockReasonCall || pred.summary.summaryRationale;
      } else {
        sig.atmStrike = pick.strike;
        sig.suggestedContract = pick.symbol;
        sig.contractLtp = pick.ltp;
        sig.targetPrice = pick.target1;
        sig.stopLossPrice = pick.stopLoss;
        sig.spotInvalidation = pick.spotInvalidation;
        sig.riskRewardRatio = pick.riskReward;
      }
    } else if (sig.direction === 'BEARISH_BIAS') {
      const pick = pred.summary.topPutPick;
      if (!pick) {
        sig.direction = 'NEUTRAL';
        sig.suggestedContract = `WAIT (${this.currentAtmStrike} ATM)`;
        sig.confidence = Math.min(38, sig.confidence ?? 0);
        sig.primaryReason = pred.summary.regime.lockReasonPut || pred.summary.summaryRationale;
      } else {
        sig.atmStrike = pick.strike;
        sig.suggestedContract = pick.symbol;
        sig.contractLtp = pick.ltp;
        sig.targetPrice = pick.target1;
        sig.stopLossPrice = pick.stopLoss;
        sig.spotInvalidation = pick.spotInvalidation;
        sig.riskRewardRatio = pick.riskReward;
      }
    }

    this.signal = sig;
  }

  private getNseMarketStatus(): MarketStatus {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    const day = ist.getUTCDay(); // 0=Sun, 6=Sat
    if (day === 0 || day === 6) return 'CLOSED';
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    if (mins >= 9 * 60 && mins < 9 * 60 + 15) return 'PRE-OPEN';
    if (mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30) return 'OPEN';
    return 'CLOSED';
  }

  public getUnderlyingSnapshot(): UnderlyingSnapshot {
    const expiries = this.instrumentService.getAvailableExpiries();
    const available = expiries.length > 0
      ? expiries
      : (this.activeProvider === 'angelone' ? angelScripService.getAvailableExpiries() : []);
    const activeExpiry = available.length > 0
      ? (available.includes(this.selectedExpiry) ? this.selectedExpiry : available[0])
      : (this.selectedExpiry || '2026-12-15');

    const availableStrikes = this.instrumentService.getStrikesForExpiry(activeExpiry);
    const atmStrike = InstrumentService.calculateATMStrike(this.spotPrice, availableStrikes);
    this.currentAtmStrike = atmStrike;

    return {
      symbol: 'NIFTY 50',
      spotPrice: this.spotPrice,
      change: this.spotChange,
      changePercent: this.spotChangePercent,
      open: this.spotOpen,
      high: this.spotHigh,
      low: this.spotLow,
      prevClose: this.spotPrevClose,
      atmStrike,
      nearestExpiry: activeExpiry,
      availableExpiries: available.length > 0 ? available : [activeExpiry],
      indiaVix: this.indiaVix,
      marketStatus: this.activeProvider === 'mock' ? 'OPEN' : this.getNseMarketStatus(),
      lastUpdate: this.lastUpdate,
      isSimulated: this.activeProvider === 'mock',
    };
  }

  public getOptionChainSnapshot(rangeCount = 10): OptionChainSnapshot {
    const underlying = this.getUnderlyingSnapshot();
    let availableStrikes = this.instrumentService.getStrikesForExpiry(underlying.nearestExpiry);

    if (availableStrikes.length === 0) {
      availableStrikes = [];
      const base = Math.round(this.spotPrice / 50) * 50;
      for (let s = base - 500; s <= base + 500; s += 50) availableStrikes.push(s);
    }

    const atmStrike = InstrumentService.calculateATMStrike(underlying.spotPrice, availableStrikes);
    const selectedStrikes = InstrumentService.getSelectedStrikesWindow(atmStrike, availableStrikes, rangeCount);
    const strikeInterval = InstrumentService.detectStrikeInterval(availableStrikes);

    let totalCeOi = 0;
    let totalPeOi = 0;
    let totalCeVolume = 0;
    let totalPeVolume = 0;
    let maxCeOi = -1;
    let maxPeOi = -1;
    let resistanceStrike = atmStrike + 100;
    let supportStrike = atmStrike - 100;
    const rows: OptionChainRow[] = [];

    const isMock = this.activeProvider === 'mock';
    const todayIstStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
    const isExpiryToday = underlying.nearestExpiry === todayIstStr;

    for (const strike of selectedStrikes) {
      const isAtm = strike === atmStrike;
      const distanceFromAtm = Math.round((strike - atmStrike) / strikeInterval);

      // Find contract ticks strictly for the selected expiry
      const ceTick = this.findContractTick(strike, 'CE', underlying.nearestExpiry);
      const peTick = this.findContractTick(strike, 'PE', underlying.nearestExpiry);

      const spot = underlying.spotPrice || 25600;
      const ceIntrinsic = Math.max(0, spot - strike);
      const peIntrinsic = Math.max(0, strike - spot);
      const dist = Math.abs(spot - strike);

      const baseAtmTimeVal = isExpiryToday ? 18 : 65;
      const decayCoeff = isExpiryToday ? 0.015 : 0.006;
      const estTimeVal = Math.max(0.25, Number((baseAtmTimeVal * Math.exp(-dist * decayCoeff)).toFixed(2)));

      const calcCeLtp = Number((ceIntrinsic + estTimeVal).toFixed(2));
      const calcPeLtp = Number((peIntrinsic + estTimeVal).toFixed(2));
      const calcCePrev = Number((calcCeLtp * (isExpiryToday ? 1.45 : 1.12)).toFixed(2));
      const calcPePrev = Number((calcPeLtp * (isExpiryToday ? 0.75 : 0.92)).toFixed(2));

      // Never mix synthetic fallback prices into live broker feeds
      const ceLtp = ceTick?.ltp ?? (isMock ? calcCeLtp : null);
      const peLtp = peTick?.ltp ?? (isMock ? calcPeLtp : null);
      const ceChange = ceTick?.priceChange ?? (isMock && ceLtp !== null ? Number((ceLtp - calcCePrev).toFixed(2)) : null);
      const peChange = peTick?.priceChange ?? (isMock && peLtp !== null ? Number((peLtp - calcPePrev).toFixed(2)) : null);
      const ceChangePct = ceTick?.changePercent ?? (isMock && ceChange !== null && calcCePrev > 0 ? Number(((ceChange / calcCePrev) * 100).toFixed(2)) : null);
      const peChangePct = peTick?.changePercent ?? (isMock && peChange !== null && calcPePrev > 0 ? Number(((peChange / calcPePrev) * 100).toFixed(2)) : null);
      const ceOi = ceTick?.oi ?? (isMock ? Math.floor(75000 + (strike % 100 === 0 ? 60000 : 25000)) : null);
      const peOi = peTick?.oi ?? (isMock ? Math.floor(85000 + (strike % 100 === 0 ? 65000 : 30000)) : null);
      const ceVol = ceTick?.volume ?? (isMock ? Math.floor(40000 + Math.random() * 20000) : null);
      const peVol = peTick?.volume ?? (isMock ? Math.floor(38000 + Math.random() * 20000) : null);

      if (ceOi !== null && strike >= atmStrike && ceOi > maxCeOi) {
        maxCeOi = ceOi;
        resistanceStrike = strike;
      }
      if (peOi !== null && strike <= atmStrike && peOi > maxPeOi) {
        maxPeOi = peOi;
        supportStrike = strike;
      }

      const ceGreeks = ceLtp !== null && ceLtp > 0
        ? IndicatorService.calculateOptionGreeks({
          spot,
          strike,
          expiry: underlying.nearestExpiry,
          ltp: ceLtp,
          optionType: 'CE',
          fallbackIvPercent: this.indiaVix,
        })
        : null;
      const peGreeks = peLtp !== null && peLtp > 0
        ? IndicatorService.calculateOptionGreeks({
          spot,
          strike,
          expiry: underlying.nearestExpiry,
          ltp: peLtp,
          optionType: 'PE',
          fallbackIvPercent: this.indiaVix,
        })
        : null;

      totalCeOi += ceOi || 0;
      totalPeOi += peOi || 0;
      totalCeVolume += ceVol || 0;
      totalPeVolume += peVol || 0;

      rows.push({
        strike,
        isAtm,
        distanceFromAtm,
        ce: {
          instrumentKey: ceTick?.instrumentKey || `NIFTY_${strike}_CE`,
          symbol: `NIFTY ${strike} CE`,
          strike,
          expiry: underlying.nearestExpiry,
          optionType: 'CE',
          moneyness: InstrumentService.classifyMoneyness(strike, atmStrike, 'CE'),
          ltp: ceLtp,
          change: ceChange,
          changePercent: ceChangePct,
          open: ceTick?.open ?? (isMock && ceLtp !== null ? Number((ceLtp * 1.05).toFixed(2)) : null),
          high: ceTick?.high ?? (isMock && ceLtp !== null ? Number((ceLtp * 1.18).toFixed(2)) : null),
          low: ceTick?.low ?? (isMock && ceLtp !== null ? Number((ceLtp * 0.88).toFixed(2)) : null),
          prevClose: ceTick?.prevClose ?? (isMock ? calcCePrev : null),
          bid: ceTick?.bidPrice ?? (isMock && ceLtp !== null ? Number((ceLtp - 0.25).toFixed(2)) : null),
          ask: ceTick?.askPrice ?? (isMock && ceLtp !== null ? Number((ceLtp + 0.25).toFixed(2)) : null),
          volume: ceVol,
          oi: ceOi,
          oiChange: ceTick?.oiChange ?? (isMock ? -3200 : null),
          iv: ceTick?.iv ?? ceGreeks?.iv ?? null,
          delta: ceTick?.delta ?? ceGreeks?.delta ?? null,
          theta: ceTick?.theta ?? ceGreeks?.theta ?? null,
          gamma: ceTick?.gamma ?? ceGreeks?.gamma ?? null,
          vega: ceTick?.vega ?? ceGreeks?.vega ?? null,
          lastUpdate: ceTick?.receivedTimestamp ?? this.lastUpdate,
          isStale: ceLtp === null,
        },
        pe: {
          instrumentKey: peTick?.instrumentKey || `NIFTY_${strike}_PE`,
          symbol: `NIFTY ${strike} PE`,
          strike,
          expiry: underlying.nearestExpiry,
          optionType: 'PE',
          moneyness: InstrumentService.classifyMoneyness(strike, atmStrike, 'PE'),
          ltp: peLtp,
          change: peChange,
          changePercent: peChangePct,
          open: peTick?.open ?? (isMock && peLtp !== null ? Number((peLtp * 0.96).toFixed(2)) : null),
          high: peTick?.high ?? (isMock && peLtp !== null ? Number((peLtp * 1.15).toFixed(2)) : null),
          low: peTick?.low ?? (isMock && peLtp !== null ? Number((peLtp * 0.85).toFixed(2)) : null),
          prevClose: peTick?.prevClose ?? (isMock ? calcPePrev : null),
          bid: peTick?.bidPrice ?? (isMock && peLtp !== null ? Number((peLtp - 0.25).toFixed(2)) : null),
          ask: peTick?.askPrice ?? (isMock && peLtp !== null ? Number((peLtp + 0.25).toFixed(2)) : null),
          volume: peVol,
          oi: peOi,
          oiChange: peTick?.oiChange ?? (isMock ? 1800 : null),
          iv: peTick?.iv ?? peGreeks?.iv ?? null,
          delta: peTick?.delta ?? peGreeks?.delta ?? null,
          theta: peTick?.theta ?? peGreeks?.theta ?? null,
          gamma: peTick?.gamma ?? peGreeks?.gamma ?? null,
          vega: peTick?.vega ?? peGreeks?.vega ?? null,
          lastUpdate: peTick?.receivedTimestamp ?? this.lastUpdate,
          isStale: peLtp === null,
        }
      });
    }

    const oiPcr = InstrumentService.calculatePCR(totalPeOi, totalCeOi);
    const volumePcr = InstrumentService.calculatePCR(totalPeVolume, totalCeVolume);
    const maxPain = InstrumentService.calculateMaxPain(
      rows.map(r => ({ strike: r.strike, ceOi: r.ce.oi || 0, peOi: r.pe.oi || 0 }))
    );

    return {
      underlying,
      selectedExpiry: underlying.nearestExpiry,
      atmStrike,
      strikeInterval,
      rows,
      totalCeOi,
      totalPeOi,
      totalCeVolume,
      totalPeVolume,
      oiPcr,
      volumePcr,
      maxPainStrike: maxPain || atmStrike,
      supportStrike,
      resistanceStrike,
      provider: this.activeProvider,
      dataFreshness: this.activeProvider === 'mock' ? 'SIMULATED' : 'LIVE',
      timestamp: this.lastUpdate,
    };
  }

  private findContractTick(strike: number, type: 'CE' | 'PE', expiry: string): NormalizedMarketTick | undefined {
    const exp = expiry || this.selectedExpiry;
    const isoExp = exp.includes('-') ? exp : angelToIsoExpiry(exp);

    const directExpiryKey = `NIFTY_${strike}_${type}_${isoExp}`;
    if (this.ticksMap.has(directExpiryKey)) {
      return this.ticksMap.get(directExpiryKey);
    }

    const angelContract = angelScripService.getContract(strike, type, exp);
    if (angelContract && this.ticksMap.has(angelContract.token)) {
      return this.ticksMap.get(angelContract.token);
    }

    const contract = this.instrumentService.findContract(strike, type, exp);
    if (contract && this.ticksMap.has(contract.token)) {
      return this.ticksMap.get(contract.token);
    }

    for (const tick of this.ticksMap.values()) {
      if (tick.strike === strike && tick.optionType === type && tick.expiry) {
        if (tick.expiry === exp || tick.expiry === isoExp || tick.expiry === isoToAngelExpiry(isoExp)) {
          return tick;
        }
      }
    }
    return undefined;
  }

  public getContractTick(indexId: string, strike: number, type: 'CE' | 'PE', expiry?: string): NormalizedMarketTick | undefined {
    const directKey = `${indexId}_${strike}_${type}`;
    if (this.ticksMap.has(directKey)) {
      return this.ticksMap.get(directKey);
    }
    const angelContract = angelScripService.getContract(strike, type, expiry, indexId);
    if (angelContract) {
      if (this.ticksMap.has(angelContract.token)) return this.ticksMap.get(angelContract.token);
      if (this.ticksMap.has(angelContract.symbol)) return this.ticksMap.get(angelContract.symbol);
    }
    return undefined;
  }

  public getIndicators(): TechnicalIndicatorData | null {
    return this.indicators;
  }

  public getSignal(): SignalOutput | null {
    return this.signal;
  }

  public getActiveProvider(): BrokerProvider {
    return this.activeProvider;
  }

  public getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus;
  }

  public getStatusMessage(): string {
    return this.statusMessage;
  }

  // ----------------------------------------------------------------------------
  // Stored Credentials
  // ----------------------------------------------------------------------------
  public saveUpstoxCredentials(creds: UpstoxStoredCreds): void {
    localStorage.setItem('nifty_upstox_creds', JSON.stringify(creds));
  }

  public getUpstoxCredentials(): UpstoxStoredCreds | null {
    try {
      const s = localStorage.getItem('nifty_upstox_creds');
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  }

  public saveAngelOneCredentials(creds: AngelOneStoredCreds): void {
    localStorage.setItem('nifty_angelone_creds', JSON.stringify(creds));
  }

  public getAngelOneCredentials(): AngelOneStoredCreds | null {
    try {
      const s = localStorage.getItem('nifty_angelone_creds');
      if (s) {
        const parsed = JSON.parse(s);
        if (parsed && (parsed.apiKey || parsed.jwtToken)) return parsed;
      }
      const envKey = (import.meta as any).env?.VITE_ANGELONE_API_KEY;
      const envClient = (import.meta as any).env?.VITE_ANGELONE_CLIENT_CODE;
      const envJwt = (import.meta as any).env?.VITE_ANGELONE_JWT_TOKEN;
      const envPin = (import.meta as any).env?.VITE_ANGELONE_PASSWORD;
      const envTotp = (import.meta as any).env?.VITE_ANGELONE_TOTP_KEY;
      if (envKey || envJwt) {
        return {
          apiKey: envKey || '',
          clientCode: envClient || '',
          password: envPin,
          totp: envTotp,
          jwtToken: envJwt,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  public deleteCredentials(provider: BrokerProvider): void {
    if (provider === 'upstox') localStorage.removeItem('nifty_upstox_creds');
    if (provider === 'angelone') localStorage.removeItem('nifty_angelone_creds');
    if (this.activeProvider === provider) {
      this.startMockFeed();
    }
  }

  public subscribe(listener: MarketDataListener): () => void {
    this.listeners.add(listener);
    listener({
      underlying: this.getUnderlyingSnapshot(),
      optionChain: this.getOptionChainSnapshot(),
      indicators: this.indicators,
      signal: this.signal,
      provider: this.activeProvider,
      status: this.connectionStatus,
      statusMessage: this.statusMessage,
      latencyMs: 14,
      multiIndexSnapshots: this.getAllMultiIndexSnapshots(),
    });
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(latencyMs = 14): void {
    const payload = {
      underlying: this.getUnderlyingSnapshot(),
      optionChain: this.getOptionChainSnapshot(),
      indicators: this.indicators,
      signal: this.signal,
      provider: this.activeProvider,
      status: this.connectionStatus,
      statusMessage: this.statusMessage,
      latencyMs,
      multiIndexSnapshots: this.getAllMultiIndexSnapshots(),
    };
    for (const l of this.listeners) l(payload);
  }

  private stopPolling(): void {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
    this.isRequestInFlight = false;
  }
}

export const brokerService = new BrokerService();
