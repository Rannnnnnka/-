/**
 * Incremental Market Data Sync, Deduplication & Revision-Check Engine
 * (src/services/market_data/sync_engine.ts)
 *
 * Pure & provider-agnostic orchestration:
 * - Works with ANY `MarketDataProvider` implementation (Yahoo, mock test provider, or future commercial vendor).
 * - First fetch pulls 1Y daily history; subsequent syncs pull from `lastDate - overlapDays` (default 10d).
 * - Detects splits / dividends / historical vendor revisions via `> 0.5%` overlap drift and auto-refetches full history.
 * - Strictly deduplicates by `(internalId, date, source)`.
 * - On vendor error / rate limit: preserves last valid cached bars & `last_success_date`, recording `last_error`.
 * - Compiles `data/real_market_factors.json` purely from the normalized daily cache (zero vendor coupling).
 */

import {
  computeEqualWeightBasketReturns,
  computeWeeklyLogReturns,
  extractBenchmarkResiduals,
  orthogonalizeFactor,
  resampleToWeeklyFriday,
  returnMapToRecord,
  type DailyPricePoint,
  type ReturnSeriesMap,
} from '../../core/quant_math.ts';
import type {
  AdjustmentBasis,
  CurrencyCode,
  MarketDataProvider,
  MarketRegionCode,
  MarketSeriesResponse,
  SecurityMasterRecord,
  UnifiedDailyBar,
} from './types.ts';
import { runWithConcurrency } from './yahoo_adapter.ts';

export interface CachedSeriesEntry {
  internal_id: string;
  ticker: string;
  exchange: string;
  provider_id: string;
  provider_symbol: string;
  currency: string;
  adjustment_basis: AdjustmentBasis;
  last_success_date: string | null;
  last_success_at: string | null;
  last_attempt_at: string;
  last_error: string | null;
  revision_refetch_count: number;
  bars: UnifiedDailyBar[];
}

export interface DailyPriceCacheFile {
  schema_version: string;
  dataset_kind: 'real';
  updated_at: string;
  provider_id: string;
  stocks: Record<string, CachedSeriesEntry>;
  benchmarks: Record<string, CachedSeriesEntry>;
  fx: Record<string, CachedSeriesEntry>;
}

export interface MergeBarsResult {
  mergedBars: UnifiedDailyBar[];
  revisionDetected: boolean;
  maxOverlapDriftPct: number;
  addedDays: number;
  deduplicatedCount: number;
}

