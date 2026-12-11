/**
 * 热数据加载层（src/services/data_loader.ts）
 *
 * 职责边界：
 * 1. 零延迟加载离线预计算生成的冷数据 data/market_factors.json（包含大盘基准、正交化主题因子与参考股票池残差）。
 * 2. 当用户输入或持有的标的「不在」冷数据池中时，仅针对该单只标的按需拉取历史行情并重采样对齐至周频，
 *    避免批量拉取触发数据源限流，并保证页面秒级响应。
 * 3. 若按需拉取失败、网络异常或新股上市不足 8 周，安全返回 insufficient_data 状态，绝不抛出未捕获异常。
 */

import rawUniverse from '@config/market_universe.json';
import rawColdFactors from '@data/market_factors.json';
import { pickText, type Lang, type LocalizedText } from '@/i18n';
import {
  computeWeeklyLogReturns,
  extractBenchmarkResiduals,
  recordToReturnMap,
  type DailyPricePoint,
  type OrthogonalFactorResult,
  type ResidualSeriesResult,
  type ReturnSeriesMap,
} from '@/core/quant_math';

export type RollingWindowWeeks = 12 | 26;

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

interface ColdWindowPayload {
  weeks: string[];
  theme_factors: Record<
    string,
    {
      status: 'ok' | 'insufficient_data';
      valid_weeks: number;
      beta_to_benchmark: number | null;
      orthogonal_benchmark: string;
      returns: Record<string, number>;
    }
  >;
  stock_residuals: Record<
    string,
    {
      region: string;
      benchmark: string;
      status: 'ok' | 'insufficient_data';
      valid_weeks: number;
      beta_to_benchmark: number | null;
      residuals: Record<string, number>;
    }
  >;
}

interface ColdFactorsFile {
  meta: {
    schema_version: string;
    generated_at: string;
    source_mode: string;
    alignment_frequency: string;
    master_weeks_count: number;
    reference_stock_count: number;
    theme_count: number;
  };
  active_benchmarks: Record<string, string>;
  master_weeks: string[];
  benchmark_returns: Record<string, Record<string, number>>;
  windows: Record<string, ColdWindowPayload>;
  reference_weekly_returns: Record<string, Record<string, number>>;
}

export const MARKET_UNIVERSE = rawUniverse as MarketUniverseConfig;
const COLD_DATA = rawColdFactors as ColdFactorsFile;

/** 按需拉取的单只非池内标的周频收益率缓存（热数据缓存） */
const hotWeeklyReturnsCache = new Map<string, ReturnSeriesMap | null>();

/**
 * 严格按 config/market_universe.json 的后缀规则解析市场区域与基准配置
 */
export function resolveMarketConfig(ticker: string): {
  region: string;
  market: MarketDefinition;
  activeBenchmark: string;
} {
  const upper = ticker.trim().toUpperCase();
  for (const [region, cfg] of Object.entries(MARKET_UNIVERSE.markets)) {
    for (const suffix of cfg.suffixes) {
      if (suffix && upper.endsWith(suffix.toUpperCase())) {
        return {
          region,
          market: cfg,
          activeBenchmark: COLD_DATA.active_benchmarks[region] ?? cfg.benchmark,
        };
      }
    }
  }
  const us = MARKET_UNIVERSE.markets['US'];
  return {
    region: 'US',
    market: us,
    activeBenchmark: COLD_DATA.active_benchmarks['US'] ?? us.benchmark,
  };
}

function toYahooSymbol(ticker: string): string {
  const upper = ticker.trim().toUpperCase();
  return upper.endsWith('.SH') ? `${upper.slice(0, -3)}.SS` : upper;
}

/** 从双语配置池读取股票名称/行业/市场/阵营，缺失时回退原始值 */
export function getLocalizedStockField(
  ticker: string,
  field: 'name' | 'market' | 'sector' | 'camp',
  fallback: string,
  lang: Lang,
): string {
  const entry = MARKET_UNIVERSE.reference_stocks[ticker];
  if (!entry) return fallback;
  return pickText(entry[field], lang) || fallback;
}

/** 根据市场分组 key（美股/A股/日股/港股/全球对冲）返回本地化标签 */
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

/** 判断某代码是否已在离线冷数据预计算池中 */
export function isInColdPool(ticker: string): boolean {
  return Object.prototype.hasOwnProperty.call(COLD_DATA.reference_weekly_returns, ticker);
}

/**
 * 按需拉取单只未预计算标的的近 1 年日线并转换为 W-FRI 周频对数收益率。
 * 仅在持仓包含冷数据池之外的股票时触发。
 */
