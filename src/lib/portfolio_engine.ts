/**
 * 统一投资组合诊断与经济传导引擎（src/lib/portfolio_engine.ts）
 *
 * 设计原则（P0 + P1 + P2 核心纯函数）：
 * 1. 单一可信输入源：所有模块共享同一份 `NormalizedPortfolio`，合并重复证券代码、换算统一本位币、
 *    拒绝负数与非有限值、将 0 金额留在编辑态但彻底排除出有效分析持仓（零仓位与顺序完全不变性）。
 * 2. 废除未经校准的 0–100 总分与固定竞争对冲加分：输出三大可核查结果——
 *    (a) 资金集中度（Top1、Top3、有效持仓数 N = 1 / Σw_i^2）
 *    (b) 情景共同风险（承压 / 受益 / 影响有限 / 尚无法判断 四分类同情景恒等于 100%，区分仓位覆盖率与可核实营收敞口）
 *    (c) 独立历史联动检验（原始持有联动 + 扣大盘联动、12W/26W 稳定性、剔除自我重叠的主题检验、固定子组合压力回撤）
 * 3. 支持可撤销的模拟调仓（固定总本金腾挪 vs 追加外部资金，精确识别“仅分母变大”与“换入未知资料标的”），
 *    以及跨币种本位币换算与 ETF 底层成分穿透。
 * 4. 语言无关性：`lang` 不参与任何数值、权重、排序或风险方向计算。
 */

import rawKnowledge from '@config/economic_knowledge.json';
import { assets as catalogAssets, type Asset } from '@/data/portfolioData';
import {
  computeConcentrationMetrics,
  computeRiskAttribution,
  type RiskAttribution,
  computeFixedCohortPortfolioSeries,
  computePairwiseSpearmanMatrix,
  computeRawPairwiseSpearmanMatrix,
  computeSubperiodDrawdownStats,
  convertLocalToBaseSimpleReturn,
  regressOnFactors,
  type ConcentrationMetrics,
  type FactorExposureMetric,
  type HistoricalSubperiodStats,
  type PairwiseCorrelationMetric,
  type ReturnSeriesMap,
} from '@/core/quant_math';
import {
  MARKET_UNIVERSE,
  buildLeaveOutThemeFactors,
  canonicalizeTicker,
  getDatasetSync,
  inferAssetCurrency,
  loadWindowDataSync,
  resolveFxRateToBase,
  type ColdFactorsDataset,
  type CurrencyCode,
  type LeaveOutThemeFactorBundle,
  type MarketDataMode,
  type RollingWindowWeeks,
  type SeriesProvenance,
} from '@/services/data_loader';
import type { LocalizedText } from '@/i18n/core';

// ============================================================================
// Knowledge Schema Types
// ============================================================================

export type EvidenceType =
  | 'disclosed_fact'
  | 'analyst_inference'
  | 'demo_assumption'
  | 'pending_verification'
  | 'insufficient_data';

export type AccountingBasis = 'revenue' | 'profit';
export type FirstChannel = 'orders' | 'revenue' | 'cost' | 'valuation';
export type ScenarioBucket = 'pressured' | 'benefited' | 'limited' | 'unknown';

export interface DemandAttributionRecord {
  demand_id: string;
  attributable_share: number | null;
  evidence_type: EvidenceType;
  note: { zh: string; en: string };
}

export interface AuditedSegmentRecord {
  id: string;
  name: { zh: string; en: string };
  share: number;
  accounting_basis: AccountingBasis;
  period: string;
  currency: string;
  driver_label: { zh: string; en: string };
  evidence_type: EvidenceType;
  first_channel: FirstChannel;
  source_note: { zh: string; en: string };
  source_url: string | null;
  demand_attributions: DemandAttributionRecord[];
}

export type RelationCategory =
  | 'substitutes'
  | 'complements'
  | 'supply_chain'
  | 'shared_demand'
  | 'shared_cost'
  | 'macro_exposure';

export interface EconomicRelationRecord {
  id: string;
  type: RelationCategory;
  subtype?: string;
  source: string;
  target: string;
  directed: boolean;
  businesses: { zh: string; en: string };
  driver_id: string;
  region: { zh: string; en: string };
  horizon: { zh: string; en: string };
  conditions: { zh: string; en: string };
  invalidation: { zh: string; en: string };
  first_channel: FirstChannel;
  evidence_type: EvidenceType;
  evidence_strength: 'high' | 'medium' | 'low';
  economic_magnitude: 'high' | 'medium' | 'low';
  source_url: string | null;
  report_period: string;
  updated_at: string;
  summary: { zh: string; en: string };
  counterexample: { zh: string; en: string };
}

export interface ScenarioOverrideRecord {
  ticker: string;
  direction: ScenarioBucket;
  magnitude: 'high' | 'medium' | 'low';
  first_channel: FirstChannel;
  lag: { zh: string; en: string };
  evidence_type: EvidenceType;
  rationale: { zh: string; en: string };
  opposing_rationale?: { zh: string; en: string };
}

export interface ScenarioDefinitionRecord {
  id: string;
  category: 'industry_mechanism' | 'macro_shock';
  name: { zh: string; en: string };
  short_name: { zh: string; en: string };
  ceteris_paribus: { zh: string; en: string };
  shock_direction: { zh: string; en: string };
  horizon: { zh: string; en: string };
  primary_channels: { zh: string; en: string };
  description: { zh: string; en: string };
  target_demand_id: string | null;
  overrides: ScenarioOverrideRecord[];
  legacy_factor_fallback?: {
    factor_id: string;
    shock_Sign: 1 | -1;
    affirmative_limited_tickers: string[];
  };
}

export interface EtfConstituentRecord {
  ticker: string;
  name: LocalizedText;
  weight: number;
  market?: LocalizedText;
  sector?: LocalizedText;
}

export interface EtfDisclosureRecord {
  ticker: string;
  name: LocalizedText;
  asset_class: LocalizedText;
  as_of: string;
  source: LocalizedText;
  is_complete: boolean;
  constituents: EtfConstituentRecord[];
}

export interface EconomicDriverRecord {
  id: string;
  name: { zh: string; en: string };
  description: { zh: string; en: string };
  typical_region: { zh: string; en: string };
  typical_horizon: { zh: string; en: string };
}

export interface CompanyExposureRecord {
  id: string;
  ticker: string;
  business_name: { zh: string; en: string };
  driver_id: string;
  direction: 'positive' | 'negative';
  strength: 'high' | 'medium';
  region: { zh: string; en: string };
  horizon: { zh: string; en: string };
  conditions: { zh: string; en: string };
  invalidation: { zh: string; en: string };
  evidence_type: EvidenceType;
  source_url: string | null;
  report_period: string;
  updated_at: string;
  review_status: 'approved' | 'pending_review' | 'rejected';
}

export interface AiExtractionCandidateRecord {
  id: string;
  internal_id: string;
  field_type: 'segment' | 'exposure' | 'relation';
  proposed_payload: Record<string, unknown>;
  source_url: string;
  excerpt: string;
  report_period: string;
  extracted_at: string;
  review_status: 'pending_review' | 'approved' | 'rejected';
}

export interface DerivedSharedDriverClue {
  driverId: string;
  driverName: { zh: string; en: string };
  driverDescription: { zh: string; en: string };
  sharedTickers: string[];
  combinedWeight: number;
  combinedAmount: number;
  directionSummary: 'same_direction' | 'opposing_direction';
  region: { zh: string; en: string };
  horizon: { zh: string; en: string };
  /** Explicitly separates derived candidate risk clues from direct commercial evidence */
  derivationNote: { zh: string; en: string };
  contributingExposures: Array<{
    ticker: string;
    weight: number;
    businessName: { zh: string; en: string };
    direction: 'positive' | 'negative';
    strength: 'high' | 'medium';
    evidenceType: EvidenceType;
    reviewStatus: CompanyExposureRecord['review_status'];
    conditions: { zh: string; en: string };
    invalidation: { zh: string; en: string };
    sourceUrl: string | null;
  }>;
}

interface EconomicKnowledgeFile {
  meta: Record<string, unknown>;
  economic_drivers?: EconomicDriverRecord[];
  company_exposures?: CompanyExposureRecord[];
  segments_by_ticker: Record<string, AuditedSegmentRecord[]>;
  relations: EconomicRelationRecord[];
  scenarios: ScenarioDefinitionRecord[];
  etf_disclosures: Record<string, EtfDisclosureRecord>;
  ai_extraction_candidates?: AiExtractionCandidateRecord[];
}

export const ECONOMIC_KNOWLEDGE = rawKnowledge as unknown as EconomicKnowledgeFile;

const CATALOG_BY_TICKER = new Map<string, Asset>(
  catalogAssets.map((a) => [canonicalizeTicker(a.ticker), a]),
);

// ============================================================================
// 1. Unified Portfolio Input & Normalization (P0.1 + P2.11)
// ============================================================================

export interface RawHoldingInput {
  ticker: string;
  /** 用户输入的持仓金额（按 `currency` 计价；若未指定则按 `inputInBaseCurrency` 处理） */
  amount: number;
  /** 该笔持仓原始币种；默认根据 `inputCurrencyMode` 决定 */
  currency?: CurrencyCode;
  /** 当缺少即期汇率时，允许用户直接提供已折算为本位币的市值 */
  preConvertedBaseValue?: number | null;
}

export interface ActiveHolding {
  ticker: string;
  asset: Asset | null;
  isEtfWrapper: boolean;
  localAmount: number;
  assetCurrency: CurrencyCode;
  fxRateToBase: number;
  fxSource: 'identity' | 'override' | 'dataset' | 'pre_converted';
  baseValue: number;
  /** 精确权重 w_i in (0, 1]，仅在界面渲染时舍入 */
  weight: number;
}

export interface InvalidHoldingRecord {
  ticker: string;
  rawAmount: number;
  reason: 'empty_ticker' | 'negative_amount' | 'non_finite_amount' | 'missing_fx_rate';
}

export interface PenetratedHolding {
  ticker: string;
  displayName: LocalizedText;
  marketLabel: LocalizedText;
  sectorLabel: LocalizedText;
  baseValue: number;
  weight: number;
  sources: Array<{ fromTicker: string; contributionWeight: number; isDirect: boolean }>;
  isUndisclosedRemainder: boolean;
  isUnderlyingAssetClass: boolean;
}

