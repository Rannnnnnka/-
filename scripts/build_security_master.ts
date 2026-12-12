/**
 * Security Master Builder (scripts/build_security_master.ts)
 *
 * Migrates the existing 54-stock universe (`src/data/portfolio_data_v3.json` +
 * `config/market_universe.json`) into a single canonical Security Master file:
 *   `config/security_master.json`
 *
 * Every security gets:
 * - Stable `internal_id` = `${exchange}:${code}` (e.g. `NASDAQ:NVDA`, `HKEX:0700`, `SSE:600519`)
 * - Preserved HK leading zeros (`0700`, `0005`, `0883`, `0941`)
 * - Explicit vendor mappings (`provider_symbols.yahoo`)
 * - Bilingual name/market/sector/camp, currency, country, asset_type, data_status, updated_at
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CurrencyCode,
  ExchangeCode,
  MarketRegionCode,
  SecurityAssetType,
  SecurityMasterFile,
  SecurityMasterRecord,
} from '../src/services/market_data/types.ts';
import {
  buildInternalSecurityId,
  formatCanonicalTicker,
  formatYahooSymbol,
} from '../src/services/market_data/yahoo_adapter.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const V3_PATH = path.join(ROOT, 'src', 'data', 'portfolio_data_v3.json');
const UNIVERSE_PATH = path.join(ROOT, 'config', 'market_universe.json');
const KNOWLEDGE_PATH = path.join(ROOT, 'config', 'economic_knowledge.json');
const OUTPUT_PATH = path.join(ROOT, 'config', 'security_master.json');

const US_EXCHANGE_MAP: Record<string, { exchange: ExchangeCode; type: SecurityAssetType }> = {
  NVDA: { exchange: 'NASDAQ', type: 'equity' },
  TSM: { exchange: 'NYSE', type: 'adr' },
  AVGO: { exchange: 'NASDAQ', type: 'equity' },
  AMD: { exchange: 'NASDAQ', type: 'equity' },
  ANT: { exchange: 'NASDAQ', type: 'equity' },
  MSFT: { exchange: 'NASDAQ', type: 'equity' },
  GOOGL: { exchange: 'NASDAQ', type: 'equity' },
  AMZN: { exchange: 'NASDAQ', type: 'equity' },
  META: { exchange: 'NASDAQ', type: 'equity' },
  AAPL: { exchange: 'NASDAQ', type: 'equity' },
  ORCL: { exchange: 'NYSE', type: 'equity' },
  TSLA: { exchange: 'NASDAQ', type: 'equity' },
  SPCX: { exchange: 'NASDAQ', type: 'equity' },
  VST: { exchange: 'NYSE', type: 'equity' },
  CEG: { exchange: 'NASDAQ', type: 'equity' },
  VRT: { exchange: 'NYSE', type: 'equity' },
  ETN: { exchange: 'NYSE', type: 'equity' },
  FCX: { exchange: 'NYSE', type: 'equity' },
  WMT: { exchange: 'NYSE', type: 'equity' },
  COST: { exchange: 'NASDAQ', type: 'equity' },
  KO: { exchange: 'NYSE', type: 'equity' },
  MCD: { exchange: 'NYSE', type: 'equity' },
  V: { exchange: 'NYSE', type: 'equity' },
  JPM: { exchange: 'NYSE', type: 'equity' },
  XOM: { exchange: 'NYSE', type: 'equity' },
  CAT: { exchange: 'NYSE', type: 'equity' },
  LLY: { exchange: 'NYSE', type: 'equity' },
  UNH: { exchange: 'NYSE', type: 'equity' },
  LMT: { exchange: 'NYSE', type: 'equity' },
  TLT: { exchange: 'NASDAQ', type: 'etf' },
  GLD: { exchange: 'NYSEARCA', type: 'etf' },
  SHV: { exchange: 'NASDAQ', type: 'etf' },
  XBI: { exchange: 'NYSEARCA', type: 'etf' },
};

function inferExchangeAndRegion(ticker: string): {
  code: string;
  exchange: ExchangeCode;
  region: MarketRegionCode;
  currency: CurrencyCode;
  country: string;
  assetType: SecurityAssetType;
} {
  const up = ticker.trim().toUpperCase();
  if (up.endsWith('.T')) {
    return {
      code: up.slice(0, -2),
      exchange: 'TSE',
      region: 'JP',
      currency: 'JPY',
      country: 'JP',
      assetType: 'equity',
    };
  }
  if (up.endsWith('.HK')) {
    const rawCode = up.slice(0, -3);
    return {
      code: /^\d+$/.test(rawCode) ? rawCode.padStart(4, '0') : rawCode,
      exchange: 'HKEX',
      region: 'HK',
      currency: 'HKD',
      country: 'HK',
      assetType: 'equity',
    };
  }
  if (up.endsWith('.SH') || up.endsWith('.SS')) {
    return {
      code: up.slice(0, -3),
      exchange: 'SSE',
      region: 'CN',
      currency: 'CNY',
      country: 'CN',
      assetType: 'equity',
    };
  }
  if (up.endsWith('.SZ')) {
    return {
      code: up.slice(0, -3),
      exchange: 'SZSE',
      region: 'CN',
      currency: 'CNY',
      country: 'CN',
      assetType: 'equity',
    };
  }
  const usMeta = US_EXCHANGE_MAP[up] ?? { exchange: 'NASDAQ' as ExchangeCode, type: 'equity' as SecurityAssetType };
  return {
    code: up,
    exchange: usMeta.exchange,
    region: 'US',
    currency: 'USD',
    country: 'US',
    assetType: usMeta.type,
  };
}

function main() {
  const rawV3 = JSON.parse(fs.readFileSync(V3_PATH, 'utf8'));
  const rawUniverse = JSON.parse(fs.readFileSync(UNIVERSE_PATH, 'utf8'));
  const rawKnowledge = fs.existsSync(KNOWLEDGE_PATH)
    ? JSON.parse(fs.readFileSync(KNOWLEDGE_PATH, 'utf8'))
    : { segments_by_ticker: {} };

  const today = new Date().toISOString().slice(0, 10);
  const seenInternalIds = new Set<string>();
  const securities: SecurityMasterRecord[] = [];

  for (const a of rawV3.assets as Array<{
    ticker: string;
    name: string;
    market: string;
    gics_sector: string;
    true_camp: string;
    factors: Record<string, number>;
  }>) {
    const info = inferExchangeAndRegion(a.ticker);
    const internalId = buildInternalSecurityId(info.code, info.exchange);
    if (seenInternalIds.has(internalId)) {
      throw new Error(`Duplicate internal_id detected: ${internalId}`);
    }
    seenInternalIds.add(internalId);

    const ref = rawUniverse.reference_stocks[a.ticker];
    const segs = rawKnowledge.segments_by_ticker?.[a.ticker] ?? [];
    const hasDisclosed = segs.some((s: { evidence_type: string }) => s.evidence_type === 'disclosed_fact');
    const hasPending = segs.some((s: { evidence_type: string }) => s.evidence_type === 'pending_verification');

    securities.push({
      internal_id: internalId,
      ticker: formatCanonicalTicker(info.code, info.exchange),
      code: info.code,
      exchange: info.exchange,
      provider_symbols: {
        yahoo: formatYahooSymbol(info.code, info.exchange),
      },
      name: ref?.name ?? { zh: a.name, en: a.name },
      market: ref?.market ?? { zh: a.market, en: info.region },
      region: info.region,
      currency: info.currency,
      country: info.country,
      sector: ref?.sector ?? { zh: a.gics_sector, en: a.gics_sector },
      camp: ref?.camp ?? { zh: a.true_camp, en: a.true_camp },
      asset_type: info.assetType,
      ipo_date: ref?.ipo_date ?? null,
      data_status: hasDisclosed && !hasPending ? 'verified' : 'partial',
      updated_at: today,
      factors: a.factors,
    });
  }

  const out: SecurityMasterFile = {
    schema_version: '1.0',
    updated_at: today,
    total_securities: securities.length,
    securities,
  };

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(
    `[build_security_master] Wrote ${OUTPUT_PATH} (${securities.length} securities across US/JP/HK/CN).`,
  );
}

main();
