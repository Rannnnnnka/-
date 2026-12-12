/**
 * Yahoo Finance Market Data Adapter (src/services/market_data/yahoo_adapter.ts)
 *
 * Centralizes all Yahoo-specific responsibilities:
 * - Exchange + Code -> Yahoo symbol conversion (preserving HK 4-digit leading zeros, mapping SSE `.SH` -> `.SS`)
 * - Incremental `period1`/`period2` vs `range=1y` chart queries
 * - Bounded concurrency pool + exponential backoff retry on HTTP 429 / 5xx / network timeouts
 * - Strict normalization into `UnifiedDailyBar` & `MarketSeriesResponse`
 *
 * Never embeds any API secrets in frontend bundles; reads optional server/CLI proxy URL
 * from `process.env.YAHOO_CHART_BASE_URL` when running in Node.js.
 */

import type {
  CurrencyCode,
  ExchangeCode,
  HistoryFetchOptions,
  MarketDataProvider,
  MarketRegionCode,
  MarketSeriesResponse,
  SecurityAssetType,
  SecurityMasterRecord,
  SecurityMetadataLookupResult,
  UnifiedDailyBar,
} from './types';

const DEFAULT_YAHOO_BASE = 'https://query1.finance.yahoo.com';

const BENCHMARK_CURRENCY: Record<MarketRegionCode, CurrencyCode> = {
  US: 'USD',
  JP: 'JPY',
  HK: 'HKD',
  CN: 'CNY',
};

function getNodeEnvBaseUrl(): string | null {
  try {
    if (typeof process !== 'undefined' && process.env?.YAHOO_CHART_BASE_URL) {
      return process.env.YAHOO_CHART_BASE_URL.replace(/\/+$/, '');
    }
  } catch {
    /* browser runtime */
  }
  return null;
}

/**
 * Formats an exchange + local code into a canonical Yahoo Finance symbol.
 * - HKEX: preserves leading zeros and pads numeric codes to 4 digits (`700` -> `0700.HK`, `0005` -> `0005.HK`).
 * - SSE: maps to `.SS` (`600519` -> `600519.SS`).
 * - SZSE: maps to `.SZ` (`300308` -> `300308.SZ`).
 * - TSE: maps to `.T` (`6857` -> `6857.T`).
 * - US exchanges (NASDAQ/NYSE/NYSEARCA): bare symbol (`NVDA`, `BRK-B`).
 */
export function formatYahooSymbol(code: string, exchange: ExchangeCode): string {
  const clean = code.trim().toUpperCase().replace(/\.(SS|SH|SZ|HK|T)$/i, '');
  switch (exchange) {
    case 'HKEX': {
      const padded = /^\d+$/.test(clean) ? clean.padStart(4, '0') : clean;
      return `${padded}.HK`;
    }
    case 'SSE':
      return `${clean}.SS`;
    case 'SZSE':
      return `${clean}.SZ`;
    case 'TSE':
      return `${clean}.T`;
    case 'NASDAQ':
    case 'NYSE':
    case 'NYSEARCA':
      return clean;
  }
}

/**
 * Formats an exchange + local code into our canonical UI display ticker.
 * Preserves HK 4-digit leading zeros (`0700.HK`) and SSE `.SH` display convention (`600519.SH`).
 */
export function formatCanonicalTicker(code: string, exchange: ExchangeCode): string {
  const clean = code.trim().toUpperCase().replace(/\.(SS|SH|SZ|HK|T)$/i, '');
  switch (exchange) {
    case 'HKEX': {
      const padded = /^\d+$/.test(clean) ? clean.padStart(4, '0') : clean;
      return `${padded}.HK`;
    }
    case 'SSE':
      return `${clean}.SH`;
    case 'SZSE':
      return `${clean}.SZ`;
    case 'TSE':
      return `${clean}.T`;
    case 'NASDAQ':
    case 'NYSE':
    case 'NYSEARCA':
      return clean;
  }
}