export async function fetchSingleHotStockReturns(
  ticker: string,
  timeoutMs = 7000,
): Promise<ReturnSeriesMap | null> {
  if (hotWeeklyReturnsCache.has(ticker)) {
    return hotWeeklyReturnsCache.get(ticker) ?? null;
  }

  const sym = encodeURIComponent(toYahooSymbol(ticker));
  const url = `/api/yf/v8/finance/chart/${sym}?range=1y&interval=1d`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      hotWeeklyReturnsCache.set(ticker, null);
      return null;
    }
    const json = (await resp.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            adjclose?: Array<{ adjclose?: Array<number | null> }>;
            quote?: Array<{ close?: Array<number | null> }>;
          };
        }>;
      };
    };
    const res = json.chart?.result?.[0];
    const timestamps = res?.timestamp;
    const closes = res?.indicators?.adjclose?.[0]?.adjclose ?? res?.indicators?.quote?.[0]?.close;
    if (!timestamps || !closes || timestamps.length === 0) {
      hotWeeklyReturnsCache.set(ticker, null);
      return null;
    }

    const daily: DailyPricePoint[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const val = closes[i];
      if (!Number.isFinite(ts) || val === null || val === undefined || !Number.isFinite(val) || val <= 0) {
        continue;
      }
      const d = new Date(ts * 1000);
      daily.push({
        date: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
          d.getUTCDate(),
        ).padStart(2, '0')}`,
        close: val,
      });
    }

    const weekly = computeWeeklyLogReturns(daily);
    const result = weekly.size > 0 ? weekly : null;
    hotWeeklyReturnsCache.set(ticker, result);
    return result;
  } catch {
    hotWeeklyReturnsCache.set(ticker, null);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface LoadedWindowData {
  windowWeeks: RollingWindowWeeks;
  sortedWeeks: string[];
  allowedWeeks: Set<string>;
  orthogonalFactorsById: Record<string, OrthogonalFactorResult>;
  residualsByTicker: Record<string, ResidualSeriesResult>;
  hotFetchedTickers: string[];
  coldMeta: ColdFactorsFile['meta'];
}

/**
 * 同步读取冷数据 + 已缓存的热数据（供界面首屏零延迟渲染）
 */
export function loadWindowDataSync(
  tickers: string[],
  windowWeeks: RollingWindowWeeks,
): LoadedWindowData {
  const coldWindow = COLD_DATA.windows[String(windowWeeks)];
  const sortedWeeks = coldWindow ? [...coldWindow.weeks] : [];
  const allowedWeeks = new Set(sortedWeeks);
  const minWeeks = MARKET_UNIVERSE.thresholds.min_valid_weeks;

  const orthogonalFactorsById: Record<string, OrthogonalFactorResult> = {};
  if (coldWindow) {
    for (const [themeId, tf] of Object.entries(coldWindow.theme_factors)) {
      orthogonalFactorsById[themeId] = {
        status: tf.status,
        validWeeks: tf.valid_weeks,
        betaToBenchmark: tf.beta_to_benchmark,
        factorReturns: recordToReturnMap(tf.returns),
      };
    }
  }

  const residualsByTicker: Record<string, ResidualSeriesResult> = {};
  const hotFetchedTickers: string[] = [];

  for (const ticker of tickers) {
    // 优先命中离线冷数据池（O(1) 读取，无需重新回归大盘）
    const coldRes = coldWindow?.stock_residuals[ticker];
    if (coldRes) {
      residualsByTicker[ticker] = {
        status: coldRes.status,
        validWeeks: coldRes.valid_weeks,
        betaToBenchmark: coldRes.beta_to_benchmark,
        rSquaredToBenchmark: null,
        residuals: recordToReturnMap(coldRes.residuals),
      };
      continue;
    }

    // 非池内标的：使用热缓存周频收益与冷数据中的本地大盘基准对齐计算
    const hotReturns = hotWeeklyReturnsCache.get(ticker);
    if (hotReturns) {
      hotFetchedTickers.push(ticker);
      const { activeBenchmark } = resolveMarketConfig(ticker);
      const benchReturns = recordToReturnMap(COLD_DATA.benchmark_returns[activeBenchmark]);
      residualsByTicker[ticker] = extractBenchmarkResiduals(
        hotReturns,
        benchReturns,
        allowedWeeks,
        minWeeks,
      );
    } else {
      residualsByTicker[ticker] = {
        status: 'insufficient_data',
        validWeeks: 0,
        betaToBenchmark: null,
        rSquaredToBenchmark: null,
        residuals: new Map(),
      };
    }
  }

  return {
    windowWeeks,
    sortedWeeks,
    allowedWeeks,
    orthogonalFactorsById,
    residualsByTicker,
    hotFetchedTickers,
    coldMeta: COLD_DATA.meta,
  };
}

/**
 * 异步确保所有不在冷数据池中的持仓标的完成按需拉取
 */
export async function ensureHotStocksLoaded(tickers: string[]): Promise<boolean> {
  const missing = tickers.filter((t) => !isInColdPool(t) && !hotWeeklyReturnsCache.has(t));
  if (missing.length === 0) return false;
  await Promise.all(missing.map((t) => fetchSingleHotStockReturns(t)));
  return true;
}