export interface EtfLookThroughReport {
  penetratedHoldings: PenetratedHolding[];
  concentrationAfterLookThrough: ConcentrationMetrics;
  penetratedEtfs: Array<{
    ticker: string;
    asOf: string;
    isComplete: boolean;
    disclosedWeightSum: number;
    undisclosedWeight: number;
  }>;
  unpenetratedEtfs: string[];
}

export interface NormalizedPortfolio {
  baseCurrency: CurrencyCode;
  inputCurrencyMode: 'unified_base' | 'native_asset_currency';
  totalBaseValue: number;
  activeHoldings: ActiveHolding[];
  zeroHoldings: string[];
  mergedDuplicateTickers: string[];
  invalidEntries: InvalidHoldingRecord[];
  concentration: ConcentrationMetrics;
  lookThrough: EtfLookThroughReport;
  status: 'ok' | 'empty' | 'has_invalid_only';
}

const KNOWN_ETF_TICKERS = new Set(['GLD', 'TLT', 'SHV', 'XBI', '1306.T', '510300.SS']);

export function isEtfSecurity(
  ticker: string,
  customEtfs?: Record<string, EtfDisclosureRecord>,
): boolean {
  const c = canonicalizeTicker(ticker);
  return (
    KNOWN_ETF_TICKERS.has(c) ||
    Boolean(ECONOMIC_KNOWLEDGE.etf_disclosures[c]) ||
    Boolean(customEtfs?.[c])
  );
}

/**
 * 统一持仓归一化入口：
 * - 合并重复证券代码（大小写、.SS/.SH 别名）
 * - 拒绝负数与 NaN/Infinity（记录在 invalidEntries，绝不污染下游）
 * - 过滤金额为 0 的条目（保留在 zeroHoldings 供编辑区显示，绝不进入分析权重或配对数）
 * - 换算至统一本位币，并按确定性顺序排序（保证调换输入顺序结果 100% 不变）
 */
export function normalizePortfolioHoldings(
  entries: RawHoldingInput[],
  options?: {
    baseCurrency?: CurrencyCode;
    /** 默认 'unified_base'（与原有“统一货币口径”无缝兼容）；切换 'native_asset_currency' 时按各资产原币种乘汇率换算 */
    inputCurrencyMode?: 'unified_base' | 'native_asset_currency';
    dataset?: ColdFactorsDataset;
    customFxRatesToBase?: Partial<Record<CurrencyCode, number>>;
    customEtfDisclosures?: Record<string, EtfDisclosureRecord>;
  },
): NormalizedPortfolio {
  const baseCurrency: CurrencyCode = options?.baseCurrency ?? 'CNY';
  const inputCurrencyMode = options?.inputCurrencyMode ?? 'unified_base';
  const dataset = options?.dataset ?? getDatasetSync('real');

  const invalidEntries: InvalidHoldingRecord[] = [];
  const zeroSet = new Set<string>();
  const seenPositive = new Set<string>();
  const duplicateSet = new Set<string>();

  const aggregated = new Map<
    string,
    {
      localAmount: number;
      assetCurrency: CurrencyCode;
      fxRateToBase: number;
      fxSource: ActiveHolding['fxSource'];
      baseValue: number;
    }
  >();

  for (const raw of entries) {
    const ticker = canonicalizeTicker(raw.ticker ?? '');
    if (!ticker) {
      invalidEntries.push({ ticker: '', rawAmount: raw.amount, reason: 'empty_ticker' });
      continue;
    }

    if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount)) {
      invalidEntries.push({ ticker, rawAmount: raw.amount, reason: 'non_finite_amount' });
      continue;
    }

    if (raw.amount < 0) {
      invalidEntries.push({ ticker, rawAmount: raw.amount, reason: 'negative_amount' });
      continue;
    }

    if (raw.amount === 0) {
      zeroSet.add(ticker);
      continue;
    }

    const assetCurrency: CurrencyCode =
      raw.currency ??
      (inputCurrencyMode === 'native_asset_currency' ? inferAssetCurrency(ticker) : baseCurrency);

    let fxRate = 1;
    let fxSource: ActiveHolding['fxSource'] = 'identity';
    let baseValue = raw.amount;

    if (assetCurrency !== baseCurrency) {
      const resolved = resolveFxRateToBase(
        assetCurrency,
        baseCurrency,
        dataset,
        options?.customFxRatesToBase,
      );
      if (resolved.rate !== null && resolved.rate > 0) {
        fxRate = resolved.rate;
        fxSource = resolved.source === 'override' ? 'override' : 'dataset';
        baseValue = raw.amount * fxRate;
      } else if (
        raw.preConvertedBaseValue !== undefined &&
        raw.preConvertedBaseValue !== null &&
        Number.isFinite(raw.preConvertedBaseValue) &&
        raw.preConvertedBaseValue > 0
      ) {
        baseValue = raw.preConvertedBaseValue;
        fxRate = baseValue / raw.amount;
        fxSource = 'pre_converted';
      } else {
        invalidEntries.push({ ticker, rawAmount: raw.amount, reason: 'missing_fx_rate' });
        continue;
      }
    }

    if (seenPositive.has(ticker)) {
      duplicateSet.add(ticker);
      const prev = aggregated.get(ticker)!;
      prev.baseValue += baseValue;
      prev.localAmount +=
        prev.assetCurrency === assetCurrency ? raw.amount : baseValue / prev.fxRateToBase;
    } else {
      seenPositive.add(ticker);
      aggregated.set(ticker, {
        localAmount: raw.amount,
        assetCurrency,
        fxRateToBase: fxRate,
        fxSource,
        baseValue,
      });
    }
  }

  // Remove from zeroSet if another duplicate row gave it positive value
  for (const posTicker of aggregated.keys()) {
    zeroSet.delete(posTicker);
  }

  const totalBaseValue = [...aggregated.values()].reduce((s, item) => s + item.baseValue, 0);

  if (aggregated.size === 0 || totalBaseValue <= 0) {
    const emptyConc = computeConcentrationMetrics([]);
    return {
      baseCurrency,
      inputCurrencyMode,
      totalBaseValue: 0,
      activeHoldings: [],
      zeroHoldings: [...zeroSet].sort(),
      mergedDuplicateTickers: [...duplicateSet].sort(),
      invalidEntries,
      concentration: emptyConc,
      lookThrough: {
        penetratedHoldings: [],
        concentrationAfterLookThrough: emptyConc,
        penetratedEtfs: [],
        unpenetratedEtfs: [],
      },
      status: invalidEntries.length > 0 && zeroSet.size === 0 ? 'has_invalid_only' : 'empty',
    };
  }

  // Deterministic ordering: sort by baseValue DESC, then ticker ASC (guarantees order invariance!)
  const activeHoldings: ActiveHolding[] = [...aggregated.entries()]
    .sort(([tA, vA], [tB, vB]) => {
      const diff = vB.baseValue - vA.baseValue;
      if (Math.abs(diff) > 1e-12) return diff;
      return tA < tB ? -1 : tA > tB ? 1 : 0;
    })
    .map(([ticker, info]) => ({
      ticker,
      asset: CATALOG_BY_TICKER.get(ticker) ?? null,
      isEtfWrapper: isEtfSecurity(ticker, options?.customEtfDisclosures),
      localAmount: info.localAmount,
      assetCurrency: info.assetCurrency,
      fxRateToBase: info.fxRateToBase,
      fxSource: info.fxSource,
      baseValue: info.baseValue,
      weight: info.baseValue / totalBaseValue,
    }));

  const concentration = computeConcentrationMetrics(activeHoldings.map((h) => h.baseValue));
  const lookThrough = computeEtfLookThrough(
    activeHoldings,
    totalBaseValue,
    options?.customEtfDisclosures,
  );

  return {
    baseCurrency,
    inputCurrencyMode,
    totalBaseValue,
    activeHoldings,
    zeroHoldings: [...zeroSet].sort(),
    mergedDuplicateTickers: [...duplicateSet].sort(),
    invalidEntries,
    concentration,
    lookThrough,
    status: 'ok',
  };
}

/**
 * ETF 底层穿透合并（P2.11）：
 * - 有可靠底层成分披露的 ETF：将基金市值/权重乘以成分权重，与直接持仓按规范化证券标识合并，同时移除基金外壳（绝不双算）。
 * - 部分披露（成分权重之和 < 1）：保留 `UNDISCLOSED:<ETF>` 未披露桶，绝不自动放大已披露成分冒充 100%。
 * - 无披露成分的 ETF：保留原工具并记录在 `unpenetratedEtfs` 中明确告知。
 */
