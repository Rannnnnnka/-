/**
 * 冷热数据加载与来源审计层（src/services/data_loader.ts）
 *
 * P0.3 严格数据隔离原则：
 * 1. `real`（真实历史行情）与 `demo`（模拟演示数据）在存储、缓存、读取和状态上完全隔离。
 * 2. 默认加载 `real_market_factors.json`（真实历史行情离线缓存）；拉取或缺失时绝不用随机/模拟价格补齐。
 * 3. 生产构建（`!import.meta.env?.DEV`）不把 Vite 本地开发代理 `/api/yf` 当作可用后端；若未配置 `VITE_MARKET_API_BASE`
 *    且标的不在真实离线缓存中，如实返回缺失原因与重试/离线更新指引。
 * 4. 基准指数缺失时，仍返回标的原始周收益率供「实际持有时的联动」使用，同时明确暂停「扣除大盘后的联动」。
 */

import rawUniverse from '@config/market_universe.json';
import { securityMasterRegistry } from '@/data/security_master';
import { pickText, type Lang, type LocalizedText } from '@/i18n/core';
import {
  computeLeaveOutBasketReturns,
  computeWeeklyLogReturns,
  convertLogReturnsToBaseCurrency,
  extractBenchmarkResiduals,
  orthogonalizeFactor,
  recordToReturnMap,
  resampleToWeeklyFriday,
  type DailyPricePoint,
  type OrthogonalFactorResult,
  type ResidualSeriesResult,
  type ReturnSeriesMap,
} from '@/core/quant_math';
import {
  defaultYahooAdapter,
  formatYahooSymbol,
} from '@/services/market_data/yahoo_adapter';
import type { ExchangeCode, MarketDataProvider } from '@/services/market_data/types';

export type RollingWindowWeeks = 12 | 26;
export type MarketDataMode = 'real' | 'demo';
export type CurrencyCode = 'USD' | 'CNY' | 'JPY' | 'HKD';

export interface MarketDefinition {
  label: LocalizedText;
  suffixes: string[];
  benchmark: string;
  fallback_benchmark: string | null;
  benchmark_name: LocalizedText;
  fallback_benchmark_name?: LocalizedText;
  timezone: string;
}

export interface ThemeDefinition {
  id: string;
  name: LocalizedText;
  short_name: LocalizedText;
  tickers: string[];
  orthogonal_benchmark: string;
  ui_labels: {
    positive: LocalizedText;
    positive_desc: LocalizedText;
    negative: LocalizedText;
    negative_desc: LocalizedText;
    neutral: LocalizedText;
    neutral_desc: LocalizedText;
  };
}

export interface MarketUniverseConfig {
  version: string;
  alignment: {
    frequency: 'W-FRI';
    windows: Array<{
      weeks: RollingWindowWeeks;
      label: LocalizedText;
      period_phrase: LocalizedText;
    }>;
  };
  thresholds: {
    min_valid_weeks: number;
    hidden_cluster_corr: number;
    theme_min_abs_beta: number;
    theme_max_p_value: number;
  };
  markets: Record<string, MarketDefinition>;
  themes: ThemeDefinition[];
  ui_copy: {
    hidden_cluster_tag: LocalizedText;
    hidden_cluster_template: LocalizedText;
    insufficient_data_message: LocalizedText;
    heatmap_legend: {
      strong_positive: LocalizedText;
      neutral: LocalizedText;
      negative: LocalizedText;
    };
    radar_direction: {
      positive: LocalizedText;
      negative: LocalizedText;
      neutral: LocalizedText;
    };
  };
  reference_stocks: Record<
    string,
    {
      name: LocalizedText;
      market: LocalizedText;
      sector: LocalizedText;
      camp: LocalizedText;
      ipo_date: string | null;
    }
  >;
}

export interface SeriesProvenance {
  symbol: string;
  yahoo_symbol: string;
  source: 'yahoo_finance_v8' | 'synthetic_demo' | 'unavailable';
  is_simulated: boolean;
  status: 'ok' | 'insufficient_weeks' | 'missing';
  start_date: string | null;
  end_date: string | null;
  updated_at: string;
  daily_points: number;
  valid_single_weeks: number;
  latest_close: number | null;
  adjustment_basis: 'adjclose' | 'unadjusted_close' | 'synthetic' | 'none';
  missing_reason: string | null;
}

