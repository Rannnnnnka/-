/**
 * Data Architecture Upgrade Verification & Scale Benchmark Suite
 * (scripts/verify_data_architecture.ts)
 *
 * Covers all 12 acceptance criteria in Section 十一:
 *  1. US/JP/CN/HK Exchange+Code identification & HK leading-zero preservation
 *  2. Adding a new stock requires zero React or quant_math edits
 *  3. Repeated incremental sync deduplicates cleanly & auto-refetches on split/dividend revision
 *  4. Provider HTTP 429 / failure preserves last valid real snapshot + records date & error reason
 *  5. New security without economic relations still participates in concentration/FX/history while showing unknown
 *  6. Real mode never backfills missing quotes with simulated prices
 *  7. Swapping provider adapter (MockAlternativeProvider) works with zero math/engine changes
 *  8. Direct commercial relations AND 1-hop derived shared drivers coexist with zero double counting
 *  9. Atomic CSV import validation catches duplicates, invalid shares, unknown tickers, bad dates & missing sources
 * 10. 500 & 1,000 security scale benchmarks (search, index load, active-portfolio driver derivation)
 * 11. zh/en switch hits language-independent snapshot cache with identical numeric results
 * 12. Presets, scenarios, trade simulator & ETF look-through remain intact (paired with verify_revamp.ts)
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  SecurityMasterRegistry,
  createSecurityMasterRecord,
  securityMasterRegistry,
} from '@/data/security_master';
import {
  exportSecuritiesToCsv,
  validateAndPreviewCsvImport,
} from '@/lib/csv_io';
import {
  ECONOMIC_KNOWLEDGE,
  buildPortfolioDiagnosticSnapshot,
  clearDiagnosticSnapshotCache,
  deriveSharedDriversForPortfolio,
  type ActiveHolding,
  type CompanyExposureRecord,
} from '@/lib/portfolio_engine';
import { translateDiagnosticSnapshot } from '@/presenters/text_translator';
import {
  canonicalizeTicker,
  ensureMarketDatasetLoaded,
  getDatasetSync,
} from '@/services/data_loader';
import {
  compileRealFactorsFromCache,
  mergeAndCheckRevision,
  runIncrementalMarketSync,
  syncOneSeriesEntry,
  type DailyPriceCacheFile,
} from '@/services/market_data/sync_engine';
import type {
  CurrencyCode,
  ExchangeCode,
  MarketDataProvider,
  MarketRegionCode,
  MarketSeriesResponse,
  SecurityMasterRecord,
  SecurityMetadataLookupResult,
  UnifiedDailyBar,
} from '@/services/market_data/types';
import {
  buildInternalSecurityId,
  formatCanonicalTicker,
  formatYahooSymbol,
} from '@/services/market_data/yahoo_adapter';

await ensureMarketDatasetLoaded('real');
await ensureMarketDatasetLoaded('demo');

let passed = 0;
async function check(label: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS [${passed.toString().padStart(2, '0')}] ${label}`);
}

console.log('\n=== Portfolio X-Ray Data Architecture Verification Suite ===\n');

// ----------------------------------------------------------------------------
// 1. Exchange + Code Recognition & HK Leading-Zero Preservation
// ----------------------------------------------------------------------------
await check('Criterion 01: US/JP/CN/HK Exchange+Code recognition, HK leading zeros preserved, cross-exchange collision safe', () => {
  assert.equal(buildInternalSecurityId('700', 'HKEX'), 'HKEX:0700');
  assert.equal(formatCanonicalTicker('700', 'HKEX'), '0700.HK');
  assert.equal(formatYahooSymbol('0005', 'HKEX'), '0005.HK');
  assert.equal(canonicalizeTicker('700.HK'), '0700.HK');
  assert.equal(canonicalizeTicker('HKEX:0700'), '0700.HK');
  assert.equal(canonicalizeTicker('600519.SS'), '600519.SH');
  assert.equal(canonicalizeTicker('SSE:600519'), '600519.SH');
  assert.equal(canonicalizeTicker('TSE:6857'), '6857.T');
  assert.equal(canonicalizeTicker('NASDAQ:NVDA'), 'NVDA');

  // Same local numeric code on different exchanges produces distinct internal_ids
  assert.notEqual(buildInternalSecurityId('0005', 'HKEX'), buildInternalSecurityId('0005', 'SZSE'));
});

// ----------------------------------------------------------------------------
// 2 & 5. Adding a New Security Requires Zero Code Changes & Handles Missing Economic Relations
// ----------------------------------------------------------------------------
await check('Criteria 02 & 05: Adding a new stock via Security Master needs zero code changes; missing economic links stay unknown (not zero risk)', () => {
  const freshRec = createSecurityMasterRecord({
    code: '0005',
    exchange: 'HKEX',
    nameZh: '汇丰测试',
    nameEn: 'HSBC Test',
    sectorZh: '金融',
    sectorEn: 'Financials',
  });
  // Verify distinct custom stock onboarding
  const customBrandNew = createSecurityMasterRecord({
    code: '9999',
    exchange: 'TSE',
    nameZh: '测试新日股',
    nameEn: 'Test New JP Equity',
    sectorZh: '工业',
    sectorEn: 'Industrials',
  });
  securityMasterRegistry.upsert(customBrandNew);
  assert.ok(securityMasterRegistry.resolve('TSE:9999'));
  assert.ok(securityMasterRegistry.search('Test New JP').some((r) => r.ticker === '9999.T'));

  const snap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: '9999.T', amount: 10000 },
    ],
    { scenarioId: 'ai_capex_slowdown', bypassCache: true },
  );
  // Participates in concentration (N = 2.0) and currency inference (JPY), while missing economic data is `unknown`!
  assert.ok(Math.abs(snap.portfolio.concentration.effectiveHoldingsN - 2.0) < 1e-9);
  const newHolding = snap.portfolio.activeHoldings.find((h) => h.ticker === '9999.T')!;
  assert.equal(newHolding.assetCurrency, 'CNY'); // unified_base mode
  const newScenarioItem = snap.activeScenarioEval.holdings.find((h) => h.ticker === '9999.T')!;
  assert.equal(newScenarioItem.bucket, 'unknown');
  assert.equal(newScenarioItem.evidenceType, 'insufficient_data');

  // Native currency mode infers JPY automatically from Security Master
  const nativeSnap = buildPortfolioDiagnosticSnapshot(
    [{ ticker: '9999.T', amount: 100000 }],
    { baseCurrency: 'USD', inputCurrencyMode: 'native_asset_currency', bypassCache: true },
  );
  assert.equal(nativeSnap.portfolio.activeHoldings[0].assetCurrency, 'JPY');
  assert.ok(nativeSnap.portfolio.totalBaseValue > 0 && nativeSnap.portfolio.totalBaseValue < 5000);
  void freshRec;
});

// ----------------------------------------------------------------------------
// 3 & 4. Repeated Sync Deduplication, Split/Dividend Revision Refetch & Failure Preservation
// ----------------------------------------------------------------------------
await check('Criteria 03 & 04: Repeated incremental sync has zero duplicates, detects >0.5% split revision, and preserves last valid cache on HTTP 429', async () => {
  const initialBars: UnifiedDailyBar[] = [
    { date: '2026-11-20', close: 100, adjClose: 100, effectiveClose: 100, currency: 'USD', source: 'mock' },
    { date: '2026-11-27', close: 102, adjClose: 102, effectiveClose: 102, currency: 'USD', source: 'mock' },
    { date: '2026-12-04', close: 105, adjClose: 105, effectiveClose: 105, currency: 'USD', source: 'mock' },
  ];

  // Repeated sync with overlapping dates -> zero duplicates
  const dupMerge = mergeAndCheckRevision(initialBars, [
    { date: '2026-11-27', close: 102, adjClose: 102, effectiveClose: 102, currency: 'USD', source: 'mock' },
    { date: '2026-12-04', close: 105, adjClose: 105, effectiveClose: 105, currency: 'USD', source: 'mock' },
    { date: '2026-12-11', close: 108, adjClose: 108, effectiveClose: 108, currency: 'USD', source: 'mock' },
  ]);
  assert.equal(dupMerge.mergedBars.length, 4);
  assert.equal(dupMerge.deduplicatedCount, 2);
  assert.equal(dupMerge.addedDays, 1);
  assert.equal(dupMerge.revisionDetected, false);

  // Split / dividend revision (adjClose shifted by 50% on overlap date) triggers full refetch!
  let fetchCalls = 0;
  const seedEntry = {
    internal_id: 'NASDAQ:MOCK',
    ticker: 'MOCK',
    exchange: 'NASDAQ',
    provider_id: 'mock_vendor',
    provider_symbol: 'MOCK',
    currency: 'USD',
    adjustment_basis: 'adjclose' as const,
    last_success_date: '2026-12-04',
    last_success_at: '2026-12-05T00:00:00Z',
    last_attempt_at: '2026-12-05T00:00:00Z',
    last_error: null,
    revision_refetch_count: 0,
    bars: initialBars,
  };

  const splitOutcome = await syncOneSeriesEntry(
    seedEntry,
    { internal_id: 'NASDAQ:MOCK', ticker: 'MOCK', exchange: 'NASDAQ', currency: 'USD', provider_symbol: 'MOCK' },
    async (startDate) => {
      fetchCalls += 1;
      // First call is incremental (startDate defined) returning split-adjusted 50% prices
      const bars: UnifiedDailyBar[] = startDate
        ? [
            { date: '2026-12-04', close: 105, adjClose: 52.5, effectiveClose: 52.5, currency: 'USD', source: 'mock_vendor' },
            { date: '2026-12-11', close: 55, adjClose: 55, effectiveClose: 55, currency: 'USD', source: 'mock_vendor' },
          ]
        : [
            { date: '2026-11-20', close: 100, adjClose: 50, effectiveClose: 50, currency: 'USD', source: 'mock_vendor' },
            { date: '2026-11-27', close: 102, adjClose: 51, effectiveClose: 51, currency: 'USD', source: 'mock_vendor' },
            { date: '2026-12-04', close: 105, adjClose: 52.5, effectiveClose: 52.5, currency: 'USD', source: 'mock_vendor' },
            { date: '2026-12-11', close: 55, adjClose: 55, effectiveClose: 55, currency: 'USD', source: 'mock_vendor' },
          ];
      return {
        internalId: 'NASDAQ:MOCK',
        exchange: 'NASDAQ',
        providerId: 'mock_vendor',
        providerSymbol: 'MOCK',
        currency: 'USD',
        adjustmentBasis: 'adjclose',
        fetchedAt: new Date().toISOString(),
        dataStartDate: bars[0].date,
        dataEndDate: bars[bars.length - 1].date,
        status: 'ok',
        errorReason: null,
        bars,
      };
    },
  );
  assert.equal(fetchCalls, 2, 'Split drift > 0.5% must trigger automatic full re-fetch');
  assert.equal(splitOutcome.action, 'revision_refetch_ok');
  assert.equal(splitOutcome.entry.revision_refetch_count, 1);
  assert.equal(splitOutcome.entry.bars[0].effectiveClose, 50);

  // HTTP 429 rate-limit failure preserves previous valid snapshot & records last_error
  const failOutcome = await syncOneSeriesEntry(
    splitOutcome.entry,
    { internal_id: 'NASDAQ:MOCK', ticker: 'MOCK', exchange: 'NASDAQ', currency: 'USD', provider_symbol: 'MOCK' },
    async () => ({
      internalId: 'NASDAQ:MOCK',
      exchange: 'NASDAQ',
      providerId: 'mock_vendor',
      providerSymbol: 'MOCK',
      currency: 'USD',
      adjustmentBasis: 'none',
      fetchedAt: new Date().toISOString(),
      dataStartDate: null,
      dataEndDate: null,
      status: 'failed',
      errorReason: 'http_429',
      bars: [],
    }),
  );
  assert.equal(failOutcome.action, 'failed_preserved_cache');
  assert.equal(failOutcome.entry.bars.length, 4, 'Last valid bars must be preserved');
  assert.equal(failOutcome.entry.last_success_date, '2026-12-11');
  assert.equal(failOutcome.entry.last_error, 'http_429');
});

// ----------------------------------------------------------------------------
// 6 & 7. Swapping MarketDataProvider Adapter Works Without Changing Core Math / Engine
// ----------------------------------------------------------------------------
await check('Criteria 06 & 07: Alternative MarketDataProvider adapter plugs into sync & quant engine with zero math/UI changes and zero demo backfill', async () => {
  const dates: string[] = [];
  const baseMs = Date.UTC(2026, 6, 3); // Friday Jul 3, 2026
  for (let i = 0; i < 15; i++) {
    dates.push(new Date(baseMs + i * 7 * 86400_000).toISOString().slice(0, 10));
  }

  class MockAlternativeProvider implements MarketDataProvider {
    readonly providerId = 'mock_polygon_adapter';
    readonly displayName = 'Mock Alternative Vendor';
    toProviderSymbol(code: string, exchange: ExchangeCode) {
      return `${exchange}_${code}`;
    }
    private makeSeries(id: string, ex: string, sym: string, ccy: string, drift: number): MarketSeriesResponse {
      const bars: UnifiedDailyBar[] = dates.map((date, idx) => {
        const px = 100 * Math.exp(drift * idx + 0.01 * Math.sin(idx));
        return { date, close: px, adjClose: px, effectiveClose: px, currency: ccy, source: this.providerId };
      });
      return {
        internalId: id,
        exchange: ex,
        providerId: this.providerId,
        providerSymbol: sym,
        currency: ccy,
        adjustmentBasis: 'adjclose',
        fetchedAt: new Date().toISOString(),
        dataStartDate: bars[0].date,
        dataEndDate: bars[bars.length - 1].date,
        status: 'ok',
        errorReason: null,
        bars,
      };
    }
    async fetchSecurityDailyHistory(sec: Pick<SecurityMasterRecord, 'internal_id' | 'code' | 'exchange' | 'currency'>) {
      if (sec.code === 'FAILME') {
        return {
          internalId: sec.internal_id,
          exchange: sec.exchange,
          providerId: this.providerId,
          providerSymbol: 'FAILME',
          currency: sec.currency,
          adjustmentBasis: 'none' as const,
          fetchedAt: new Date().toISOString(),
          dataStartDate: null,
          dataEndDate: null,
          status: 'failed' as const,
          errorReason: 'vendor_symbol_missing',
          bars: [],
        };
      }
      return this.makeSeries(sec.internal_id, sec.exchange, this.toProviderSymbol(sec.code, sec.exchange), sec.currency, 0.015);
    }
    async fetchBenchmarkDailyHistory(sym: string, region: MarketRegionCode) {
      return this.makeSeries(`INDEX:${sym}`, region, sym, 'USD', 0.004);
    }
    async fetchFxDailyHistory(from: CurrencyCode, to: CurrencyCode) {
      return this.makeSeries(`FX:${from}${to}`, 'FX', `${from}${to}`, to, 0.001);
    }
    async lookupSecurityMetadata(code: string, exchange: ExchangeCode): Promise<SecurityMetadataLookupResult> {
      return {
        ok: true,
        providerId: this.providerId,
        providerSymbol: this.toProviderSymbol(code, exchange),
        shortName: code,
        longName: code,
        currency: 'USD',
        exchangeName: exchange,
        instrumentType: 'equity',
        errorReason: null,
      };
    }
  }

  const altProvider = new MockAlternativeProvider();
  const emptyCache: DailyPriceCacheFile = {
    schema_version: '1.0',
    dataset_kind: 'real',
    updated_at: new Date().toISOString(),
    provider_id: altProvider.providerId,
    stocks: {},
    benchmarks: {},
    fx: {},
  };

  const mockSecs: SecurityMasterRecord[] = [
    createSecurityMasterRecord({ code: 'NVDA', exchange: 'NASDAQ', nameEn: 'NVIDIA' }),
    createSecurityMasterRecord({ code: 'VST', exchange: 'NYSE', nameEn: 'Vistra' }),
    createSecurityMasterRecord({ code: 'FAILME', exchange: 'NASDAQ', nameEn: 'Missing Quote Corp' }),
  ];

  const { nextCache } = await runIncrementalMarketSync({
    provider: altProvider,
    cache: emptyCache,
    securities: mockSecs,
    benchmarkDefs: [{ symbol: '^GSPC', region: 'US' }],
    fxCurrencies: [],
  });
  const compiled = compileRealFactorsFromCache({
    cache: nextCache,
    securities: mockSecs,
    universe: {
      alignment: { windows: [{ weeks: 12 }, { weeks: 26 }] },
      thresholds: { min_valid_weeks: 8 },
      markets: { US: { benchmark: '^GSPC', fallback_benchmark: null } },
      themes: [],
    },
  });

  const meta = compiled.meta as { provider_id: string; is_simulated: boolean; ok_stock_count: number };
  assert.equal(meta.provider_id, 'mock_polygon_adapter');
  assert.equal(meta.is_simulated, false);
  assert.equal(meta.ok_stock_count, 2);
  const prov = compiled.provenance as Record<string, { status: string; missing_reason: string }>;
  assert.equal(prov['FAILME'].status, 'missing');
  assert.equal(prov['FAILME'].missing_reason, 'vendor_symbol_missing');
});

// ----------------------------------------------------------------------------
// 8. Co-existing Direct Commercial Relations & 1-Hop Derived Shared Drivers
// ----------------------------------------------------------------------------
await check('Criterion 08: Direct commercial relations and 1-hop derived shared drivers coexist cleanly without double counting', () => {
  const snap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'VST', amount: 10000 },
      { ticker: 'META', amount: 10000 },
    ],
    { bypassCache: true },
  );
  // Direct bilateral relations (including 2,176 MW PPA)
  assert.ok(snap.relations.allRelations.some((r) => r.id === 'rel_vst_meta_ppa_operating'));
  // Derived 1-hop shared economic driver clue (regional_power_demand with opposing seller/buyer direction!)
  const powerClue = snap.derivedDriverClues.find((c) => c.driverId === 'regional_power_demand');
  assert.ok(powerClue, 'Must derive regional_power_demand shared driver clue for VST + META');
  assert.equal(powerClue.directionSummary, 'opposing_direction');
  assert.equal(powerClue.sharedTickers.length, 2);
  assert.ok(Math.abs(powerClue.combinedWeight - 1.0) < 1e-9);
});

// ----------------------------------------------------------------------------
// 9. Atomic CSV Import Validation
// ----------------------------------------------------------------------------
await check('Criterion 09: Atomic CSV validation catches duplicates, invalid shares, unknown tickers, bad dates & missing sources', () => {
  const knownTickers = new Set(securityMasterRegistry.getAll().map((s) => s.ticker.toUpperCase()));
  const knownDriverIds = new Set((ECONOMIC_KNOWLEDGE.economic_drivers ?? []).map((d) => d.id));

  // Valid round-trip securities export -> import preview
  const exported = exportSecuritiesToCsv(securityMasterRegistry.getAll().slice(0, 3));
  const goodPreview = validateAndPreviewCsvImport('securities', exported, {
    knownTickers,
    knownDriverIds,
    existingIds: new Set(securityMasterRegistry.getAll().map((s) => s.internal_id)),
  });
  assert.equal(goodPreview.ok, true);
  assert.equal(goodPreview.errors.length, 0);
  assert.equal(goodPreview.toUpdate.length, 3);

  // Invalid segments CSV: unknown ticker, share > 1, duplicate ID, missing source
  const badSegmentsCsv = [
    'id,ticker,share,accounting_basis,evidence_type,source_note_zh',
    'seg_1,UNKNOWN_XYZ,1.25,revenue,disclosed_fact,',
    'seg_1,NVDA,0.6,revenue,disclosed_fact,10-K',
    'seg_2,NVDA,0.6,revenue,disclosed_fact,10-K',
  ].join('\n');
  const badSegPreview = validateAndPreviewCsvImport('segments', badSegmentsCsv, {
    knownTickers,
    knownDriverIds,
    existingIds: new Set(),
  });
  assert.equal(badSegPreview.ok, false);
  assert.ok(badSegPreview.errors.some((e) => e.message.includes('Unknown security')));
  assert.ok(badSegPreview.errors.some((e) => e.message.includes('Invalid segment share')));
  assert.ok(badSegPreview.errors.some((e) => e.message.includes('Missing source')));
  assert.ok(badSegPreview.errors.some((e) => e.message.includes('Duplicate segment id')));
  assert.ok(badSegPreview.errors.some((e) => e.message.includes('> 101%')));

  // Invalid relations CSV: self-relation, missing source_url on disclosed_fact, bad date
  const badRelCsv = [
    'id,type,source,target,evidence_type,source_url,updated_at,summary_zh',
    'rel_bad,supply_chain,NVDA,NVDA,disclosed_fact,,2026/12/12,test',
  ].join('\n');
  const badRelPreview = validateAndPreviewCsvImport('relations', badRelCsv, {
    knownTickers,
    knownDriverIds,
    existingIds: new Set(),
  });
  assert.equal(badRelPreview.ok, false);
  assert.ok(badRelPreview.errors.some((e) => e.message.includes('Self-referential')));
  assert.ok(badRelPreview.errors.some((e) => e.message.includes('requires source_url')));
  assert.ok(badRelPreview.errors.some((e) => e.message.includes('Invalid ISO date')));
});

// ----------------------------------------------------------------------------
// 10. 500 & 1,000 Security Scale Benchmarks (Search, Index Build, Active-Portfolio Derivation)
// ----------------------------------------------------------------------------
await check('Criterion 10: Scale benchmarks for 500 and 1,000 securities (load, search, and active-portfolio driver derivation)', () => {
  const runScaleBenchmark = (count: number) => {
    const exchanges: ExchangeCode[] = ['NASDAQ', 'NYSE', 'TSE', 'HKEX', 'SSE', 'SZSE'];
    const syntheticSecurities: SecurityMasterRecord[] = [];
    const syntheticExposures: CompanyExposureRecord[] = [];
    const driverIds = (ECONOMIC_KNOWLEDGE.economic_drivers ?? []).map((d) => d.id);

    for (let i = 0; i < count; i++) {
      const ex = exchanges[i % exchanges.length];
      const code =
        ex === 'HKEX'
          ? String(100 + i).padStart(4, '0')
          : ex === 'TSE'
            ? String(1000 + i)
            : ex === 'SSE'
              ? String(600000 + i)
              : ex === 'SZSE'
                ? String(300000 + i)
                : `SYM${i}`;
      const rec = createSecurityMasterRecord({
        code,
        exchange: ex,
        nameZh: `样本公司${i}`,
        nameEn: `Sample Corp ${i}`,
        sectorZh: '信息技术',
        sectorEn: 'Information Technology',
      });
      syntheticSecurities.push(rec);

      // Attach 2 driver exposures per security -> 2*count total exposures
      for (let d = 0; d < 2; d++) {
        const drvId = driverIds[(i + d) % driverIds.length];
        syntheticExposures.push({
          id: `syn_exp_${i}_${d}`,
          ticker: rec.ticker,
          business_name: { zh: `业务${d}`, en: `Business ${d}` },
          driver_id: drvId,
          direction: 'positive',
          strength: 'high',
          region: { zh: '全球', en: 'Global' },
          horizon: { zh: '1年', en: '1Y' },
          conditions: { zh: '条件', en: 'Cond' },
          invalidation: { zh: '失效', en: 'Inv' },
          evidence_type: 'demo_assumption',
          source_url: null,
          report_period: '2026',
          updated_at: '2026-12-12',
          review_status: 'approved',
        });
      }
    }

    const tLoad0 = performance.now();
    const reg = new SecurityMasterRegistry(syntheticSecurities);
    const loadMs = performance.now() - tLoad0;

    const tSearch0 = performance.now();
    const hits = reg.search('Sample Corp 42', 20);
    const searchMs = performance.now() - tSearch0;
    assert.ok(hits.length >= 1);

    // Derive shared drivers for a 10-holding active portfolio inside the N-stock universe
    const active10: ActiveHolding[] = syntheticSecurities.slice(0, 10).map((s) => ({
      ticker: s.ticker,
      asset: null,
      isEtfWrapper: false,
      localAmount: 10000,
      assetCurrency: s.currency,
      fxRateToBase: 1,
      fxSource: 'identity',
      baseValue: 10000,
      weight: 0.1,
    }));

    const tDerive0 = performance.now();
    const clues = deriveSharedDriversForPortfolio(active10, {
      ...ECONOMIC_KNOWLEDGE,
      company_exposures: syntheticExposures,
    });
    const deriveMs = performance.now() - tDerive0;

    assert.ok(clues.length > 0);
    assert.ok(searchMs < 50, `Search on ${count} securities took too long: ${searchMs.toFixed(2)}ms`);
    assert.ok(deriveMs < 50, `Driver derivation on ${count} securities took too long: ${deriveMs.toFixed(2)}ms`);
    return { loadMs, searchMs, deriveMs, clueCount: clues.length };
  };

  const b500 = runScaleBenchmark(500);
  const b1000 = runScaleBenchmark(1000);
  console.log(
    `       -> 500 securities  : index=${b500.loadMs.toFixed(2)}ms | search=${b500.searchMs.toFixed(2)}ms | 10-holding derivation=${b500.deriveMs.toFixed(2)}ms (${b500.clueCount} clues)`,
  );
  console.log(
    `       -> 1000 securities : index=${b1000.loadMs.toFixed(2)}ms | search=${b1000.searchMs.toFixed(2)}ms | 10-holding derivation=${b1000.deriveMs.toFixed(2)}ms (${b1000.clueCount} clues)`,
  );
});

// ----------------------------------------------------------------------------
// 11. Language-Independent Snapshot Cache & zh/en Numeric Identity
// ----------------------------------------------------------------------------
await check('Criterion 11: Language-independent snapshot cache returns identical snapshot across zh/en switches', () => {
  clearDiagnosticSnapshotCache();
  const entries = [
    { ticker: 'NVDA', amount: 10000 },
    { ticker: 'VST', amount: 10000 },
    { ticker: 'VRT', amount: 10000 },
  ];
  const t0 = performance.now();
  const snap1 = buildPortfolioDiagnosticSnapshot(entries, { scenarioId: 'ai_capex_slowdown' });
  const coldMs = performance.now() - t0;

  const t1 = performance.now();
  const snap2 = buildPortfolioDiagnosticSnapshot(entries, { scenarioId: 'ai_capex_slowdown' });
  const warmMs = performance.now() - t1;

  assert.strictEqual(snap1, snap2, 'Second identical call must hit language-independent snapshot cache');
  const zhView = translateDiagnosticSnapshot(snap1, 'zh');
  const enView = translateDiagnosticSnapshot(snap2, 'en');
  assert.equal(zhView.historical.coMovementAlerts.length, enView.historical.coMovementAlerts.length);
  console.log(
    `       -> Analysis latency: cold=${coldMs.toFixed(2)}ms | cached=${warmMs.toFixed(4)}ms | real_dataset_ok=${getDatasetSync('real').meta.ok_stock_count}`,
  );
});

console.log(`\nALL ${passed} DATA ARCHITECTURE SUITES PASSED SUCCESSFULLY.`);