export function computeEtfLookThrough(
  activeHoldings: ActiveHolding[],
  totalBaseValue: number,
  customEtfs?: Record<string, EtfDisclosureRecord>,
): EtfLookThroughReport {
  const merged = new Map<string, PenetratedHolding>();
  const penetratedEtfs: EtfLookThroughReport['penetratedEtfs'] = [];
  const unpenetratedEtfs: string[] = [];

  const upsert = (
    rawId: string,
    displayName: LocalizedText,
    marketLabel: LocalizedText,
    sectorLabel: LocalizedText,
    addedBaseValue: number,
    fromTicker: string,
    isDirect: boolean,
    isUndisclosedRemainder: boolean,
    isUnderlyingAssetClass: boolean,
  ) => {
    if (addedBaseValue <= 0) return;
    const id = rawId.startsWith('ASSET:') || rawId.startsWith('UNDISCLOSED:')
      ? rawId
      : canonicalizeTicker(rawId);
    const addedWeight = totalBaseValue > 0 ? addedBaseValue / totalBaseValue : 0;
    const existing = merged.get(id);
    if (existing) {
      existing.baseValue += addedBaseValue;
      existing.weight += addedWeight;
      existing.sources.push({ fromTicker, contributionWeight: addedWeight, isDirect });
    } else {
      const refStock = MARKET_UNIVERSE.reference_stocks[id];
      merged.set(id, {
        ticker: id,
        displayName: refStock?.name ?? displayName,
        marketLabel: refStock?.market ?? marketLabel,
        sectorLabel: refStock?.sector ?? sectorLabel,
        baseValue: addedBaseValue,
        weight: addedWeight,
        sources: [{ fromTicker, contributionWeight: addedWeight, isDirect }],
        isUndisclosedRemainder,
        isUnderlyingAssetClass,
      });
    }
  };

  for (const h of activeHoldings) {
    const disclosure =
      customEtfs?.[h.ticker] ?? ECONOMIC_KNOWLEDGE.etf_disclosures[h.ticker] ?? null;

    if (disclosure && disclosure.constituents.length > 0) {
      let sumW = 0;
      for (const c of disclosure.constituents) {
        if (!Number.isFinite(c.weight) || c.weight <= 0) continue;
        sumW += c.weight;
      }
      // Guard against malformed disclosure > 100%
      const normFactor = sumW > 1.0001 ? 1 / sumW : 1;
      let effectiveSum = 0;

      for (const c of disclosure.constituents) {
        if (!Number.isFinite(c.weight) || c.weight <= 0) continue;
        const w = c.weight * normFactor;
        effectiveSum += w;
        const isAssetClass = c.ticker.startsWith('ASSET:');
        upsert(
          c.ticker,
          c.name,
          c.market ?? { zh: '全球市场', en: 'Global' },
          c.sector ?? disclosure.asset_class,
          h.baseValue * w,
          h.ticker,
          false,
          false,
          isAssetClass,
        );
      }

      const remainder = Math.max(0, 1 - effectiveSum);
      if (remainder > 1e-4) {
        upsert(
          `UNDISCLOSED:${h.ticker}`,
          {
            zh: `${h.ticker} 未逐一披露的其余成分`,
            en: `${h.ticker} Undisclosed Remaining Constituents`,
          },
          { zh: '未穿透份额', en: 'Undisclosed Bucket' },
          disclosure.asset_class,
          h.baseValue * remainder,
          h.ticker,
          false,
          true,
          false,
        );
      }

      penetratedEtfs.push({
        ticker: h.ticker,
        asOf: disclosure.as_of,
        isComplete: remainder <= 1e-4 && disclosure.is_complete,
        disclosedWeightSum: effectiveSum,
        undisclosedWeight: remainder,
      });
    } else {
      if (h.isEtfWrapper) {
        unpenetratedEtfs.push(h.ticker);
      }
      const refStock = MARKET_UNIVERSE.reference_stocks[h.ticker];
      upsert(
        h.ticker,
        refStock?.name ?? h.asset?.name ?? h.ticker,
        refStock?.market ?? h.asset?.market ?? 'US',
        refStock?.sector ?? h.asset?.gics_sector ?? '—',
        h.baseValue,
        h.ticker,
        true,
        false,
        false,
      );
    }
  }

  const penetratedHoldings = [...merged.values()].sort((a, b) => {
    const diff = b.baseValue - a.baseValue;
    if (Math.abs(diff) > 1e-12) return diff;
    return a.ticker < b.ticker ? -1 : 1;
  });

  return {
    penetratedHoldings,
    concentrationAfterLookThrough: computeConcentrationMetrics(
      penetratedHoldings.map((p) => p.baseValue),
    ),
    penetratedEtfs,
    unpenetratedEtfs,
  };
}

// ============================================================================
// 2. Multi-Relation Economic Graph & Business Segment Attribution (P1.4–P1.6)
// ============================================================================

export interface PairRelationGroup {
  pairKey: string;
  tickerA: string;
  tickerB: string;
  relations: EconomicRelationRecord[];
}

/**
 * 提取当前有效持仓之间的全部经济关系（严禁使用 `seen` 只保留第一条！允许同一对公司并存替代、上下游与共同需求）。
 */
export function extractActiveRelations(activeHoldings: ActiveHolding[]): {
  allRelations: EconomicRelationRecord[];
  groupedByPair: PairRelationGroup[];
} {
  const activeSet = new Set(activeHoldings.map((h) => h.ticker));
  const allRelations: EconomicRelationRecord[] = [];
  const byPair = new Map<string, PairRelationGroup>();

  for (const rel of ECONOMIC_KNOWLEDGE.relations) {
    const s = canonicalizeTicker(rel.source);
    const t = canonicalizeTicker(rel.target);
    if (!activeSet.has(s) || !activeSet.has(t) || s === t) continue;

    allRelations.push(rel);
    const [a, b] = s < t ? [s, t] : [t, s];
    const key = `${a}|${b}`;
    const grp = byPair.get(key);
    if (grp) {
      grp.relations.push(rel);
    } else {
      byPair.set(key, { pairKey: key, tickerA: a, tickerB: b, relations: [rel] });
    }
  }

  // Also append shared-demand links for pairs sharing strong (+2/-2) primary drivers not yet having a shared_demand record
  const driverNames: Record<string, { zh: string; en: string }> = {
    ai_capex: { zh: '全球 AI 数据中心资本开支', en: 'Global AI Data Center Capex' },
    cn_demand: { zh: '大中华区消费与内需景气', en: 'Greater China Domestic Demand' },
    oil_price: { zh: '国际原油价格周期', en: 'Global Crude Oil Cycle' },
    us_rates: { zh: '美元无风险利率与久期重定价', en: 'US Treasury Yield & Duration Cycle' },
    geopolitics: { zh: '地缘冲突与出口管制周期', en: 'Geopolitics & Export Controls' },
  };

  for (let i = 0; i < activeHoldings.length; i++) {
    for (let j = i + 1; j < activeHoldings.length; j++) {
      const hA = activeHoldings[i];
      const hB = activeHoldings[j];
      if (!hA.asset || !hB.asset) continue;
      const [a, b] = hA.ticker < hB.ticker ? [hA.ticker, hB.ticker] : [hB.ticker, hA.ticker];
      const key = `${a}|${b}`;
      const existingTypes = new Set((byPair.get(key)?.relations ?? []).map((r) => r.type));

      for (const [fId, label] of Object.entries(driverNames)) {
        const vA = hA.asset.factors[fId] ?? 0;
        const vB = hB.asset.factors[fId] ?? 0;
        if (Math.abs(vA) === 2 && vA === vB) {
          const isMacro = fId === 'us_rates' || fId === 'oil_price' || fId === 'geopolitics';
          const targetType: RelationCategory = isMacro ? 'macro_exposure' : 'shared_demand';
          if (existingTypes.has(targetType)) continue;
          existingTypes.add(targetType);

          const synthRel: EconomicRelationRecord = {
            id: `derived_${targetType}_${a}_${b}_${fId}`,
            type: targetType,
            source: a,
            target: b,
            directed: false,
            businesses: label,
            driver_id: fId,
            region: { zh: '跨市场共同驱动', en: 'Cross-Market Shared Driver' },
            horizon: { zh: '1–4 个季度', en: '1–4 quarters' },
            conditions: {
              zh: `双方核心业务或估值均对「${label.zh}」高度同向敏感`,
              en: `Both holdings share strong same-direction sensitivity to ${label.en}`,
            },
            invalidation: {
              zh: '个体公司份额流失、锁价合同差异或局部监管变化可使个股表现分化',
              en: 'Company-specific share shifts, contract hedges, or local regulation can cause divergence',
            },
            first_channel: isMacro ? 'valuation' : 'orders',
            evidence_type: 'demo_assumption',
            evidence_strength: 'medium',
            economic_magnitude: 'high',
            source_url: null,
            report_period: '2025–2026',
            updated_at: '2026-12-12',
            summary: {
              zh: `共同驱动假设：两家公司在「${label.zh}」上存在同向高敏感暴露，若该逻辑逆转可能同步承压。`,
              en: `Shared driver assumption: Both holdings carry strong same-direction exposure to ${label.en}.`,
            },
            counterexample: {
              zh: '这是基于业务驱动因子的方向性假设，具体股价相关性需结合下方独立历史行情检验。',
              en: 'Directional factor assumption — verify actual price co-movement in the independent historical check below.',
            },
          };
          allRelations.push(synthRel);
          const grp = byPair.get(key);
          if (grp) grp.relations.push(synthRel);
          else byPair.set(key, { pairKey: key, tickerA: a, tickerB: b, relations: [synthRel] });
        }
      }
    }
  }

  const groupedByPair = [...byPair.values()].sort((x, y) =>
    x.pairKey < y.pairKey ? -1 : 1,
  );
  return { allRelations, groupedByPair };
}

/**
 * 计算按营收估算的可核实业务敞口（P1.5）：
 * 仅当分部为纯营收口径（`accounting_basis === 'revenue'`）且 `attributable_share !== null` 时累加：
 * contribution_i = w_i * Σ_seg (seg.share * seg.attributable_share)
 * 严禁把 `null`（未核实）自动填成 0 或 100%！
 */
export interface DemandRevenueExposureAudit {
  demandId: string;
  /** 命中该需求情景的持仓总权重（同一标的最多计一次） */
  matchedPositionWeight: number;
  matchedPositionAmount: number;
  /** 有明确营收拆分与归因依据的可核实组合营收敞口比例 [0, 1] */
  verifiedRevenueExposureWeight: number;
  verifiedRevenueExposureAmount: number;
  /** 已命中该需求、但因缺少精确细分比例或采用利润口径而无法折算为精确营收占比的持仓权重 */
  unverifiedMatchedPositionWeight: number;
  perHoldingBreakdown: Array<{
    ticker: string;
    holdingWeight: number;
    verifiedCompanyRevenueShare: number | null;
    portfolioVerifiedContribution: number | null;
    hasDataGap: boolean;
    gapReason: 'none' | 'profit_basis_excluded' | 'subsegment_share_unverified' | 'no_segments';
  }>;
}

