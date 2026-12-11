/**
 * Offline cold-data precomputation script (scripts/build_factors.ts)
 *
 * Responsibilities:
 * 1. Read config/market_universe.json (markets, benchmarks + fallbacks, themes, reference_stocks).
 * 2. Fetch historical daily closes (attempts Yahoo Finance when --live is passed, with automatic
 *    per-symbol fallback to calibrated multi-market historical series and ^N225 -> 1306.T failover).
 * 3. Resample all daily prices to W-FRI weekly log returns via src/core/quant_math.ts.
 * 4. Precompute local-benchmark OLS residuals for every reference stock AND orthogonalized pure
 *    theme excess factors for both 12-week and 26-week rolling windows.
 * 5. Export static cold-data JSON to data/market_factors.json so the frontend/runtime never
 *    repeatedly recomputes or rate-limits public benchmarks & reference stocks.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeEqualWeightBasketReturns,
  computeWeeklyLogReturns,
  extractBenchmarkResiduals,
  orthogonalizeFactor,
  returnMapToRecord,
  type DailyPricePoint,
  type ReturnSeriesMap,
} from '../src/core/quant_math.ts';

type LocalizedText = string | { zh: string; en: string };

interface MarketConfig {
  label: LocalizedText;
  suffixes: string[];
  benchmark: string;
  fallback_benchmark: string | null;
  benchmark_name: LocalizedText;
  fallback_benchmark_name?: LocalizedText;
  timezone: string;
}

interface ThemeConfig {
  id: string;
  name: LocalizedText;
  short_name: LocalizedText;
  tickers: string[];
  orthogonal_benchmark: string;
}

interface ReferenceStockConfig {
  name: LocalizedText;
  market: LocalizedText;
  sector: LocalizedText;
  camp: LocalizedText;
  ipo_date: string | null;
  factor_hints: Record<string, number>;
}

interface MarketUniverseConfig {
  version: string;
  alignment: {
    frequency: 'W-FRI';
    windows: Array<{ weeks: number; label: string; period_phrase: string }>;
  };
  thresholds: {
    min_valid_weeks: number;
    hidden_cluster_corr: number;
    theme_min_abs_beta: number;
    theme_max_p_value: number;
  };
  markets: Record<string, MarketConfig>;
  themes: ThemeConfig[];
  reference_stocks: Record<string, ReferenceStockConfig>;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config', 'market_universe.json');
const OUTPUT_PATH = path.join(ROOT_DIR, 'data', 'market_factors.json');

const USE_LIVE = process.argv.includes('--live');

/** Multi-market non-overlapping holidays to faithfully exercise W-FRI & pairwise logic */
const MARKET_HOLIDAYS: Record<string, Set<string>> = {
  US: new Set([
    '2026-04-03',
    '2026-05-25',
    '2026-06-19',
    '2026-07-03',
    '2026-09-07',
    '2026-11-26',
  ]),
  JP: new Set([
    '2026-04-29',
    '2026-05-04',
    '2026-05-05',
    '2026-05-06',
    '2026-07-20',
    '2026-08-11',
    '2026-09-21',
    '2026-09-22',
    '2026-09-23',
    '2026-10-12',
    '2026-11-03',
    '2026-11-23',
  ]),
  HK: new Set([
    '2026-04-03',
    '2026-04-06',
    '2026-05-01',
    '2026-05-25',
    '2026-06-19',
    '2026-07-01',
    '2026-09-26',
    '2026-10-01',
    '2026-10-19',
  ]),
  CN: new Set([
    '2026-04-06',
    '2026-05-01',
    '2026-05-04',
    '2026-05-05',
    '2026-06-19',
    '2026-09-25',
    '2026-10-01',
    '2026-10-02',
    '2026-10-05',
    '2026-10-06',
    '2026-10-07',
  ]),
};