interface ColdWindowPayload {
  weeks: string[];
  theme_factors: Record<
    string,
    {
      status: 'ok' | 'insufficient_data';
      valid_weeks: number;
      beta_to_benchmark: number | null;
      orthogonal_benchmark: string;
      available_tickers?: string[];
      missing_tickers?: string[];
      returns: Record<string, number>;
    }
  >;
  stock_residuals: Record<
    string,
    {
      region: string;
      benchmark: string | null;
      status: 'ok' | 'insufficient_data';
      valid_weeks: number;
      beta_to_benchmark: number | null;
      residuals: Record<string, number>;
    }
  >;
}

export interface ColdFactorsDataset {
  meta: {
    schema_version: string;
    dataset_kind: 'real' | 'demo';
    is_simulated: boolean;
    generated_at: string;
    alignment_frequency: string;
    master_weeks_count: number;
    reference_stock_count: number;
    ok_stock_count: number;
    missing_or_short_stock_count: number;
    theme_count: number;
  };
  provenance: Record<string, SeriesProvenance>;
  fx_provenance: Record<string, SeriesProvenance>;
  fx_spot_usd_per_unit: Record<string, number | null>;
  fx_weekly_returns_usd: Record<string, Record<string, number>>;
  active_benchmarks: Record<string, string | null>;
  master_weeks: string[];
  benchmark_returns: Record<string, Record<string, number>>;
  windows: Record<string, ColdWindowPayload>;
  reference_weekly_returns: Record<string, Record<string, number>>;
}

export const MARKET_UNIVERSE = rawUniverse as MarketUniverseConfig;

function createEmptyDataset(kind: 'real' | 'demo'): ColdFactorsDataset {
  return {
    meta: {
      schema_version: '3.1',
      dataset_kind: kind,
      is_simulated: kind === 'demo',
      generated_at: new Date().toISOString(),
      alignment_frequency: 'W-FRI',
      master_weeks_count: 0,
      reference_stock_count: 0,
      ok_stock_count: 0,
      missing_or_short_stock_count: 0,
      theme_count: MARKET_UNIVERSE.themes.length,
    },
    provenance: {},
    fx_provenance: {},
    fx_spot_usd_per_unit: { USD: 1 },
    fx_weekly_returns_usd: {},
    active_benchmarks: { US: null, JP: null, HK: null, CN: null },
    master_weeks: [],
    benchmark_returns: {},
    windows: {},
    reference_weekly_returns: {},
  };
}

let cachedRealDataset: ColdFactorsDataset | null = null;
let cachedDemoDataset: ColdFactorsDataset | null = null;
let realLoadPromise: Promise<ColdFactorsDataset> | null = null;
let demoLoadPromise: Promise<ColdFactorsDataset> | null = null;

/**
 * Lazy-loads the isolated real or demo cold dataset on demand (split into separate Vite chunks).
 * `demo_market_factors.json` is NEVER downloaded unless the user explicitly enters Demo Mode.
 */
export async function ensureMarketDatasetLoaded(
  mode: MarketDataMode,
): Promise<ColdFactorsDataset> {
  if (mode === 'demo') {
    if (cachedDemoDataset) return cachedDemoDataset;
    if (!demoLoadPromise) {
      demoLoadPromise = import('@data/demo_market_factors.json').then((mod) => {
        cachedDemoDataset = (mod.default ?? mod) as ColdFactorsDataset;
        return cachedDemoDataset;
      });
    }
    return demoLoadPromise;
  }

  if (cachedRealDataset) return cachedRealDataset;
  if (!realLoadPromise) {
    realLoadPromise = import('@data/real_market_factors.json').then((mod) => {
      cachedRealDataset = (mod.default ?? mod) as ColdFactorsDataset;
      return cachedRealDataset;
    });
  }
  return realLoadPromise;
}

export function getDatasetSync(mode: MarketDataMode = 'real'): ColdFactorsDataset {
  if (mode === 'demo') {
    return cachedDemoDataset ?? createEmptyDataset('demo');
  }
  return cachedRealDataset ?? createEmptyDataset('real');
}

export function isMarketDatasetReady(mode: MarketDataMode): boolean {
  return mode === 'demo' ? cachedDemoDataset !== null : cachedRealDataset !== null;
}