export function computeVerifiableDemandRevenueExposure(
  activeHoldings: ActiveHolding[],
  totalBaseValue: number,
  demandId: string,
  matchedTickers: Set<string>,
): DemandRevenueExposureAudit {
  let matchedPositionWeight = 0;
  let verifiedRevenueExposureWeight = 0;
  let unverifiedMatchedPositionWeight = 0;
  const perHoldingBreakdown: DemandRevenueExposureAudit['perHoldingBreakdown'] = [];

  for (const h of activeHoldings) {
    const isMatched = matchedTickers.has(h.ticker);
    if (isMatched) {
      matchedPositionWeight += h.weight;
    }

    const segs = ECONOMIC_KNOWLEDGE.segments_by_ticker[h.ticker] ?? [];
    if (segs.length === 0) {
      if (isMatched) unverifiedMatchedPositionWeight += h.weight;
      perHoldingBreakdown.push({
        ticker: h.ticker,
        holdingWeight: h.weight,
        verifiedCompanyRevenueShare: null,
        portfolioVerifiedContribution: null,
        hasDataGap: isMatched,
        gapReason: 'no_segments',
      });
      continue;
    }

    const hasProfitBasis = segs.some((s) => s.accounting_basis === 'profit');
    if (hasProfitBasis) {
      if (isMatched) unverifiedMatchedPositionWeight += h.weight;
      perHoldingBreakdown.push({
        ticker: h.ticker,
        holdingWeight: h.weight,
        verifiedCompanyRevenueShare: null,
        portfolioVerifiedContribution: null,
        hasDataGap: true,
        gapReason: 'profit_basis_excluded',
      });
      continue;
    }

    let companyVerifiedSum = 0;
    let hasAnyVerifiedAttr = false;
    let hasNullAttr = false;

    for (const seg of segs) {
      const attr = seg.demand_attributions.find((a) => a.demand_id === demandId);
      if (!attr) continue;
      if (attr.attributable_share === null) {
        hasNullAttr = true;
      } else if (Number.isFinite(attr.attributable_share)) {
        hasAnyVerifiedAttr = true;
        companyVerifiedSum += seg.share * attr.attributable_share;
      }
    }

    if (hasAnyVerifiedAttr) {
      const contrib = h.weight * companyVerifiedSum;
      verifiedRevenueExposureWeight += contrib;
      if (isMatched && hasNullAttr) {
        // Count only the unverified segment fraction toward data-gap weight
        const verifiedSegShareSum = segs.reduce((acc, seg) => {
          const a = seg.demand_attributions.find((x) => x.demand_id === demandId);
          return a && a.attributable_share !== null && Number.isFinite(a.attributable_share)
            ? acc + seg.share
            : acc;
        }, 0);
        unverifiedMatchedPositionWeight += h.weight * Math.max(0, 1 - verifiedSegShareSum);
      }
      perHoldingBreakdown.push({
        ticker: h.ticker,
        holdingWeight: h.weight,
        verifiedCompanyRevenueShare: companyVerifiedSum,
        portfolioVerifiedContribution: contrib,
        hasDataGap: hasNullAttr,
        gapReason: hasNullAttr ? 'subsegment_share_unverified' : 'none',
      });
    } else {
      if (isMatched) {
        unverifiedMatchedPositionWeight += h.weight;
      }
      perHoldingBreakdown.push({
        ticker: h.ticker,
        holdingWeight: h.weight,
        verifiedCompanyRevenueShare: null,
        portfolioVerifiedContribution: null,
        hasDataGap: isMatched || hasNullAttr,
        gapReason: 'subsegment_share_unverified',
      });
    }
  }

  return {
    demandId,
    matchedPositionWeight,
    matchedPositionAmount: matchedPositionWeight * totalBaseValue,
    verifiedRevenueExposureWeight,
    verifiedRevenueExposureAmount: verifiedRevenueExposureWeight * totalBaseValue,
    unverifiedMatchedPositionWeight,
    perHoldingBreakdown,
  };
}

// ============================================================================
// 3. Scenario Evaluation & 4-Bucket Conservation (P1.7)
// ============================================================================

export interface HoldingScenarioImpact {
  ticker: string;
  weight: number;
  baseValue: number;
  bucket: ScenarioBucket;
  magnitude: 'high' | 'medium' | 'low' | 'unknown';
  firstChannel: FirstChannel | 'unknown';
  lag: { zh: string; en: string };
  evidenceType: EvidenceType;
  rationale: { zh: string; en: string };
  opposingRationale?: { zh: string; en: string };
}

export interface ScenarioEvaluationResult {
  scenario: ScenarioDefinitionRecord;
  holdings: HoldingScenarioImpact[];
  buckets: Record<
    ScenarioBucket,
    {
      weight: number;
      amount: number;
      count: number;
      tickers: string[];
    }
  >;
  /** 校验四类权重之和 === 1（空仓时为 0） */
  bucketWeightSum: number;
  /** 按传统行业/角色分组的受压持仓市值结构（用于首屏可核查分层解释） */
  pressuredRoleBreakdown: Array<{
    roleKey: string;
    roleLabel: { zh: string; en: string };
    weight: number;
    amount: number;
    tickers: string[];
  }>;
  revenueExposureAudit: DemandRevenueExposureAudit | null;
}

/** 针对行业专属机制情景，哪些明显无关的防御/债券/黄金标的具有明确“影响有限”依据 */
const INDUSTRY_SCENARIO_INSULATED_SECTORS: Record<string, Set<string>> = {
  asic_custom_chip_shift: new Set(['必选消费', '医疗保健', '金融', '能源', '债券', '大宗商品', '现金等价物']),
  compute_up_efficiency_up: new Set(['必选消费', '医疗保健', '金融', '债券', '大宗商品', '现金等价物']),
  regional_power_price_up: new Set(['必选消费', '医疗保健', '债券', '大宗商品', '现金等价物']),
  grid_interconnection_delay: new Set(['必选消费', '医疗保健', '金融', '债券', '大宗商品', '现金等价物']),
  ev_brand_share_shift: new Set(['公用事业', '医疗保健', '必选消费', '通信服务', '债券', '大宗商品', '现金等价物']),
  auto_market_contraction: new Set(['公用事业', '医疗保健', '必选消费', '债券', '大宗商品', '现金等价物']),
};

function classifyRoleInScenario(asset: Asset | null, ticker: string): {
  key: string;
  label: { zh: string; en: string };
} {
  if (ticker === 'VST' || ticker === 'CEG' || asset?.gics_sector === '公用事业') {
    return { key: 'power_supply', label: { zh: '电力供应', en: 'Power Generation & Supply' } };
  }
  if (ticker === 'VRT' || ticker === 'ETN') {
    return {
      key: 'power_cooling_gear',
      label: { zh: '供电与散热设备', en: 'Power Distribution & Cooling Gear' },
    };
  }
  if (
    asset?.true_camp.includes('AI') ||
    ['NVDA', 'TSM', 'AVGO', 'AMD', '300308.SZ', '6857.T', '8035.T'].includes(ticker)
  ) {
    return {
      key: 'chips_optics_test',
      label: { zh: '芯片、光模块与半导体设备', en: 'Chips, Optics & Semi Equipment' },
    };
  }
  return {
    key: asset?.gics_sector ?? 'other',
    label: {
      zh: MARKET_UNIVERSE.reference_stocks[ticker]
        ? (MARKET_UNIVERSE.reference_stocks[ticker].sector as { zh: string; en: string }).zh
        : asset?.gics_sector ?? '其他业务',
      en: MARKET_UNIVERSE.reference_stocks[ticker]
        ? (MARKET_UNIVERSE.reference_stocks[ticker].sector as { zh: string; en: string }).en
        : asset?.gics_sector ?? 'Other Businesses',
    },
  };
}

export function evaluateScenarioForPortfolio(
  portfolio: NormalizedPortfolio,
  scenarioId: string,
): ScenarioEvaluationResult {
  const scenario =
    ECONOMIC_KNOWLEDGE.scenarios.find((s) => s.id === scenarioId) ??
    ECONOMIC_KNOWLEDGE.scenarios[0];

  const overrideMap = new Map<string, ScenarioOverrideRecord>(
    scenario.overrides.map((o) => [canonicalizeTicker(o.ticker), o]),
  );

  const buckets: ScenarioEvaluationResult['buckets'] = {
    pressured: { weight: 0, amount: 0, count: 0, tickers: [] },
    benefited: { weight: 0, amount: 0, count: 0, tickers: [] },
    limited: { weight: 0, amount: 0, count: 0, tickers: [] },
    unknown: { weight: 0, amount: 0, count: 0, tickers: [] },
  };

  const holdings: HoldingScenarioImpact[] = [];

  for (const h of portfolio.activeHoldings) {
    const ov = overrideMap.get(h.ticker);
    let impact: HoldingScenarioImpact;

    if (ov) {
      impact = {
        ticker: h.ticker,
        weight: h.weight,
        baseValue: h.baseValue,
        bucket: ov.direction,
        magnitude: ov.direction === 'unknown' ? 'unknown' : ov.magnitude,
        firstChannel: ov.first_channel,
        lag: ov.lag,
        evidenceType: ov.evidence_type,
        rationale: ov.rationale,
        opposingRationale: ov.opposing_rationale,
      };
    } else if (scenario.legacy_factor_fallback && h.asset) {
      const fb = scenario.legacy_factor_fallback;
      const rawScore = h.asset.factors[fb.factor_id];
      const affirmedLimited = fb.affirmative_limited_tickers
        .map(canonicalizeTicker)
        .includes(h.ticker);

      if (rawScore === undefined || rawScore === 0) {
        if (affirmedLimited) {
          impact = {
            ticker: h.ticker,
            weight: h.weight,
            baseValue: h.baseValue,
            bucket: 'limited',
            magnitude: 'low',
            firstChannel: 'revenue',
            lag: { zh: '直接敞口有限', en: 'Limited direct exposure' },
            evidenceType: 'analyst_inference',
            rationale: {
              zh: '核心收入与成本结构同该情景的直接传导路径交集较小，预计直接冲击有限。',
              en: 'Core revenue and cost structure have minimal direct transmission from this shock.',
            },
          };
        } else {
          impact = {
            ticker: h.ticker,
            weight: h.weight,
            baseValue: h.baseValue,
            bucket: 'unknown',
            magnitude: 'unknown',
            firstChannel: 'unknown',
            lag: { zh: '缺乏定量核实依据', en: 'Unverified transmission' },
            evidenceType: 'insufficient_data',
            rationale: {
              zh: '旧因子表记为 0 但缺少排除间接客户/供应链传导的明确证据，按审慎原则保留为尚无法判断。',
              en: 'Legacy score was 0 without affirmative proof of insulation; conservatively classified as unknown.',
            },
          };
        }
      } else {
        // Invert at most ONCE via shock_Sign
        const effective = rawScore * fb.shock_Sign;
        const bucket: ScenarioBucket = effective < 0 ? 'pressured' : 'benefited';
        const mag = Math.abs(rawScore) >= 2 ? 'high' : 'medium';
        impact = {
          ticker: h.ticker,
          weight: h.weight,
          baseValue: h.baseValue,
          bucket,
          magnitude: mag,
          firstChannel: fb.factor_id === 'us_rates' ? 'valuation' : 'revenue',
          lag: { zh: '1–4 个季度传导（基于演示因子假设）', en: '1–4Q transmission (demo factor assumption)' },
          evidenceType: 'demo_assumption',
          rationale:
            bucket === 'pressured'
              ? {
                  zh: '按业务因子方向假设，该情景对其主营需求、估值折现或成本端构成逆风（未换算为预计跌幅）。',
                  en: 'Based on directional factor assumptions, this scenario creates headwinds for demand, costs, or valuation.',
                }
              : {
                  zh: '按业务因子方向假设，该情景对其主营需求、息差或避险属性构成顺风（不代表可完全抵消其他持仓损失）。',
                  en: 'Based on directional factor assumptions, this scenario provides a tailwind (does not imply exact loss offset).',
                },
        };
      }
    } else {
      const insulatedSectors = INDUSTRY_SCENARIO_INSULATED_SECTORS[scenario.id];
      const isInsulated =
        h.asset && insulatedSectors ? insulatedSectors.has(h.asset.gics_sector) : false;

      if (isInsulated) {
        impact = {
          ticker: h.ticker,
          weight: h.weight,
          baseValue: h.baseValue,
          bucket: 'limited',
          magnitude: 'low',
          firstChannel: 'revenue',
          lag: { zh: '跨行业无直接业务传导', en: 'No direct industry transmission' },
          evidenceType: 'analyst_inference',
          rationale: {
            zh: '所属业务链条与该特定产业机制无直接上下游或客户预算重叠，直接影响有限。',
            en: 'Business operations do not share direct customers or supply chains with this industry-specific shock.',
          },
        };
      } else {
        impact = {
          ticker: h.ticker,
          weight: h.weight,
          baseValue: h.baseValue,
          bucket: 'unknown',
          magnitude: 'unknown',
          firstChannel: 'unknown',
          lag: { zh: '资料不足，未自动归为中性', en: 'Insufficient data; not assumed neutral' },
          evidenceType: 'insufficient_data',
          rationale: {
            zh: '缺少该标的在此细分情景下的核验记录；没有记录代表未知，不能自动判定为独立或无影响。',
            en: 'No verified transmission record for this holding under this granular scenario; treated as unknown rather than neutral.',
          },
        };
      }
    }

    holdings.push(impact);
    const b = buckets[impact.bucket];
    b.weight += h.weight;
    b.amount += h.baseValue;
    b.count += 1;
    b.tickers.push(h.ticker);
  }

  const bucketWeightSum =
    buckets.pressured.weight +
    buckets.benefited.weight +
    buckets.limited.weight +
    buckets.unknown.weight;

  // Group pressured holdings by economic role for transparent first-screen breakdown
  const roleMap = new Map<
    string,
    { roleLabel: { zh: string; en: string }; weight: number; amount: number; tickers: string[] }
  >();
  for (const item of holdings) {
    if (item.bucket !== 'pressured') continue;
    const asset = CATALOG_BY_TICKER.get(item.ticker) ?? null;
    const role = classifyRoleInScenario(asset, item.ticker);
    const prev = roleMap.get(role.key);
    if (prev) {
      prev.weight += item.weight;
      prev.amount += item.baseValue;
      prev.tickers.push(item.ticker);
    } else {
      roleMap.set(role.key, {
        roleLabel: role.label,
        weight: item.weight,
        amount: item.baseValue,
        tickers: [item.ticker],
      });
    }
  }
  const pressuredRoleBreakdown = [...roleMap.entries()]
    .map(([roleKey, val]) => ({ roleKey, ...val }))
    .sort((a, b) => b.weight - a.weight);

  const revenueExposureAudit = scenario.target_demand_id
    ? computeVerifiableDemandRevenueExposure(
        portfolio.activeHoldings,
        portfolio.totalBaseValue,
        scenario.target_demand_id,
        new Set(buckets.pressured.tickers),
      )
    : null;

  return {
    scenario,
    holdings,
    buckets,
    bucketWeightSum,
    pressuredRoleBreakdown,
    revenueExposureAudit,
  };
}