export function subtractCalendarDays(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(ms)) return isoDate;
  const dt = new Date(ms - days * 86400_000);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate(),
  ).padStart(2, '0')}`;
}

/**
 * Pure merge + deduplication + split/dividend historical revision detector.
 * Keyed by `(date)` per security; checks overlapping `effectiveClose` values for > `revisionThreshold` (0.5%) drift.
 */
export function mergeAndCheckRevision(
  prevBars: UnifiedDailyBar[],
  incomingBars: UnifiedDailyBar[],
  revisionThreshold = 0.005,
): MergeBarsResult {
  const byDate = new Map<string, UnifiedDailyBar>();
  for (const b of prevBars) {
    if (b.date && Number.isFinite(b.effectiveClose) && b.effectiveClose > 0) {
      byDate.set(b.date, b);
    }
  }

  let revisionDetected = false;
  let maxOverlapDriftPct = 0;
  let addedDays = 0;
  let deduplicatedCount = 0;

  for (const inc of incomingBars) {
    if (!inc.date || !Number.isFinite(inc.effectiveClose) || inc.effectiveClose <= 0) continue;
    const prev = byDate.get(inc.date);
    if (prev) {
      deduplicatedCount += 1;
      const drift = Math.abs(inc.effectiveClose - prev.effectiveClose) / prev.effectiveClose;
      if (drift > maxOverlapDriftPct) maxOverlapDriftPct = drift;
      if (drift > revisionThreshold) {
        revisionDetected = true;
      }
    } else {
      addedDays += 1;
    }
    byDate.set(inc.date, inc);
  }

  const mergedBars = [...byDate.values()].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  );

  return {
    mergedBars,
    revisionDetected,
    maxOverlapDriftPct,
    addedDays,
    deduplicatedCount,
  };
}

export interface SyncSingleOutcome {
  entry: CachedSeriesEntry;
  action: 'full_initial' | 'incremental_ok' | 'revision_refetch_ok' | 'failed_preserved_cache' | 'failed_no_cache';
  addedDays: number;
}

/**
 * Synchronizes one series entry (security, benchmark, or FX) with:
 * - Incremental `startDate = last_success_date - overlapDays` when cache exists
 * - Automatic full-history re-fetch if overlap drift > 0.5% (split/dividend/revision)
 * - Preservation of last valid snapshot on vendor failure
 */
export async function syncOneSeriesEntry(
  prev: CachedSeriesEntry | undefined,
  meta: { internal_id: string; ticker: string; exchange: string; currency: string; provider_symbol: string },
  fetcher: (startDate?: string) => Promise<MarketSeriesResponse>,
  options?: { overlapDays?: number; forceFull?: boolean },
): Promise<SyncSingleOutcome> {
  const overlapDays = options?.overlapDays ?? 10;
  const nowIso = new Date().toISOString();
  const hasPrev = Boolean(prev && prev.bars.length > 0 && prev.last_success_date);
  const startDate =
    !options?.forceFull && hasPrev && prev!.last_success_date
      ? subtractCalendarDays(prev!.last_success_date, overlapDays)
      : undefined;

  const firstResp = await fetcher(startDate);

  if (firstResp.status === 'failed' || firstResp.bars.length === 0) {
    if (hasPrev && prev) {
      return {
        entry: {
          ...prev,
          last_attempt_at: nowIso,
          last_error: firstResp.errorReason ?? 'fetch_failed',
        },
        action: 'failed_preserved_cache',
        addedDays: 0,
      };
    }
    return {
      entry: {
        internal_id: meta.internal_id,
        ticker: meta.ticker,
        exchange: meta.exchange,
        provider_id: firstResp.providerId,
        provider_symbol: firstResp.providerSymbol || meta.provider_symbol,
        currency: meta.currency,
        adjustment_basis: 'none',
        last_success_date: null,
        last_success_at: null,
        last_attempt_at: nowIso,
        last_error: firstResp.errorReason ?? 'fetch_failed',
        revision_refetch_count: prev?.revision_refetch_count ?? 0,
        bars: [],
      },
      action: 'failed_no_cache',
      addedDays: 0,
    };
  }

  // Initial or forced full sync
  if (!startDate || !prev) {
    const dedup = mergeAndCheckRevision([], firstResp.bars);
    const bars = dedup.mergedBars;
    return {
      entry: {
        internal_id: meta.internal_id,
        ticker: meta.ticker,
        exchange: meta.exchange,
        provider_id: firstResp.providerId,
        provider_symbol: firstResp.providerSymbol,
        currency: firstResp.currency || meta.currency,
        adjustment_basis: firstResp.adjustmentBasis,
        last_success_date: bars[bars.length - 1]?.date ?? null,
        last_success_at: nowIso,
        last_attempt_at: nowIso,
        last_error: null,
        revision_refetch_count: prev?.revision_refetch_count ?? 0,
        bars,
      },
      action: 'full_initial',
      addedDays: bars.length,
    };
  }

  // Incremental merge + revision check
  const merged = mergeAndCheckRevision(prev.bars, firstResp.bars);
  if (merged.revisionDetected) {
    const fullResp = await fetcher(undefined);
    if (fullResp.status === 'ok' && fullResp.bars.length > 0) {
      const fullDedup = mergeAndCheckRevision([], fullResp.bars);
      const bars = fullDedup.mergedBars;
      return {
        entry: {
          internal_id: meta.internal_id,
          ticker: meta.ticker,
          exchange: meta.exchange,
          provider_id: fullResp.providerId,
          provider_symbol: fullResp.providerSymbol,
          currency: fullResp.currency || meta.currency,
          adjustment_basis: fullResp.adjustmentBasis,
          last_success_date: bars[bars.length - 1]?.date ?? null,
          last_success_at: nowIso,
          last_attempt_at: nowIso,
          last_error: null,
          revision_refetch_count: prev.revision_refetch_count + 1,
          bars,
        },
        action: 'revision_refetch_ok',
        addedDays: merged.addedDays,
      };
    }
  }

  return {
    entry: {
      internal_id: meta.internal_id,
      ticker: meta.ticker,
      exchange: meta.exchange,
      provider_id: firstResp.providerId,
      provider_symbol: firstResp.providerSymbol,
      currency: firstResp.currency || meta.currency,
      adjustment_basis: firstResp.adjustmentBasis,
      last_success_date: merged.mergedBars[merged.mergedBars.length - 1]?.date ?? prev.last_success_date,
      last_success_at: nowIso,
      last_attempt_at: nowIso,
      last_error: null,
      revision_refetch_count: prev.revision_refetch_count,
      bars: merged.mergedBars,
    },
    action: 'incremental_ok',
    addedDays: merged.addedDays,
  };
}

export interface BatchSyncSummary {
  providerId: string;
  durationMs: number;
  syncedStocks: number;
  fullInitial: number;
  incrementalOk: number;
  revisionRefetches: number;
  failedPreserved: number;
  failedNoCache: number;
}

export async function runIncrementalMarketSync(params: {
  provider: MarketDataProvider;
  cache: DailyPriceCacheFile;
  securities: SecurityMasterRecord[];
  benchmarkDefs: Array<{ symbol: string; region: MarketRegionCode }>;
  fxCurrencies: CurrencyCode[];
  targetTickers?: Set<string> | null;
  concurrency?: number;
  forceFull?: boolean;
}): Promise<{ nextCache: DailyPriceCacheFile; summary: BatchSyncSummary }> {
  const t0 = Date.now();
  const concurrency = params.concurrency ?? 4;

  const nextCache: DailyPriceCacheFile = {
    schema_version: '1.0',
    dataset_kind: 'real',
    updated_at: new Date().toISOString(),
    provider_id: params.provider.providerId,
    stocks: { ...params.cache.stocks },
    benchmarks: { ...params.cache.benchmarks },
    fx: { ...params.cache.fx },
  };

  const summary: BatchSyncSummary = {
    providerId: params.provider.providerId,
    durationMs: 0,
    syncedStocks: 0,
    fullInitial: 0,
    incrementalOk: 0,
    revisionRefetches: 0,
    failedPreserved: 0,
    failedNoCache: 0,
  };

  const recordOutcome = (out: SyncSingleOutcome) => {
    if (out.action === 'full_initial') summary.fullInitial += 1;
    else if (out.action === 'incremental_ok') summary.incrementalOk += 1;
    else if (out.action === 'revision_refetch_ok') summary.revisionRefetches += 1;
    else if (out.action === 'failed_preserved_cache') summary.failedPreserved += 1;
    else if (out.action === 'failed_no_cache') summary.failedNoCache += 1;
  };

  // 1) Sync benchmarks
  await runWithConcurrency(params.benchmarkDefs, concurrency, async (b) => {
    const out = await syncOneSeriesEntry(
      nextCache.benchmarks[b.symbol],
      {
        internal_id: `INDEX:${b.symbol}`,
        ticker: b.symbol,
        exchange: b.region,
        currency: b.region === 'JP' ? 'JPY' : b.region === 'HK' ? 'HKD' : b.region === 'CN' ? 'CNY' : 'USD',
        provider_symbol: b.symbol,
      },
      (startDate) => params.provider.fetchBenchmarkDailyHistory(b.symbol, b.region, { startDate }),
      { forceFull: params.forceFull },
    );
    nextCache.benchmarks[b.symbol] = out.entry;
  });

  // 2) Sync FX pairs (local currency -> USD)
  await runWithConcurrency(params.fxCurrencies, concurrency, async (ccy) => {
    const out = await syncOneSeriesEntry(
      nextCache.fx[ccy],
      {
        internal_id: `FX:${ccy}USD`,
        ticker: `${ccy}USD`,
        exchange: 'FX',
        currency: 'USD',
        provider_symbol: `${ccy}USD=X`,
      },
      (startDate) => params.provider.fetchFxDailyHistory(ccy, 'USD', { startDate }),
      { forceFull: params.forceFull },
    );
    nextCache.fx[ccy] = out.entry;
  });

  // 3) Sync target securities (or all securities in Security Master)
  const targetSecs = params.targetTickers
    ? params.securities.filter(
        (s) =>
          params.targetTickers!.has(s.ticker.toUpperCase()) ||
          params.targetTickers!.has(s.internal_id.toUpperCase()) ||
          params.targetTickers!.has(s.code.toUpperCase()),
      )
    : params.securities;

  await runWithConcurrency(targetSecs, concurrency, async (sec) => {
    const out = await syncOneSeriesEntry(
      nextCache.stocks[sec.ticker],
      {
        internal_id: sec.internal_id,
        ticker: sec.ticker,
        exchange: sec.exchange,
        currency: sec.currency,
        provider_symbol: sec.provider_symbols.yahoo ?? params.provider.toProviderSymbol(sec.code, sec.exchange),
      },
      (startDate) => params.provider.fetchSecurityDailyHistory(sec, { startDate }),
      { forceFull: params.forceFull },
    );
    nextCache.stocks[sec.ticker] = out.entry;
    summary.syncedStocks += 1;
    recordOutcome(out);
  });

  summary.durationMs = Date.now() - t0;
  return { nextCache, summary };
}

/**
 * Compiles `data/real_market_factors.json` purely from the normalized `DailyPriceCacheFile`
 * + `config/market_universe.json` + `config/security_master.json`.
 */
export function compileRealFactorsFromCache(params: {
  cache: DailyPriceCacheFile;
  securities: SecurityMasterRecord[];
  universe: {
    alignment: { windows: Array<{ weeks: number }> };
    thresholds: { min_valid_weeks: number };
    markets: Record<string, { benchmark: string; fallback_benchmark: string | null }>;
    themes: Array<{ id: string; tickers: string[]; orthogonal_benchmark: string }>;
  };
}): Record<string, unknown> {
  const { cache, securities, universe } = params;
  const minWeeks = universe.thresholds.min_valid_weeks;
  const generatedAt = cache.updated_at || new Date().toISOString();

  const barsToDailyPoints = (bars: UnifiedDailyBar[]): DailyPricePoint[] =>
    bars.map((b) => ({ date: b.date, close: b.effectiveClose }));

  // 1) Benchmarks
  const benchmarkReturns: Record<string, ReturnSeriesMap> = {};
  const provenance: Record<string, Record<string, unknown>> = {};

  for (const [sym, entry] of Object.entries(cache.benchmarks)) {
    const pts = barsToDailyPoints(entry.bars);
    const rets = computeWeeklyLogReturns(pts);
    benchmarkReturns[sym] = rets;
    provenance[sym] = {
      symbol: sym,
      yahoo_symbol: entry.provider_symbol,
      source: entry.bars.length > 0 ? entry.provider_id : 'unavailable',
      is_simulated: false,
      status:
        rets.size >= minWeeks
          ? 'ok'
          : entry.bars.length > 0
            ? 'insufficient_weeks'
            : 'missing',
      start_date: entry.bars[0]?.date ?? null,
      end_date: entry.last_success_date,
      updated_at: entry.last_success_at ?? entry.last_attempt_at,
      daily_points: entry.bars.length,
      valid_single_weeks: rets.size,
      latest_close: entry.bars[entry.bars.length - 1]?.effectiveClose ?? null,
      adjustment_basis: entry.adjustment_basis,
      missing_reason:
        rets.size >= minWeeks
          ? entry.last_error
          : entry.last_error ?? (entry.bars.length > 0 ? `only_${rets.size}_valid_weeks` : 'missing_cache'),
    };
  }

  const activeBenchmarks: Record<string, string | null> = {};
  for (const [region, m] of Object.entries(universe.markets)) {
    if ((benchmarkReturns[m.benchmark]?.size ?? 0) >= minWeeks) {
      activeBenchmarks[region] = m.benchmark;
    } else if (m.fallback_benchmark && (benchmarkReturns[m.fallback_benchmark]?.size ?? 0) >= minWeeks) {
      activeBenchmarks[region] = m.fallback_benchmark;
    } else {
      activeBenchmarks[region] = null;
    }
  }

  // 2) FX
  const fxSpotUsdPerUnit: Record<string, number | null> = { USD: 1 };
  const fxWeeklyReturnsUsd: Record<string, Record<string, number>> = {};
  const fxProvenance: Record<string, Record<string, unknown>> = {};

  for (const [ccy, entry] of Object.entries(cache.fx)) {
    const pts = barsToDailyPoints(entry.bars);
    const rets = computeWeeklyLogReturns(pts);
    const weekly = resampleToWeeklyFriday(pts);
    fxSpotUsdPerUnit[ccy] = weekly[weekly.length - 1]?.close ?? null;
    fxWeeklyReturnsUsd[ccy] = returnMapToRecord(rets);
    fxProvenance[ccy] = {
      symbol: ccy,
      yahoo_symbol: entry.provider_symbol,
      source: entry.bars.length > 0 ? entry.provider_id : 'unavailable',
      is_simulated: false,
      status: rets.size >= minWeeks ? 'ok' : entry.bars.length > 0 ? 'insufficient_weeks' : 'missing',
      start_date: entry.bars[0]?.date ?? null,
      end_date: entry.last_success_date,
      updated_at: entry.last_success_at ?? entry.last_attempt_at,
      daily_points: entry.bars.length,
      valid_single_weeks: rets.size,
      latest_close: fxSpotUsdPerUnit[ccy],
      adjustment_basis: entry.adjustment_basis,
      missing_reason: rets.size >= minWeeks ? entry.last_error : entry.last_error ?? 'insufficient_fx_weeks',
    };
  }

  // 3) Securities
  const stockReturns: Record<string, ReturnSeriesMap> = {};
  const allWeekSet = new Set<string>();
  let okCount = 0;
  let missingOrShortCount = 0;

  for (const bMap of Object.values(benchmarkReturns)) {
    for (const w of bMap.keys()) allWeekSet.add(w);
  }

  for (const sec of securities) {
    const entry = cache.stocks[sec.ticker];
    const bars = entry?.bars ?? [];
    const pts = barsToDailyPoints(bars);
    const rets = computeWeeklyLogReturns(pts);
    stockReturns[sec.ticker] = rets;
    for (const w of rets.keys()) allWeekSet.add(w);

    const isOk = rets.size >= minWeeks;
    if (isOk) okCount += 1;
    else missingOrShortCount += 1;

    provenance[sec.ticker] = {
      symbol: sec.ticker,
      yahoo_symbol: entry?.provider_symbol ?? sec.provider_symbols.yahoo ?? sec.ticker,
      source: bars.length > 0 ? (entry?.provider_id ?? cache.provider_id) : 'unavailable',
      is_simulated: false,
      status: isOk ? 'ok' : bars.length > 0 ? 'insufficient_weeks' : 'missing',
      start_date: bars[0]?.date ?? null,
      end_date: entry?.last_success_date ?? null,
      updated_at: entry?.last_success_at ?? entry?.last_attempt_at ?? generatedAt,
      daily_points: bars.length,
      valid_single_weeks: rets.size,
      latest_close: bars[bars.length - 1]?.effectiveClose ?? null,
      adjustment_basis: entry?.adjustment_basis ?? 'none',
      missing_reason: isOk
        ? entry?.last_error ?? null
        : entry?.last_error ?? (bars.length > 0 ? `only_${rets.size}_valid_weeks` : 'not_synced_yet'),
    };
  }

  const masterWeeks = [...allWeekSet].sort();

  // 4) Rolling windows (12W & 26W)
  const windows: Record<string, unknown> = {};
  for (const wCfg of universe.alignment.windows) {
    const sliceWeeks = masterWeeks.slice(-wCfg.weeks);
    const allowedWeeks = new Set(sliceWeeks);

    const themeFactors: Record<string, unknown> = {};
    for (const th of universe.themes) {
      let orthoSym = th.orthogonal_benchmark;
      if ((benchmarkReturns[orthoSym]?.size ?? 0) < minWeeks) {
        for (const [reg, m] of Object.entries(universe.markets)) {
          if (m.benchmark === orthoSym && activeBenchmarks[reg]) {
            orthoSym = activeBenchmarks[reg]!;
            break;
          }
        }
      }
      const memberMaps = th.tickers
        .map((tk) => stockReturns[tk])
        .filter((m): m is ReturnSeriesMap => Boolean(m));
      const basket = computeEqualWeightBasketReturns(memberMaps, sliceWeeks);
      const orthoBench = benchmarkReturns[orthoSym] ?? new Map();
      const orthoRes = orthogonalizeFactor(basket, orthoBench, allowedWeeks, minWeeks);
      themeFactors[th.id] = {
        status: orthoRes.status,
        valid_weeks: orthoRes.validWeeks,
        beta_to_benchmark: orthoRes.betaToBenchmark,
        orthogonal_benchmark: orthoSym,
        available_tickers: th.tickers.filter((tk) => (stockReturns[tk]?.size ?? 0) >= minWeeks),
        missing_tickers: th.tickers.filter((tk) => (stockReturns[tk]?.size ?? 0) < minWeeks),
        returns: returnMapToRecord(orthoRes.factorReturns),
      };
    }

    const stockResiduals: Record<string, unknown> = {};
    for (const sec of securities) {
      const benchSym = activeBenchmarks[sec.region];
      const benchMap = benchSym ? benchmarkReturns[benchSym] : undefined;
      if (!benchSym || !benchMap || benchMap.size < minWeeks) {
        stockResiduals[sec.ticker] = {
          region: sec.region,
          benchmark: null,
          status: 'insufficient_data',
          valid_weeks: 0,
          beta_to_benchmark: null,
          residuals: {},
        };
        continue;
      }
      const res = extractBenchmarkResiduals(
        stockReturns[sec.ticker] ?? new Map(),
        benchMap,
        allowedWeeks,
        minWeeks,
      );
      stockResiduals[sec.ticker] = {
        region: sec.region,
        benchmark: benchSym,
        status: res.status,
        valid_weeks: res.validWeeks,
        beta_to_benchmark: res.betaToBenchmark,
        residuals: returnMapToRecord(res.residuals),
      };
    }

    windows[String(wCfg.weeks)] = {
      weeks: sliceWeeks,
      theme_factors: themeFactors,
      stock_residuals: stockResiduals,
    };
  }

  return {
    meta: {
      schema_version: '3.1',
      dataset_kind: 'real',
      is_simulated: false,
      generated_at: generatedAt,
      provider_id: cache.provider_id,
      alignment_frequency: 'W-FRI',
      master_weeks_count: masterWeeks.length,
      reference_stock_count: securities.length,
      ok_stock_count: okCount,
      missing_or_short_stock_count: missingOrShortCount,
      theme_count: universe.themes.length,
    },
    provenance,
    fx_provenance: fxProvenance,
    fx_spot_usd_per_unit: fxSpotUsdPerUnit,
    fx_weekly_returns_usd: fxWeeklyReturnsUsd,
    active_benchmarks: activeBenchmarks,
    master_weeks: masterWeeks,
    benchmark_returns: Object.fromEntries(
      Object.entries(benchmarkReturns).map(([k, v]) => [k, returnMapToRecord(v)]),
    ),
    windows,
    reference_weekly_returns: Object.fromEntries(
      Object.entries(stockReturns).map(([k, v]) => [k, returnMapToRecord(v)]),
    ),
  };
}