/** 隔离的实时按需缓存（仅用于 real 模式下池外标的，绝不混入 demo 数据） */
interface HotFetchEntry {
  returns: ReturnSeriesMap;
  provenance: SeriesProvenance;
}
const realHotStockCache = new Map<string, HotFetchEntry>();

/** 规范化证券代码（优先经 Security Master 解析内部 ID、保留港股前导零并兼容 .SS/.SH 别名） */
export function canonicalizeTicker(rawTicker: string): string {
  const trimmed = rawTicker.trim().toUpperCase();
  if (!trimmed) return '';
  const resolved = securityMasterRegistry.resolve(trimmed);
  if (resolved) return resolved.ticker;
  if (trimmed.endsWith('.SS')) {
    const shCandidate = `${trimmed.slice(0, -3)}.SH`;
    if (MARKET_UNIVERSE.reference_stocks[shCandidate]) {
      return shCandidate;
    }
  }
  if (trimmed.endsWith('.HK')) {
    const code = trimmed.slice(0, -3);
    if (/^\d+$/.test(code)) {
      return `${code.padStart(4, '0')}.HK`;
    }
  }
  return trimmed;
}

export function inferAssetCurrency(ticker: string): CurrencyCode {
  const sec = securityMasterRegistry.resolve(ticker);
  if (sec) return sec.currency;
  const { region } = resolveMarketConfig(ticker);
  if (region === 'JP') return 'JPY';
  if (region === 'HK') return 'HKD';
  if (region === 'CN') return 'CNY';
  return 'USD';
}

export function resolveMarketConfig(
  ticker: string,
  dataset: ColdFactorsDataset = getDatasetSync('real'),
): {
  region: string;
  market: MarketDefinition;
  activeBenchmark: string | null;
  benchmarkDisplayName: LocalizedText;
} {
  const upper = canonicalizeTicker(ticker);
  for (const [region, cfg] of Object.entries(MARKET_UNIVERSE.markets)) {
    for (const suffix of cfg.suffixes) {
      if (suffix && upper.endsWith(suffix.toUpperCase())) {
        const active = dataset.active_benchmarks[region] ?? null;
        const usedFallback = active && cfg.fallback_benchmark && active === cfg.fallback_benchmark;
        return {
          region,
          market: cfg,
          activeBenchmark: active,
          benchmarkDisplayName:
            usedFallback && cfg.fallback_benchmark_name
              ? cfg.fallback_benchmark_name
              : cfg.benchmark_name,
        };
      }
    }
  }
  const us = MARKET_UNIVERSE.markets['US'];
  return {
    region: 'US',
    market: us,
    activeBenchmark: dataset.active_benchmarks['US'] ?? null,
    benchmarkDisplayName: us.benchmark_name,
  };
}

export function getLocalizedStockField(
  ticker: string,
  field: 'name' | 'market' | 'sector' | 'camp',
  fallback: string,
  lang: Lang,
): string {
  const canonical = canonicalizeTicker(ticker);
  const masterRec = securityMasterRegistry.resolve(canonical);
  if (masterRec) {
    return pickText(masterRec[field], lang) || fallback;
  }
  const entry = MARKET_UNIVERSE.reference_stocks[canonical];
  if (!entry) return fallback;
  return pickText(entry[field], lang) || fallback;
}

export function getLocalizedMarketGroup(groupKey: string, lang: Lang): string {
  const map: Record<string, { zh: string; en: string }> = {
    美股: { zh: '美股', en: 'US' },
    A股: { zh: 'A股', en: 'China A' },
    日股: { zh: '日股', en: 'Japan' },
    港股: { zh: '港股', en: 'Hong Kong' },
    全球对冲: { zh: '全球对冲', en: 'Global Hedge' },
  };
  return map[groupKey]?.[lang] ?? groupKey;
}

function toYahooSymbol(ticker: string): string {
  const rec = securityMasterRegistry.resolve(ticker);
  if (rec?.provider_symbols.yahoo) return rec.provider_symbols.yahoo;
  const upper = ticker.trim().toUpperCase();
  if (upper.endsWith('.SH')) return `${upper.slice(0, -3)}.SS`;
  if (upper.endsWith('.HK')) return formatYahooSymbol(upper.slice(0, -3), 'HKEX');
  return upper;
}