export interface RankedRiskSummary {
  allEvaluations: ScenarioEvaluationResult[];
  /** 涉及 >= 2 只持仓的共同承压情景，严格按涉及仓位比例降序排列（绝不宣称“预计损失最大”） */
  topSharedScenarios: ScenarioEvaluationResult[];
  /** 单一重仓风险单列（单只持仓权重 >= 25%） */
  singleStockConcentrationRisks: ActiveHolding[];
}

export function rankPortfolioScenarios(portfolio: NormalizedPortfolio): RankedRiskSummary {
  if (portfolio.activeHoldings.length === 0) {
    return {
      allEvaluations: [],
      topSharedScenarios: [],
      singleStockConcentrationRisks: [],
    };
  }

  const allEvaluations = ECONOMIC_KNOWLEDGE.scenarios.map((sc) =>
    evaluateScenarioForPortfolio(portfolio, sc.id),
  );

  const topSharedScenarios = allEvaluations
    .filter((ev) => ev.buckets.pressured.count >= 2 && ev.buckets.pressured.weight > 0)
    .sort((a, b) => {
      const diffW = b.buckets.pressured.weight - a.buckets.pressured.weight;
      if (Math.abs(diffW) > 1e-9) return diffW;
      return b.buckets.pressured.count - a.buckets.pressured.count;
    });

  const singleStockConcentrationRisks = portfolio.activeHoldings.filter(
    (h) => h.weight >= 0.25 - 1e-9,
  );

  return {
    allEvaluations,
    topSharedScenarios,
    singleStockConcentrationRisks,
  };
}

// ============================================================================
// 4. Independent Historical Verification (P2.9)
// ============================================================================

export type PairStabilityStatus = 'stable' | 'short_sample' | 'window_reversal' | 'insufficient';

export interface HistoricalPairAudit {
  tickerA: string;
  tickerB: string;
  sameSector: boolean;
  rawCorr: number | null;
  rawValidWeeks: number;
  residualCorr: number | null;
  residualValidWeeks: number;
  otherWindowResidualCorr: number | null;
  benchmarkPaused: boolean;
  stability: PairStabilityStatus;
}

export interface LeaveOutThemeEvaluation {
  themeId: string;
  bundle: LeaveOutThemeFactorBundle;
  metric: FactorExposureMetric;
  otherWindowMetric: FactorExposureMetric;
  windowReversed: boolean;
}

export interface HistoricalVerificationSnapshot {
  risk: RiskAttribution;
  mode: MarketDataMode;
  isSimulated: boolean;
  isStale: boolean;
  generatedAt: string;
  windowWeeks: RollingWindowWeeks;
  dateRange: { start: string; end: string } | null;
  returnCurrencyBasis: 'local' | 'base_currency' | 'base_paused_missing_fx';
  provenanceByTicker: Record<string, SeriesProvenance>;
  missingOrShortHoldings: Array<{
    ticker: string;
    weight: number;
    validWeeks: number;
    reason: string;
  }>;
  benchmarkMissingHoldings: string[];
  coveredHoldingsWeight: number;
  rawMatrix: Record<string, Record<string, PairwiseCorrelationMetric>>;
  residualMatrix: Record<string, Record<string, PairwiseCorrelationMetric>>;
  notablePairs: HistoricalPairAudit[];
  portfolioThemes: LeaveOutThemeEvaluation[];
  assetThemesByTicker: Record<string, LeaveOutThemeEvaluation[]>;
  portfolioCohortCoverageWeight: number;
  portfolioCohortExcludedTickers: string[];
  subperiodStats: HistoricalSubperiodStats;
}

function classifyStability(
  corrCurr: number | null,
  nCurr: number,
  corrOther: number | null,
  minWeeks: number,
): PairStabilityStatus {
  if (corrCurr === null || nCurr < minWeeks) return 'insufficient';
  if (
    corrOther !== null &&
    ((corrCurr > 0.2 && corrOther < -0.1) ||
      (corrCurr < -0.2 && corrOther > 0.1) ||
      Math.abs(corrCurr - corrOther) >= 0.35)
  ) {
    return 'window_reversal';
  }
  if (nCurr < 16) return 'short_sample';
  return 'stable';
}

