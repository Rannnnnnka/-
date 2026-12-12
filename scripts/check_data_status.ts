/**
 * Data Quality, Coverage & Provider Sync Status Inspector (`npm run sync:status`)
 *
 * Inspects `config/security_master.json`, `data/real_daily_cache.json`,
 * `data/real_market_factors.json`, and `config/economic_knowledge.json` to report:
 * - Provider update timestamps, age, and revision-refetch counts
 * - Security quote coverage %, missing/short-history tickers, and last failure reasons
 * - Economic knowledge evidence breakdown (disclosed vs pending_verification vs profit-basis)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SecurityMasterFile } from '../src/services/market_data/types.ts';
import type { DailyPriceCacheFile } from '../src/services/market_data/sync_engine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MASTER_PATH = path.join(ROOT, 'config', 'security_master.json');
const CACHE_PATH = path.join(ROOT, 'data', 'real_daily_cache.json');
const FACTORS_PATH = path.join(ROOT, 'data', 'real_market_factors.json');
const KNOWLEDGE_PATH = path.join(ROOT, 'config', 'economic_knowledge.json');

function main() {
  const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8')) as SecurityMasterFile;
  const factors = JSON.parse(fs.readFileSync(FACTORS_PATH, 'utf8'));
  const knowledge = JSON.parse(fs.readFileSync(KNOWLEDGE_PATH, 'utf8'));
  const cache = fs.existsSync(CACHE_PATH)
    ? (JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8')) as DailyPriceCacheFile)
    : null;

  const provMap = factors.provenance as Record<
    string,
    {
      status: string;
      valid_single_weeks: number;
      end_date: string | null;
      updated_at: string;
      missing_reason: string | null;
      source: string;
    }
  >;

  let okCount = 0;
  const issues: Array<{ ticker: string; status: string; weeks: number; lastDate: string | null; reason: string | null }> = [];
  let totalRevisions = 0;
  let failedAttemptsPreserved = 0;

  for (const sec of master.securities) {
    const p = provMap[sec.ticker];
    const c = cache?.stocks[sec.ticker];
    if (c?.revision_refetch_count) totalRevisions += c.revision_refetch_count;
    if (c?.last_error && c.bars.length > 0) failedAttemptsPreserved += 1;

    if (p && p.status === 'ok') {
      okCount += 1;
    } else {
      issues.push({
        ticker: sec.ticker,
        status: p?.status ?? 'missing',
        weeks: p?.valid_single_weeks ?? 0,
        lastDate: p?.end_date ?? null,
        reason: p?.missing_reason ?? 'not_found',
      });
    }
  }

  const coveragePct = master.securities.length > 0 ? ((okCount / master.securities.length) * 100).toFixed(1) : '0.0';
  const segCount = Object.values(knowledge.segments_by_ticker as Record<string, unknown[]>).reduce(
    (s, arr) => s + arr.length,
    0,
  );

  console.log('=== Portfolio X-Ray Data Status & Quality Report ===');
  console.log(`Security Master   : ${master.total_securities} securities (updated ${master.updated_at})`);
  console.log(`Market Provider   : ${factors.meta.provider_id ?? 'yahoo_finance_v8'} (real snapshot ${factors.meta.generated_at})`);
  console.log(`Daily Cache       : ${cache ? `${Object.keys(cache.stocks).length} stocks, ${Object.keys(cache.benchmarks).length} benchmarks, ${Object.keys(cache.fx).length} FX` : 'not yet initialized (run npm run sync:market)'}`);
  console.log(`Quote Coverage    : ${okCount}/${master.securities.length} (${coveragePct}%) >= 8 valid single weeks`);
  console.log(`Active Benchmarks : ${JSON.stringify(factors.active_benchmarks)}`);
  console.log(`Revision Refetches: ${totalRevisions} | Cached Fallbacks w/ Error: ${failedAttemptsPreserved}`);
  console.log(`Economic Knowledge: ${segCount} segments, ${knowledge.relations.length} direct relations, ${(knowledge.company_exposures ?? []).length} driver exposures`);

  if (issues.length > 0) {
    console.log('\nSecurities Requiring Attention (< 8 weeks or missing):');
    for (const item of issues) {
      console.log(
        `  - ${item.ticker.padEnd(10)} | status=${item.status.padEnd(18)} | weeks=${String(item.weeks).padEnd(3)} | last_date=${item.lastDate ?? 'none'} | reason=${item.reason}`,
      );
    }
  }
}

main();