/**
 * 检查当前运行环境是否配置了可用的实时行情 HTTP 入口。
 * 注意：生产静态构建绝不把本地 Vite `/api/yf` 代理当作生产服务。
 */
export function getLiveApiBaseUrl(): string | null {
  const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  const configuredBase =
    typeof metaEnv?.VITE_MARKET_API_BASE === 'string' ? metaEnv.VITE_MARKET_API_BASE.trim() : '';
  if (configuredBase) return configuredBase.replace(/\/$/, '');
  if (metaEnv?.DEV === true) return '/api/yf';
  return null;
}

export function isInDatasetPool(ticker: string, mode: MarketDataMode = 'real'): boolean {
  const ds = getDatasetSync(mode);
  const canonical = canonicalizeTicker(ticker);
  return Object.prototype.hasOwnProperty.call(ds.reference_weekly_returns, canonical);
}

/**
 * 仅在 `real` 模式下通过统一的 `MarketDataProvider` 适配器按需拉取池外单只标的真实行情；
 * 失败时如实记录原因，绝不生成模拟价格。
 */
export async function fetchSingleHotStockReturns(
  rawTicker: string,
  timeoutMs = 7000,
  provider: MarketDataProvider = defaultYahooAdapter,
): Promise<HotFetchEntry> {
  const ticker = canonicalizeTicker(rawTicker);
  if (realHotStockCache.has(ticker)) {
    return realHotStockCache.get(ticker)!;
  }

  const nowIso = new Date().toISOString();
  const ySym = toYahooSymbol(ticker);
  const apiBase = getLiveApiBaseUrl();

  if (!apiBase && provider === defaultYahooAdapter) {
    const entry: HotFetchEntry = {
      returns: new Map(),
      provenance: {
        symbol: ticker,
        yahoo_symbol: ySym,
        source: 'unavailable',
        is_simulated: false,
        status: 'missing',
        start_date: null,
        end_date: null,
        updated_at: nowIso,
        daily_points: 0,
        valid_single_weeks: 0,
        latest_close: null,
        adjustment_basis: 'none',
        missing_reason: 'no_production_market_api_configured',
      },
    };
    realHotStockCache.set(ticker, entry);
    return entry;
  }

  const sec = securityMasterRegistry.resolve(ticker);
  const exchange: ExchangeCode =
    sec?.exchange ??
    (ticker.endsWith('.T')
      ? 'TSE'
      : ticker.endsWith('.HK')
        ? 'HKEX'
        : ticker.endsWith('.SH') || ticker.endsWith('.SS')
          ? 'SSE'
          : ticker.endsWith('.SZ')
            ? 'SZSE'
            : 'NASDAQ');
  const code = sec?.code ?? ticker.replace(/\.(T|HK|SH|SS|SZ)$/i, '');

  const resp = await provider.fetchSecurityDailyHistory(
    {
      internal_id: sec?.internal_id ?? `${exchange}:${code}`,
      code,
      exchange,
      currency: sec?.currency ?? inferAssetCurrency(ticker),
      provider_symbols: sec?.provider_symbols ?? { yahoo: ySym },
    },
    { baseUrl: apiBase ?? undefined, timeoutMs, maxRetries: 1 },
  );

  if (resp.status === 'failed' || resp.bars.length === 0) {
    const entry: HotFetchEntry = {
      returns: new Map(),
      provenance: {
        symbol: ticker,
        yahoo_symbol: resp.providerSymbol || ySym,
        source: 'unavailable',
        is_simulated: false,
        status: 'missing',
        start_date: null,
        end_date: null,
        updated_at: nowIso,
        daily_points: 0,
        valid_single_weeks: 0,
        latest_close: null,
        adjustment_basis: 'none',
        missing_reason: resp.errorReason ?? 'empty_series',
      },
    };
    realHotStockCache.set(ticker, entry);
    return entry;
  }

  const daily: DailyPricePoint[] = resp.bars.map((b) => ({
    date: b.date,
    close: b.effectiveClose,
  }));
  const weekly = computeWeeklyLogReturns(daily);
  const weeklyCloses = resampleToWeeklyFriday(daily);
  const minWeeks = MARKET_UNIVERSE.thresholds.min_valid_weeks;
  const status: SeriesProvenance['status'] =
    weekly.size === 0 ? 'missing' : weekly.size < minWeeks ? 'insufficient_weeks' : 'ok';

  const entry: HotFetchEntry = {
    returns: weekly,
    provenance: {
      symbol: ticker,
      yahoo_symbol: resp.providerSymbol,
      source: resp.providerId as SeriesProvenance['source'],
      is_simulated: false,
      status,
      start_date: resp.dataStartDate,
      end_date: resp.dataEndDate,
      updated_at: resp.fetchedAt,
      daily_points: daily.length,
      valid_single_weeks: weekly.size,
      latest_close: weeklyCloses.length > 0 ? weeklyCloses[weeklyCloses.length - 1].close : null,
      adjustment_basis: resp.adjustmentBasis,
      missing_reason:
        status === 'ok' ? null : weekly.size === 0 ? 'no_weekly_returns' : `only_${weekly.size}_single_weeks`,
    },
  };
  realHotStockCache.set(ticker, entry);
  return entry;
}