export function evaluateHistoricalVerification(
  portfolio: NormalizedPortfolio,
  windowWeeks: RollingWindowWeeks,
  options?: {
    mode?: MarketDataMode;
    useBaseCurrencyReturns?: boolean;
    overrideDataset?: ColdFactorsDataset;
    referenceNowIso?: string;
  },
): HistoricalVerificationSnapshot {
  const mode = options?.mode ?? 'real';
  const tickers = portfolio.activeHoldings.map((h) => h.ticker);
  const otherWeeks: RollingWindowWeeks = windowWeeks === 12 ? 26 : 12;
  const minWeeks = MARKET_UNIVERSE.thresholds.min_valid_weeks;

  const loadedCurr = loadWindowDataSync(tickers, windowWeeks, {
    mode,
    baseCurrency: portfolio.baseCurrency,
    overrideDataset: options?.overrideDataset,
    referenceNowIso: options?.referenceNowIso,
  });
  const loadedOther = loadWindowDataSync(tickers, otherWeeks, {
    mode,
    baseCurrency: portfolio.baseCurrency,
    overrideDataset: options?.overrideDataset,
    referenceNowIso: options?.referenceNowIso,
  });

  const dateRange =
    loadedCurr.sortedWeeks.length >= 2
      ? {
          start: loadedCurr.sortedWeeks[0],
          end: loadedCurr.sortedWeeks[loadedCurr.sortedWeeks.length - 1],
        }
      : null;

  // Determine whether base-currency return series is available across all foreign holdings
  let returnCurrencyBasis: HistoricalVerificationSnapshot['returnCurrencyBasis'] = 'local';
  const rawSeriesForHoldingView: Record<string, ReturnSeriesMap | undefined> = {};

  if (options?.useBaseCurrencyReturns) {
    const anyMissingFx = tickers.some(
      (t) => loadedCurr.baseCurrencyReturnsByTicker[t] === null,
    );
    if (anyMissingFx) {
      returnCurrencyBasis = 'base_paused_missing_fx';
      for (const t of tickers) rawSeriesForHoldingView[t] = loadedCurr.rawLocalReturnsByTicker[t];
    } else {
      returnCurrencyBasis = 'base_currency';
      for (const t of tickers) {
        rawSeriesForHoldingView[t] = loadedCurr.baseCurrencyReturnsByTicker[t] ?? undefined;
      }
    }
  } else {
    for (const t of tickers) rawSeriesForHoldingView[t] = loadedCurr.rawLocalReturnsByTicker[t];
  }

  const rawMatrix = computeRawPairwiseSpearmanMatrix(
    tickers,
    rawSeriesForHoldingView,
    loadedCurr.allowedWeeks,
    minWeeks,
  );
  const residualMatrix = computePairwiseSpearmanMatrix(
    tickers,
    loadedCurr.residualsByTicker,
    loadedCurr.allowedWeeks,
    minWeeks,
  );
  const residualMatrixOther = computePairwiseSpearmanMatrix(
    tickers,
    loadedOther.residualsByTicker,
    loadedOther.allowedWeeks,
    minWeeks,
  );

  const missingOrShortHoldings: HistoricalVerificationSnapshot['missingOrShortHoldings'] = [];
  const benchmarkMissingHoldings: string[] = [];
  let coveredHoldingsWeight = 0;

  for (const h of portfolio.activeHoldings) {
    const prov = loadedCurr.provenanceByTicker[h.ticker];
    const rawCountInWin = [...(loadedCurr.rawLocalReturnsByTicker[h.ticker]?.keys() ?? [])].filter(
      (w) => loadedCurr.allowedWeeks.has(w),
    ).length;

    if (loadedCurr.benchmarkStatusByTicker[h.ticker]?.benchmarkMissing) {
      benchmarkMissingHoldings.push(h.ticker);
    }

    if (!prov || prov.status !== 'ok' || rawCountInWin < minWeeks) {
      missingOrShortHoldings.push({
        ticker: h.ticker,
        weight: h.weight,
        validWeeks: rawCountInWin,
        reason: prov?.missing_reason ?? `only_${rawCountInWin}_weeks_in_window`,
      });
    } else {
      coveredHoldingsWeight += h.weight;
    }
  }

  // Collect notable co-moving pairs (BOTH cross-sector AND same-sector!)
  const notablePairs: HistoricalPairAudit[] = [];
  for (let i = 0; i < portfolio.activeHoldings.length; i++) {
    for (let j = i + 1; j < portfolio.activeHoldings.length; j++) {
      const hA = portfolio.activeHoldings[i];
      const hB = portfolio.activeHoldings[j];
      const rawCell = rawMatrix[hA.ticker]?.[hB.ticker];
      const resCell = residualMatrix[hA.ticker]?.[hB.ticker];
      const resOther = residualMatrixOther[hA.ticker]?.[hB.ticker];
      const benchPaused =
        Boolean(loadedCurr.benchmarkStatusByTicker[hA.ticker]?.benchmarkMissing) ||
        Boolean(loadedCurr.benchmarkStatusByTicker[hB.ticker]?.benchmarkMissing);

      const primaryCorr = benchPaused ? rawCell?.corr ?? null : resCell?.corr ?? null;
      const primaryWeeks = benchPaused ? rawCell?.validWeeks ?? 0 : resCell?.validWeeks ?? 0;
      const sameSector =
        Boolean(hA.asset && hB.asset) && hA.asset!.gics_sector === hB.asset!.gics_sector;

      const stability = classifyStability(
        primaryCorr,
        primaryWeeks,
        benchPaused ? null : resOther?.corr ?? null,
        minWeeks,
      );

      if (primaryCorr !== null && (primaryCorr >= 0.5 || stability === 'window_reversal')) {
        notablePairs.push({
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          sameSector,
          rawCorr: rawCell?.corr ?? null,
          rawValidWeeks: rawCell?.validWeeks ?? 0,
          residualCorr: benchPaused ? null : resCell?.corr ?? null,
          residualValidWeeks: benchPaused ? 0 : resCell?.validWeeks ?? 0,
          otherWindowResidualCorr: benchPaused ? null : resOther?.corr ?? null,
          benchmarkPaused: benchPaused,
          stability,
        });
      }
    }
  }

  notablePairs.sort((a, b) => {
    const ca = a.residualCorr ?? a.rawCorr ?? -2;
    const cb = b.residualCorr ?? b.rawCorr ?? -2;
    return cb - ca;
  });

  // Self-overlap-free Theme Validation:
  // 1) Portfolio level: exclude ALL active portfolio tickers from theme baskets!
  const weightsByTicker = Object.fromEntries(
    portfolio.activeHoldings.map((h) => [h.ticker, h.weight]),
  );
  // The risk panel always measures the investor's base currency including FX.
  // A midweek cache can already carry the coming Friday's label.
  const asOf = Math.min(Date.parse(loadedCurr.datasetGeneratedAt),
    options?.referenceNowIso ? Date.parse(options.referenceNowIso) : Date.now());
  const completed = loadedCurr.dataset.master_weeks
    .filter(date => Date.parse(date + 'T21:00:00Z') <= asOf).slice(-windowWeeks);
  const risk = computeRiskAttribution(tickers, weightsByTicker, loadedCurr.baseCurrencyReturnsByTicker,
    completed, minWeeks);
  if (portfolio.invalidEntries.length) {
    risk.status = 'invalid';
    risk.rows = [];
    risk.weeklyVolatility = null;
  }
  const resMapsCurr = Object.fromEntries(
    tickers.map((t) => [
      t,
      loadedCurr.residualsByTicker[t]?.status === 'ok'
        ? loadedCurr.residualsByTicker[t].residuals
        : undefined,
    ]),
  );
  const resMapsOther = Object.fromEntries(
    tickers.map((t) => [
      t,
      loadedOther.residualsByTicker[t]?.status === 'ok'
        ? loadedOther.residualsByTicker[t].residuals
        : undefined,
    ]),
  );

  const cohortCurr = computeFixedCohortPortfolioSeries(
    tickers,
    weightsByTicker,
    resMapsCurr,
    loadedCurr.sortedWeeks,
    minWeeks,
  );
  const cohortOther = computeFixedCohortPortfolioSeries(
    tickers,
    weightsByTicker,
    resMapsOther,
    loadedOther.sortedWeeks,
    minWeeks,
  );

  const portfolioLeaveOutCurr = buildLeaveOutThemeFactors(loadedCurr, new Set(tickers));
  const portfolioLeaveOutOther = buildLeaveOutThemeFactors(loadedOther, new Set(tickers));

  const regPortCurr = regressOnFactors(
    cohortCurr.series,
    Object.fromEntries(
      Object.entries(portfolioLeaveOutCurr).map(([k, v]) => [k, v.factor]),
    ),
    loadedCurr.allowedWeeks,
    minWeeks,
  );
  const regPortOther = regressOnFactors(
    cohortOther.series,
    Object.fromEntries(
      Object.entries(portfolioLeaveOutOther).map(([k, v]) => [k, v.factor]),
    ),
    loadedOther.allowedWeeks,
    minWeeks,
  );

  const buildThemeEvalList = (
    bundles: Record<string, LeaveOutThemeFactorBundle>,
    currMetrics: Record<string, FactorExposureMetric>,
    otherMetrics: Record<string, FactorExposureMetric>,
  ): LeaveOutThemeEvaluation[] =>
    MARKET_UNIVERSE.themes.map((th) => {
      const m1 = currMetrics[th.id];
      const m2 = otherMetrics[th.id];
      const sig1 =
        m1?.status === 'ok' &&
        m1.beta !== null &&
        m1.pValue !== null &&
        Math.abs(m1.beta) > MARKET_UNIVERSE.thresholds.theme_min_abs_beta &&
        m1.pValue < MARKET_UNIVERSE.thresholds.theme_max_p_value;
      const sig2 =
        m2?.status === 'ok' &&
        m2.beta !== null &&
        m2.pValue !== null &&
        Math.abs(m2.beta) > MARKET_UNIVERSE.thresholds.theme_min_abs_beta &&
        m2.pValue < MARKET_UNIVERSE.thresholds.theme_max_p_value;
      const reversed =
        Boolean(sig1 && sig2 && m1.beta! * m2.beta! < 0) ||
        Boolean(sig1 !== sig2 && m1?.status === 'ok' && m2?.status === 'ok');

      return {
        themeId: th.id,
        bundle: bundles[th.id],
        metric: m1,
        otherWindowMetric: m2,
        windowReversed: reversed,
      };
    });

  const portfolioThemes = buildThemeEvalList(
    portfolioLeaveOutCurr,
    regPortCurr,
    regPortOther,
  );

  // 2) Single-stock level: strip ONLY that stock itself from theme baskets!
  const assetThemesByTicker: Record<string, LeaveOutThemeEvaluation[]> = {};
  for (const t of tickers) {
    const loCurr = buildLeaveOutThemeFactors(loadedCurr, new Set([t]));
    const loOther = buildLeaveOutThemeFactors(loadedOther, new Set([t]));
    const r1 = regressOnFactors(
      loadedCurr.residualsByTicker[t]?.status === 'ok'
        ? loadedCurr.residualsByTicker[t].residuals
        : new Map(),
      Object.fromEntries(Object.entries(loCurr).map(([k, v]) => [k, v.factor])),
      loadedCurr.allowedWeeks,
      minWeeks,
    );
    const r2 = regressOnFactors(
      loadedOther.residualsByTicker[t]?.status === 'ok'
        ? loadedOther.residualsByTicker[t].residuals
        : new Map(),
      Object.fromEntries(Object.entries(loOther).map(([k, v]) => [k, v.factor])),
      loadedOther.allowedWeeks,
      minWeeks,
    );
    assetThemesByTicker[t] = buildThemeEvalList(loCurr, r1, r2);
  }

  // 3) Sub-period stress / drawdown simulation (fixed initial cohort, never silent weekly redistribution)
  const subperiodStats = computeSubperiodDrawdownStats(
    tickers,
    weightsByTicker,
    rawSeriesForHoldingView,
    loadedCurr.sortedWeeks,
    minWeeks,
  );

  return {
    mode,
    risk,
    isSimulated: loadedCurr.isSimulated,
    isStale: loadedCurr.isStale,
    generatedAt: loadedCurr.datasetGeneratedAt,
    windowWeeks,
    dateRange,
    returnCurrencyBasis,
    provenanceByTicker: loadedCurr.provenanceByTicker,
    missingOrShortHoldings,
    benchmarkMissingHoldings,
    coveredHoldingsWeight,
    rawMatrix,
    residualMatrix,
    notablePairs,
    portfolioThemes,
    assetThemesByTicker,
    portfolioCohortCoverageWeight: cohortCurr.coveredWeightRatio,
    portfolioCohortExcludedTickers: cohortCurr.excludedIds,
    subperiodStats,
  };
}

/**
 * Bounded-depth (1-hop `Company -> Driver <- Company`), acyclic, deduplicated derivation of
 * shared economic driver candidate clues scoped STRICTLY to the user's currently active holdings.
 * Scales O(k) over selected holdings regardless of whether Security Master has 54 or 1,000+ securities.
 *
 * Explicitly separates derived shared-driver clues from direct commercial contracts/relations.
 */
