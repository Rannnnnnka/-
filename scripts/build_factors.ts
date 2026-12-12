/**
 * Isolated Cold-Data Builder (scripts/build_factors.ts)
 *
 * Strict isolation between Demo and Real pipelines:
 * - `--demo`: Generates deterministic simulated multi-market series -> `data/demo_market_factors.json`
 *   (explicitly tagged `dataset_kind: "demo"`, `is_simulated: true`).
 * - `--real`: Fetches ONLY real historical daily prices & FX rates from Yahoo Finance -> `data/real_market_factors.json`
 *   (explicitly tagged `dataset_kind: "real"`, `is_simulated: false`).
 *   NEVER fills failed or missing symbols with synthetic/random data! Records per-symbol provenance,
 *   date range, adjustment basis (`adjclose` vs `unadjusted_close`), valid week count, and `missing_reason`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeEqualWeightBasketReturns,
  computeWeeklyLogReturns,
  extractBenchmarkResiduals,
  orthogonalizeFactor,
  resampleToWeeklyFriday,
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
    windows: Array<{ weeks: number; label: LocalizedText; period_phrase: LocalizedText }>;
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config', 'market_universe.json');

const MODE: 'demo' | 'real' = process.argv.includes('--real') ? 'real' : 'demo';
const OUTPUT_PATH = path.join(
  ROOT_DIR,
  'data',
  MODE === 'real' ? 'real_market_factors.json' : 'demo_market_factors.json',
);

/** FX pairs quoted as USD per 1 unit of local currency */
const FX_YAHOO_SYMBOLS: Record<string, { yahoo: string; invert: boolean; demoSpotUsd: number }> = {
  JPY: { yahoo: 'JPYUSD=X', invert: false, demoSpotUsd: 0.0066 },
  HKD: { yahoo: 'HKDUSD=X', invert: false, demoSpotUsd: 0.1285 },
  CNY: { yahoo: 'CNYUSD=X', invert: false, demoSpotUsd: 0.138 },
};