export async function ensureHotStocksLoaded(
  tickers: string[],
  mode: MarketDataMode = 'real',
): Promise<boolean> {
  if (mode === 'demo') return false;
  const missing = tickers
    .map(canonicalizeTicker)
    .filter((t) => !isInDatasetPool(t, 'real') && !realHotStockCache.has(t));
  if (missing.length === 0) return false;
  await Promise.all(missing.map((t) => fetchSingleHotStockReturns(t)));
  return true;
}

export function clearHotStockCacheForRetry(): void {
  realHotStockCache.clear();
}

/**
 * 计算每单位 `fromCurrency` 对应的 `baseCurrency` 即期汇率。
 * 数据集中 `fx_spot_usd_per_unit[ccy]` 为 1 单位 ccy 对应的 USD。
 * 因此：1 单位 from = (usd_per_from / usd_per_base) 单位 base。
 */
export function resolveFxRateToBase(
  fromCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  dataset: ColdFactorsDataset,
  customFxOverrides?: Partial<Record<CurrencyCode, number>>,
): { rate: number | null; source: 'identity' | 'override' | 'dataset' | 'missing' } {
  if (fromCurrency === baseCurrency) {
    return { rate: 1, source: 'identity' };
  }
  if (customFxOverrides && Number.isFinite(customFxOverrides[fromCurrency])) {
    const r = customFxOverrides[fromCurrency]!;
    if (r > 0) return { rate: r, source: 'override' };
  }
  const usdFrom =
    fromCurrency === 'USD' ? 1 : dataset.fx_spot_usd_per_unit?.[fromCurrency] ?? null;
  const usdBase =
    baseCurrency === 'USD' ? 1 : dataset.fx_spot_usd_per_unit?.[baseCurrency] ?? null;
  if (
    usdFrom !== null &&
    usdBase !== null &&
    Number.isFinite(usdFrom) &&
    Number.isFinite(usdBase) &&
    usdFrom > 0 &&
    usdBase > 0
  ) {
    return { rate: usdFrom / usdBase, source: 'dataset' };
  }
  return { rate: null, source: 'missing' };
}

/**
 * 构建从 `fromCurrency` 到 `baseCurrency` 的单周对数汇率收益率序列：
 * ln(FX_{from->base, t} / FX_{from->base, t-1}) = r_{from->USD, t} - r_{base->USD, t}
 */
export function buildFxLogReturnSeriesToBase(
  fromCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  dataset: ColdFactorsDataset,
): ReturnSeriesMap | null {
  if (fromCurrency === baseCurrency) return new Map();

  const fromMap =
    fromCurrency === 'USD'
      ? null
      : recordToReturnMap(dataset.fx_weekly_returns_usd?.[fromCurrency]);
  const baseMap =
    baseCurrency === 'USD'
      ? null
      : recordToReturnMap(dataset.fx_weekly_returns_usd?.[baseCurrency]);

  if (fromCurrency !== 'USD' && (!fromMap || fromMap.size === 0)) return null;
  if (baseCurrency !== 'USD' && (!baseMap || baseMap.size === 0)) return null;

  const out: ReturnSeriesMap = new Map();
  if (fromCurrency !== 'USD' && baseCurrency === 'USD') {
    return fromMap!;
  }
  if (fromCurrency === 'USD' && baseCurrency !== 'USD') {
    for (const [wk, rBaseUsd] of baseMap!.entries()) {
      out.set(wk, -rBaseUsd);
    }
    return out;
  }

  for (const [wk, rFromUsd] of fromMap!.entries()) {
    const rBaseUsd = baseMap!.get(wk);
    if (rBaseUsd !== undefined && Number.isFinite(rFromUsd) && Number.isFinite(rBaseUsd)) {
      out.set(wk, rFromUsd - rBaseUsd);
    }
  }
  return out.size > 0 ? out : null;
}

