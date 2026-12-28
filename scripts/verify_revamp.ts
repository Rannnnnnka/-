/**
 * Automated Regression & Full Universe Audit Suite (`npm test`)
 *
 * Verifies:
 * - All 14 mandatory acceptance behaviors from Section 六
 * - Real-mode 3 data paths (full success, partial success w/ missing benchmark, total failure w/ zero random backfill)
 * - Strict single-week `W-FRI` return filtering (holiday 2-week gaps excluded from 1-week returns)
 * - Architectural boundaries (`AGENTS.md`: pure `quant_math.ts`, zero `lang ===` ternaries, zero UI jargon leaks, 100% locale parity, zero CJK in `.en`)
 * - Full sweep across all 54 single stocks + all 1,431 equal-weight pairs
 */

import { convertRows, fromBase, percentState, type MoneyBasis } from '@/lib/holding_editor';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeWeeklyLogReturns,
  computeRiskAttribution,
  convertLocalToBaseSimpleReturn,
  convertLogReturnsToBaseCurrency,
} from '@/core/quant_math';
import { assets as catalogAssets, presets } from '@/data/portfolioData';
import {
  ECONOMIC_KNOWLEDGE,
  buildPortfolioDiagnosticSnapshot,
  computeVerifiableDemandRevenueExposure,
  normalizePortfolioHoldings,
  simulatePortfolioAdjustment,
  type EtfDisclosureRecord,
} from '@/lib/portfolio_engine';
import {
  translateDiagnosticSnapshot,
  translateTradeSimulation,
} from '@/presenters/text_translator';
import {
  ensureMarketDatasetLoaded,
  getDatasetSync,
  type ColdFactorsDataset,
} from '@/services/data_loader';

await ensureMarketDatasetLoaded('real');
await ensureMarketDatasetLoaded('demo');
const REAL_DATASET = getDatasetSync('real');
const DEMO_DATASET = getDatasetSync('demo');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passedCount = 0;
function check(name: string, fn: () => void) {
  fn();
  passedCount += 1;
  console.log(`  PASS [${passedCount.toString().padStart(2, '0')}] ${name}`);
}