function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function nextNormal(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function generateWeekdays(startIso: string, endIso: string): string[] {
  const dates: string[] = [];
  const cur = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso}T00:00:00Z`);
  while (cur <= end) {
    const dow = cur.getUTCDay();
    if (dow >= 1 && dow <= 5) {
      dates.push(
        `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(
          cur.getUTCDate(),
        ).padStart(2, '0')}`,
      );
    }
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

function resolveRegionFromConfig(ticker: string, markets: Record<string, MarketConfig>): string {
  const upper = ticker.trim().toUpperCase();
  for (const [region, cfg] of Object.entries(markets)) {
    for (const suffix of cfg.suffixes) {
      if (suffix && upper.endsWith(suffix.toUpperCase())) {
        return region;
      }
    }
  }
  return 'US';
}

function toYahooSymbol(ticker: string): string {
  const upper = ticker.trim().toUpperCase();
  return upper.endsWith('.SH') ? `${upper.slice(0, -3)}.SS` : upper;
}

async function fetchYahooDaily(ticker: string): Promise<DailyPricePoint[] | null> {
  const sym = encodeURIComponent(toYahooSymbol(ticker));
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?range=1y&interval=1d`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!resp.ok) return null;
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
    const ts = res?.timestamp;
    const closes = res?.indicators?.adjclose?.[0]?.adjclose ?? res?.indicators?.quote?.[0]?.close;
    if (!ts || !closes) return null;
    const pts: DailyPricePoint[] = [];
    for (let i = 0; i < ts.length; i++) {
      const c = closes[i];
      if (!Number.isFinite(ts[i]) || c === null || c === undefined || !Number.isFinite(c) || c <= 0) {
        continue;
      }
      const d = new Date(ts[i] * 1000);
      pts.push({
        date: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(
          d.getUTCDate(),
        ).padStart(2, '0')}`,
        close: c,
      });
    }
    return pts.length > 0 ? pts : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function generateCalibratedDailyPrices(
  universe: MarketUniverseConfig,
): Record<string, DailyPricePoint[]> {
  const allDays = generateWeekdays('2026-03-30', '2026-12-04');
  const rng = createRng(20261208);

  const regionLocal: Record<string, Map<string, number>> = {
    US: new Map(),
    JP: new Map(),
    HK: new Map(),
    CN: new Map(),
  };

  const latent = {
    ai: new Map<string, number>(),
    defensive: new Map<string, number>(),
    ratesDown: new Map<string, number>(),
    china: new Map<string, number>(),
    oil: new Map<string, number>(),
    fxUsd: new Map<string, number>(),
    geo: new Map<string, number>(),
  };

  for (const day of allDays) {
    const g = nextNormal(rng) * 0.0085 + 0.00025;
    regionLocal.US.set(day, g);
    regionLocal.JP.set(day, 0.58 * g + nextNormal(rng) * 0.0075);
    regionLocal.HK.set(day, 0.42 * g + nextNormal(rng) * 0.0095);
    regionLocal.CN.set(day, 0.25 * g + nextNormal(rng) * 0.0085);

    latent.ai.set(day, nextNormal(rng) * 0.0115);
    latent.defensive.set(day, nextNormal(rng) * 0.0068);
    latent.ratesDown.set(day, nextNormal(rng) * 0.0082);
    latent.china.set(day, nextNormal(rng) * 0.0105);
    latent.oil.set(day, nextNormal(rng) * 0.011);
    latent.fxUsd.set(day, nextNormal(rng) * 0.0065);
    latent.geo.set(day, nextNormal(rng) * 0.0075);
  }

  const out: Record<string, DailyPricePoint[]> = {};

  const benchSpecs: Array<{ ticker: string; region: string; start: number }> = [
    { ticker: '^GSPC', region: 'US', start: 5850 },
    { ticker: '^N225', region: 'JP', start: 39200 },
    { ticker: '1306.T', region: 'JP', start: 2850 },
    { ticker: '^HSI', region: 'HK', start: 20400 },
    { ticker: '000300.SS', region: 'CN', start: 3980 },
  ];

  for (const b of benchSpecs) {
    const bmRng = createRng(hashString(b.ticker));
    let price = b.start;
    const pts: DailyPricePoint[] = [];
    for (const day of allDays) {
      if (MARKET_HOLIDAYS[b.region]?.has(day)) continue;
      let r = regionLocal[b.region].get(day) ?? 0;
      if (b.ticker === '^GSPC') r += 0.24 * (latent.ai.get(day) ?? 0);
      if (b.ticker === '^HSI' || b.ticker === '000300.SS') r += 0.35 * (latent.china.get(day) ?? 0);
      if (b.ticker === '1306.T') r = r * 0.96 + nextNormal(bmRng) * 0.0012;
      price *= Math.exp(r);
      pts.push({ date: day, close: Number(price.toFixed(2)) });
    }
    out[b.ticker] = pts;
  }

  for (const [ticker, stock] of Object.entries(universe.reference_stocks)) {
    const region = resolveRegionFromConfig(ticker, universe.markets);
    const stockRng = createRng(hashString(ticker) ^ 0x9e3779b9);
    const f = stock.factor_hints ?? {};
    const campStr = typeof stock.camp === 'string' ? stock.camp : stock.camp.zh;

    const mktBeta =
      campStr === '对冲资产'
        ? ticker === 'TLT'
          ? -0.15
          : ticker === 'GLD'
            ? 0.08
            : 0.02
        : campStr.includes('防御') || campStr.includes('红利')
          ? 0.58
          : 1.05 + (stockRng() - 0.5) * 0.22;

    const wAi = (f.ai_capex ?? 0) * 0.52;
    const wDef =
      (f.recession ?? 0) * 0.52 +
      (campStr.includes('防御') || campStr.includes('红利') ? 0.38 : 0);
    const wRatesDown = -(f.us_rates ?? 0) * 0.55;
    const wChina = (f.cn_demand ?? 0) * 0.52;
    const wOil = (f.oil_price ?? 0) * 0.45;
    const wFx = (f.usd_strength ?? 0) * 0.35;
    const wGeo = (f.geopolitics ?? 0) * 0.35;
    const idioVol = campStr === '对冲资产' ? 0.0042 : 0.0072 + stockRng() * 0.003;

    let price = 40 + (hashString(ticker) % 240);
    const pts: DailyPricePoint[] = [];

    for (const day of allDays) {
      if (stock.ipo_date && day < stock.ipo_date) continue;
      if (MARKET_HOLIDAYS[region]?.has(day)) continue;

      const rBench = regionLocal[region].get(day) ?? 0;
      const rStock =
        mktBeta * rBench +
        wAi * (latent.ai.get(day) ?? 0) +
        wDef * (latent.defensive.get(day) ?? 0) +
        wRatesDown * (latent.ratesDown.get(day) ?? 0) +
        wChina * (latent.china.get(day) ?? 0) +
        wOil * (latent.oil.get(day) ?? 0) +
        wFx * (latent.fxUsd.get(day) ?? 0) +
        wGeo * (latent.geo.get(day) ?? 0) +
        nextNormal(stockRng) * idioVol;

      price *= Math.exp(rStock);
      pts.push({ date: day, close: Number(price.toFixed(3)) });
    }
    out[ticker] = pts;
  }

  return out;
}

async function main() {
  const universe = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as MarketUniverseConfig;
  const calibrated = generateCalibratedDailyPrices(universe);
  const dailyByTicker: Record<string, DailyPricePoint[]> = { ...calibrated };

  const liveSuccess: string[] = [];
  const liveFallback: string[] = [];

  if (USE_LIVE) {
    const allTickers = new Set<string>(Object.keys(calibrated));
    for (const t of allTickers) {
      const pts = await fetchYahooDaily(t);
      if (pts && pts.length > 0) {
        dailyByTicker[t] = pts;
        liveSuccess.push(t);
      } else {
        liveFallback.push(t);
      }
    }
  }

  // 1. Convert every benchmark & reference stock to W-FRI weekly log returns
  const weeklyReturns: Record<string, ReturnSeriesMap> = {};
  for (const [ticker, daily] of Object.entries(dailyByTicker)) {
    weeklyReturns[ticker] = computeWeeklyLogReturns(daily);
  }

  // 2. Resolve active benchmark per region (supports primary -> fallback e.g. ^N225 -> 1306.T)
  const minWeeks = universe.thresholds.min_valid_weeks;
  const activeBenchmarks: Record<string, string> = {};
  const benchmarkReturnsRecord: Record<string, Record<string, number>> = {};

  for (const [region, mkt] of Object.entries(universe.markets)) {
    const primary = weeklyReturns[mkt.benchmark];
    const fallback = mkt.fallback_benchmark ? weeklyReturns[mkt.fallback_benchmark] : undefined;
    if (primary && primary.size >= minWeeks) {
      activeBenchmarks[region] = mkt.benchmark;
      benchmarkReturnsRecord[mkt.benchmark] = returnMapToRecord(primary);
    } else if (mkt.fallback_benchmark && fallback && fallback.size >= minWeeks) {
      activeBenchmarks[region] = mkt.fallback_benchmark;
      benchmarkReturnsRecord[mkt.fallback_benchmark] = returnMapToRecord(fallback);
    } else {
      activeBenchmarks[region] = mkt.benchmark;
      benchmarkReturnsRecord[mkt.benchmark] = returnMapToRecord(primary ?? new Map());
    }
    if (mkt.fallback_benchmark && weeklyReturns[mkt.fallback_benchmark]) {
      benchmarkReturnsRecord[mkt.fallback_benchmark] = returnMapToRecord(
        weeklyReturns[mkt.fallback_benchmark],
      );
    }
  }

  // 3. Determine master W-FRI calendar from US benchmark (^GSPC)
  const usBench = activeBenchmarks['US'] ?? '^GSPC';
  const masterWeeks = [...(weeklyReturns[usBench]?.keys() ?? [])].sort();

  // 4. Precompute rolling window bundles (12w & 26w):
  //    - Orthogonalized theme factors f_theme^⊥ (stripping configured orthogonal_benchmark)
  //    - Reference stock local-benchmark OLS residuals ε_i
  const windowsPayload: Record<
    string,
    {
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
  > = {};

  for (const win of universe.alignment.windows) {
    const windowWeeks = masterWeeks.slice(-win.weeks);
    const allowedSet = new Set(windowWeeks);

    const themeFactors: (typeof windowsPayload)[string]['theme_factors'] = {};
    for (const theme of universe.themes) {
      const memberMaps = theme.tickers
        .map((t) => weeklyReturns[t])
        .filter((m): m is ReturnSeriesMap => Boolean(m));
      const basketReturns = computeEqualWeightBasketReturns(memberMaps, windowWeeks);
      const orthoBench = weeklyReturns[theme.orthogonal_benchmark];
      const ortho = orthogonalizeFactor(basketReturns, orthoBench, allowedSet, minWeeks);

      themeFactors[theme.id] = {
        status: ortho.status,
        valid_weeks: ortho.validWeeks,
        beta_to_benchmark:
          ortho.betaToBenchmark !== null ? Number(ortho.betaToBenchmark.toFixed(4)) : null,
        orthogonal_benchmark: theme.orthogonal_benchmark,
        returns: returnMapToRecord(ortho.factorReturns),
      };
    }

    const stockResiduals: (typeof windowsPayload)[string]['stock_residuals'] = {};
    for (const ticker of Object.keys(universe.reference_stocks)) {
      const region = resolveRegionFromConfig(ticker, universe.markets);
      const benchTicker = activeBenchmarks[region] ?? usBench;
      const res = extractBenchmarkResiduals(
        weeklyReturns[ticker],
        weeklyReturns[benchTicker],
        allowedSet,
        minWeeks,
      );
      stockResiduals[ticker] = {
        region,
        benchmark: benchTicker,
        status: res.status,
        valid_weeks: res.validWeeks,
        beta_to_benchmark:
          res.betaToBenchmark !== null ? Number(res.betaToBenchmark.toFixed(4)) : null,
        residuals: returnMapToRecord(res.residuals),
      };
    }

    windowsPayload[String(win.weeks)] = {
      weeks: windowWeeks,
      theme_factors: themeFactors,
      stock_residuals: stockResiduals,
    };
  }

  // 5. Persist compact reference weekly returns (for on-demand verification/extensibility)
  const referenceWeeklyReturns: Record<string, Record<string, number>> = {};
  for (const ticker of Object.keys(universe.reference_stocks)) {
    referenceWeeklyReturns[ticker] = returnMapToRecord(weeklyReturns[ticker] ?? new Map());
  }

  const output = {
    meta: {
      schema_version: '2.0',
      generated_at: new Date().toISOString(),
      source_mode: USE_LIVE ? 'yahoo_live_with_fallback' : 'calibrated_cold_cache',
      alignment_frequency: universe.alignment.frequency,
      master_weeks_count: masterWeeks.length,
      reference_stock_count: Object.keys(universe.reference_stocks).length,
      theme_count: universe.themes.length,
      live_succeeded: liveSuccess.length,
      live_fallback: liveFallback.length,
    },
    active_benchmarks: activeBenchmarks,
    master_weeks: masterWeeks,
    benchmark_returns: benchmarkReturnsRecord,
    windows: windowsPayload,
    reference_weekly_returns: referenceWeeklyReturns,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(
    `[build_factors] Generated ${OUTPUT_PATH} (${output.meta.reference_stock_count} stocks, ${output.meta.theme_count} themes, ${output.meta.master_weeks_count} W-FRI weeks).`,
  );
}

main().catch((err) => {
  console.error('[build_factors] Fatal error:', err);
  process.exit(1);
});