export interface LeaveOutThemeFactorBundle {
  themeId: string;
  factor: OrthogonalFactorResult;
  remainingTickers: string[];
  excludedOverlapTickers: string[];
  totalBasketTickers: number;
  coverageRatio: number;
  orthogonalBenchmark: string;
  pausedReason: 'none' | 'all_members_overlapped' | 'benchmark_missing' | 'insufficient_weeks';
}

export interface LoadedWindowData {
  mode: MarketDataMode;
  isSimulated: boolean;
  isStale: boolean;
  datasetGeneratedAt: string;
  windowWeeks: RollingWindowWeeks;
  sortedWeeks: string[];
  allowedWeeks: Set<string>;
  /** 原始本地币种单周对数收益率 */
  rawLocalReturnsByTicker: Record<string, ReturnSeriesMap>;
  /** 换算为本位币后的单周对数收益率（若缺汇率历史则为 null） */
  baseCurrencyReturnsByTicker: Record<string, ReturnSeriesMap | null>;
  /** 剥离本地大盘后的残差序列 */
  residualsByTicker: Record<string, ResidualSeriesResult>;
  /** 各标的对应的基准状态（基准缺失时 benchmarkMissing = true，暂停扣大盘联动但保留原始联动） */
  benchmarkStatusByTicker: Record<
    string,
    {
      region: string;
      benchmarkTicker: string | null;
      benchmarkMissing: boolean;
    }
  >;
  provenanceByTicker: Record<string, SeriesProvenance>;
  /** 全部参考池周频收益（用于动态剔除重叠成分后重算独立主题因子） */
  universeWeeklyReturns: Record<string, ReturnSeriesMap>;
  benchmarkWeeklyReturns: Record<string, ReturnSeriesMap>;
  dataset: ColdFactorsDataset;
}

/**
 * 同步读取指定模式（默认 `real`）与时间窗口的完整行情及来源审计快照。
 * 支持传入 `overrideDataset` 以便自动化测试确定性验证缺失/过期/断网分支。
 */