/**
 * Builds canonical stable internal ID `${exchange}:${normalizedCode}`.
 */
export function buildInternalSecurityId(code: string, exchange: ExchangeCode): string {
  const clean = code.trim().toUpperCase().replace(/\.(SS|SH|SZ|HK|T)$/i, '');
  const normalizedCode =
    exchange === 'HKEX' && /^\d+$/.test(clean) ? clean.padStart(4, '0') : clean;
  return `${exchange}:${normalizedCode}`;
}

/**
 * Runs async tasks with bounded concurrency so batch updates never burst rate limits.
 */
export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildChartUrl(
  yahooSymbol: string,
  options?: HistoryFetchOptions,
): string {
  const base = (options?.baseUrl ?? getNodeEnvBaseUrl() ?? DEFAULT_YAHOO_BASE).replace(/\/+$/, '');
  const encoded = encodeURIComponent(yahooSymbol);
  if (options?.startDate) {
    const p1 = Math.floor(Date.parse(`${options.startDate}T00:00:00Z`) / 1000);
    const p2 = options.endDate
      ? Math.floor(Date.parse(`${options.endDate}T23:59:59Z`) / 1000)
      : Math.floor(Date.now() / 1000);
    if (Number.isFinite(p1) && Number.isFinite(p2) && p2 > p1) {
      return `${base}/v8/finance/chart/${encoded}?period1=${p1}&period2=${p2}&interval=1d`;
    }
  }
  return `${base}/v8/finance/chart/${encoded}?range=1y&interval=1d`;
}

interface YahooChartPayload {
  chart?: {
    result?: Array<{
      meta?: {
        currency?: string;
        symbol?: string;
        exchangeName?: string;
        instrumentType?: string;
        shortName?: string;
        longName?: string;
      };
      timestamp?: number[];
      indicators?: {
        adjclose?: Array<{ adjclose?: Array<number | null> }>;
        quote?: Array<{ close?: Array<number | null> }>;
      };
    }>;
    error?: { code?: string; description?: string };
  };
}

function mapInstrumentType(rawType?: string): SecurityAssetType {
  const up = (rawType ?? '').toUpperCase();
  if (up === 'ETF') return 'etf';
  if (up === 'EQUITY') return 'equity';
  if (up === 'MUTUALFUND' || up === 'INDEX') return 'other';
  return 'equity';
}

function mapCurrencyCode(raw?: string): CurrencyCode | null {
  const up = (raw ?? '').toUpperCase();
  if (up === 'USD' || up === 'CNY' || up === 'JPY' || up === 'HKD') return up;
  if (up === 'RMB' || up === 'CNH') return 'CNY';
  return null;
}

async function fetchYahooChartRaw(
  yahooSymbol: string,
  options?: HistoryFetchOptions,
): Promise<{
  ok: boolean;
  payload: YahooChartPayload | null;
  errorReason: string | null;
}> {
  const url = buildChartUrl(yahooSymbol, options);
  const timeoutMs = options?.timeoutMs ?? 9000;
  const maxRetries = options?.maxRetries ?? 2;

  let lastError = 'network_error';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {};
      if (typeof window === 'undefined') {
        headers['User-Agent'] = 'Mozilla/5.0';
      }
      const resp = await fetch(url, { signal: controller.signal, headers });
      if (resp.ok) {
        const json = (await resp.json()) as YahooChartPayload;
        return { ok: true, payload: json, errorReason: null };
      }

      lastError = `http_${resp.status}`;
      // Retry only on transient rate-limit (429) or server errors (5xx)
      if ((resp.status === 429 || resp.status >= 500) && attempt < maxRetries) {
        await sleep(600 * Math.pow(2, attempt));
        continue;
      }
      return { ok: false, payload: null, errorReason: lastError };
    } catch (err) {
      lastError = err instanceof Error ? err.message.slice(0, 80) : 'network_error';
      if (attempt < maxRetries) {
        await sleep(500 * Math.pow(2, attempt));
        continue;
      }
      return { ok: false, payload: null, errorReason: lastError };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, payload: null, errorReason: lastError };
}

