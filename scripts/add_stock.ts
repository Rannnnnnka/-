/**
 * Quick Add Security CLI (`npm run stock:add -- --code=0700 --exchange=HKEX`)
 *
 * Automates onboarding a new security with ZERO React or math code edits:
 * 1. Validates Exchange + Code (preserving HK leading zeros & mapping provider symbol)
 * 2. Looks up metadata via `YahooMarketDataAdapter` (records any failed fields & reasons)
 * 3. Fetches 1Y historical daily bars into `data/real_daily_cache.json`
 * 4. Adds security to `config/security_master.json` (making it searchable in the UI immediately)
 * 5. Reserves a `pending_review` placeholder in `config/economic_knowledge.json` if missing
 * 6. Recompiles `data/real_market_factors.json`
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CurrencyCode,
  ExchangeCode,
  MarketRegionCode,
  SecurityMasterFile,
  SecurityMasterRecord,
} from '../src/services/market_data/types.ts';
import {
  compileRealFactorsFromCache,
  runIncrementalMarketSync,
  type DailyPriceCacheFile,
} from '../src/services/market_data/sync_engine.ts';
import {
  buildInternalSecurityId,
  defaultYahooAdapter,
  formatCanonicalTicker,
  formatYahooSymbol,
} from '../src/services/market_data/yahoo_adapter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MASTER_PATH = path.join(ROOT, 'config', 'security_master.json');
const UNIVERSE_PATH = path.join(ROOT, 'config', 'market_universe.json');
const KNOWLEDGE_PATH = path.join(ROOT, 'config', 'economic_knowledge.json');
const CACHE_PATH = path.join(ROOT, 'data', 'real_daily_cache.json');
const FACTORS_PATH = path.join(ROOT, 'data', 'real_market_factors.json');

const EXCHANGE_META: Record<
  ExchangeCode,
  { region: MarketRegionCode; currency: CurrencyCode; country: string; market: { zh: string; en: string } }
> = {
  NASDAQ: { region: 'US', currency: 'USD', country: 'US', market: { zh: '美股', en: 'US' } },
  NYSE: { region: 'US', currency: 'USD', country: 'US', market: { zh: '美股', en: 'US' } },
  NYSEARCA: { region: 'US', currency: 'USD', country: 'US', market: { zh: '美股', en: 'US' } },
  TSE: { region: 'JP', currency: 'JPY', country: 'JP', market: { zh: '日股', en: 'Japan' } },
  HKEX: { region: 'HK', currency: 'HKD', country: 'HK', market: { zh: '港股', en: 'Hong Kong' } },
  SSE: { region: 'CN', currency: 'CNY', country: 'CN', market: { zh: 'A股', en: 'China A' } },
  SZSE: { region: 'CN', currency: 'CNY', country: 'CN', market: { zh: 'A股', en: 'China A' } },
};

function getFlag(argv: string[], key: string): string | null {
  const prefix = `--${key}=`;
  const found = argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : null;
}

async function main() {
  const argv = process.argv.slice(2);
  const rawCode = getFlag(argv, 'code');
  const rawExchange = (getFlag(argv, 'exchange') ?? '').toUpperCase() as ExchangeCode;
  const nameZhArg = getFlag(argv, 'name-zh');
  const nameEnArg = getFlag(argv, 'name-en');
  const sectorZhArg = getFlag(argv, 'sector-zh');
  const sectorEnArg = getFlag(argv, 'sector-en');

  if (!rawCode || !EXCHANGE_META[rawExchange]) {
    console.error(
      'Usage: npm run stock:add -- --code=<CODE> --exchange=<NASDAQ|NYSE|NYSEARCA|TSE|HKEX|SSE|SZSE> [--name-zh=...] [--name-en=...] [--sector-zh=...]',
    );
    process.exit(1);
  }

  const exMeta = EXCHANGE_META[rawExchange];
  const cleanCode = rawCode.toUpperCase().replace(/\.(SS|SH|SZ|HK|T)$/i, '');
  const normalizedCode =
    rawExchange === 'HKEX' && /^\d+$/.test(cleanCode) ? cleanCode.padStart(4, '0') : cleanCode;
  const internalId = buildInternalSecurityId(normalizedCode, rawExchange);
  const ticker = formatCanonicalTicker(normalizedCode, rawExchange);
  const yahooSym = formatYahooSymbol(normalizedCode, rawExchange);

  const failedFields: Array<{ field: string; reason: string }> = [];
  console.log(`[stock:add] Looking up ${internalId} (ticker=${ticker}, yahoo=${yahooSym})...`);

  const lookup = await defaultYahooAdapter.lookupSecurityMetadata(normalizedCode, rawExchange);
  if (!lookup.ok) {
    failedFields.push({ field: 'provider_metadata', reason: lookup.errorReason ?? 'lookup_failed' });
  }
  if (!sectorZhArg && !sectorEnArg) {
    failedFields.push({ field: 'sector', reason: 'not_provided_by_chart_api_pending_audit' });
  }

  const nameEn = nameEnArg || lookup.shortName || lookup.longName || ticker;
  const nameZh = nameZhArg || nameEn;

  const newRecord: SecurityMasterRecord = {
    internal_id: internalId,
    ticker,
    code: normalizedCode,
    exchange: rawExchange,
    provider_symbols: { yahoo: yahooSym },
    name: { zh: nameZh, en: nameEn },
    market: exMeta.market,
    region: exMeta.region,
    currency: lookup.currency ?? exMeta.currency,
    country: exMeta.country,
    sector: {
      zh: sectorZhArg || '待补充行业',
      en: sectorEnArg || 'Pending Sector Audit',
    },
    camp: { zh: '待补充主驱动', en: 'Pending Driver Audit' },
    asset_type: lookup.instrumentType,
    ipo_date: null,
    data_status: lookup.ok ? 'pending_fundamentals' : 'quote_unavailable',
    updated_at: new Date().toISOString().slice(0, 10),
  };

  // 1) Upsert into config/security_master.json
  const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8')) as SecurityMasterFile;
  const idx = master.securities.findIndex((s) => s.internal_id === internalId);
  if (idx >= 0) master.securities[idx] = { ...master.securities[idx], ...newRecord };
  else master.securities.push(newRecord);
  master.total_securities = master.securities.length;
  master.updated_at = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(MASTER_PATH, JSON.stringify(master, null, 2) + '\n', 'utf8');

  // 2) Ensure pending placeholder in config/economic_knowledge.json (never fabricates segments)
  const knowledge = JSON.parse(fs.readFileSync(KNOWLEDGE_PATH, 'utf8'));
  if (!knowledge.segments_by_ticker[ticker]) {
    knowledge.segments_by_ticker[ticker] = [];
    fs.writeFileSync(KNOWLEDGE_PATH, JSON.stringify(knowledge, null, 2) + '\n', 'utf8');
  }

  // 3) Sync daily history for this security and recompile real_market_factors.json
  const universe = JSON.parse(fs.readFileSync(UNIVERSE_PATH, 'utf8'));
  const cache: DailyPriceCacheFile = fs.existsSync(CACHE_PATH)
    ? JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'))
    : {
        schema_version: '1.0',
        dataset_kind: 'real',
        updated_at: new Date().toISOString(),
        provider_id: defaultYahooAdapter.providerId,
        stocks: {},
        benchmarks: {},
        fx: {},
      };

  const { nextCache, summary } = await runIncrementalMarketSync({
    provider: defaultYahooAdapter,
    cache,
    securities: master.securities,
    benchmarkDefs: [],
    fxCurrencies: [],
    targetTickers: new Set([ticker]),
    concurrency: 1,
    forceFull: true,
  });

  if (summary.failedNoCache > 0) {
    failedFields.push({ field: 'historical_quotes', reason: nextCache.stocks[ticker]?.last_error ?? 'fetch_failed' });
  }

  fs.writeFileSync(CACHE_PATH, JSON.stringify(nextCache, null, 2) + '\n', 'utf8');
  const compiled = compileRealFactorsFromCache({
    cache: nextCache,
    securities: master.securities,
    universe,
  });
  fs.writeFileSync(FACTORS_PATH, JSON.stringify(compiled, null, 2) + '\n', 'utf8');

  console.log(`[stock:add] Registered ${internalId} (${ticker}) -> ${nameEn}`);
  console.log(`[stock:add] Daily bars cached: ${nextCache.stocks[ticker]?.bars.length ?? 0}`);
  console.log(
    `[stock:add] Pending/failed fields (${failedFields.length}):`,
    failedFields.length > 0 ? failedFields : 'none',
  );
}

main().catch((err) => {
  console.error('[stock:add] Fatal error:', err);
  process.exit(1);
});