export function loadWindowDataSync(
  rawTickers: string[],
  windowWeeks: RollingWindowWeeks,
  options?: {
    mode?: MarketDataMode;
    baseCurrency?: CurrencyCode;
    overrideDataset?: ColdFactorsDataset;
    referenceNowIso?: string;
  },
): LoadedWindowData {
  const mode: MarketDataMode = options?.mode ?? 'real';
  const baseCurrency: CurrencyCode = options?.baseCurrency ?? 'CNY';
  const dataset = options?.overrideDataset ?? getDatasetSync(mode);
  const isSimulated = dataset.meta.is_simulated || dataset.meta.dataset_kind === 'demo';

  const nowMs = Date.parse(options?.referenceNowIso ?? new Date().toISOString());
  const genMs = Date.parse(dataset.meta.generated_at);
  const ageDays = Number.isFinite(nowMs) && Number.isFinite(genMs) ? (nowMs - genMs) / 86400000 : 0;
  const isStale = !isSimulated && ageDays > 14;

  const coldWindow = dataset.windows[String(windowWeeks)];
  const sortedWeeks = coldWindow
    ? [...coldWindow.weeks]
    : dataset.master_weeks.slice(-windowWeeks);
  const allowedWeeks = new Set(sortedWeeks);
  const minWeeks = MARKET_UNIVERSE.thresholds.min_valid_weeks;

  const universeWeeklyReturns: Record<string, ReturnSeriesMap> = {};
  for (const [sym, rec] of Object.entries(dataset.reference_weekly_returns)) {
    universeWeeklyReturns[sym] = recordToReturnMap(rec);
  }
  const benchmarkWeeklyReturns: Record<string, ReturnSeriesMap> = {};
  for (const [sym, rec] of Object.entries(dataset.benchmark_returns)) {
    benchmarkWeeklyReturns[sym] = recordToReturnMap(rec);
  }

  const rawLocalReturnsByTicker: Record<string, ReturnSeriesMap> = {};
  const baseCurrencyReturnsByTicker: Record<string, ReturnSeriesMap | null> = {};
  const residualsByTicker: Record<string, ResidualSeriesResult> = {};
  const benchmarkStatusByTicker: LoadedWindowData['benchmarkStatusByTicker'] = {};
  const provenanceByTicker: Record<string, SeriesProvenance> = {};

  for (const rawT of rawTickers) {
    const ticker = canonicalizeTicker(rawT);
    const { region, activeBenchmark } = resolveMarketConfig(ticker, dataset);
    const benchMap = activeBenchmark ? benchmarkWeeklyReturns[activeBenchmark] : undefined;
    const benchmarkMissing = !activeBenchmark || !benchMap || benchMap.size < minWeeks;

    benchmarkStatusByTicker[ticker] = {
      region,
      benchmarkTicker: benchmarkMissing ? null : activeBenchmark,
      benchmarkMissing,
    };

    // 1) Raw weekly returns + provenance
    if (Object.prototype.hasOwnProperty.call(dataset.reference_weekly_returns, ticker)) {
      rawLocalReturnsByTicker[ticker] = universeWeeklyReturns[ticker] ?? new Map();
      provenanceByTicker[ticker] = dataset.provenance[ticker] ?? {
        symbol: ticker,
        yahoo_symbol: toYahooSymbol(ticker),
        source: isSimulated ? 'synthetic_demo' : 'yahoo_finance_v8',
        is_simulated: isSimulated,
        status: (universeWeeklyReturns[ticker]?.size ?? 0) >= minWeeks ? 'ok' : 'insufficient_weeks',
        start_date: sortedWeeks[0] ?? null,
        end_date: sortedWeeks[sortedWeeks.length - 1] ?? null,
        updated_at: dataset.meta.generated_at,
        daily_points: 0,
        valid_single_weeks: universeWeeklyReturns[ticker]?.size ?? 0,
        latest_close: null,
        adjustment_basis: isSimulated ? 'synthetic' : 'adjclose',
        missing_reason: null,
      };
    } else if (!isSimulated && realHotStockCache.has(ticker)) {
      const hot = realHotStockCache.get(ticker)!;
      rawLocalReturnsByTicker[ticker] = hot.returns;
      provenanceByTicker[ticker] = hot.provenance;
    } else {
      rawLocalReturnsByTicker[ticker] = new Map();
      provenanceByTicker[ticker] = {
        symbol: ticker,
        yahoo_symbol: toYahooSymbol(ticker),
        source: 'unavailable',
        is_simulated: isSimulated,
        status: 'missing',
        start_date: null,
        end_date: null,
        updated_at: dataset.meta.generated_at,
        daily_points: 0,
        valid_single_weeks: 0,
        latest_close: null,
        adjustment_basis: 'none',
        missing_reason: isSimulated ? 'not_in_demo_universe' : 'not_in_real_cache',
      };
    }

    // 2) Base-currency return conversion (pauses cleanly to null if FX series missing)
    const assetCcy = inferAssetCurrency(ticker);
    if (assetCcy === baseCurrency) {
      baseCurrencyReturnsByTicker[ticker] = new Map(rawLocalReturnsByTicker[ticker]);
    } else {
      const fxSeries = buildFxLogReturnSeriesToBase(assetCcy, baseCurrency, dataset);
      if (!fxSeries || fxSeries.size < minWeeks) {
        baseCurrencyReturnsByTicker[ticker] = null;
      } else {
        baseCurrencyReturnsByTicker[ticker] = convertLogReturnsToBaseCurrency(
          rawLocalReturnsByTicker[ticker],
          fxSeries,
          false,
        );
      }
    }

    // 3) Market-stripped OLS residuals (pauses cleanly when benchmark is missing!)
    if (benchmarkMissing) {
      residualsByTicker[ticker] = {
        status: 'insufficient_data',
        validWeeks: 0,
        betaToBenchmark: null,
        rSquaredToBenchmark: null,
        residuals: new Map(),
      };
      continue;
    }

    const coldRes = coldWindow?.stock_residuals[ticker];
    if (coldRes && coldRes.benchmark === activeBenchmark) {
      residualsByTicker[ticker] = {
        status: coldRes.status,
        validWeeks: coldRes.valid_weeks,
        betaToBenchmark: coldRes.beta_to_benchmark,
        rSquaredToBenchmark: null,
        residuals: recordToReturnMap(coldRes.residuals),
      };
    } else {
      residualsByTicker[ticker] = extractBenchmarkResiduals(
        rawLocalReturnsByTicker[ticker],
        benchMap,
        allowedWeeks,
        minWeeks,
      );
    }
  }

  return {
    mode,
    isSimulated,
    isStale,
    datasetGeneratedAt: dataset.meta.generated_at,
    windowWeeks,
    sortedWeeks,
    allowedWeeks,
    rawLocalReturnsByTicker,
    baseCurrencyReturnsByTicker,
    residualsByTicker,
    benchmarkStatusByTicker,
    provenanceByTicker,
    universeWeeklyReturns,
    benchmarkWeeklyReturns,
    dataset,
  };
}