export function deriveSharedDriversForPortfolio(
  activeHoldings: ActiveHolding[],
  knowledge: EconomicKnowledgeFile = ECONOMIC_KNOWLEDGE,
): DerivedSharedDriverClue[] {
  if (activeHoldings.length < 2) return [];

  const drivers = knowledge.economic_drivers ?? [];
  const exposures = knowledge.company_exposures ?? [];
  if (drivers.length === 0 || exposures.length === 0) return [];

  const holdingByTicker = new Map(activeHoldings.map((h) => [h.ticker, h]));
  const driverById = new Map(drivers.map((d) => [d.id, d]));

  // Group exposures by driver_id, deduplicating at most one primary exposure per (driver_id, ticker)
  const byDriver = new Map<string, Map<string, CompanyExposureRecord>>();
  for (const exp of exposures) {
    if (exp.review_status === 'rejected') continue;
    const tk = canonicalizeTicker(exp.ticker);
    if (!holdingByTicker.has(tk)) continue;
    if (!driverById.has(exp.driver_id)) continue;

    let tickerMap = byDriver.get(exp.driver_id);
    if (!tickerMap) {
      tickerMap = new Map();
      byDriver.set(exp.driver_id, tickerMap);
    }
    const existing = tickerMap.get(tk);
    // Keep highest-strength / approved exposure per (driver, ticker) to prevent duplicate counting
    if (
      !existing ||
      (exp.review_status === 'approved' && existing.review_status !== 'approved') ||
      (exp.strength === 'high' && existing.strength !== 'high')
    ) {
      tickerMap.set(tk, exp);
    }
  }

  const clues: DerivedSharedDriverClue[] = [];
  for (const [driverId, tickerMap] of byDriver.entries()) {
    if (tickerMap.size < 2) continue;
    const drv = driverById.get(driverId)!;

    const contributingExposures: DerivedSharedDriverClue['contributingExposures'] = [];
    const directions = new Set<'positive' | 'negative'>();
    let combinedWeight = 0;
    let combinedAmount = 0;

    for (const [tk, exp] of tickerMap.entries()) {
      const h = holdingByTicker.get(tk)!;
      combinedWeight += h.weight;
      combinedAmount += h.baseValue;
      directions.add(exp.direction);
      contributingExposures.push({
        ticker: tk,
        weight: h.weight,
        businessName: exp.business_name,
        direction: exp.direction,
        strength: exp.strength,
        evidenceType: exp.evidence_type,
        reviewStatus: exp.review_status,
        conditions: exp.conditions,
        invalidation: exp.invalidation,
        sourceUrl: exp.source_url,
      });
    }

    contributingExposures.sort((a, b) => b.weight - a.weight);
    const directionSummary = directions.size === 1 ? 'same_direction' : 'opposing_direction';

    clues.push({
      driverId,
      driverName: drv.name,
      driverDescription: drv.description,
      sharedTickers: contributingExposures.map((c) => c.ticker),
      combinedWeight,
      combinedAmount,
      directionSummary,
      region: drv.typical_region,
      horizon: drv.typical_horizon,
      derivationNote:
        directionSummary === 'same_direction'
          ? {
              zh: '候选共享驱动线索（1 跳推导）：上述持仓均暴露于同一经济驱动且方向一致；这构成共同风险线索，直接商业合同或替代关系请以单独披露证据为准。',
              en: 'Derived shared-driver clue (1-hop): These holdings share same-direction exposure to this driver — treat as a candidate risk clue; direct contracts or substitutes require separate bilateral evidence.',
            }
          : {
              zh: '候选双向驱动线索（1 跳推导）：上述持仓受同一经济驱动影响但方向相反（如卖方与买方）；相反方向不代表固定对冲比例，仍受合同锁价与个体基本面制约。',
              en: 'Derived opposing-driver clue (1-hop): These holdings expose opposite sides of the same driver (e.g., seller vs buyer); opposing sensitivity does not guarantee a fixed hedge ratio.',
            },
      contributingExposures,
    });
  }

  clues.sort((a, b) => {
    const diff = b.combinedWeight - a.combinedWeight;
    if (Math.abs(diff) > 1e-9) return diff;
    return b.sharedTickers.length - a.sharedTickers.length;
  });
  return clues;
}

// ============================================================================
// 5. Complete Single-Source-of-Truth Diagnostic Snapshot (with Language-Independent Cache)
// ============================================================================

export interface PortfolioDiagnosticSnapshot {
  portfolio: NormalizedPortfolio;
  activeScenarioId: string;
  activeScenarioEval: ScenarioEvaluationResult;
  rankedRisks: RankedRiskSummary;
  relations: {
    allRelations: EconomicRelationRecord[];
    groupedByPair: PairRelationGroup[];
  };
  /** 1-hop derived shared economic driver clues scoped strictly to active holdings */
  derivedDriverClues: DerivedSharedDriverClue[];
  history: HistoricalVerificationSnapshot;
}

export interface DiagnosticOptions {
  baseCurrency?: CurrencyCode;
  inputCurrencyMode?: 'unified_base' | 'native_asset_currency';
  scenarioId?: string;
  windowWeeks?: RollingWindowWeeks;
  marketDataMode?: MarketDataMode;
  useBaseCurrencyReturns?: boolean;
  customFxRatesToBase?: Partial<Record<CurrencyCode, number>>;
  customEtfDisclosures?: Record<string, EtfDisclosureRecord>;
  overrideDataset?: ColdFactorsDataset;
  referenceNowIso?: string;
  /** Optional cache bypass for tests that mutate global knowledge */
  bypassCache?: boolean;
}

const SNAPSHOT_CACHE = new Map<string, PortfolioDiagnosticSnapshot>();
const MAX_SNAPSHOT_CACHE_SIZE = 48;

export function clearDiagnosticSnapshotCache(): void {
  SNAPSHOT_CACHE.clear();
}

function buildSnapshotCacheKey(
  entries: RawHoldingInput[],
  dataset: ColdFactorsDataset,
  options?: DiagnosticOptions,
): string | null {
  // Skip cache if custom test overrides are provided
  if (
    options?.bypassCache ||
    options?.overrideDataset ||
    options?.customFxRatesToBase ||
    options?.customEtfDisclosures ||
    options?.referenceNowIso
  ) {
    return null;
  }
  const normalizedPairs = entries
    .map((e) => `${canonicalizeTicker(e.ticker)}:${Number.isFinite(e.amount) ? e.amount : 'NaN'}:${e.currency ?? ''}`)
    .sort()
    .join('|');
  return [
    dataset.meta.dataset_kind,
    dataset.meta.generated_at,
    dataset.meta.ok_stock_count,
    options?.baseCurrency ?? 'CNY',
    options?.inputCurrencyMode ?? 'unified_base',
    options?.scenarioId ?? 'auto',
    options?.windowWeeks ?? 12,
    options?.useBaseCurrencyReturns ? 'base' : 'local',
    normalizedPairs,
  ].join('::');
}

export function buildPortfolioDiagnosticSnapshot(
  entries: RawHoldingInput[],
  options?: DiagnosticOptions,
): PortfolioDiagnosticSnapshot {
  const mode: MarketDataMode = options?.marketDataMode ?? 'real';
  const dataset = options?.overrideDataset ?? getDatasetSync(mode);
  const windowWeeks: RollingWindowWeeks = options?.windowWeeks ?? 12;

  const cacheKey = buildSnapshotCacheKey(entries, dataset, options);
  if (cacheKey && SNAPSHOT_CACHE.has(cacheKey)) {
    return SNAPSHOT_CACHE.get(cacheKey)!;
  }

  const portfolio = normalizePortfolioHoldings(entries, {
    baseCurrency: options?.baseCurrency ?? 'CNY',
    inputCurrencyMode: options?.inputCurrencyMode ?? 'unified_base',
    dataset,
    customFxRatesToBase: options?.customFxRatesToBase,
    customEtfDisclosures: options?.customEtfDisclosures,
  });

  const rankedRisks = rankPortfolioScenarios(portfolio);
  const defaultScenarioId =
    options?.scenarioId ??
    rankedRisks.topSharedScenarios[0]?.scenario.id ??
    'ai_capex_slowdown';

  const activeScenarioEval = evaluateScenarioForPortfolio(portfolio, defaultScenarioId);
  const relations = extractActiveRelations(portfolio.activeHoldings);
  const derivedDriverClues = deriveSharedDriversForPortfolio(portfolio.activeHoldings);
  const history = evaluateHistoricalVerification(portfolio, windowWeeks, {
    mode,
    useBaseCurrencyReturns: options?.useBaseCurrencyReturns ?? false,
    overrideDataset: options?.overrideDataset,
    referenceNowIso: options?.referenceNowIso,
  });

  const snapshot: PortfolioDiagnosticSnapshot = {
    portfolio,
    activeScenarioId: activeScenarioEval.scenario.id,
    activeScenarioEval,
    rankedRisks,
    relations,
    derivedDriverClues,
    history,
  };

  if (cacheKey) {
    if (SNAPSHOT_CACHE.size >= MAX_SNAPSHOT_CACHE_SIZE) {
      const oldestKey = SNAPSHOT_CACHE.keys().next().value;
      if (oldestKey) SNAPSHOT_CACHE.delete(oldestKey);
    }
    SNAPSHOT_CACHE.set(cacheKey, snapshot);
  }

  return snapshot;
}

// ============================================================================
// 6. Reversible Trade What-If Simulator (P2.10)
// ============================================================================

export type TradeAdjustmentMode =
  | 'rebalance_fixed_capital'
  | 'add_external_capital'
  | 'trim_holding';

export interface TradeAdjustmentSpec {
  mode: TradeAdjustmentMode;
  /** 目标买入或减持的证券代码 */
  targetTicker: string;
  /** 调仓金额（按当前本位币口径） */
  amountBase: number;
  /** 固定总本金模式下：'pro_rata' 按现有非目标仓位等比例腾出资金，或 'specific' 从指定持仓减仓 */
  fundingMethod?: 'pro_rata' | 'specific';
  /** 'specific' 模式下指定从哪些持仓腾出资金 */
  fundingSourceTickers?: string[];
}