function approxEqual(actual: number, expected: number, eps = 1e-6, msg?: string) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg ?? 'approxEqual failed'}: actual=${actual}, expected=${expected}`,
  );
}

console.log('=== Portfolio X-Ray Revamp Verification Suite ===\n');

// ----------------------------------------------------------------------------
// 1. Empty, All-Zero, Negative & Non-Finite Inputs
// ----------------------------------------------------------------------------
check('Behavior 01: Empty, all-zero, negative & non-finite inputs produce no NaN/Infinity or false conclusions', () => {
  const emptySnap = buildPortfolioDiagnosticSnapshot([]);
  assert.equal(emptySnap.portfolio.status, 'empty');
  assert.equal(emptySnap.portfolio.activeHoldings.length, 0);
  assert.equal(emptySnap.portfolio.concentration.effectiveHoldingsN, 0);
  assert.equal(emptySnap.activeScenarioEval.bucketWeightSum, 0);

  const zeroSnap = buildPortfolioDiagnosticSnapshot([
    { ticker: 'NVDA', amount: 0 },
    { ticker: 'VST', amount: 0 },
  ]);
  assert.equal(zeroSnap.portfolio.status, 'empty');
  assert.deepEqual(zeroSnap.portfolio.zeroHoldings, ['NVDA', 'VST']);
  assert.equal(zeroSnap.portfolio.activeHoldings.length, 0);

  const invalidSnap = buildPortfolioDiagnosticSnapshot([
    { ticker: 'NVDA', amount: -500 },
    { ticker: 'KO', amount: Number.NaN },
    { ticker: 'VST', amount: Number.POSITIVE_INFINITY },
  ]);
  assert.equal(invalidSnap.portfolio.status, 'has_invalid_only');
  assert.equal(invalidSnap.portfolio.invalidEntries.length, 3);
  assert.equal(invalidSnap.portfolio.activeHoldings.length, 0);
  assert.ok(Number.isFinite(invalidSnap.portfolio.totalBaseValue));
});

// ----------------------------------------------------------------------------
// 2. Single NVDA & NVDA 99% + KO 1% Concentration
// ----------------------------------------------------------------------------
check('Behavior 02: Single NVDA (top1=100%, N=1) and NVDA 99% + KO 1% (top1=99%, N≈1.0203)', () => {
  const single = buildPortfolioDiagnosticSnapshot([{ ticker: 'NVDA', amount: 10000 }]);
  approxEqual(single.portfolio.concentration.top1Weight, 1.0);
  approxEqual(single.portfolio.concentration.effectiveHoldingsN, 1.0);
  assert.equal(single.rankedRisks.singleStockConcentrationRisks.length, 1);

  const skewed = buildPortfolioDiagnosticSnapshot([
    { ticker: 'NVDA', amount: 9900 },
    { ticker: 'KO', amount: 100 },
  ]);
  approxEqual(skewed.portfolio.concentration.top1Weight, 0.99);
  const expectedN = 1 / (0.99 * 0.99 + 0.01 * 0.01); // 1.020200...
  approxEqual(skewed.portfolio.concentration.effectiveHoldingsN, expectedN, 1e-5);
});

// ----------------------------------------------------------------------------
// 3. NVDA + VST Equal Weight (Shared AI Capex Slowdown Exposure)
// ----------------------------------------------------------------------------
check('Behavior 03: NVDA + VST equal weight -> N=2, AI Capex Slowdown covers 100% across distinct channels', () => {
  const snap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'VST', amount: 10000 },
    ],
    { scenarioId: 'ai_capex_slowdown' },
  );
  approxEqual(snap.portfolio.concentration.effectiveHoldingsN, 2.0);
  assert.equal(snap.activeScenarioEval.buckets.pressured.count, 2);
  approxEqual(snap.activeScenarioEval.buckets.pressured.weight, 1.0);

  const nvdaPath = snap.activeScenarioEval.holdings.find((h) => h.ticker === 'NVDA')!;
  const vstPath = snap.activeScenarioEval.holdings.find((h) => h.ticker === 'VST')!;
  assert.equal(nvdaPath.firstChannel, 'orders');
  assert.equal(vstPath.firstChannel, 'valuation');
  assert.notEqual(nvdaPath.lag.zh, vstPath.lag.zh);
});

// ----------------------------------------------------------------------------
// 4. Zero-Position, Order & Scale Invariance + Duplicate Merging
// ----------------------------------------------------------------------------
check('Behavior 04: Adding zero positions, shuffling order, merging duplicates, or scaling ×10 preserves weights & conclusions', () => {
  const base = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'VST', amount: 10000 },
    ],
    { scenarioId: 'ai_capex_slowdown' },
  );
  const withZerosAndReversed = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'KO', amount: 0 },
      { ticker: 'VST', amount: 10000 },
      { ticker: 'nvda', amount: 4000 },
      { ticker: 'NVDA', amount: 6000 },
      { ticker: 'TLT', amount: 0 },
    ],
    { scenarioId: 'ai_capex_slowdown' },
  );
  const scaled10x = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 100000 },
      { ticker: 'VST', amount: 100000 },
    ],
    { scenarioId: 'ai_capex_slowdown' },
  );

  approxEqual(
    base.portfolio.concentration.effectiveHoldingsN,
    withZerosAndReversed.portfolio.concentration.effectiveHoldingsN,
  );
  assert.deepEqual(
    base.portfolio.activeHoldings.map((h) => h.ticker),
    withZerosAndReversed.portfolio.activeHoldings.map((h) => h.ticker),
  );
  assert.deepEqual(withZerosAndReversed.portfolio.mergedDuplicateTickers, ['NVDA']);
  approxEqual(
    base.activeScenarioEval.buckets.pressured.weight,
    withZerosAndReversed.activeScenarioEval.buckets.pressured.weight,
  );
  approxEqual(
    base.activeScenarioEval.buckets.pressured.weight,
    scaled10x.activeScenarioEval.buckets.pressured.weight,
  );
  approxEqual(
    scaled10x.activeScenarioEval.buckets.pressured.amount,
    base.activeScenarioEval.buckets.pressured.amount * 10,
  );
});

// ----------------------------------------------------------------------------
// 5. TSLA + BYD (002594.SZ): Co-existing Substitutes & Shared Demand
// ----------------------------------------------------------------------------
check('Behavior 05: TSLA + 002594.SZ co-exist as substitutes & shared_demand; diverge on share shift, suffer together on auto contraction', () => {
  const shareShift = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'TSLA', amount: 10000 },
      { ticker: '002594.SZ', amount: 10000 },
    ],
    { scenarioId: 'ev_brand_share_shift' },
  );
  const relTypes = new Set(shareShift.relations.allRelations.map((r) => r.type));
  assert.ok(relTypes.has('substitutes'), 'Must include substitutes relation');
  assert.ok(relTypes.has('shared_demand'), 'Must co-exist with shared_demand relation');
  approxEqual(shareShift.activeScenarioEval.buckets.pressured.weight, 0.5);
  approxEqual(shareShift.activeScenarioEval.buckets.benefited.weight, 0.5);

  const contraction = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'TSLA', amount: 10000 },
      { ticker: '002594.SZ', amount: 10000 },
    ],
    { scenarioId: 'auto_market_contraction' },
  );
  approxEqual(contraction.activeScenarioEval.buckets.pressured.weight, 1.0);
  assert.equal(contraction.activeScenarioEval.buckets.benefited.count, 0);
});

// ----------------------------------------------------------------------------
// 6. VST + META Verified 2026-01-09 PJM Nuclear PPA & Counterexample
// ----------------------------------------------------------------------------
check('Behavior 06: VST + META exposes verified 2,176 MW operating + 433 MW uprate PJM PPA URLs and non-co-movement counterexample', () => {
  const snap = buildPortfolioDiagnosticSnapshot([
    { ticker: 'VST', amount: 10000 },
    { ticker: 'META', amount: 10000 },
  ]);
  const pairGrp = snap.relations.groupedByPair.find((g) => g.pairKey === 'META|VST');
  assert.ok(pairGrp, 'META|VST pair group must exist');
  assert.ok(pairGrp.relations.length >= 3, 'Must expose operating PPA, uprates PPA, and power cost links');

  const operatingPpa = pairGrp.relations.find((r) => r.id === 'rel_vst_meta_ppa_operating')!;
  const upratesPpa = pairGrp.relations.find((r) => r.id === 'rel_vst_meta_ppa_uprates')!;
  assert.equal(operatingPpa.evidence_type, 'disclosed_fact');
  assert.ok(operatingPpa.source_url?.includes('2026-01-09-Vistra-and-Meta-Announce-Agreements'));
  assert.ok(operatingPpa.businesses.en.includes('2,176 MW'));
  assert.ok(upratesPpa.businesses.en.includes('433 MW'));
  assert.ok(operatingPpa.counterexample.zh.includes('不能凭一份购电合同断定双方股价同步'));

  // Under regional power price spike, seller (VST) benefits while unhedged buyer load (META) faces cost pressure
  const powerSpike = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'VST', amount: 10000 },
      { ticker: 'META', amount: 10000 },
    ],
    { scenarioId: 'regional_power_price_up' },
  );
  const vstBucket = powerSpike.activeScenarioEval.holdings.find((h) => h.ticker === 'VST')!.bucket;
  const metaBucket = powerSpike.activeScenarioEval.holdings.find((h) => h.ticker === 'META')!.bucket;
  assert.equal(vstBucket, 'benefited');
  assert.equal(metaBucket, 'pressured');
});

// ----------------------------------------------------------------------------
// 7. Default AI Sample Portfolio Across Granular Scenarios (Non-Mechanical)
// ----------------------------------------------------------------------------
check('Behavior 07: Default 5-stock AI sample -> N=5, 100% pressured under AI slowdown vs differentiated buckets under ASIC shift & Efficiency', () => {
  const aiTickers = presets[0].tickers;
  const entries = aiTickers.map((ticker) => ({ ticker, amount: 10000 }));

  const slowdown = buildPortfolioDiagnosticSnapshot(entries, {
    scenarioId: 'ai_capex_slowdown',
  });
  approxEqual(slowdown.portfolio.concentration.effectiveHoldingsN, 5.0);
  approxEqual(slowdown.activeScenarioEval.buckets.pressured.weight, 1.0);

  // Role breakdown: 60% chips/optics/test, 20% power/cooling gear, 20% power supply
  const roleWeights = Object.fromEntries(
    slowdown.activeScenarioEval.pressuredRoleBreakdown.map((r) => [r.roleKey, r.weight]),
  );
  approxEqual(roleWeights['chips_optics_test'], 0.6);
  approxEqual(roleWeights['power_cooling_gear'], 0.2);
  approxEqual(roleWeights['power_supply'], 0.2);

  // Switch to Custom ASIC shift (holding total capex & rack wattage constant!)
  const asicShift = buildPortfolioDiagnosticSnapshot(entries, {
    scenarioId: 'asic_custom_chip_shift',
  });
  approxEqual(asicShift.activeScenarioEval.buckets.pressured.weight, 0.2); // NVDA
  approxEqual(asicShift.activeScenarioEval.buckets.limited.weight, 0.4); // VRT + VST
  approxEqual(asicShift.activeScenarioEval.buckets.unknown.weight, 0.4); // 300308.SZ + 6857.T

  // Switch to Compute Up + Energy Efficiency Up (Jevons paradox -> VST unknown with opposing paths!)
  const effScenario = buildPortfolioDiagnosticSnapshot(entries, {
    scenarioId: 'compute_up_efficiency_up',
  });
  const vstEff = effScenario.activeScenarioEval.holdings.find((h) => h.ticker === 'VST')!;
  assert.equal(vstEff.bucket, 'unknown');
  assert.ok(vstEff.opposingRationale, 'Must provide opposing path rationale when net direction is unknown');
});

// ----------------------------------------------------------------------------
// 8. Position Coverage vs Verifiable Revenue Exposure Math (20% * 50% * 40% = 4%) & Profit Basis Exclusion
// ----------------------------------------------------------------------------
check('Behavior 08: Exact verifiable revenue exposure math (20% * 50% * 40% = 4%), unverified gaps preserved, profit-basis excluded', () => {
  // Temporarily inject a synthetic test ticker into ECONOMIC_KNOWLEDGE to verify the exact spec formula:
  // Holding 20% weight, segment 50% revenue share, 40% verified demand attribution -> 20% position coverage, 4% verified revenue exposure!
  ECONOMIC_KNOWLEDGE.segments_by_ticker['__TEST_REV_A__'] = [
    {
      id: 'test_a_1',
      name: { zh: '云业务', en: 'Cloud' },
      share: 0.5,
      accounting_basis: 'revenue',
      period: 'FY2025',
      currency: 'USD',
      driver_label: { zh: 'AI', en: 'AI' },
      evidence_type: 'disclosed_fact',
      first_channel: 'revenue',
      source_note: { zh: '披露', en: 'Disclosed' },
      source_url: null,
      demand_attributions: [
        {
          demand_id: 'spec_target_demand',
          attributable_share: 0.4,
          evidence_type: 'disclosed_fact',
          note: { zh: '40% 归因', en: '40% attributed' },
        },
      ],
    },
    {
      id: 'test_a_2',
      name: { zh: '传统业务', en: 'Legacy' },
      share: 0.5,
      accounting_basis: 'revenue',
      period: 'FY2025',
      currency: 'USD',
      driver_label: { zh: '其他', en: 'Other' },
      evidence_type: 'disclosed_fact',
      first_channel: 'revenue',
      source_note: { zh: '披露', en: 'Disclosed' },
      source_url: null,
      demand_attributions: [
        {
          demand_id: 'spec_target_demand',
          attributable_share: 0,
          evidence_type: 'disclosed_fact',
          note: { zh: '0%', en: '0%' },
        },
      ],
    },
  ];
  ECONOMIC_KNOWLEDGE.segments_by_ticker['__TEST_UNVERIFIED_B__'] = [
    {
      id: 'test_b_1',
      name: { zh: '混合电力', en: 'Power' },
      share: 1.0,
      accounting_basis: 'revenue',
      period: 'FY2025',
      currency: 'USD',
      driver_label: { zh: '电力', en: 'Power' },
      evidence_type: 'pending_verification',
      first_channel: 'revenue',
      source_note: { zh: '未拆分', en: 'Unverified sub-share' },
      source_url: null,
      demand_attributions: [
        {
          demand_id: 'spec_target_demand',
          attributable_share: null,
          evidence_type: 'pending_verification',
          note: { zh: '未知', en: 'Unknown' },
        },
      ],
    },
  ];

  const norm = normalizePortfolioHoldings([
    { ticker: '__TEST_REV_A__', amount: 20000 }, // 20%
    { ticker: '__TEST_UNVERIFIED_B__', amount: 20000 }, // 20%
    { ticker: 'XOM', amount: 60000 }, // 60% (profit basis!)
  ]);
  const audit = computeVerifiableDemandRevenueExposure(
    norm.activeHoldings,
    norm.totalBaseValue,
    'spec_target_demand',
    new Set(['__TEST_REV_A__', '__TEST_UNVERIFIED_B__']),
  );

  approxEqual(audit.matchedPositionWeight, 0.4); // 20% + 20% counted once each
  approxEqual(audit.verifiedRevenueExposureWeight, 0.04); // 20% * 50% * 40% = 4.0%!
  approxEqual(audit.unverifiedMatchedPositionWeight, 0.2); // __TEST_UNVERIFIED_B__ kept as gap, NOT filled with 0 or 100%!
  const xomRow = audit.perHoldingBreakdown.find((r) => r.ticker === 'XOM')!;
  assert.equal(xomRow.gapReason, 'profit_basis_excluded');

  delete ECONOMIC_KNOWLEDGE.segments_by_ticker['__TEST_REV_A__'];
  delete ECONOMIC_KNOWLEDGE.segments_by_ticker['__TEST_UNVERIFIED_B__'];
});

// ----------------------------------------------------------------------------
// 9. Demo vs Real Isolation, Stale Detection, Missing Benchmark/Quotes & 7-Week Guard
// ----------------------------------------------------------------------------
check('Behavior 09: Demo/Real isolation, stale detection, 3 real-mode paths (full/partial/failed), 7-week guard & strict 1-week gap filter', () => {
  assert.equal(REAL_DATASET.meta.is_simulated, false);
  assert.equal(DEMO_DATASET.meta.is_simulated, true);
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'market_factors.json')), false);

  // Demo mode labels banner & copied summary with "模拟数据，仅用于演示"
  const demoSnap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'VST', amount: 10000 },
    ],
    { marketDataMode: 'demo' },
  );
  const demoViewZh = translateDiagnosticSnapshot(demoSnap, 'zh');
  assert.equal(demoSnap.history.isSimulated, true);
  assert.ok(demoViewZh.copiedSummaryText.includes('模拟数据，仅用于演示'));

  // Real mode full success + stale date check (> 14 days in future)
  const realSnap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'VST', amount: 10000 },
    ],
    { marketDataMode: 'real', referenceNowIso: '2027-02-01T00:00:00Z' },
  );
  assert.equal(realSnap.history.isSimulated, false);
  assert.equal(realSnap.history.isStale, true);
  assert.ok(!translateDiagnosticSnapshot(realSnap, 'zh').copiedSummaryText.includes('模拟数据，仅用于演示'));

  // Partial failure fixture: 7 common weeks (< 8 guard) AND missing benchmark (raw preserved, residual paused)
  const weeks8 = [
    '2026-10-09',
    '2026-10-16',
    '2026-10-23',
    '2026-10-30',
    '2026-11-06',
    '2026-11-13',
    '2026-11-20',
    '2026-11-27',
    '2026-12-04',
  ]; // 8 single-week returns between 9 Friday dates
  const partialDataset: ColdFactorsDataset = {
    ...REAL_DATASET,
    master_weeks: weeks8,
    active_benchmarks: { US: null, JP: null, HK: null, CN: null },
    benchmark_returns: {},
    windows: {},
    reference_weekly_returns: {
      NVDA: Object.fromEntries(weeks8.slice(1).map((w, i) => [w, 0.01 * (i + 1)])), // 8 valid weeks
      VST: Object.fromEntries(weeks8.slice(1).map((w, i) => [w, 0.012 * (i + 1)])), // 8 valid weeks
      KO: Object.fromEntries(weeks8.slice(2).map((w, i) => [w, -0.005 * (i + 1)])), // ONLY 7 valid weeks!
    },
    provenance: {
      NVDA: { ...REAL_DATASET.provenance['NVDA'], valid_single_weeks: 8, status: 'ok' },
      VST: { ...REAL_DATASET.provenance['VST'], valid_single_weeks: 8, status: 'ok' },
      KO: { ...REAL_DATASET.provenance['KO'], valid_single_weeks: 7, status: 'insufficient_weeks' },
    },
  };

  const partialSnap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'VST', amount: 10000 },
      { ticker: 'KO', amount: 10000 },
    ],
    { overrideDataset: partialDataset },
  );
  // NVDA vs VST has 8 weeks & missing benchmark -> raw correlation works (~1.0), market-adjusted residual paused!
  assert.equal(partialSnap.history.rawMatrix['NVDA']['VST'].status, 'ok');
  approxEqual(partialSnap.history.rawMatrix['NVDA']['VST'].corr!, 1.0);
  assert.equal(partialSnap.history.residualMatrix['NVDA']['VST'].status, 'insufficient_data');
  assert.ok(partialSnap.history.benchmarkMissingHoldings.includes('NVDA'));
  // NVDA vs KO has only 7 common valid weeks -> MUST be insufficient_data!
  assert.equal(partialSnap.history.rawMatrix['NVDA']['KO'].status, 'insufficient_data');
  assert.equal(partialSnap.history.rawMatrix['NVDA']['KO'].validWeeks, 7);

  // Total failure fixture: zero market quotes available -> business structure still works, zero random backfill!
  const emptyMarketDataset: ColdFactorsDataset = {
    ...partialDataset,
    reference_weekly_returns: {},
    provenance: {},
  };
  const failedQuoteSnap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'VST', amount: 10000 },
    ],
    { overrideDataset: emptyMarketDataset, scenarioId: 'ai_capex_slowdown' },
  );
  approxEqual(failedQuoteSnap.activeScenarioEval.buckets.pressured.weight, 1.0);
  approxEqual(failedQuoteSnap.history.coveredHoldingsWeight, 0);
  assert.equal(failedQuoteSnap.history.rawMatrix['NVDA']['VST'].status, 'insufficient_data');

  // Strict single-week gap check: 2-week holiday jump must NOT be treated as a 1-week return
  const gappedCloses = [
    { date: '2026-10-02', close: 100 },
    { date: '2026-10-09', close: 105 }, // gap = 1 week -> valid
    { date: '2026-10-23', close: 120 }, // gap = 2 weeks (skipped Oct 16) -> MUST BE SKIPPED!
    { date: '2026-10-30', close: 126 }, // gap = 1 week -> valid
  ];
  const weeklyRets = computeWeeklyLogReturns(gappedCloses);
  assert.equal(weeklyRets.has('2026-10-09'), true);
  assert.equal(weeklyRets.has('2026-10-23'), false, 'Multi-week return must not masquerade as 1-week return');
  assert.equal(weeklyRets.has('2026-10-30'), true);
});

// ----------------------------------------------------------------------------
// 10. Theme Self-Overlap Removal & 12W vs 26W Reversal Detection
// ----------------------------------------------------------------------------
check('Behavior 10: Theme self-overlap stripped (single stock & full basket overlap pause) + 12W vs 26W reversal stability flag', () => {
  const aiAll4 = buildPortfolioDiagnosticSnapshot([
    { ticker: 'NVDA', amount: 10000 },
    { ticker: 'TSM', amount: 10000 },
    { ticker: '8035.T', amount: 10000 },
    { ticker: '6857.T', amount: 10000 },
  ]);
  // Portfolio holds all 4 constituents of ai_compute -> portfolio-level ai_compute MUST pause!
  const portAiTheme = aiAll4.history.portfolioThemes.find((t) => t.themeId === 'ai_compute')!;
  assert.equal(portAiTheme.bundle.pausedReason, 'all_members_overlapped');
  assert.equal(portAiTheme.bundle.remainingTickers.length, 0);

  // Single-stock NVDA evaluation strips ONLY NVDA, leaving 3 independent constituents (TSM, 8035.T, 6857.T)
  const nvdaAiTheme = aiAll4.history.assetThemesByTicker['NVDA'].find(
    (t) => t.themeId === 'ai_compute',
  )!;
  assert.deepEqual(nvdaAiTheme.bundle.excludedOverlapTickers, ['NVDA']);
  assert.equal(nvdaAiTheme.bundle.remainingTickers.length, 3);
  assert.ok(!nvdaAiTheme.bundle.remainingTickers.includes('NVDA'));

  // Synthetic 26-week dataset where first 14 weeks move inversely and last 12 weeks move together -> window_reversal!
  const w27: string[] = [];
  const startMs = Date.UTC(2026, 0, 2); // Friday Jan 2, 2026
  for (let i = 0; i < 27; i++) {
    w27.push(new Date(startMs + i * 7 * 86400_000).toISOString().slice(0, 10));
  }
  const benchR: Record<string, number> = {};
  const stockA: Record<string, number> = {};
  const stockB: Record<string, number> = {};
  w27.slice(1).forEach((w, idx) => {
    benchR[w] = 0.001 * ((idx % 3) - 1);
    const amp = idx < 14 ? 0.05 + idx * 0.001 : 0.01 + idx * 0.0002;
    const baseSignal = (idx % 2 === 0 ? 1 : -1) * amp;
    stockA[w] = baseSignal;
    // First 14 weeks strong negative (larger swings), last 12 weeks strong positive -> 26W negative vs 12W positive!
    stockB[w] = idx < 14 ? -baseSignal : baseSignal;
  });
  const reversalDataset: ColdFactorsDataset = {
    ...REAL_DATASET,
    master_weeks: w27,
    active_benchmarks: { US: '^GSPC', JP: null, HK: null, CN: null },
    benchmark_returns: { '^GSPC': benchR },
    windows: {},
    reference_weekly_returns: { NVDA: stockA, KO: stockB },
    provenance: {
      NVDA: { ...REAL_DATASET.provenance['NVDA'], valid_single_weeks: 26, status: 'ok' },
      KO: { ...REAL_DATASET.provenance['KO'], valid_single_weeks: 26, status: 'ok' },
      '^GSPC': REAL_DATASET.provenance['^GSPC'],
    },
  };
  const revSnap = buildPortfolioDiagnosticSnapshot(
    [
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'KO', amount: 10000 },
    ],
    { windowWeeks: 12, overrideDataset: reversalDataset },
  );
  const pairAudit = revSnap.history.notablePairs.find(
    (p) => p.tickerA === 'KO' || p.tickerB === 'KO',
  );
  assert.ok(pairAudit, 'Notable pair must be flagged');
  assert.equal(pairAudit.stability, 'window_reversal');
});

// ----------------------------------------------------------------------------
// 11. Trade Simulator: 100k Fixed Capital vs +20k External Dilution vs Unknown Target & Non-Mutation
// ----------------------------------------------------------------------------
check('Behavior 11: Trade Simulator 100k test (fixed capital 100k->80k vs external +20k denominator dilution 83.33% / 100k unchanged vs unknown asset)', () => {
  const initial = [
    { ticker: 'NVDA', amount: 50000 },
    { ticker: 'VST', amount: 50000 },
  ];
  const snapshotCopy = JSON.stringify(initial);

  // Case A: Pro-rata sell 20,000 to buy KO (confirmed limited impact under ai_capex_slowdown)
  const fixedSwap = simulatePortfolioAdjustment(
    initial,
    {
      mode: 'rebalance_fixed_capital',
      targetTicker: 'KO',
      amountBase: 20000,
      fundingMethod: 'pro_rata',
    },
    { scenarioId: 'ai_capex_slowdown' },
  );
  assert.equal(JSON.stringify(initial), snapshotCopy, 'Preview must never mutate original entries');
  approxEqual(fixedSwap.after.portfolio.totalBaseValue, 100000);
  approxEqual(fixedSwap.diff.pressuredAmountBefore, 100000);
  approxEqual(fixedSwap.diff.pressuredAmountAfter, 80000);
  approxEqual(fixedSwap.diff.pressuredWeightAfter, 0.8);
  assert.equal(fixedSwap.diff.isPureDenominatorDilution, false);

  // Case B: Add 20,000 external capital into KO -> % drops to 83.3333%, pressured amount stays 100,000!
  const addExternal = simulatePortfolioAdjustment(
    initial,
    {
      mode: 'add_external_capital',
      targetTicker: 'KO',
      amountBase: 20000,
    },
    { scenarioId: 'ai_capex_slowdown' },
  );
  approxEqual(addExternal.after.portfolio.totalBaseValue, 120000);
  approxEqual(addExternal.diff.pressuredWeightAfter, 100000 / 120000, 1e-6);
  approxEqual(addExternal.diff.pressuredAmountAfter, 100000);
  assert.equal(addExternal.diff.isPureDenominatorDilution, true);
  const addExternalView = translateTradeSimulation(addExternal, 'zh');
  assert.ok(addExternalView.warnings.some((w) => w.kind === 'dilution'));

  // Case C: Swap 20,000 into an asset with unknown exposure under asic_custom_chip_shift (e.g. ORCL)
  const swapIntoUnknown = simulatePortfolioAdjustment(
    [{ ticker: 'NVDA', amount: 100000 }],
    {
      mode: 'rebalance_fixed_capital',
      targetTicker: 'ORCL',
      amountBase: 20000,
    },
    { scenarioId: 'asic_custom_chip_shift' },
  );
  assert.equal(swapIntoUnknown.diff.targetIsUnknownInScenario, true);
  approxEqual(swapIntoUnknown.diff.unknownWeightAfter, 0.2);
});

// ----------------------------------------------------------------------------
// 12. ETF Look-Through: 10% Direct A + 40% ETF (25% A, 50% B, 25% Undisclosed) -> A = 20%, No Double Counting
// ----------------------------------------------------------------------------
check('Behavior 12: ETF Look-Through merges 10% direct NVDA + 40% ETF (25% NVDA) -> 20% NVDA, preserves undisclosed 10%, zero double counting', () => {
  const customEtfs: Record<string, EtfDisclosureRecord> = {
    SEMI_ETF: {
      ticker: 'SEMI_ETF',
      name: { zh: '测试半导体ETF', en: 'Test Semi ETF' },
      asset_class: { zh: '股票ETF', en: 'Equity ETF' },
      as_of: '2026-11-30',
      source: { zh: '测试样本', en: 'Test Fixture' },
      is_complete: false,
      constituents: [
        { ticker: 'NVDA', name: { zh: '英伟达', en: 'NVIDIA' }, weight: 0.25 },
        { ticker: 'TSM', name: { zh: '台积电', en: 'TSMC' }, weight: 0.5 },
      ],
    },
  };

  const norm = normalizePortfolioHoldings(
    [
      { ticker: 'NVDA', amount: 10000 }, // 10%
      { ticker: 'SEMI_ETF', amount: 40000 }, // 40%
      { ticker: 'KO', amount: 50000 }, // 50%
    ],
    { customEtfDisclosures: customEtfs },
  );

  // Instrument view has 3 wrappers (KO 50%, SEMI_ETF 40%, NVDA 10%)
  assert.equal(norm.activeHoldings.length, 3);

  // Penetrated view merges NVDA = 10% + 40% * 25% = 20%; TSM = 40% * 50% = 20%; UNDISCLOSED:SEMI_ETF = 10%; KO = 50%; SEMI_ETF wrapper removed!
  const penMap = new Map(norm.lookThrough.penetratedHoldings.map((p) => [p.ticker, p.weight]));
  assert.equal(penMap.has('SEMI_ETF'), false, 'ETF wrapper must not be double counted');
  approxEqual(penMap.get('NVDA')!, 0.2);
  approxEqual(penMap.get('TSM')!, 0.2);
  approxEqual(penMap.get('UNDISCLOSED:SEMI_ETF')!, 0.1);
  approxEqual(penMap.get('KO')!, 0.5);

  const totalPenWeight = [...penMap.values()].reduce((s, w) => s + w, 0);
  approxEqual(totalPenWeight, 1.0);
});

// ----------------------------------------------------------------------------
// 13. Base-Currency Return Formula: +10% Local Asset & -10% FX -> Exact -1.0% (-0.01)
// ----------------------------------------------------------------------------
check('Behavior 13: Local +10% return with -10% foreign currency move yields exact -1.0% base-currency return', () => {
  const rBase = convertLocalToBaseSimpleReturn(0.1, -0.1);
  approxEqual(rBase, -0.01, 1e-12);

  const localLog = new Map([['2026-12-04', Math.log(1.1)]]);
  const fxLog = new Map([['2026-12-04', Math.log(0.9)]]);
  const converted = convertLogReturnsToBaseCurrency(localLog, fxLog)!;
  const simpleBack = Math.exp(converted.get('2026-12-04')!) - 1;
  approxEqual(simpleBack, -0.01, 1e-12);
});

// ----------------------------------------------------------------------------
// 14. Bilingual Invariance, Locale Parity & Static Architecture Rules Audit
// ----------------------------------------------------------------------------
check('Behavior 14: zh/en diagnostic invariance, 100% locale parity, zero JSX ternaries, zero UI jargon leaks, pure quant_math.ts', () => {
  const snap = buildPortfolioDiagnosticSnapshot(
    presets[0].tickers.map((ticker) => ({ ticker, amount: 10000 })),
    { scenarioId: 'ai_capex_slowdown' },
  );
  const zhView = translateDiagnosticSnapshot(snap, 'zh');
  const enView = translateDiagnosticSnapshot(snap, 'en');

  assert.equal(zhView.historical.coMovementAlerts.length, enView.historical.coMovementAlerts.length);
  assert.deepEqual(
    zhView.historical.coMovementAlerts.map((a) => a.coeffText),
    enView.historical.coMovementAlerts.map((a) => a.coeffText),
  );
  assert.ok(!/[\u4e00-\u9fff]/.test(enView.headlineParagraph), 'English headline must contain zero CJK characters');
  assert.ok(!/[\u4e00-\u9fff]/.test(enView.copiedSummaryText), 'English copied summary must contain zero CJK characters');
  assert.ok(!zhView.copiedSummaryText.includes('联动度'), 'Must not use misleading % co-movement wording');

  // Check quant_math.ts purity
  const quantMathSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'quant_math.ts'), 'utf8');
  assert.ok(!/[\u4e00-\u9fff]/.test(quantMathSrc), 'quant_math.ts must contain zero Chinese text');
  for (const tk of ['NVDA', 'TSLA', 'VST', '600519', '0700.HK', '7203.T']) {
    assert.ok(!quantMathSrc.includes(tk), `quant_math.ts must not contain ticker literal ${tk}`);
  }

  // Check zero `lang ===` ternaries across src/ and zero statistical jargon in src/components/* & src/App.tsx
  const FORBIDDEN_UI_JARGON = ['残差', 'p-value', 'p 值', 'Spearman', 'OLS', 'W-FRI', 'Pairwise', 'β'];
  const walkFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkFiles(full));
      else if (ent.name.endsWith('.ts') || ent.name.endsWith('.tsx')) out.push(full);
    }
    return out;
  };

  for (const file of walkFiles(path.join(ROOT, 'src'))) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.ok(
      !/lang\s*===\s*['"](en|zh)['"]/.test(content),
      `Forbidden lang === ternary found in ${rel}`,
    );
    if (rel.startsWith('src/components/') || rel === 'src/App.tsx') {
      for (const term of FORBIDDEN_UI_JARGON) {
        assert.ok(!content.includes(term), `Forbidden statistical jargon "${term}" leaked into ${rel}`);
      }
    }
  }
});

// ----------------------------------------------------------------------------
// 15. Full Universe Sweep: All 54 Single Securities & All 1,431 Equal-Weight Pairs
// ----------------------------------------------------------------------------
check('Universe Sweep: All 54 single securities and all 1,431 equal-weight pairs pass conservation & invariance checks', () => {
  assert.equal(catalogAssets.length, 54);

  // 1) All 54 singles across all 13 scenarios
  for (const a of catalogAssets) {
    const snap = buildPortfolioDiagnosticSnapshot([{ ticker: a.ticker, amount: 10000 }]);
    approxEqual(snap.portfolio.concentration.top1Weight, 1.0);
    approxEqual(snap.portfolio.concentration.effectiveHoldingsN, 1.0);
    for (const ev of snap.rankedRisks.allEvaluations) {
      approxEqual(ev.bucketWeightSum, 1.0, 1e-9, `4-bucket sum !== 1 for ${a.ticker} in ${ev.scenario.id}`);
    }
  }

  // 2) All 1,431 equal-weight pairs
  let pairCount = 0;
  let crossSectorStrongAiPairs = 0;
  let crossSectorStrongAiFlagged100Pct = 0;
  let multiRelationPairs = 0;

  for (let i = 0; i < catalogAssets.length; i++) {
    for (let j = i + 1; j < catalogAssets.length; j++) {
      pairCount += 1;
      const a = catalogAssets[i];
      const b = catalogAssets[j];

      const snap = buildPortfolioDiagnosticSnapshot(
        [
          { ticker: a.ticker, amount: 10000 },
          { ticker: b.ticker, amount: 10000 },
        ],
        { scenarioId: 'ai_capex_slowdown' },
      );

      approxEqual(snap.portfolio.concentration.effectiveHoldingsN, 2.0);
      approxEqual(snap.activeScenarioEval.bucketWeightSum, 1.0, 1e-9);

      if (snap.relations.allRelations.length >= 2) {
        multiRelationPairs += 1;
      }

      if (
        a.gics_sector !== b.gics_sector &&
        a.factors['ai_capex'] === 2 &&
        b.factors['ai_capex'] === 2
      ) {
        crossSectorStrongAiPairs += 1;
        if (Math.abs(snap.activeScenarioEval.buckets.pressured.weight - 1.0) < 1e-9) {
          crossSectorStrongAiFlagged100Pct += 1;
        }
      }
    }
  }

  assert.equal(pairCount, 1431);
  assert.equal(crossSectorStrongAiPairs, 54);
  assert.equal(
    crossSectorStrongAiFlagged100Pct,
    54,
    'All 54 cross-sector strong AI pairs must report 100% pressured coverage under AI Capex Slowdown (fixing the old 44/54 false "True Diversification" bug)',
  );
  console.log(
    `       -> Audited 54 singles & ${pairCount} pairs: 100% passed weight conservation; ${crossSectorStrongAiFlagged100Pct}/${crossSectorStrongAiPairs} cross-sector strong-AI pairs transparently flagged 100% pressured; ${multiRelationPairs} pairs carry >=2 co-existing relations.`,
  );
});

const fxDataset: ColdFactorsDataset = {
  ...REAL_DATASET, fx_spot_usd_per_unit: { USD: 1, JPY: 1 / 161.56, CNY: 1 / 7, HKD: 1 / 7.8 },
};
const native: MoneyBasis = { base: 'JPY', mode: 'native_asset_currency' };
const rows = ['NVDA', '9984.T', '600519.SS', '0700.HK'].map((ticker, i) => {
  const numericAmount = [1000, 150000, 7000, 7800][i];
  return { ticker, rowId: ticker, numericAmount, rawInput: String(numericAmount) };
});

check('Editor: mixed-currency weights, percentage edits and zero balances', () => {
  const pair = rows.slice(0, 2);
  const { anchor, drafts } = percentState(pair, native, fxDataset, 1)!;
  approxEqual(anchor, 311560);
  approxEqual(Number(drafts.NVDA), 51.8552);
  approxEqual(Number(drafts['9984.T']), 48.1448);
  const equal = pair.map(r => fromBase(r, anchor / 2, native, fxDataset)!);
  approxEqual(equal[0].numericAmount, anchor / 2 / 161.56);
  approxEqual(equal[1].numericAmount, anchor / 2);
  const next = percentState(equal, native, fxDataset, 1)!;
  approxEqual(next.anchor, anchor);
  assert.equal(next.drafts.NVDA, '50');
  assert.equal(percentState([fromBase(pair[0], 0, native, fxDataset)!], native, fxDataset, 123)!.anchor, 123);
});

check('Editor: four currencies, amount modes, equal weights and repeated round trips', () => {
  const initial = percentState(rows, native, fxDataset, 1)!;
  approxEqual(initial.anchor, 3 * 161560 + 150000);
  let current = rows;
  let basis = native;
  for (let i = 0; i < 10; i++) {
    for (const base of ['USD', 'CNY', 'JPY', 'HKD'] as const) {
      for (const mode of ['unified_base', 'native_asset_currency'] as const) {
        const next = { base, mode };
        current = convertRows(current, basis, next, fxDataset)!;
        basis = next;
        assert.deepEqual(percentState(current, basis, fxDataset, 1)!.drafts, initial.drafts);
      }
    }
  }
  current.forEach((r, i) => approxEqual(r.numericAmount, rows[i].numericAmount));
});

check('Editor: new foreign position, apply and undo after changing currency, missing rates', () => {
  const opts = { baseCurrency: native.base, inputCurrencyMode: native.mode, overrideDataset: fxDataset };
  const original = [{ ticker: '9984.T', amount: 150000 }];
  const spec = { mode: 'rebalance_fixed_capital' as const, targetTicker: 'NVDA', amountBase: 16156 };
  const result = simulatePortfolioAdjustment(original, spec, opts);
  assert.equal(result.status, 'ok');
  const applied = result.proposedEntries.map(({ ticker, amount }) => ({
    ticker, numericAmount: amount, rawInput: String(amount), rowId: ticker,
  }));
  approxEqual(applied.find(r => r.ticker === 'NVDA')!.numericAmount, 100);
  const usd: MoneyBasis = { base: 'USD', mode: 'unified_base' };
  const changed = convertRows(applied, native, usd, fxDataset)!;
  const undo = convertRows([rows[1]], native, usd, fxDataset)!;
  approxEqual(percentState(changed, usd, fxDataset, 1)!.anchor, 150000 / 161.56);
  approxEqual(undo[0].numericAmount, 150000 / 161.56);
  const missing = { ...fxDataset, fx_spot_usd_per_unit: { USD: 1 } };
  assert.equal(convertRows(rows, native, usd, missing), null);
  assert.equal(percentState(rows, native, missing, 1), null);
  assert.equal(fromBase(rows[0], 100, native, missing), null);
  const failed = simulatePortfolioAdjustment(original, spec, { ...opts, overrideDataset: missing });
  assert.equal(failed.status, 'missing_fx_rate');
  assert.deepEqual(failed.proposedEntries, original);
});

const dates = Array.from({ length: 12 }, (_, i) => String(i).padStart(2, '0'));
const alternating = (scale: number) =>
  new Map(dates.map((d, i) => [d, Math.log1p(i % 2 ? scale : -scale)]));
const pairIds = ['a', 'b'];
const half = { a: 0.5, b: 0.5 };

check('Risk: two independent equal positions, variance ratio 4:1, order and scale invariance', () => {
  const data = {
    a: alternating(0.2),
    b: new Map(dates.map((d, i) => [d, Math.log1p(i % 4 < 2 ? 0.1 : -0.1)])),
  };
  const result = computeRiskAttribution(pairIds, half, data, dates);
  assert.equal(result.status, 'ok');
  approxEqual(result.rows[0].share, 0.8);
  approxEqual(result.rows[1].share, 0.2);
  approxEqual(result.weeklyVolatility!, Math.sqrt(12 / 11 * 0.0125));
  const reverse = computeRiskAttribution(['b', 'a'], { a: 50, b: 50 }, data, dates);
  assert.deepEqual(result, reverse);
  approxEqual(computeRiskAttribution(['a'], { a: 1 }, data, dates).rows[0].share, 1);
});

check('Risk: offsets stay signed, exact hedges and constant returns have no shares', () => {
  const result = computeRiskAttribution(pairIds, half, { a: alternating(0.2), b: alternating(-0.1) }, dates);
  approxEqual(result.rows[0].share, 2);
  approxEqual(result.rows[1].share, -1);
  for (const scale of [0, 0.1]) {
    const flat = computeRiskAttribution(pairIds, half, { a: alternating(scale), b: alternating(-scale) }, dates);
    assert.equal(flat.status, 'flat');
    assert.equal(flat.weeklyVolatility, 0);
    assert.deepEqual(flat.rows, []);
  }
});

check('Risk: require eight shared valid dates, no silent renormalization of incomplete holdings', () => {
  const a = alternating(0.1), b = alternating(0.3);
  dates.slice(0, 2).forEach(d => a.delete(d));
  dates.slice(-2).forEach(d => b.delete(d));
  assert.equal(computeRiskAttribution(pairIds, half, { a, b }, dates).weeks.length, 8);
  a.set(dates[2], NaN);
  const short = computeRiskAttribution(pairIds, half, { a, b }, dates);
  assert.equal(short.status, 'insufficient_data');
  assert.equal(short.weeks.length, 7);
  assert.deepEqual(short.rows, []);
  assert.deepEqual(computeRiskAttribution(pairIds, half, { a, b: null }, dates).missingIds, ['b']);
  assert.equal(computeRiskAttribution([], {}, {}, dates).status, 'empty');
});

check('Risk: FX-inclusive simple returns, no future weeks, missing FX, summaries and trade previews', () => {
  const entries = [{ ticker: 'NVDA', amount: 40 }, { ticker: '6857.T', amount: 60 }];
  const cutoff = new Date(Date.parse(REAL_DATASET.master_weeks.at(-1)!) - 2 * 86400000).toISOString();
  const dataset = { ...REAL_DATASET, meta: { ...REAL_DATASET.meta, generated_at: cutoff } };
  const opts = { baseCurrency: 'JPY' as const, overrideDataset: dataset, referenceNowIso: cutoff };
  const snap = buildPortfolioDiagnosticSnapshot(entries, opts);
  const risk = snap.history.risk;
  assert.equal(risk.status, 'ok');
  assert.ok(risk.weeks.every(w => w < cutoff.slice(0, 10)));
  assert.deepEqual(risk, buildPortfolioDiagnosticSnapshot(entries, { ...opts, useBaseCurrencyReturns: true }).history.risk);
  const simple = risk.weeks.map(w => 0.4 * Math.expm1(dataset.reference_weekly_returns.NVDA[w] -
    dataset.fx_weekly_returns_usd.JPY[w]) + 0.6 * Math.expm1(dataset.reference_weekly_returns['6857.T'][w]));
  const avg = simple.reduce((s, r) => s + r, 0) / simple.length;
  approxEqual(risk.weeklyVolatility!, Math.sqrt(simple.reduce((s, r) => s + (r - avg) ** 2, 0) / (simple.length - 1)));
  const missing = buildPortfolioDiagnosticSnapshot(entries, { ...opts, overrideDataset: { ...dataset, fx_weekly_returns_usd: {} } });
  assert.deepEqual(missing.history.risk.missingIds, ['NVDA']);
  const sim = simulatePortfolioAdjustment(entries, { mode: 'rebalance_fixed_capital', targetTicker: 'NVDA', amountBase: 10 }, opts);
  for (const lang of ['zh', 'en'] as const) {
    const translated = translateDiagnosticSnapshot(snap, lang);
    assert.ok(translated.copiedSummaryText.includes(translated.risk.headline));
    assert.ok(translateTradeSimulation(sim, lang).rows.some(r => r.key === 'riskLeader'));
  }
});

check('Risk: all preset portfolios across currencies, 12/26 weeks, real/demo and short-history safeguards', () => {
  for (const marketDataMode of ['demo','real'] as const) {
    for (const baseCurrency of ['JPY','CNY','HKD','USD'] as const) {
      for (const windowWeeks of [12,26] as const) {
        for (const preset of presets) {
          const snap = buildPortfolioDiagnosticSnapshot(preset.tickers.map(ticker => ({ ticker, amount: 1 })),
            { marketDataMode, baseCurrency, windowWeeks });
          const risk = snap.history.risk;
          assert.equal(risk.status, 'ok');
          approxEqual(risk.rows.reduce((sum, r) => sum + r.share, 0), 1);
          assert.ok(risk.weeks.length >= 8 && risk.weeks.length <= windowWeeks);
        }
      }
    }
  }
  const short = buildPortfolioDiagnosticSnapshot([{ ticker: 'NVDA', amount: 1 }, { ticker: 'ANT', amount: 1 }]);
  assert.equal(short.history.risk.status, 'insufficient_data');
  assert.ok(short.history.risk.missingIds.includes('ANT'));
});

console.log(`\nALL ${passedCount} VERIFICATION SUITES PASSED SUCCESSFULLY.`);
