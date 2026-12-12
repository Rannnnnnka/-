/**
 * Unified Market Data & Security Master Contracts (src/services/market_data/types.ts)
 *
 * Isolates all vendor-specific symbol formats and raw HTTP payloads inside provider adapters
 * so `src/core/quant_math.ts`, `src/lib/portfolio_engine.ts`, and React components never
 * depend on any specific vendor schema.
 */

export type MarketRegionCode = 'US' | 'JP' | 'HK' | 'CN';
export type CurrencyCode = 'CNY' | 'USD' | 'JPY' | 'HKD';
export type ExchangeCode = 'NASDAQ' | 'NYSE' | 'NYSEARCA' | 'TSE' | 'HKEX' | 'SSE' | 'SZSE';
export type SecurityAssetType = 'equity' | 'etf' | 'adr' | 'reit' | 'other';
export type SecurityDataStatus =
  | 'verified'
  | 'partial'
  | 'pending_fundamentals'
  | 'quote_unavailable';

export interface BiText {
  zh: string;
  en: string;
}

export interface SecurityMasterRecord {
  /** Stable canonical internal ID: `${exchange}:${code}` (e.g. `NASDAQ:NVDA`, `HKEX:0700`, `SSE:600519`) */
  internal_id: string;
  /** Canonical display ticker used across UI & legacy portfolio links (e.g. `NVDA`, `0700.HK`, `600519.SH`) */
  ticker: string;
  /** Raw exchange-local code preserving leading zeros (e.g. `0700`, `002594`, `6857`) */
  code: string;
  exchange: ExchangeCode;
  /** Vendor-specific symbol mappings keyed by provider ID (e.g. `{ yahoo: "600519.SS" }`) */
  provider_symbols: Record<string, string>;
  name: BiText;
  market: BiText;
  region: MarketRegionCode;
  currency: CurrencyCode;
  country: string;
  sector: BiText;
  camp: BiText;
  asset_type: SecurityAssetType;
  ipo_date: string | null;
  data_status: SecurityDataStatus;
  updated_at: string;
  /** Optional baseline macro factor hints for catalog compatibility (not required for newly added stocks) */
  factors?: Record<string, number>;
}

export interface SecurityMasterFile {
  schema_version: string;
  updated_at: string;
  total_securities: number;
  securities: SecurityMasterRecord[];
}

export interface UnifiedDailyBar {
  /** Trading date in ISO YYYY-MM-DD (UTC/exchange close date) */
  date: string;
  /** Raw unadjusted close price */
  close: number;
  /** Split/dividend adjusted close price when provided by vendor; null if unavailable */
  adjClose: number | null;
  /** Effective close used for return calculation (adjClose ?? close) */
  effectiveClose: number;
  currency: string;
  source: string;
}

export type AdjustmentBasis = 'adjclose' | 'unadjusted_close' | 'synthetic' | 'none';

export interface MarketSeriesResponse {
  internalId: string;
  exchange: string;
  providerId: string;
  providerSymbol: string;
  currency: string;
  adjustmentBasis: AdjustmentBasis;
  fetchedAt: string;
  dataStartDate: string | null;
  dataEndDate: string | null;
  status: 'ok' | 'partial' | 'failed';
  errorReason: string | null;
  bars: UnifiedDailyBar[];
}

export interface HistoryFetchOptions {
  /** Inclusive ISO start date (YYYY-MM-DD) for incremental sync; omits to fetch default 1Y lookback */
  startDate?: string;
  /** Inclusive ISO end date (YYYY-MM-DD); defaults to today */
  endDate?: string;
  /** Override base URL (e.g. dev proxy or server-side proxy via env var) */
  baseUrl?: string;
  /** Request timeout in ms */
  timeoutMs?: number;
  /** Max retries for transient 429 / 5xx / timeout errors */
  maxRetries?: number;
}

export interface SecurityMetadataLookupResult {
  ok: boolean;
  providerId: string;
  providerSymbol: string;
  shortName: string | null;
  longName: string | null;
  currency: CurrencyCode | null;
  exchangeName: string | null;
  instrumentType: SecurityAssetType;
  errorReason: string | null;
}

/**
 * Pluggable vendor adapter interface.
 * Implement this interface to add Polygon, Tiingo, TwelveData, EODHD, or an internal database
 * without touching `quant_math.ts`, `portfolio_engine.ts`, or React components.
 */
export interface MarketDataProvider {
  readonly providerId: string;
  readonly displayName: string;
  toProviderSymbol(code: string, exchange: ExchangeCode): string;
  fetchSecurityDailyHistory(
    security: Pick<SecurityMasterRecord, 'internal_id' | 'code' | 'exchange' | 'currency' | 'provider_symbols'>,
    options?: HistoryFetchOptions,
  ): Promise<MarketSeriesResponse>;
  fetchBenchmarkDailyHistory(
    benchmarkSymbol: string,
    region: MarketRegionCode,
    options?: HistoryFetchOptions,
  ): Promise<MarketSeriesResponse>;
  fetchFxDailyHistory(
    fromCurrency: CurrencyCode,
    toCurrency: CurrencyCode,
    options?: HistoryFetchOptions,
  ): Promise<MarketSeriesResponse>;
  lookupSecurityMetadata(
    code: string,
    exchange: ExchangeCode,
    options?: HistoryFetchOptions,
  ): Promise<SecurityMetadataLookupResult>;
}