export interface TradeSimulationResult {
  status: 'ok' | 'invalid_amount' | 'insufficient_source_funds' | 'empty_portfolio' | 'missing_fx_rate' | 'invalid_holdings';
  spec: TradeAdjustmentSpec;
  proposedEntries: RawHoldingInput[];
  before: PortfolioDiagnosticSnapshot;
  after: PortfolioDiagnosticSnapshot;
  diff: {
    totalBaseDelta: number;
    top1WeightBefore: number;
    top1WeightAfter: number;
    effectiveNBefore: number;
    effectiveNAfter: number;
    pressuredWeightBefore: number;
    pressuredWeightAfter: number;
    pressuredAmountBefore: number;
    pressuredAmountAfter: number;
    unknownWeightBefore: number;
    unknownWeightAfter: number;
    unknownAmountBefore: number;
    unknownAmountAfter: number;
    historyCoverageBefore: number;
    historyCoverageAfter: number;
    /** 关键警示 1：占比下降仅仅是因为追加外部资金做大了分母，原受压绝对金额丝毫未减 */
    isPureDenominatorDilution: boolean;
    /** 关键警示 2：换入的新标的在该情景下属于未知敞口，不能宣称风险已缓解 */
    targetIsUnknownInScenario: boolean;
    /** 调仓后其他情景中新增或放大的共同风险 */
    newlyIncreasedScenarios: Array<{
      scenarioId: string;
      scenarioName: { zh: string; en: string };
      pressuredAmountDelta: number;
      pressuredWeightDelta: number;
    }>;
  };
}

/**
 * 纯函数模拟调仓（绝不修改原持仓数组）：
 * 两边严格使用同一情景、同一期限、同一行情快照和同一计价本位币进行对比。
 */
export function simulatePortfolioAdjustment(
  currentEntries: RawHoldingInput[],
  spec: TradeAdjustmentSpec,
  options?: DiagnosticOptions,
): TradeSimulationResult {
  const before = buildPortfolioDiagnosticSnapshot(currentEntries, options);
  const pinnedOptions: DiagnosticOptions = {
    ...options,
    scenarioId: before.activeScenarioId,
  };

  const blocked = (status: 'missing_fx_rate' | 'invalid_holdings'): TradeSimulationResult => ({
    status, spec, proposedEntries: currentEntries, before, after: before, diff: emptyDiff(before),
  });
  if (before.portfolio.invalidEntries.length) {
    return blocked(before.portfolio.invalidEntries.some(e => e.reason === 'missing_fx_rate')
      ? 'missing_fx_rate' : 'invalid_holdings');
  }
  const target = canonicalizeTicker(spec.targetTicker);
  if (!target || !Number.isFinite(spec.amountBase) || spec.amountBase <= 0) {
    return {
      status: 'invalid_amount',
      spec,
      proposedEntries: currentEntries,
      before,
      after: before,
      diff: emptyDiff(before),
    };
  }

  if (before.portfolio.activeHoldings.length === 0 && spec.mode !== 'add_external_capital') {
    return {
      status: 'empty_portfolio',
      spec,
      proposedEntries: currentEntries,
      before,
      after: before,
      diff: emptyDiff(before),
    };
  }

  // Work in unified base-currency amounts so comparison is apples-to-apples, then map back cleanly
  const baseBalances = new Map<string, number>();
  for (const h of before.portfolio.activeHoldings) {
    baseBalances.set(h.ticker, h.baseValue);
  }

  if (spec.mode === 'add_external_capital') {
    baseBalances.set(target, (baseBalances.get(target) ?? 0) + spec.amountBase);
  } else if (spec.mode === 'trim_holding') {
    const cur = baseBalances.get(target) ?? 0;
    if (spec.amountBase > cur + 1e-6) {
      return {
        status: 'insufficient_source_funds',
        spec,
        proposedEntries: currentEntries,
        before,
        after: before,
        diff: emptyDiff(before),
      };
    }
    baseBalances.set(target, Math.max(0, cur - spec.amountBase));
  } else {
    // 'rebalance_fixed_capital': fund purchase of `target` by trimming source holdings
    const method = spec.fundingMethod ?? 'pro_rata';
    const candidateSources =
      method === 'specific' && spec.fundingSourceTickers && spec.fundingSourceTickers.length > 0
        ? spec.fundingSourceTickers.map(canonicalizeTicker).filter((t) => t !== target)
        : [...baseBalances.keys()].filter((t) => t !== target);

    const availablePool = candidateSources.reduce((s, t) => s + (baseBalances.get(t) ?? 0), 0);
    if (spec.amountBase > availablePool + 1e-6 || availablePool <= 0) {
      return {
        status: 'insufficient_source_funds',
        spec,
        proposedEntries: currentEntries,
        before,
        after: before,
        diff: emptyDiff(before),
      };
    }

    for (const src of candidateSources) {
      const curVal = baseBalances.get(src) ?? 0;
      const share = curVal / availablePool;
      const nextVal = Math.max(0, curVal - spec.amountBase * share);
      baseBalances.set(src, nextVal);
    }
    baseBalances.set(target, (baseBalances.get(target) ?? 0) + spec.amountBase);
  }

  // Convert back to RawHoldingInput[] preserving original currencies when possible
  const origByTicker = new Map(
    before.portfolio.activeHoldings.map((h) => [h.ticker, h]),
  );
  const proposedEntries: RawHoldingInput[] = [];
  for (const [tk, bVal] of baseBalances.entries()) {
    if (bVal <= 1e-8) continue;
    const orig = origByTicker.get(tk);
    if (orig && orig.fxRateToBase > 0) {
      proposedEntries.push({
        ticker: tk,
        amount: bVal / orig.fxRateToBase,
        currency: orig.assetCurrency,
      });
    } else {
      const base = before.portfolio.baseCurrency;
      const currency = options?.inputCurrencyMode === 'native_asset_currency' ? inferAssetCurrency(tk) : base;
      const { rate } = resolveFxRateToBase(currency, base,
        options?.overrideDataset ?? getDatasetSync(options?.marketDataMode), options?.customFxRatesToBase);
      if (!rate) return blocked('missing_fx_rate');
      proposedEntries.push({ ticker: tk, amount: bVal / rate, currency });
    }
  }

  const after = buildPortfolioDiagnosticSnapshot(proposedEntries, pinnedOptions);

  const pBefore = before.activeScenarioEval.buckets.pressured;
  const pAfter = after.activeScenarioEval.buckets.pressured;
  const uBefore = before.activeScenarioEval.buckets.unknown;
  const uAfter = after.activeScenarioEval.buckets.unknown;

  const isPureDenominatorDilution =
    after.portfolio.totalBaseValue > before.portfolio.totalBaseValue + 1e-4 &&
    pAfter.weight < pBefore.weight - 1e-4 &&
    pAfter.amount >= pBefore.amount - 1e-2;

  const targetEvalInAfter = after.activeScenarioEval.holdings.find((h) => h.ticker === target);
  const targetIsUnknownInScenario = targetEvalInAfter?.bucket === 'unknown';

  const beforeByScen = new Map(
    before.rankedRisks.allEvaluations.map((ev) => [ev.scenario.id, ev]),
  );
  const newlyIncreasedScenarios: TradeSimulationResult['diff']['newlyIncreasedScenarios'] = [];
  for (const evAfter of after.rankedRisks.allEvaluations) {
    if (evAfter.scenario.id === before.activeScenarioId) continue;
    const evBefore = beforeByScen.get(evAfter.scenario.id);
    const amtDelta =
      evAfter.buckets.pressured.amount - (evBefore?.buckets.pressured.amount ?? 0);
    const wDelta =
      evAfter.buckets.pressured.weight - (evBefore?.buckets.pressured.weight ?? 0);
    if (amtDelta > 1e-2 && wDelta > 0.01) {
      newlyIncreasedScenarios.push({
        scenarioId: evAfter.scenario.id,
        scenarioName: evAfter.scenario.short_name,
        pressuredAmountDelta: amtDelta,
        pressuredWeightDelta: wDelta,
      });
    }
  }
  newlyIncreasedScenarios.sort((a, b) => b.pressuredAmountDelta - a.pressuredAmountDelta);

  return {
    status: 'ok',
    spec,
    proposedEntries,
    before,
    after,
    diff: {
      totalBaseDelta: after.portfolio.totalBaseValue - before.portfolio.totalBaseValue,
      top1WeightBefore: before.portfolio.concentration.top1Weight,
      top1WeightAfter: after.portfolio.concentration.top1Weight,
      effectiveNBefore: before.portfolio.concentration.effectiveHoldingsN,
      effectiveNAfter: after.portfolio.concentration.effectiveHoldingsN,
      pressuredWeightBefore: pBefore.weight,
      pressuredWeightAfter: pAfter.weight,
      pressuredAmountBefore: pBefore.amount,
      pressuredAmountAfter: pAfter.amount,
      unknownWeightBefore: uBefore.weight,
      unknownWeightAfter: uAfter.weight,
      unknownAmountBefore: uBefore.amount,
      unknownAmountAfter: uAfter.amount,
      historyCoverageBefore: before.history.coveredHoldingsWeight,
      historyCoverageAfter: after.history.coveredHoldingsWeight,
      isPureDenominatorDilution,
      targetIsUnknownInScenario,
      newlyIncreasedScenarios: newlyIncreasedScenarios.slice(0, 3),
    },
  };
}

function emptyDiff(snap: PortfolioDiagnosticSnapshot): TradeSimulationResult['diff'] {
  const p = snap.activeScenarioEval.buckets.pressured;
  const u = snap.activeScenarioEval.buckets.unknown;
  return {
    totalBaseDelta: 0,
    top1WeightBefore: snap.portfolio.concentration.top1Weight,
    top1WeightAfter: snap.portfolio.concentration.top1Weight,
    effectiveNBefore: snap.portfolio.concentration.effectiveHoldingsN,
    effectiveNAfter: snap.portfolio.concentration.effectiveHoldingsN,
    pressuredWeightBefore: p.weight,
    pressuredWeightAfter: p.weight,
    pressuredAmountBefore: p.amount,
    pressuredAmountAfter: p.amount,
    unknownWeightBefore: u.weight,
    unknownWeightAfter: u.weight,
    unknownAmountBefore: u.amount,
    unknownAmountAfter: u.amount,
    historyCoverageBefore: snap.history.coveredHoldingsWeight,
    historyCoverageAfter: snap.history.coveredHoldingsWeight,
    isPureDenominatorDilution: false,
    targetIsUnknownInScenario: false,
    newlyIncreasedScenarios: [],
  };
}

export { convertLocalToBaseSimpleReturn };
