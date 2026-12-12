/**
 * Incremental Market Data Sync CLI (`npm run sync:market`)
 *
 * Usage:
 *   npm run sync:market                       # Incremental sync of all securities in security_master.json
 *   npm run sync:market -- --ticker=NVDA      # Sync a single security (plus benchmarks & FX)
 *   npm run sync:market -- --tickers=NVDA,0700.HK --force-full
 *   npm run sync:market -- --concurrency=4
 *
 * Strictly isolated to REAL market data (`data/real_daily_cache.json` -> `data/real_market_factors.json`).
 * Preserves last valid cached snapshot on network/rate-limit failure.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CurrencyCode,
  MarketRegionCode,
  SecurityMasterFile,
} from '../src/services/market_data/types.ts';
import {
  compileRealFactorsFromCache,
  runIncrementalMarketSync,
  type DailyPriceCacheFile,
} from '../src/services/market_data/sync_engine.ts';
import { defaultYahooAdapter } from '../src/services/market_data/yahoo_adapter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MASTER_PATH = path.join(ROOT, 'config', 'security_master.json');
const UNIVERSE_PATH = path.join(ROOT, 'config', 'market_universe.json');
const DAILY_CACHE_PATH = path.join(ROOT, 'data', 'real_daily_cache.json');
const REAL_FACTORS_PATH = path.join(ROOT, 'data', 'real_market_factors.json');

function parseArgs(argv: string[]) {
  let targetTickers: Set<string> | null = null;
  let forceFull = false;
  let concurrency = 4;

  for (const arg of argv) {
    if (arg === '--force-full') {
      forceFull = true;
    } else if (arg.startsWith('--ticker=')) {
      const val = arg.slice('--ticker='.length).trim();
      if (val) targetTickers = new Set([val.toUpperCase()]);
    } else if (arg.startsWith('--tickers=')) {
      const vals = arg
        .slice('--tickers='.length)
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (vals.length > 0) targetTickers = new Set(vals);
    } else if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (Number.isFinite(n) && n >= 1 && n <= 12) concurrency = Math.floor(n);
    }
  }
  return { targetTickers, forceFull, concurrency };
}

function loadExistingCache(): DailyPriceCacheFile {
  if (fs.existsSync(DAILY_CACHE_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(DAILY_CACHE_PATH, 'utf8')) as DailyPriceCacheFile;
    } catch {
      /* fall through to empty cache */
    }
  }
  return {
    schema_version: '1.0',
    dataset_kind: 'real',
    updated_at: new Date().toISOString(),
    provider_id: defaultYahooAdapter.providerId,
    stocks: {},
    benchmarks: {},
    fx: {},
  };
}

async function main() {
  const { targetTickers, forceFull, concurrency } = parseArgs(process.argv.slice(2));
  const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8')) as SecurityMasterFile;
  const universe = JSON.parse(fs.readFileSync(UNIVERSE_PATH, 'utf8'));
  const cache = loadExistingCache();

  // Collect all configured benchmarks (primary + fallback)
  const benchmarkDefs: Array<{ symbol: string; region: MarketRegionCode }> = [];
  for (const [region, m] of Object.entries(
    universe.markets as Record<string, { benchmark: string; fallback_benchmark: string | null }>,
  )) {
    benchmarkDefs.push({ symbol: m.benchmark, region: region as MarketRegionCode });
    if (m.fallback_benchmark) {
      benchmarkDefs.push({ symbol: m.fallback_benchmark, region: region as MarketRegionCode });
    }
  }

  // Ensure XBI (rate-sensitive theme constituent) is also synced if referenced by themes
  const masterByTicker = new Set(master.securities.map((s) => s.ticker));
  const extraThemeSecurities = [];
  for (const th of universe.themes as Array<{ tickers: string[] }>) {
    for (const tk of th.tickers) {
      if (!masterByTicker.has(tk)) {
        extraThemeSecurities.push({
          internal_id: `NYSEARCA:${tk}`,
          ticker: tk,
          code: tk,
          exchange: 'NYSEARCA' as const,
          provider_symbols: { yahoo: tk },
          name: { zh: tk, en: tk },
          market: { zh: '美股', en: 'US' },
          region: 'US' as const,
          currency: 'USD' as const,
          country: 'US',
          sector: { zh: '主题参照 ETF', en: 'Theme Reference ETF' },
          camp: { zh: '主题参照', en: 'Theme Reference' },
          asset_type: 'etf' as const,
          ipo_date: null,
          data_status: 'verified' as const,
          updated_at: new Date().toISOString().slice(0, 10),
        });
      }
    }
  }

  const allSecurities = [...master.securities, ...extraThemeSecurities];
  const fxCurrencies: CurrencyCode[] = ['JPY', 'HKD', 'CNY'];

  console.log(
    `[sync:market] Starting ${forceFull ? 'FULL' : 'INCREMENTAL'} sync via ${defaultYahooAdapter.providerId} (concurrency=${concurrency}, targets=${targetTickers ? [...targetTickers].join(',') : `ALL(${allSecurities.length})`})...`,
  );

  const { nextCache, summary } = await runIncrementalMarketSync({
    provider: defaultYahooAdapter,
    cache,
    securities: allSecurities,
    benchmarkDefs,
    fxCurrencies,
    targetTickers,
    concurrency,
    forceFull,
  });

  fs.mkdirSync(path.dirname(DAILY_CACHE_PATH), { recursive: true });
  fs.writeFileSync(DAILY_CACHE_PATH, JSON.stringify(nextCache, null, 2) + '\n', 'utf8');

  const compiledFactors = compileRealFactorsFromCache({
    cache: nextCache,
    securities: allSecurities,
    universe,
  });
  fs.writeFileSync(REAL_FACTORS_PATH, JSON.stringify(compiledFactors, null, 2) + '\n', 'utf8');

  const meta = compiledFactors.meta as {
    ok_stock_count: number;
    reference_stock_count: number;
    master_weeks_count: number;
  };
  console.log(
    `[sync:market] Done in ${(summary.durationMs / 1000).toFixed(2)}s | synced=${summary.syncedStocks} (initial=${summary.fullInitial}, incremental=${summary.incrementalOk}, revision_refetch=${summary.revisionRefetches}, failed_preserved=${summary.failedPreserved}, failed_no_cache=${summary.failedNoCache}) | valid_stocks=${meta.ok_stock_count}/${meta.reference_stock_count} | weeks=${meta.master_weeks_count}`,
  );
}

main().catch((err) => {
  console.error('[sync:market] Fatal error:', err);
  process.exit(1);
});