function parseChartToSeries(
  payload: YahooChartPayload | null,
  meta: {
    internalId: string;
    exchange: string;
    providerId: string;
    providerSymbol: string;
    fallbackCurrency: string;
    fetchedAt: string;
    errorReason: string | null;
  },
): MarketSeriesResponse {
  if (!payload || meta.errorReason) {
    return {
      internalId: meta.internalId,
      exchange: meta.exchange,
      providerId: meta.providerId,
      providerSymbol: meta.providerSymbol,
      currency: meta.fallbackCurrency,
      adjustmentBasis: 'none',
      fetchedAt: meta.fetchedAt,
      dataStartDate: null,
      dataEndDate: null,
      status: 'failed',
      errorReason: meta.errorReason ?? 'empty_payload',
      bars: [],
    };
  }

  const res = payload.chart?.result?.[0];
  const ts = res?.timestamp;
  const adj = res?.indicators?.adjclose?.[0]?.adjclose;
  const raw = res?.indicators?.quote?.[0]?.close;
  const currency = res?.meta?.currency ?? meta.fallbackCurrency;

  if (!ts || ts.length === 0 || (!adj && !raw)) {
    return {
      internalId: meta.internalId,
      exchange: meta.exchange,
      providerId: meta.providerId,
      providerSymbol: meta.providerSymbol,
      currency,
      adjustmentBasis: 'none',
      fetchedAt: meta.fetchedAt,
      dataStartDate: null,
      dataEndDate: null,
      status: 'failed',
      errorReason: payload.chart?.error?.code ?? 'empty_series',
      bars: [],
    };
  }

  const hasAdj = Array.isArray(adj) && adj.some((v) => v !== null && Number.isFinite(v) && v > 0);
  const byDate = new Map<string, UnifiedDailyBar>();

  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    if (!Number.isFinite(t)) continue;
    const rawClose = raw?.[i];
    const adjClose = adj?.[i];
    const validRaw =
      rawClose !== null && rawClose !== undefined && Number.isFinite(rawClose) && rawClose > 0
        ? rawClose
        : null;
    const validAdj =
      adjClose !== null && adjClose !== undefined && Number.isFinite(adjClose) && adjClose > 0
        ? adjClose
        : null;
    const effective = hasAdj ? validAdj ?? validRaw : validRaw ?? validAdj;
    if (effective === null) continue;

    const d = new Date(t * 1000);
    const date = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
      d.getUTCDate(),
    ).padStart(2, '0')}`;

    byDate.set(date, {
      date,
      close: validRaw ?? effective,
      adjClose: validAdj,
      effectiveClose: effective,
      currency,
      source: meta.providerId,
    });
  }

  const bars = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (bars.length === 0) {
    return {
      internalId: meta.internalId,
      exchange: meta.exchange,
      providerId: meta.providerId,
      providerSymbol: meta.providerSymbol,
      currency,
      adjustmentBasis: 'none',
      fetchedAt: meta.fetchedAt,
      dataStartDate: null,
      dataEndDate: null,
      status: 'failed',
      errorReason: 'no_valid_positive_closes',
      bars: [],
    };
  }

  return {
    internalId: meta.internalId,
    exchange: meta.exchange,
    providerId: meta.providerId,
    providerSymbol: meta.providerSymbol,
    currency,
    adjustmentBasis: hasAdj ? 'adjclose' : 'unadjusted_close',
    fetchedAt: meta.fetchedAt,
    dataStartDate: bars[0].date,
    dataEndDate: bars[bars.length - 1].date,
    status: 'ok',
    errorReason: null,
    bars,
  };
}

export class YahooMarketDataAdapter implements MarketDataProvider {
  readonly providerId = 'yahoo_finance_v8';
  readonly displayName = 'Yahoo Finance Chart API v8';

  toProviderSymbol(code: string, exchange: ExchangeCode): string {
    return formatYahooSymbol(code, exchange);
  }

  async fetchSecurityDailyHistory(
    security: Pick<
      SecurityMasterRecord,
      'internal_id' | 'code' | 'exchange' | 'currency' | 'provider_symbols'
    >,
    options?: HistoryFetchOptions,
  ): Promise<MarketSeriesResponse> {
    const yahooSym =
      security.provider_symbols?.yahoo ?? this.toProviderSymbol(security.code, security.exchange);
    const fetchedAt = new Date().toISOString();
    const raw = await fetchYahooChartRaw(yahooSym, options);
    return parseChartToSeries(raw.payload, {
      internalId: security.internal_id,
      exchange: security.exchange,
      providerId: this.providerId,
      providerSymbol: yahooSym,
      fallbackCurrency: security.currency,
      fetchedAt,
      errorReason: raw.errorReason,
    });
  }

  async fetchBenchmarkDailyHistory(
    benchmarkSymbol: string,
    region: MarketRegionCode,
    options?: HistoryFetchOptions,
  ): Promise<MarketSeriesResponse> {
    const fetchedAt = new Date().toISOString();
    const raw = await fetchYahooChartRaw(benchmarkSymbol, options);
    return parseChartToSeries(raw.payload, {
      internalId: `INDEX:${benchmarkSymbol}`,
      exchange: region,
      providerId: this.providerId,
      providerSymbol: benchmarkSymbol,
      fallbackCurrency: BENCHMARK_CURRENCY[region],
      fetchedAt,
      errorReason: raw.errorReason,
    });
  }

  async fetchFxDailyHistory(
    fromCurrency: CurrencyCode,
    toCurrency: CurrencyCode,
    options?: HistoryFetchOptions,
  ): Promise<MarketSeriesResponse> {
    const pairSym = `${fromCurrency}${toCurrency}=X`;
    const fetchedAt = new Date().toISOString();
    const raw = await fetchYahooChartRaw(pairSym, options);
    return parseChartToSeries(raw.payload, {
      internalId: `FX:${fromCurrency}${toCurrency}`,
      exchange: 'FX',
      providerId: this.providerId,
      providerSymbol: pairSym,
      fallbackCurrency: toCurrency,
      fetchedAt,
      errorReason: raw.errorReason,
    });
  }

  async lookupSecurityMetadata(
    code: string,
    exchange: ExchangeCode,
    options?: HistoryFetchOptions,
  ): Promise<SecurityMetadataLookupResult> {
    const yahooSym = this.toProviderSymbol(code, exchange);
    const raw = await fetchYahooChartRaw(yahooSym, {
      ...options,
      startDate: undefined,
      endDate: undefined,
      maxRetries: 1,
    });
    const meta = raw.payload?.chart?.result?.[0]?.meta;
    if (!raw.ok || !meta) {
      return {
        ok: false,
        providerId: this.providerId,
        providerSymbol: yahooSym,
        shortName: null,
        longName: null,
        currency: null,
        exchangeName: null,
        instrumentType: 'equity',
        errorReason: raw.errorReason ?? raw.payload?.chart?.error?.code ?? 'symbol_not_found',
      };
    }
    return {
      ok: true,
      providerId: this.providerId,
      providerSymbol: meta.symbol ?? yahooSym,
      shortName: meta.shortName ?? null,
      longName: meta.longName ?? null,
      currency: mapCurrencyCode(meta.currency),
      exchangeName: meta.exchangeName ?? null,
      instrumentType: mapInstrumentType(meta.instrumentType),
      errorReason: null,
    };
  }
}

export const defaultYahooAdapter = new YahooMarketDataAdapter();