/**
 * 动态构建剔除自我重叠成分（Leave-Out）的正交化主题因子：
 * - 单股检验：excludedTickers = { targetTicker }
 * - 组合检验：excludedTickers = Set(portfolioActiveTickers)
 * 若剔除后剩余可用成分为 0，则暂停该主题的历史回归检验（`all_members_overlapped`）。
 */
export function buildLeaveOutThemeFactors(
  loaded: LoadedWindowData,
  excludedTickers: Set<string>,
): Record<string, LeaveOutThemeFactorBundle> {
  const minWeeks = MARKET_UNIVERSE.thresholds.min_valid_weeks;
  const canonicalExcluded = new Set([...excludedTickers].map(canonicalizeTicker));
  const result: Record<string, LeaveOutThemeFactorBundle> = {};

  for (const theme of MARKET_UNIVERSE.themes) {
    const leaveOut = computeLeaveOutBasketReturns(
      theme.tickers,
      loaded.universeWeeklyReturns,
      canonicalExcluded,
      loaded.sortedWeeks,
    );

    // Resolve orthogonal benchmark (with regional fallback if primary index lacks history)
    let orthoSym = theme.orthogonal_benchmark;
    if ((loaded.benchmarkWeeklyReturns[orthoSym]?.size ?? 0) < minWeeks) {
      for (const [reg, m] of Object.entries(MARKET_UNIVERSE.markets)) {
        if (m.benchmark === orthoSym && loaded.dataset.active_benchmarks[reg]) {
          orthoSym = loaded.dataset.active_benchmarks[reg]!;
          break;
        }
      }
    }
    const orthoBench = loaded.benchmarkWeeklyReturns[orthoSym];

    if (leaveOut.remainingIds.length === 0) {
      result[theme.id] = {
        themeId: theme.id,
        factor: {
          status: 'insufficient_data',
          validWeeks: 0,
          betaToBenchmark: null,
          factorReturns: new Map(),
        },
        remainingTickers: [],
        excludedOverlapTickers: leaveOut.excludedOverlapIds,
        totalBasketTickers: leaveOut.totalCount,
        coverageRatio: 0,
        orthogonalBenchmark: orthoSym,
        pausedReason: 'all_members_overlapped',
      };
      continue;
    }

    if (!orthoBench || orthoBench.size < minWeeks) {
      result[theme.id] = {
        themeId: theme.id,
        factor: {
          status: 'insufficient_data',
          validWeeks: 0,
          betaToBenchmark: null,
          factorReturns: new Map(),
        },
        remainingTickers: leaveOut.remainingIds,
        excludedOverlapTickers: leaveOut.excludedOverlapIds,
        totalBasketTickers: leaveOut.totalCount,
        coverageRatio: leaveOut.coverageRatio,
        orthogonalBenchmark: orthoSym,
        pausedReason: 'benchmark_missing',
      };
      continue;
    }

    const ortho = orthogonalizeFactor(leaveOut.returns, orthoBench, loaded.allowedWeeks, minWeeks);
    result[theme.id] = {
      themeId: theme.id,
      factor: ortho,
      remainingTickers: leaveOut.remainingIds,
      excludedOverlapTickers: leaveOut.excludedOverlapIds,
      totalBasketTickers: leaveOut.totalCount,
      coverageRatio: leaveOut.coverageRatio,
      orthogonalBenchmark: orthoSym,
      pausedReason: ortho.status === 'ok' ? 'none' : 'insufficient_weeks',
    };
  }

  return result;
}