const MARKET_HOLIDAYS: Record<string, Set<string>> = {
  US: new Set(['2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26']),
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

async function fetchYahooDailyReal(
  ticker: string,
  overrideYahooSym?: string,
  invertPrice = false,
): Promise<{
  points: DailyPricePoint[];
  basis: 'adjclose' | 'unadjusted_close' | 'none';
  errorReason: string | null;
}> {
  const ySym = overrideYahooSym ?? toYahooSymbol(ticker);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ySym,
  )}?range=1y&interval=1d`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!resp.ok) {
      return { points: [], basis: 'none', errorReason: `http_${resp.status}` };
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
        error?: { code?: string; description?: string };
      };
    };
    const res = json.chart?.result?.[0];
    const ts = res?.timestamp;
    const adj = res?.indicators?.adjclose?.[0]?.adjclose;
    const raw = res?.indicators?.quote?.[0]?.close;
    const useAdj = Array.isArray(adj) && adj.some((v) => v !== null && Number.isFinite(v));
    const closes = useAdj ? adj! : raw;
    if (!ts || !closes || ts.length === 0) {
      return {
        points: [],
        basis: 'none',
        errorReason: json.chart?.error?.code ?? 'empty_series',
      };
    }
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
        close: invertPrice ? 1 / c : c,
      });
    }
    if (pts.length === 0) {
      return { points: [], basis: 'none', errorReason: 'no_valid_positive_closes' };
    }
    return {
      points: pts,
      basis: useAdj ? 'adjclose' : 'unadjusted_close',
      errorReason: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'network_error';
    return { points: [], basis: 'none', errorReason: msg.slice(0, 80) };
  } finally {
    clearTimeout(timer);
  }
}

function generateDemoDailyPrices(universe: MarketUniverseConfig): {
  prices: Record<string, DailyPricePoint[]>;
  fxUsdPerUnit: Record<string, DailyPricePoint[]>;
} {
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

  const prices: Record<string, DailyPricePoint[]> = {};
  const benchSpecs: Array<{ ticker: string; region: string; start: number }> = [
    { ticker: '^GSPC', region: 'US', start: 5850 },
    { ticker: '^N225', region: 'JP', start: 39200 },
    { ticker: '1306.T', region: 'JP', start: 2850 },
    { ticker: '^HSI', region: 'HK', start: 20400 },
    { ticker: '000300.SS', region: 'CN', start: 3980 },
    { ticker: '510300.SS', region: 'CN', start: 3.98 },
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
      if (b.ticker === '1306.T' || b.ticker === '510300.SS') {
        r = r * 0.98 + nextNormal(bmRng) * 0.0008;
      }
      price *= Math.exp(r);
      pts.push({ date: day, close: Number(price.toFixed(2)) });
    }
    prices[b.ticker] = pts;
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
    prices[ticker] = pts;
  }

  // Simulated FX series (USD per 1 unit of foreign currency)
  const fxUsdPerUnit: Record<string, DailyPricePoint[]> = {};
  for (const [ccy, spec] of Object.entries(FX_YAHOO_SYMBOLS)) {
    const fxRng = createRng(hashString(`FX_${ccy}`));
    let spot = spec.demoSpotUsd;
    const pts: DailyPricePoint[] = [];
    for (const day of allDays) {
      // When USD strengthens (latent.fxUsd > 0), USD per 1 foreign unit falls
      const sensitivity = ccy === 'JPY' ? -0.65 : ccy === 'CNY' ? -0.22 : -0.02;
      const r = sensitivity * (latent.fxUsd.get(day) ?? 0) + nextNormal(fxRng) * 0.0018;
      spot *= Math.exp(r);
      pts.push({ date: day, close: Number(spot.toFixed(6)) });
    }
    fxUsdPerUnit[ccy] = pts;
  }

  return { prices, fxUsdPerUnit };
}

function buildProvenance(
  symbol: string,
  yahooSymbol: string,
  daily: DailyPricePoint[],
  weeklyReturns: ReturnSeriesMap,
  minWeeks: number,
  isSimulated: boolean,
  basis: SeriesProvenance['adjustment_basis'],
  missingReason: string | null,
  nowIso: string,
): SeriesProvenance {
  const sorted = [...daily].sort((a, b) => (a.date < b.date ? -1 : 1));
  const weeklyCloses = resampleToWeeklyFriday(daily);
  const latestClose =
    weeklyCloses.length > 0 ? weeklyCloses[weeklyCloses.length - 1].close : null;

  let status: SeriesProvenance['status'] = 'ok';
  let reason = missingReason;
  if (daily.length === 0 || weeklyReturns.size === 0) {
    status = 'missing';
    reason = reason ?? 'no_weekly_returns';
  } else if (weeklyReturns.size < minWeeks) {
    status = 'insufficient_weeks';
    reason = reason ?? `only_${weeklyReturns.size}_single_weeks`;
  }

  return {
    symbol,
    yahoo_symbol: yahooSymbol,
    source: isSimulated ? 'synthetic_demo' : daily.length > 0 ? 'yahoo_finance_v8' : 'unavailable',
    is_simulated: isSimulated,
    status,
    start_date: sorted[0]?.date ?? null,
    end_date: sorted[sorted.length - 1]?.date ?? null,
    updated_at: nowIso,
    daily_points: daily.length,
    valid_single_weeks: weeklyReturns.size,
    latest_close: latestClose,
    adjustment_basis: isSimulated ? 'synthetic' : daily.length > 0 ? basis : 'none',
    missing_reason: status === 'ok' ? null : reason,
  };
}

async function main() {
  const nowIso = new Date().toISOString();
  const universe = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as MarketUniverseConfig;
  const minWeeks = universe.thresholds.min_valid_weeks;

  const allBenchmarks: string[] = [];
  for (const m of Object.values(universe.markets)) {
    allBenchmarks.push(m.benchmark);
    if (m.fallback_benchmark) allBenchmarks.push(m.fallback_benchmark);
  }
  const allStockTickers = Object.keys(universe.reference_stocks);
  const allPriceSymbols = [...new Set([...allBenchmarks, ...allStockTickers])];

  const dailyByTicker: Record<string, DailyPricePoint[]> = {};
  const fxDailyUsdPerUnit: Record<string, DailyPricePoint[]> = {};
  const provenance: Record<string, SeriesProvenance> = {};
  const fxProvenance: Record<string, SeriesProvenance> = {};

  if (MODE === 'demo') {
    const demo = generateDemoDailyPrices(universe);
    for (const sym of allPriceSymbols) {
      const pts = demo.prices[sym] ?? [];
      dailyByTicker[sym] = pts;
      const wk = computeWeeklyLogReturns(pts);
      provenance[sym] = buildProvenance(
        sym,
        toYahooSymbol(sym),
        pts,
        wk,
        minWeeks,
        true,
        'synthetic',
        null,
        nowIso,
      );
    }
    for (const [ccy, spec] of Object.entries(FX_YAHOO_SYMBOLS)) {
      const pts = demo.fxUsdPerUnit[ccy] ?? [];
      fxDailyUsdPerUnit[ccy] = pts;
      const wk = computeWeeklyLogReturns(pts);
      fxProvenance[ccy] = buildProvenance(
        `FX:${ccy}USD`,
        spec.yahoo,
        pts,
        wk,
        minWeeks,
        true,
        'synthetic',
        null,
        nowIso,
      );
    }
  } else {
    // STRICT REAL MODE: Fetch ONLY real Yahoo Finance series; NEVER backfill with random data!
    const CONCURRENCY = 6;
    for (let i = 0; i < allPriceSymbols.length; i += CONCURRENCY) {
      const batch = allPriceSymbols.slice(i, i + CONCURRENCY);
      const resBatch = await Promise.all(
        batch.map(async (sym) => ({ sym, res: await fetchYahooDailyReal(sym) })),
      );
      for (const { sym, res } of resBatch) {
        dailyByTicker[sym] = res.points;
        const wk = computeWeeklyLogReturns(res.points);
        provenance[sym] = buildProvenance(
          sym,
          toYahooSymbol(sym),
          res.points,
          wk,
          minWeeks,
          false,
          res.basis,
          res.errorReason,
          nowIso,
        );
      }
    }

    for (const [ccy, spec] of Object.entries(FX_YAHOO_SYMBOLS)) {
      const res = await fetchYahooDailyReal(`FX:${ccy}USD`, spec.yahoo, spec.invert);
      fxDailyUsdPerUnit[ccy] = res.points;
      const wk = computeWeeklyLogReturns(res.points);
      fxProvenance[ccy] = buildProvenance(
        `FX:${ccy}USD`,
        spec.yahoo,
        res.points,
        wk,
        minWeeks,
        false,
        res.basis,
        res.errorReason,
        nowIso,
      );
    }
  }

  // Weekly single-week log returns
  const weeklyReturns: Record<string, ReturnSeriesMap> = {};
  for (const [sym, daily] of Object.entries(dailyByTicker)) {
    weeklyReturns[sym] = computeWeeklyLogReturns(daily);
  }
  const fxWeeklyReturnsUsd: Record<string, Record<string, number>> = { USD: {} };
  const fxSpotUsdPerUnit: Record<string, number | null> = { USD: 1.0 };
  for (const [ccy, daily] of Object.entries(fxDailyUsdPerUnit)) {
    const wkMap = computeWeeklyLogReturns(daily);
    fxWeeklyReturnsUsd[ccy] = returnMapToRecord(wkMap);
    const closes = resampleToWeeklyFriday(daily);
    fxSpotUsdPerUnit[ccy] = closes.length > 0 ? closes[closes.length - 1].close : null;
  }

  // Active benchmark resolution (does NOT fabricate benchmark if both primary & fallback are missing)
  const activeBenchmarks: Record<string, string | null> = {};
  const benchmarkReturnsRecord: Record<string, Record<string, number>> = {};

  for (const [region, mkt] of Object.entries(universe.markets)) {
    const primary = weeklyReturns[mkt.benchmark];
    const fallback = mkt.fallback_benchmark ? weeklyReturns[mkt.fallback_benchmark] : undefined;
    if (primary && primary.size >= minWeeks) {
      activeBenchmarks[region] = mkt.benchmark;
    } else if (mkt.fallback_benchmark && fallback && fallback.size >= minWeeks) {
      activeBenchmarks[region] = mkt.fallback_benchmark;
    } else {
      activeBenchmarks[region] = null;
    }
    if (primary && primary.size > 0) {
      benchmarkReturnsRecord[mkt.benchmark] = returnMapToRecord(primary);
    }
    if (mkt.fallback_benchmark && fallback && fallback.size > 0) {
      benchmarkReturnsRecord[mkt.fallback_benchmark] = returnMapToRecord(fallback);
    }
  }

  // Master W-FRI calendar from available series
  const weekSet = new Set<string>();
  const usBenchSym = activeBenchmarks['US'] ?? '^GSPC';
  if (weeklyReturns[usBenchSym] && weeklyReturns[usBenchSym].size > 0) {
    for (const w of weeklyReturns[usBenchSym].keys()) weekSet.add(w);
  } else {
    for (const map of Object.values(weeklyReturns)) {
      for (const w of map.keys()) weekSet.add(w);
    }
  }
  const masterWeeks = [...weekSet].sort();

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
          available_tickers: string[];
          missing_tickers: string[];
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
  > = {};

  for (const win of universe.alignment.windows) {
    const windowWeeks = masterWeeks.slice(-win.weeks);
    const allowedSet = new Set(windowWeeks);

    const themeFactors: (typeof windowsPayload)[string]['theme_factors'] = {};
    for (const theme of universe.themes) {
      const availableTickers = theme.tickers.filter(
        (t) => (weeklyReturns[t]?.size ?? 0) >= minWeeks,
      );
      const missingTickers = theme.tickers.filter((t) => !availableTickers.includes(t));
      const memberMaps = availableTickers.map((t) => weeklyReturns[t]!);
      const basketReturns = computeEqualWeightBasketReturns(memberMaps, windowWeeks);
      let orthoBenchSym = theme.orthogonal_benchmark;
      if ((weeklyReturns[orthoBenchSym]?.size ?? 0) < minWeeks) {
        for (const [reg, m] of Object.entries(universe.markets)) {
          if (m.benchmark === orthoBenchSym && activeBenchmarks[reg]) {
            orthoBenchSym = activeBenchmarks[reg]!;
            break;
          }
        }
      }
      const orthoBench = weeklyReturns[orthoBenchSym];
      const ortho = orthogonalizeFactor(basketReturns, orthoBench, allowedSet, minWeeks);

      themeFactors[theme.id] = {
        status: availableTickers.length > 0 ? ortho.status : 'insufficient_data',
        valid_weeks: ortho.validWeeks,
        beta_to_benchmark:
          ortho.betaToBenchmark !== null ? Number(ortho.betaToBenchmark.toFixed(4)) : null,
        orthogonal_benchmark: orthoBenchSym,
        available_tickers: availableTickers,
        missing_tickers: missingTickers,
        returns: availableTickers.length > 0 ? returnMapToRecord(ortho.factorReturns) : {},
      };
    }

    const stockResiduals: (typeof windowsPayload)[string]['stock_residuals'] = {};
    for (const ticker of allStockTickers) {
      const region = resolveRegionFromConfig(ticker, universe.markets);
      const benchTicker = activeBenchmarks[region];
      const res = benchTicker
        ? extractBenchmarkResiduals(
            weeklyReturns[ticker],
            weeklyReturns[benchTicker],
            allowedSet,
            minWeeks,
          )
        : {
            status: 'insufficient_data' as const,
            validWeeks: 0,
            betaToBenchmark: null,
            rSquaredToBenchmark: null,
            residuals: new Map<string, number>(),
          };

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

  const referenceWeeklyReturns: Record<string, Record<string, number>> = {};
  for (const ticker of allStockTickers) {
    referenceWeeklyReturns[ticker] = returnMapToRecord(weeklyReturns[ticker] ?? new Map());
  }

  const okStocks = allStockTickers.filter((t) => provenance[t]?.status === 'ok').length;
  const missingStocks = allStockTickers.filter((t) => provenance[t]?.status !== 'ok').length;

  const output = {
    meta: {
      schema_version: '3.0',
      dataset_kind: MODE,
      is_simulated: MODE === 'demo',
      generated_at: nowIso,
      alignment_frequency: universe.alignment.frequency,
      master_weeks_count: masterWeeks.length,
      reference_stock_count: allStockTickers.length,
      ok_stock_count: okStocks,
      missing_or_short_stock_count: missingStocks,
      theme_count: universe.themes.length,
    },
    provenance,
    fx_provenance: fxProvenance,
    fx_spot_usd_per_unit: fxSpotUsdPerUnit,
    fx_weekly_returns_usd: fxWeeklyReturnsUsd,
    active_benchmarks: activeBenchmarks,
    master_weeks: masterWeeks,
    benchmark_returns: benchmarkReturnsRecord,
    windows: windowsPayload,
    reference_weekly_returns: referenceWeeklyReturns,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(
    `[build_factors:${MODE}] Wrote ${OUTPUT_PATH} (simulated=${output.meta.is_simulated}, ok=${okStocks}/${allStockTickers.length}, weeks=${masterWeeks.length}).`,
  );
}

main().catch((err) => {
  console.error('[build_factors] Fatal error:', err);
  process.exit(1);
});
