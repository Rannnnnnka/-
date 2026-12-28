/**
 * 人话翻译与统一视图模型层（src/presenters/text_translator.ts）
 *
 * 职责边界：
 * 1. 消费 `src/lib/portfolio_engine.ts` 生成的单一结构化诊断快照 `PortfolioDiagnosticSnapshot`，
 *    确保首屏结论、三大支柱、热力图、主题雷达、调仓对比与复制摘要 100% 同源一致。
 * 2. 切换语言（zh / en）只改变展示文本，绝不改变任何数值、权重、分桶或风险方向。
 * 3. 严禁在本文件或前端组件中硬编码按语言分支的三元表达式，全部走字典索引与 `translateKey`。
 * 4. 彻底隐藏底层统计学术语，同时诚实报告相关系数（如「强同向，系数 +0.69」，绝不夸大为“69% 的时间同涨同跌”）。
 */

import { DISCLAIMER_TEXT } from '@/data/bilingualCatalog';
import { assets as catalogAssets, type Asset } from '@/data/portfolioData';
import { pickText, translateKey, type Lang } from '@/i18n/core';
import type {
  EvidenceType,
  HistoricalPairAudit,
  LeaveOutThemeEvaluation,
  PairStabilityStatus,
  PortfolioDiagnosticSnapshot,
  TradeSimulationResult,
} from '@/lib/portfolio_engine';
import {
  MARKET_UNIVERSE,
  canonicalizeTicker,
  getLocalizedStockField,
  resolveMarketConfig,
  type CurrencyCode,
  type RollingWindowWeeks,
} from '@/services/data_loader';

export type LinkageBand =
  | 'self'
  | 'strong_positive'
  | 'mild_positive'
  | 'neutral'
  | 'mild_negative'
  | 'strong_negative'
  | 'unavailable';

export type HistoricalCorrViewMode = 'market_adjusted' | 'raw';

export interface TranslatedHeatmapCell {
  tickerA: string;
  tickerB: string;
  band: LinkageBand;
  displayText: string;
  bandLabel: string;
  validWeeks: number;
  isNotableAlert: boolean;
  isSameSector: boolean;
  benchmarkPaused: boolean;
  plainSummary: string;
}

export interface CoMovementAlertCard {
  id: string;
  alertKind: 'cross_sector' | 'same_sector' | 'window_reversal';
  tag: string;
  tickerA: string;
  tickerB: string;
  nameA: string;
  nameB: string;
  sectorA: string;
  sectorB: string;
  marketA: string;
  marketB: string;
  coeffText: string;
  rawCoeffText: string;
  validWeeks: number;
  stability: PairStabilityStatus;
  stabilityLabel: string;
  benchmarkPaused: boolean;
  message: string;
  marketNote: string;
}

export type ThemeTendency = 'positive' | 'negative' | 'neutral' | 'unavailable';

export interface TranslatedThemeCard {
  themeId: string;
  themeName: string;
  shortName: string;
  tendency: ThemeTendency;
  isSignificant: boolean;
  barScore: number;
  headlineLabel: string;
  directionBadge: string;
  plainDescription: string;
  representativeNames: string[];
  excludedOverlapNames: string[];
  remainingCount: number;
  totalCount: number;
  pausedDueToOverlap: boolean;
  windowReversed: boolean;
}

export interface UnavailableAssetNotice {
  ticker: string;
  name: string;
  weightPct: string;
  validWeeks: number;
  message: string;
}

export interface TranslatedPortfolioAnalysis {
  lang: Lang;
  windowWeeks: RollingWindowWeeks;
  windowLabel: string;
  periodPhrase: string;
  isSimulated: boolean;
  isStale: boolean;
  generatedAt: string;
  dateRangeText: string;
  dataSourceSummary: string;
  isCrossMarket: boolean;
  marketLabels: string[];
  unavailableAssets: UnavailableAssetNotice[];
  rawHeatmapCells: Record<string, Record<string, TranslatedHeatmapCell>>;
  marketAdjustedHeatmapCells: Record<string, Record<string, TranslatedHeatmapCell>>;
  coMovementAlerts: CoMovementAlertCard[];
  portfolioThemes: TranslatedThemeCard[];
  assetThemesByTicker: Record<string, TranslatedThemeCard[]>;
  legendLabels: {
    strongPositive: string;
    neutral: string;
    negative: string;
  };
  directionLabels: {
    positive: string;
    negative: string;
    neutral: string;
  };
}

function points(value: number, lang: Lang) {
  const rounded = Number(formatPct(value, 2));
  return translateKey(lang, 'risk.points', { value: (rounded > 0 ? '+' : '') + rounded.toFixed(2) });
}

function translateRisk(snapshot: PortfolioDiagnosticSnapshot, lang: Lang) {
  const { risk } = snapshot.history;
  const n = risk.weeks.length;
  const period = translateKey(lang, 'risk.period', { currency: snapshot.portfolio.baseCurrency, n });
  const rows = risk.rows.map(row => ({
    ...row, name: getDisplayInfo(row.id, lang).name,
    capitalText: formatPct(row.weight, 2) + '%',
    shareText: formatPct(row.share, 2) + '%',
    gapText: points(row.share - row.weight, lang),
  }));
  const top = rows[0];
  const headline = top
    ? translateKey(lang, 'risk.lead', { id: top.id, weight: formatPct(top.weight, 2), share: formatPct(top.share, 2) })
    : translateKey(lang, 'risk.' + risk.status, { min: MARKET_UNIVERSE.thresholds.min_valid_weeks, n });
  const missing = risk.missingIds.length
    ? translateKey(lang, 'risk.missing', { ids: risk.missingIds.join(translateKey(lang, 'meta.listSeparator')) })
    : '';
  const range = n ? risk.weeks[0] + ' – ' + risk.weeks[n - 1] : '';
  const volatility = risk.weeklyVolatility === null ? '—' : formatPct(risk.weeklyVolatility, 2) + '%';
  const notice = snapshot.history.isSimulated ? translateKey(lang, 'dataBanner.demoBadge')
    : snapshot.history.isStale ? translateKey(lang, 'dataBanner.staleBadge', { updatedAt: snapshot.history.generatedAt.slice(0, 10) }) : '';
  return { period, range, rows, headline, missing, volatility, notice };
}

export interface TranslatedDiagnosticView {
  risk: ReturnType<typeof translateRisk>;
  headlineParagraph: string;
  evidenceMixSummary: string;
  historical: TranslatedPortfolioAnalysis;
  copiedSummaryText: string;
}

export interface TranslatedSimulationView {
  currency: CurrencyCode;
  scenarioShortName: string;
  rows: Array<{
    key: string;
    label: string;
    beforeText: string;
    afterText: string;
    deltaText: string;
  }>;
  warnings: Array<{
    kind: 'dilution' | 'unknown_target' | 'other_scenarios' | 'genuine_reduction';
    title: string;
    body: string;
  }>;
}

const CATALOG_MAP = new Map<string, Asset>(
  catalogAssets.map((a) => [canonicalizeTicker(a.ticker), a]),
);

const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  CNY: '¥',
  USD: '$',
  JPY: 'JPY ',
  HKD: 'HK$',
};

interface PresenterLangTemplates {
  selfDisplay: string;
  unavailableDisplay: string;
  bandStrongPos: string;
  bandMildPos: string;
  bandNeutral: string;
  bandMildNeg: string;
  bandStrongNeg: string;
  bandSelf: string;
  bandUnavailable: string;
  selfSummaryResidual: string;
  selfSummaryRaw: string;
  unavailablePairSummary: string;
  cellSummaryResidualPos: string;
  cellSummaryResidualNeg: string;
  cellSummaryResidualNeu: string;
  cellSummaryRawPos: string;
  cellSummaryRawNeg: string;
  cellSummaryRawNeu: string;
  otherWindowSuffix: string;
  sameSectorAlertMsg: string;
  windowReversalAlertMsg: string;
  rawOnlyAlertMsg: string;
  sameMarketNote: string;
  crossMarketNote: string;
  sameSectorNote: string;
  unavailableThemeLabel: string;
  unavailableThemeBadge: string;
  pausedOverlapLabel: string;
  pausedOverlapDesc: string;
  headlineEmpty: string;
  headlineHasPressured: string;
  headlineRoleClause: string;
  headlineRoleItem: string;
  headlineVerifiedRevClause: string;
  headlineGapClause: string;
  headlineNoPressured: string;
  evidenceCountItem: string;
  dataSourceYahoo: string;
  dataSourceDemo: string;
  summaryDemoHeader: string;
  summaryTitle: string;
  summaryScenarioLine: string;
  summaryHoldingsLine: string;
  summaryConcentrationLine: string;
  summaryLookThroughLine: string;
  summaryBucketsLine: string;
  summaryRevenueLine: string;
  summaryUnknownsLine: string;
  summaryHistoryLine: string;
  summaryPairsLine: string;
  deltaUnchanged: string;
  deltaCapitalAdded: string;
  deltaDilutedOnly: string;
  deltaUnknownAdded: string;
}

const PRESENTER_TEMPLATES: Record<Lang, PresenterLangTemplates> = {
  zh: {
    selfDisplay: '自身',
    unavailableDisplay: '样本不足',
    bandStrongPos: '强同向',
    bandMildPos: '偏同向',
    bandNeutral: '弱相关',
    bandMildNeg: '偏反向',
    bandStrongNeg: '强反向',
    bandSelf: '同一标的',
    bandUnavailable: '不足 8 周',
    selfSummaryResidual: '「{name}」已扣除所属{bench}的整体涨跌（窗口内有效单周 {weeks} 周）。',
    selfSummaryRaw: '「{name}」实际持有周收益序列（含所属市场整体波动，窗口内有效单周 {weeks} 周）。',
    unavailablePairSummary: '「{nameA}」与「{nameB}」共同有效单周仅 {weeks} 周（不足 8 周下限），暂不给出联动判断。',
    cellSummaryResidualPos: '扣除各自大盘波动后，「{nameA}」与「{nameB}」在{period}（{weeks} 个共同有效周）呈现{label}波动，相关系数 {coeff}。{other}',
    cellSummaryResidualNeg: '扣除各自大盘波动后，「{nameA}」与「{nameB}」在{period}（{weeks} 个共同有效周）呈现{label}波动，相关系数 {coeff}（历史反向波动不代表固定对冲比例）。{other}',
    cellSummaryResidualNeu: '扣除各自大盘波动后，「{nameA}」与「{nameB}」在{period}（{weeks} 个共同有效周）走势关联较弱（系数 {coeff}）。{other}',
    cellSummaryRawPos: '按实际持有收益计算（含大盘共同风险），「{nameA}」与「{nameB}」在{period}（{weeks} 个共同有效周）呈现{label}波动，相关系数 {coeff}。',
    cellSummaryRawNeg: '按实际持有收益计算，「{nameA}」与「{nameB}」在{period}（{weeks} 个共同有效周）呈现{label}波动，相关系数 {coeff}。',
    cellSummaryRawNeu: '按实际持有收益计算，「{nameA}」与「{nameB}」在{period}（{weeks} 个共同有效周）相关性较弱，系数 {coeff}。',
    otherWindowSuffix: '另一观察窗口（{otherWindow}）系数为 {otherCoeff}。',
    sameSectorAlertMsg: '你持有的 {stockA} 与 {stockB} 同属「{sector}」，扣除大盘波动后在{period}（{weeks} 个共同有效周）呈现强同向波动（系数 {coeff}），属于明显的同行业集中风险。',
    windowReversalAlertMsg: '{stockA} 与 {stockB} 在当前窗口系数为 {coeff}，但在另一窗口系数变为 {otherCoeff}，长短周期表现反转，历史联动稳定性有限，不宜单凭短期相关系数下结论。',
    rawOnlyAlertMsg: '{stockA} 与 {stockB} 因缺少对应大盘基准，仅按实际持有收益测得在{period}（{weeks} 周）呈同向波动（系数 {coeff}），已暂停扣大盘检验。',
    sameMarketNote: '同属{mktA} · 跨「{secA} / {secB}」',
    crossMarketNote: '横跨{mktA}与{mktB} · 分属「{secA} / {secB}」',
    sameSectorNote: '{mktInfo} · 同属传统行业「{secA}」',
    unavailableThemeLabel: '样本不足，暂停评估',
    unavailableThemeBadge: '不足 8 周',
    pausedOverlapLabel: '重叠剔除后暂停该项验证',
    pausedOverlapDesc: '该主题篮子的原有成分均已在你当前被测持仓中；剔除自我重叠后无剩余独立参照股，为避免机械自相关已暂停该项验证。',
    headlineEmpty: '请先在上方添加至少 1 只金额大于 0 的有效持仓，系统将沿着「业务分部 → 客户预算 → 共同情景 → 历史行情」生成可核查结论。',
    headlineHasPressured: '在「{scenario}」情景下（依据分布：{evidence}），{activeCount} 只有效持仓中有 {pressuredCount} 只可能承压，涉及组合市值的 {pressuredPct}%（{pressuredAmt}）。{roleClause}{revClause}',
    headlineRoleClause: '其中{roles}。',
    headlineRoleItem: '{label}占 {pct}%',
    headlineVerifiedRevClause: '上述比例为相关持仓的市值覆盖率；按纯营收口径已核实可直接归因于该需求的业务敞口至少占组合的 {revPct}%（{revAmt}），另有 {gapPct}% 的相关持仓尚缺细分收入拆分，且业务敞口不能直接换算为股价跌幅。',
    headlineGapClause: '上述比例表示相关持仓的市值分布；具体细分业务收入占比与可能股价跌幅仍缺少直接定量依据。',
    headlineNoPressured: '在「{scenario}」情景下，当前 {activeCount} 只有效持仓中暂未识别出直接承压仓位（可能受益占 {benPct}%，影响有限占 {limPct}%，尚无法判断占 {unkPct}%）。请结合其他情景及下方独立历史联动综合核查。',
    evidenceCountItem: '{label} {count} 只',
    dataSourceYahoo: 'Yahoo Finance 复权周收盘价',
    dataSourceDemo: '离线校准模拟演示序列（仅用于演示）',
    summaryDemoHeader: '⚠️ 【模拟数据，仅用于演示 — 历史价格非真实市场行情】',
    summaryTitle: '【持仓 X 光机 · 共同风险与历史检验摘要】',
    summaryScenarioLine: '检验情景：{scenario}（期限：{horizon}）',
    summaryHoldingsLine: '有效持仓（{count} 只，本位币 {ccy} 合计 {total}）：{items}',
    summaryConcentrationLine: '资金集中度：最大单一仓位 {top1}%｜前三大合计 {top3}%｜有效持仓数 N = {effN}',
    summaryLookThroughLine: 'ETF 底层穿透后：有效持仓数 N = {effN}｜最大单一底层 {top1}%',
    summaryBucketsLine: '情景四分类（合计 100%）：可能承压 {pPct}%（{pAmt}）｜可能受益 {bPct}%（{bAmt}）｜影响有限 {lPct}%｜尚无法判断 {uPct}%（{uAmt}）',
    summaryRevenueLine: '口径区分：相关承压仓位覆盖率 {pPct}%；已核实纯营收口径业务敞口下限 {revPct}%（未核实缺口仓位 {gapPct}%）',
    summaryUnknownsLine: '主要未知与待核实项：{items}',
    summaryHistoryLine: '历史行情检验（{mode}，窗口：{window}，区间：{range}）：有效价格覆盖仓位 {covPct}%',
    summaryPairsLine: '显著历史同向配对：{items}',
    deltaUnchanged: '无显著变化',
    deltaCapitalAdded: '外部注资 +{amt}',
    deltaDilutedOnly: '占比稀释（绝对受压金额未降！）',
    deltaUnknownAdded: '未知敞口增加 +{pct}%',
  },
  en: {
    selfDisplay: 'Self',
    unavailableDisplay: '<8 Wks',
    bandStrongPos: 'Strong +',
    bandMildPos: 'Mild +',
    bandNeutral: 'Weak',
    bandMildNeg: 'Mild −',
    bandStrongNeg: 'Strong −',
    bandSelf: 'Same Holding',
    bandUnavailable: '< 8 Weeks',
    selfSummaryResidual: '{name} with local broad benchmark ({bench}) moves stripped out ({weeks} valid single weeks).',
    selfSummaryRaw: '{name} raw weekly holding returns including local market moves ({weeks} valid single weeks).',
    unavailablePairSummary: '{nameA} and {nameB} share only {weeks} valid single week(s) (minimum 8 required) — correlation not judged.',
    cellSummaryResidualPos: 'After stripping local benchmark swings over {period} ({weeks} common valid weeks), {nameA} and {nameB} show {label} co-movement (coefficient {coeff}). {other}',
    cellSummaryResidualNeg: 'After stripping local benchmark swings over {period} ({weeks} common valid weeks), {nameA} and {nameB} show {label} co-movement (coefficient {coeff}; historical inverse moves do not guarantee a fixed hedge). {other}',
    cellSummaryResidualNeu: 'After stripping local benchmark swings over {period} ({weeks} common valid weeks), {nameA} and {nameB} show weak co-movement (coefficient {coeff}). {other}',
    cellSummaryRawPos: 'On raw holding returns (including broad market swings) over {period} ({weeks} common valid weeks), {nameA} and {nameB} show {label} co-movement (coefficient {coeff}).',
    cellSummaryRawNeg: 'On raw holding returns over {period} ({weeks} common valid weeks), {nameA} and {nameB} show {label} co-movement (coefficient {coeff}).',
    cellSummaryRawNeu: 'On raw holding returns over {period} ({weeks} common valid weeks), {nameA} and {nameB} show weak correlation (coefficient {coeff}).',
    otherWindowSuffix: 'In the alternate window ({otherWindow}), the coefficient is {otherCoeff}.',
    sameSectorAlertMsg: '{stockA} and {stockB} both sit in {sector}; after removing broad index moves over {period} ({weeks} common valid weeks) they show strong positive co-movement (coefficient {coeff}), reinforcing same-sector concentration.',
    windowReversalAlertMsg: '{stockA} and {stockB} show coefficient {coeff} in this window versus {otherCoeff} in the alternate window — linkage reverses across horizons and has limited stability.',
    rawOnlyAlertMsg: 'Local benchmark data is unavailable for {stockA} / {stockB}; raw holding returns over {period} ({weeks} weeks) show positive co-movement (coefficient {coeff}), while market-adjusted checks are paused.',
    sameMarketNote: 'Both in {mktA} · Across {secA} / {secB}',
    crossMarketNote: 'Spans {mktA} & {mktB} · {secA} / {secB}',
    sameSectorNote: '{mktInfo} · Both in {secA}',
    unavailableThemeLabel: 'Paused (< 8 valid weeks)',
    unavailableThemeBadge: '< 8 Wks',
    pausedOverlapLabel: 'Paused (Self-Overlap Removed)',
    pausedOverlapDesc: 'All reference stocks in this theme basket are currently held in your tested portfolio; validation is paused after stripping self-overlap to avoid mechanical correlation.',
    headlineEmpty: 'Add at least 1 holding with a positive amount above to trace business segments, shared customer budgets, scenario impacts, and independent historical checks.',
    headlineHasPressured: 'Under "{scenario}" (basis: {evidence}), {pressuredCount} of {activeCount} active holdings may face pressure, covering {pressuredPct}% of portfolio value ({pressuredAmt}). {roleClause}{revClause}',
    headlineRoleClause: 'Within this total, {roles}. ',
    headlineRoleItem: '{label} accounts for {pct}%',
    headlineVerifiedRevClause: 'These percentages measure holding position coverage; verified revenue-basis exposure directly attributable to this demand is at least {revPct}% of the portfolio ({revAmt}), while {gapPct}% has sub-segment data gaps. Neither predicts exact stock price drops.',
    headlineGapClause: 'These percentages reflect the market-value distribution of exposed positions; exact sub-segment revenue shares and potential price drawdowns remain unquantified.',
    headlineNoPressured: 'Under "{scenario}", 0 of {activeCount} active holdings are flagged as directly pressured ({benPct}% potentially benefited, {limPct}% limited impact, {unkPct}% insufficient basis). Cross-check other scenarios and historical co-movement below.',
    evidenceCountItem: '{count} {label}',
    dataSourceYahoo: 'Yahoo Finance adjusted weekly closes',
    dataSourceDemo: 'Synthetic demo series (for demonstration only)',
    summaryDemoHeader: '⚠️ [SIMULATED DATA — FOR DEMONSTRATION ONLY; historical series are synthetic]',
    summaryTitle: '[Portfolio X-Ray · Shared Risk & Historical Check Summary]',
    summaryScenarioLine: 'Active Scenario: {scenario} (Horizon: {horizon})',
    summaryHoldingsLine: 'Active Holdings ({count}, Base {ccy} {total}): {items}',
    summaryConcentrationLine: 'Capital Concentration: Top 1 = {top1}% | Top 3 = {top3}% | Effective Holdings N = {effN}',
    summaryLookThroughLine: 'Post-ETF Look-Through: Effective N = {effN} | Top Underlying = {top1}%',
    summaryBucketsLine: 'Scenario 4-Bucket Split (100% total): Pressured {pPct}% ({pAmt}) | Benefited {bPct}% ({bAmt}) | Limited {lPct}% | Unknown {uPct}% ({uAmt})',
    summaryRevenueLine: 'Coverage vs Revenue Basis: Position coverage {pPct}%; verified revenue-basis exposure floor {revPct}% (data-gap positions {gapPct}%)',
    summaryUnknownsLine: 'Main Unknowns & Pending Audits: {items}',
    summaryHistoryLine: 'Historical Market Check ({mode}, Window: {window}, Range: {range}): Valid price coverage {covPct}%',
    summaryPairsLine: 'Notable Co-Moving Pairs: {items}',
    deltaUnchanged: 'Unchanged',
    deltaCapitalAdded: 'External cash +{amt}',
    deltaDilutedOnly: 'Ratio diluted only (absolute at-risk capital unchanged!)',
    deltaUnknownAdded: 'Unknown exposure +{pct}%',
  },
};

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : '',
  );
}

export function formatCurrencyAmount(amount: number, currency: CurrencyCode): string {
  const sym = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  const rounded = Math.abs(amount) >= 100 ? Math.round(amount) : Math.round(amount * 100) / 100;
  return `${sym}${rounded.toLocaleString('en-US')}`;
}

export function formatPct(weight0to1: number, digits = 1): string {
  return (weight0to1 * 100).toFixed(digits);
}

export function formatCoeff(corr: number | null): string {
  if (corr === null || !Number.isFinite(corr)) return '—';
  const sign = corr >= 0 ? '+' : '';
  return `${sign}${corr.toFixed(2)}`;
}

function classifyCorrBand(corr: number, tmpl: PresenterLangTemplates): { band: LinkageBand; label: string } {
  if (corr >= 0.5) return { band: 'strong_positive', label: tmpl.bandStrongPos };
  if (corr >= 0.25) return { band: 'mild_positive', label: tmpl.bandMildPos };
  if (corr > -0.25) return { band: 'neutral', label: tmpl.bandNeutral };
  if (corr > -0.5) return { band: 'mild_negative', label: tmpl.bandMildNeg };
  return { band: 'strong_negative', label: tmpl.bandStrongNeg };
}

function getDisplayInfo(ticker: string, lang: Lang) {
  const c = canonicalizeTicker(ticker);
  const asset = CATALOG_MAP.get(c);
  const name = getLocalizedStockField(c, 'name', asset?.name ?? c, lang);
  const sector = getLocalizedStockField(c, 'sector', asset?.gics_sector ?? '—', lang);
  const market = getLocalizedStockField(c, 'market', asset?.market ?? 'US', lang);
  return { name, sector, market, rawSector: asset?.gics_sector ?? c };
}

function translateLeaveOutThemeList(
  evals: LeaveOutThemeEvaluation[],
  lang: Lang,
): TranslatedThemeCard[] {
  const { theme_min_abs_beta, theme_max_p_value } = MARKET_UNIVERSE.thresholds;
  const copy = MARKET_UNIVERSE.ui_copy;
  const refStocks = MARKET_UNIVERSE.reference_stocks;
  const tmpl = PRESENTER_TEMPLATES[lang];

  return evals.map((ev) => {
    const theme = MARKET_UNIVERSE.themes.find((t) => t.id === ev.themeId)!;
    const remainingNames = ev.bundle.remainingTickers.map((tk) =>
      refStocks[tk] ? pickText(refStocks[tk].name, lang) : tk,
    );
    const excludedOverlapNames = ev.bundle.excludedOverlapTickers.map((tk) =>
      refStocks[tk] ? pickText(refStocks[tk].name, lang) : tk,
    );

    if (ev.bundle.pausedReason !== null || ev.bundle.remainingTickers.length === 0) {
      return {
        themeId: theme.id,
        themeName: pickText(theme.name, lang),
        shortName: pickText(theme.short_name, lang),
        tendency: 'unavailable',
        isSignificant: false,
        barScore: 0,
        headlineLabel:
          ev.bundle.pausedReason === 'all_members_overlapped'
            ? tmpl.pausedOverlapLabel
            : tmpl.unavailableThemeLabel,
        directionBadge: tmpl.unavailableThemeBadge,
        plainDescription:
          ev.bundle.pausedReason === 'all_members_overlapped'
            ? tmpl.pausedOverlapDesc
            : pickText(copy.insufficient_data_message, lang),
        representativeNames: remainingNames,
        excludedOverlapNames,
        remainingCount: ev.bundle.remainingTickers.length,
        totalCount: ev.bundle.totalBasketTickers,
        pausedDueToOverlap: ev.bundle.pausedReason === 'all_members_overlapped',
        windowReversed: false,
      };
    }

    const m = ev.metric;
    if (!m || m.status !== 'ok' || m.beta === null || m.pValue === null) {
      return {
        themeId: theme.id,
        themeName: pickText(theme.name, lang),
        shortName: pickText(theme.short_name, lang),
        tendency: 'unavailable',
        isSignificant: false,
        barScore: 0,
        headlineLabel: tmpl.unavailableThemeLabel,
        directionBadge: tmpl.unavailableThemeBadge,
        plainDescription: pickText(copy.insufficient_data_message, lang),
        representativeNames: remainingNames,
        excludedOverlapNames,
        remainingCount: ev.bundle.remainingTickers.length,
        totalCount: ev.bundle.totalBasketTickers,
        pausedDueToOverlap: false,
        windowReversed: false,
      };
    }

    const { beta, pValue } = m;

    if (beta > theme_min_abs_beta && pValue < theme_max_p_value) {
      const score = Math.round(Math.min(100, Math.max(25, (beta / 1.2) * 85)));
      return {
        themeId: theme.id,
        themeName: pickText(theme.name, lang),
        shortName: pickText(theme.short_name, lang),
        tendency: 'positive',
        isSignificant: true,
        barScore: score,
        headlineLabel: pickText(theme.ui_labels.positive, lang),
        directionBadge: pickText(copy.radar_direction.positive, lang),
        plainDescription: pickText(theme.ui_labels.positive_desc, lang),
        representativeNames: remainingNames,
        excludedOverlapNames,
        remainingCount: ev.bundle.remainingTickers.length,
        totalCount: ev.bundle.totalBasketTickers,
        pausedDueToOverlap: false,
        windowReversed: ev.windowReversed,
      };
    }

    if (beta < -theme_min_abs_beta && pValue < theme_max_p_value) {
      const score = -Math.round(Math.min(100, Math.max(25, (Math.abs(beta) / 1.2) * 85)));
      return {
        themeId: theme.id,
        themeName: pickText(theme.name, lang),
        shortName: pickText(theme.short_name, lang),
        tendency: 'negative',
        isSignificant: true,
        barScore: score,
        headlineLabel: pickText(theme.ui_labels.negative, lang),
        directionBadge: pickText(copy.radar_direction.negative, lang),
        plainDescription: pickText(theme.ui_labels.negative_desc, lang),
        representativeNames: remainingNames,
        excludedOverlapNames,
        remainingCount: ev.bundle.remainingTickers.length,
        totalCount: ev.bundle.totalBasketTickers,
        pausedDueToOverlap: false,
        windowReversed: ev.windowReversed,
      };
    }

    const mildScore = Math.round(Math.max(-14, Math.min(14, beta * 18)));
    return {
      themeId: theme.id,
      themeName: pickText(theme.name, lang),
      shortName: pickText(theme.short_name, lang),
      tendency: 'neutral',
      isSignificant: false,
      barScore: mildScore,
      headlineLabel: pickText(theme.ui_labels.neutral, lang),
      directionBadge: pickText(copy.radar_direction.neutral, lang),
      plainDescription: pickText(theme.ui_labels.neutral_desc, lang),
      representativeNames: remainingNames,
      excludedOverlapNames,
      remainingCount: ev.bundle.remainingTickers.length,
      totalCount: ev.bundle.totalBasketTickers,
      pausedDueToOverlap: false,
      windowReversed: ev.windowReversed,
    };
  });
}

function buildTranslatedHistorical(
  snapshot: PortfolioDiagnosticSnapshot,
  lang: Lang,
): TranslatedPortfolioAnalysis {
  const hist = snapshot.history;
  const activeHoldings = snapshot.portfolio.activeHoldings;
  const windowCfg =
    MARKET_UNIVERSE.alignment.windows.find((w) => w.weeks === hist.windowWeeks) ??
    MARKET_UNIVERSE.alignment.windows[0];
  const otherWindowCfg =
    MARKET_UNIVERSE.alignment.windows.find((w) => w.weeks !== hist.windowWeeks) ??
    MARKET_UNIVERSE.alignment.windows[1];
  const windowLabel = pickText(windowCfg.label, lang);
  const otherWindowLabel = pickText(otherWindowCfg.label, lang);
  const periodPhrase = pickText(windowCfg.period_phrase, lang);
  const copy = MARKET_UNIVERSE.ui_copy;
  const tmpl = PRESENTER_TEMPLATES[lang];
  const insufficientMsg = pickText(copy.insufficient_data_message, lang);

  const regionSet = new Set<string>();
  const marketLabels: string[] = [];
  for (const h of activeHoldings) {
    const { region, market } = resolveMarketConfig(h.ticker);
    if (!regionSet.has(region)) {
      regionSet.add(region);
      marketLabels.push(pickText(market.label, lang));
    }
  }

  const unavailableAssets: UnavailableAssetNotice[] = hist.missingOrShortHoldings.map((m) => ({
    ticker: m.ticker,
    name: getDisplayInfo(m.ticker, lang).name,
    weightPct: formatPct(m.weight),
    validWeeks: m.validWeeks,
    message: insufficientMsg,
  }));

  const pairAuditMap = new Map<string, HistoricalPairAudit>();
  for (const p of hist.notablePairs) {
    pairAuditMap.set(`${p.tickerA}|${p.tickerB}`, p);
    pairAuditMap.set(`${p.tickerB}|${p.tickerA}`, p);
  }

  const rawHeatmapCells: Record<string, Record<string, TranslatedHeatmapCell>> = {};
  const residualHeatmapCells: Record<string, Record<string, TranslatedHeatmapCell>> = {};

  for (let i = 0; i < activeHoldings.length; i++) {
    const hA = activeHoldings[i];
    const infoA = getDisplayInfo(hA.ticker, lang);
    rawHeatmapCells[hA.ticker] = {};
    residualHeatmapCells[hA.ticker] = {};

    for (let j = 0; j < activeHoldings.length; j++) {
      const hB = activeHoldings[j];
      const infoB = getDisplayInfo(hB.ticker, lang);
      const rawCell = hist.rawMatrix[hA.ticker]?.[hB.ticker];
      const resCell = hist.residualMatrix[hA.ticker]?.[hB.ticker];
      const benchPaused =
        hist.benchmarkMissingHoldings.includes(hA.ticker) ||
        hist.benchmarkMissingHoldings.includes(hB.ticker);

      if (i === j) {
        const rawOk = rawCell?.status === 'self';
        const resOk = resCell?.status === 'self' && !benchPaused;
        const benchName = pickText(resolveMarketConfig(hA.ticker).market.benchmark_name, lang);

        rawHeatmapCells[hA.ticker][hB.ticker] = {
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          band: rawOk ? 'self' : 'unavailable',
          displayText: rawOk ? tmpl.selfDisplay : tmpl.unavailableDisplay,
          bandLabel: rawOk ? tmpl.bandSelf : tmpl.bandUnavailable,
          validWeeks: rawCell?.validWeeks ?? 0,
          isNotableAlert: false,
          isSameSector: true,
          benchmarkPaused: false,
          plainSummary: rawOk
            ? fmt(tmpl.selfSummaryRaw, { name: infoA.name, weeks: rawCell.validWeeks })
            : `${infoA.name}: ${insufficientMsg}`,
        };

        residualHeatmapCells[hA.ticker][hB.ticker] = {
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          band: resOk ? 'self' : 'unavailable',
          displayText: resOk ? tmpl.selfDisplay : tmpl.unavailableDisplay,
          bandLabel: resOk ? tmpl.bandSelf : tmpl.bandUnavailable,
          validWeeks: resCell?.validWeeks ?? 0,
          isNotableAlert: false,
          isSameSector: true,
          benchmarkPaused: benchPaused,
          plainSummary: resOk
            ? fmt(tmpl.selfSummaryResidual, {
                name: infoA.name,
                bench: benchName,
                weeks: resCell.validWeeks,
              })
            : `${infoA.name}: ${insufficientMsg}`,
        };
        continue;
      }

      const sameSector = infoA.rawSector === infoB.rawSector;
      const audit = pairAuditMap.get(`${hA.ticker}|${hB.ticker}`);

      // 1) Raw cell
      if (!rawCell || rawCell.status !== 'ok' || rawCell.corr === null) {
        rawHeatmapCells[hA.ticker][hB.ticker] = {
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          band: 'unavailable',
          displayText: tmpl.unavailableDisplay,
          bandLabel: tmpl.bandUnavailable,
          validWeeks: rawCell?.validWeeks ?? 0,
          isNotableAlert: false,
          isSameSector: sameSector,
          benchmarkPaused: false,
          plainSummary: fmt(tmpl.unavailablePairSummary, {
            nameA: infoA.name,
            nameB: infoB.name,
            weeks: rawCell?.validWeeks ?? 0,
          }),
        };
      } else {
        const { band, label } = classifyCorrBand(rawCell.corr, tmpl);
        const coeff = formatCoeff(rawCell.corr);
        const summaryTmpl =
          rawCell.corr >= 0.25
            ? tmpl.cellSummaryRawPos
            : rawCell.corr <= -0.25
              ? tmpl.cellSummaryRawNeg
              : tmpl.cellSummaryRawNeu;
        rawHeatmapCells[hA.ticker][hB.ticker] = {
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          band,
          displayText: coeff,
          bandLabel: label,
          validWeeks: rawCell.validWeeks,
          isNotableAlert: rawCell.corr >= 0.5,
          isSameSector: sameSector,
          benchmarkPaused: false,
          plainSummary: fmt(summaryTmpl, {
            nameA: infoA.name,
            nameB: infoB.name,
            period: periodPhrase,
            weeks: rawCell.validWeeks,
            label,
            coeff,
          }),
        };
      }

      // 2) Market-adjusted (residual) cell
      if (benchPaused || !resCell || resCell.status !== 'ok' || resCell.corr === null) {
        residualHeatmapCells[hA.ticker][hB.ticker] = {
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          band: 'unavailable',
          displayText: tmpl.unavailableDisplay,
          bandLabel: benchPaused
            ? translateKey(lang, 'xray.benchmarkPausedTag')
            : tmpl.bandUnavailable,
          validWeeks: resCell?.validWeeks ?? 0,
          isNotableAlert: false,
          isSameSector: sameSector,
          benchmarkPaused: benchPaused,
          plainSummary: fmt(tmpl.unavailablePairSummary, {
            nameA: infoA.name,
            nameB: infoB.name,
            weeks: resCell?.validWeeks ?? 0,
          }),
        };
      } else {
        const { band, label } = classifyCorrBand(resCell.corr, tmpl);
        const coeff = formatCoeff(resCell.corr);
        const otherSuffix =
          audit?.otherWindowResidualCorr !== null && audit?.otherWindowResidualCorr !== undefined
            ? fmt(tmpl.otherWindowSuffix, {
                otherWindow: otherWindowLabel,
                otherCoeff: formatCoeff(audit.otherWindowResidualCorr),
              })
            : '';
        const summaryTmpl =
          resCell.corr >= 0.25
            ? tmpl.cellSummaryResidualPos
            : resCell.corr <= -0.25
              ? tmpl.cellSummaryResidualNeg
              : tmpl.cellSummaryResidualNeu;
        residualHeatmapCells[hA.ticker][hB.ticker] = {
          tickerA: hA.ticker,
          tickerB: hB.ticker,
          band,
          displayText: coeff,
          bandLabel: label,
          validWeeks: resCell.validWeeks,
          isNotableAlert: resCell.corr >= 0.5 || audit?.stability === 'window_reversal',
          isSameSector: sameSector,
          benchmarkPaused: false,
          plainSummary: fmt(summaryTmpl, {
            nameA: infoA.name,
            nameB: infoB.name,
            period: periodPhrase,
            weeks: resCell.validWeeks,
            label,
            coeff,
            other: otherSuffix,
          }),
        };
      }
    }
  }

  // Translate notable pairs (both cross-sector AND same-sector + window reversals)
  const coMovementAlerts: CoMovementAlertCard[] = hist.notablePairs.map((pair) => {
    const infoA = getDisplayInfo(pair.tickerA, lang);
    const infoB = getDisplayInfo(pair.tickerB, lang);
    const mktA = pickText(resolveMarketConfig(pair.tickerA).market.label, lang);
    const mktB = pickText(resolveMarketConfig(pair.tickerB).market.label, lang);
    const primaryCorr = pair.benchmarkPaused ? pair.rawCorr : pair.residualCorr;
    const primaryWeeks = pair.benchmarkPaused ? pair.rawValidWeeks : pair.residualValidWeeks;
    const coeffText = formatCoeff(primaryCorr);
    const rawCoeffText = formatCoeff(pair.rawCorr);

    const isReversalOnly = (primaryCorr ?? 0) < 0.5 && pair.stability === 'window_reversal';
    const alertKind: CoMovementAlertCard['alertKind'] = isReversalOnly
      ? 'window_reversal'
      : pair.sameSector
        ? 'same_sector'
        : 'cross_sector';

    const tag =
      alertKind === 'window_reversal'
        ? translateKey(lang, 'xray.tagWindowReversal')
        : alertKind === 'same_sector'
          ? translateKey(lang, 'xray.tagSameSector')
          : translateKey(lang, 'xray.tagCrossSector');

    const stabilityLabel = translateKey(lang, `xray.stability_${pair.stability}`, {
      weeks: primaryWeeks,
    });

    let message: string;
    if (pair.benchmarkPaused) {
      message = fmt(tmpl.rawOnlyAlertMsg, {
        stockA: infoA.name,
        stockB: infoB.name,
        period: periodPhrase,
        weeks: primaryWeeks,
        coeff: coeffText,
      });
    } else if (isReversalOnly) {
      message = fmt(tmpl.windowReversalAlertMsg, {
        stockA: infoA.name,
        stockB: infoB.name,
        coeff: coeffText,
        otherCoeff: formatCoeff(pair.otherWindowResidualCorr),
      });
    } else if (pair.sameSector) {
      message = fmt(tmpl.sameSectorAlertMsg, {
        stockA: infoA.name,
        stockB: infoB.name,
        sector: infoA.sector,
        period: periodPhrase,
        weeks: primaryWeeks,
        coeff: coeffText,
      });
    } else {
      message = fmt(pickText(copy.hidden_cluster_template, lang), {
        stockA: `${infoA.name} (${infoA.sector})`,
        stockB: `${infoB.name} (${infoB.sector})`,
        period: periodPhrase,
        weeks: primaryWeeks,
        coeff: coeffText,
      });
    }

    const baseMktText =
      mktA === mktB
        ? fmt(tmpl.sameMarketNote, { mktA, secA: infoA.sector, secB: infoB.sector })
        : fmt(tmpl.crossMarketNote, { mktA, mktB, secA: infoA.sector, secB: infoB.sector });
    const marketNote = pair.sameSector
      ? fmt(tmpl.sameSectorNote, { mktInfo: mktA === mktB ? mktA : `${mktA} / ${mktB}`, secA: infoA.sector })
      : baseMktText;

    return {
      id: `${pair.tickerA}__${pair.tickerB}`,
      alertKind,
      tag,
      tickerA: pair.tickerA,
      tickerB: pair.tickerB,
      nameA: infoA.name,
      nameB: infoB.name,
      sectorA: infoA.sector,
      sectorB: infoB.sector,
      marketA: mktA,
      marketB: mktB,
      coeffText,
      rawCoeffText,
      validWeeks: primaryWeeks,
      stability: pair.stability,
      stabilityLabel,
      benchmarkPaused: pair.benchmarkPaused,
      message,
      marketNote,
    };
  });

  const portfolioThemes = translateLeaveOutThemeList(hist.portfolioThemes, lang);
  const assetThemesByTicker: Record<string, TranslatedThemeCard[]> = {};
  for (const [tk, list] of Object.entries(hist.assetThemesByTicker)) {
    assetThemesByTicker[tk] = translateLeaveOutThemeList(list, lang);
  }

  const dateRangeText = hist.dateRange
    ? `${hist.dateRange.start} ~ ${hist.dateRange.end}`
    : '—';
  const dataSourceSummary = hist.isSimulated ? tmpl.dataSourceDemo : tmpl.dataSourceYahoo;

  return {
    lang,
    windowWeeks: hist.windowWeeks,
    windowLabel,
    periodPhrase,
    isSimulated: hist.isSimulated,
    isStale: hist.isStale,
    generatedAt: hist.generatedAt.slice(0, 10),
    dateRangeText,
    dataSourceSummary,
    isCrossMarket: regionSet.size > 1,
    marketLabels,
    unavailableAssets,
    rawHeatmapCells,
    marketAdjustedHeatmapCells: residualHeatmapCells,
    coMovementAlerts,
    portfolioThemes,
    assetThemesByTicker,
    legendLabels: {
      strongPositive: pickText(copy.heatmap_legend.strong_positive, lang),
      neutral: pickText(copy.heatmap_legend.neutral, lang),
      negative: pickText(copy.heatmap_legend.negative, lang),
    },
    directionLabels: {
      positive: pickText(copy.radar_direction.positive, lang),
      negative: pickText(copy.radar_direction.negative, lang),
      neutral: pickText(copy.radar_direction.neutral, lang),
    },
  };
}

/**
 * 核心统一翻译入口：从同一份 `PortfolioDiagnosticSnapshot` 生成首屏可核查结论、历史检验视图与复制摘要。
 */
export function translateDiagnosticSnapshot(
  snapshot: PortfolioDiagnosticSnapshot,
  lang: Lang,
): TranslatedDiagnosticView {
  const tmpl = PRESENTER_TEMPLATES[lang];
  const sep = translateKey(lang, 'meta.listSeparator');
  const { portfolio, activeScenarioEval } = snapshot;
  const ccy = portfolio.baseCurrency;
  const historical = buildTranslatedHistorical(snapshot, lang);

  // Evidence distribution in active scenario
  const evCounts = new Map<EvidenceType, number>();
  for (const h of activeScenarioEval.holdings) {
    evCounts.set(h.evidenceType, (evCounts.get(h.evidenceType) ?? 0) + 1);
  }
  const evidenceMixSummary =
    [...evCounts.entries()]
      .map(([evType, count]) =>
        fmt(tmpl.evidenceCountItem, {
          label: translateKey(lang, `evidence.${evType}`),
          count,
        }),
      )
      .join(sep) || '—';

  // Verifiable first-screen conclusion paragraph
  let headlineParagraph: string;
  if (portfolio.activeHoldings.length === 0) {
    headlineParagraph = tmpl.headlineEmpty;
  } else {
    const pBucket = activeScenarioEval.buckets.pressured;
    const scName = pickText(activeScenarioEval.scenario.name, lang);

    if (pBucket.count > 0) {
      const roleItems = activeScenarioEval.pressuredRoleBreakdown.map((r) =>
        fmt(tmpl.headlineRoleItem, {
          label: pickText(r.roleLabel, lang),
          pct: formatPct(r.weight),
        }),
      );
      const roleClause =
        roleItems.length > 0
          ? fmt(tmpl.headlineRoleClause, { roles: roleItems.join(sep) })
          : '';

      const revAudit = activeScenarioEval.revenueExposureAudit;
      const revClause =
        revAudit && revAudit.verifiedRevenueExposureWeight > 0
          ? fmt(tmpl.headlineVerifiedRevClause, {
              revPct: formatPct(revAudit.verifiedRevenueExposureWeight),
              revAmt: formatCurrencyAmount(revAudit.verifiedRevenueExposureAmount, ccy),
              gapPct: formatPct(revAudit.unverifiedMatchedPositionWeight),
            })
          : tmpl.headlineGapClause;

      headlineParagraph = fmt(tmpl.headlineHasPressured, {
        scenario: scName,
        evidence: evidenceMixSummary,
        activeCount: portfolio.activeHoldings.length,
        pressuredCount: pBucket.count,
        pressuredPct: formatPct(pBucket.weight),
        pressuredAmt: formatCurrencyAmount(pBucket.amount, ccy),
        roleClause,
        revClause,
      });
    } else {
      headlineParagraph = fmt(tmpl.headlineNoPressured, {
        scenario: scName,
        activeCount: portfolio.activeHoldings.length,
        benPct: formatPct(activeScenarioEval.buckets.benefited.weight),
        limPct: formatPct(activeScenarioEval.buckets.limited.weight),
        unkPct: formatPct(activeScenarioEval.buckets.unknown.weight),
      });
    }
  }

  // Structured copied summary (100% consistent with UI, includes Demo label when simulated)
  const risk = translateRisk(snapshot, lang);
  const summaryLines: string[] = [];
  if (historical.isSimulated) {
    summaryLines.push(tmpl.summaryDemoHeader);
  }
  summaryLines.push(tmpl.summaryTitle);

  if (portfolio.activeHoldings.length === 0) {
    summaryLines.push(headlineParagraph);
  } else {
    const holdingItems = portfolio.activeHoldings
      .map((h) => {
        const info = getDisplayInfo(h.ticker, lang);
        return `${info.name}(${h.ticker} ${formatPct(h.weight)}%)`;
      })
      .join(sep);

    summaryLines.push(
      fmt(tmpl.summaryHoldingsLine, {
        count: portfolio.activeHoldings.length,
        ccy,
        total: formatCurrencyAmount(portfolio.totalBaseValue, ccy),
        items: holdingItems,
      }),
    );

    summaryLines.push(
      fmt(tmpl.summaryConcentrationLine, {
        top1: formatPct(portfolio.concentration.top1Weight),
        top3: formatPct(portfolio.concentration.top3Weight),
        effN: portfolio.concentration.effectiveHoldingsN.toFixed(2),
      }),
    );

    summaryLines.push([translateKey(lang, 'risk.heading'), risk.notice, risk.period, risk.range, risk.headline, risk.missing]
      .filter(Boolean).join(' · '));
    if (portfolio.lookThrough.penetratedEtfs.length > 0) {
      summaryLines.push(
        fmt(tmpl.summaryLookThroughLine, {
          effN: portfolio.lookThrough.concentrationAfterLookThrough.effectiveHoldingsN.toFixed(2),
          top1: formatPct(portfolio.lookThrough.concentrationAfterLookThrough.top1Weight),
        }),
      );
    }

    summaryLines.push(
      fmt(tmpl.summaryScenarioLine, {
        scenario: pickText(activeScenarioEval.scenario.name, lang),
        horizon: pickText(activeScenarioEval.scenario.horizon, lang),
      }),
    );

    const b = activeScenarioEval.buckets;
    summaryLines.push(
      fmt(tmpl.summaryBucketsLine, {
        pPct: formatPct(b.pressured.weight),
        pAmt: formatCurrencyAmount(b.pressured.amount, ccy),
        bPct: formatPct(b.benefited.weight),
        bAmt: formatCurrencyAmount(b.benefited.amount, ccy),
        lPct: formatPct(b.limited.weight),
        uPct: formatPct(b.unknown.weight),
        uAmt: formatCurrencyAmount(b.unknown.amount, ccy),
      }),
    );

    if (activeScenarioEval.revenueExposureAudit) {
      const ra = activeScenarioEval.revenueExposureAudit;
      summaryLines.push(
        fmt(tmpl.summaryRevenueLine, {
          pPct: formatPct(ra.matchedPositionWeight),
          revPct: formatPct(ra.verifiedRevenueExposureWeight),
          gapPct: formatPct(ra.unverifiedMatchedPositionWeight),
        }),
      );
    }

    const unknownTickers = [
      ...b.unknown.tickers,
      ...historical.unavailableAssets.map((u) => u.ticker),
    ];
    const uniqueUnknowns = [...new Set(unknownTickers)];
    if (uniqueUnknowns.length > 0) {
      summaryLines.push(
        fmt(tmpl.summaryUnknownsLine, {
          items: uniqueUnknowns
            .map((tk) => `${getDisplayInfo(tk, lang).name}(${tk})`)
            .join(sep),
        }),
      );
    }

    summaryLines.push(
      fmt(tmpl.summaryHistoryLine, {
        mode: historical.dataSourceSummary,
        window: historical.windowLabel,
        range: historical.dateRangeText,
        covPct: formatPct(snapshot.history.coveredHoldingsWeight),
      }),
    );

    if (historical.coMovementAlerts.length > 0) {
      summaryLines.push(
        fmt(tmpl.summaryPairsLine, {
          items: historical.coMovementAlerts
            .slice(0, 3)
            .map((a) => `${a.nameA}×${a.nameB}(${a.coeffText})`)
            .join(sep),
        }),
      );
    }
  }

  summaryLines.push(DISCLAIMER_TEXT[lang]);

  return {
    headlineParagraph,
    risk,
    evidenceMixSummary,
    historical,
    copiedSummaryText: summaryLines.join('\n'),
  };
}

/**
 * 翻译模拟调仓前后对比结果，明确指出“仅分母变大稀释占比”、“换入未知资料标的”与“其他情景风险上升”。
 */
export function translateTradeSimulation(
  sim: TradeSimulationResult,
  lang: Lang,
): TranslatedSimulationView {
  const tmpl = PRESENTER_TEMPLATES[lang];
  const sep = translateKey(lang, 'meta.listSeparator');
  const ccy = sim.before.portfolio.baseCurrency;
  const d = sim.diff;
  const scShort = pickText(sim.before.activeScenarioEval.scenario.short_name, lang);

  const fmtSignedPct = (delta0to1: number) => {
    const v = delta0to1 * 100;
    if (Math.abs(v) < 0.05) return tmpl.deltaUnchanged;
    return `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
  };

  const rows: TranslatedSimulationView['rows'] = [
    {
      key: 'total',
      label: translateKey(lang, 'simulator.rowTotalCapital'),
      beforeText: formatCurrencyAmount(sim.before.portfolio.totalBaseValue, ccy),
      afterText: formatCurrencyAmount(sim.after.portfolio.totalBaseValue, ccy),
      deltaText:
        Math.abs(d.totalBaseDelta) < 1e-2
          ? tmpl.deltaUnchanged
          : fmt(tmpl.deltaCapitalAdded, { amt: formatCurrencyAmount(d.totalBaseDelta, ccy) }),
    },
    {
      key: 'top1',
      label: translateKey(lang, 'simulator.rowTop1'),
      beforeText: `${formatPct(d.top1WeightBefore)}%`,
      afterText: `${formatPct(d.top1WeightAfter)}%`,
      deltaText: fmtSignedPct(d.top1WeightAfter - d.top1WeightBefore),
    },
    {
      key: 'effN',
      label: translateKey(lang, 'simulator.rowEffN'),
      beforeText: d.effectiveNBefore.toFixed(2),
      afterText: d.effectiveNAfter.toFixed(2),
      deltaText:
        Math.abs(d.effectiveNAfter - d.effectiveNBefore) < 0.01
          ? tmpl.deltaUnchanged
          : `${d.effectiveNAfter > d.effectiveNBefore ? '+' : ''}${(
              d.effectiveNAfter - d.effectiveNBefore
            ).toFixed(2)}`,
    },
    {
      key: 'pressured',
      label: translateKey(lang, 'simulator.rowPressured'),
      beforeText: `${formatPct(d.pressuredWeightBefore)}% (${formatCurrencyAmount(d.pressuredAmountBefore, ccy)})`,
      afterText: `${formatPct(d.pressuredWeightAfter)}% (${formatCurrencyAmount(d.pressuredAmountAfter, ccy)})`,
      deltaText: d.isPureDenominatorDilution
        ? tmpl.deltaDilutedOnly
        : `${fmtSignedPct(d.pressuredWeightAfter - d.pressuredWeightBefore)} (${
            d.pressuredAmountAfter <= d.pressuredAmountBefore ? '' : '+'
          }${formatCurrencyAmount(d.pressuredAmountAfter - d.pressuredAmountBefore, ccy)})`,
    },
    {
      key: 'unknown',
      label: translateKey(lang, 'simulator.rowUnknown'),
      beforeText: `${formatPct(d.unknownWeightBefore)}% (${formatCurrencyAmount(d.unknownAmountBefore, ccy)})`,
      afterText: `${formatPct(d.unknownWeightAfter)}% (${formatCurrencyAmount(d.unknownAmountAfter, ccy)})`,
      deltaText:
        d.unknownWeightAfter > d.unknownWeightBefore + 1e-4
          ? fmt(tmpl.deltaUnknownAdded, {
              pct: formatPct(d.unknownWeightAfter - d.unknownWeightBefore),
            })
          : fmtSignedPct(d.unknownWeightAfter - d.unknownWeightBefore),
    },
    {
      key: 'histCov',
      label: translateKey(lang, 'simulator.rowHistoryCov'),
      beforeText: `${formatPct(d.historyCoverageBefore)}%`,
      afterText: `${formatPct(d.historyCoverageAfter)}%`,
      deltaText: fmtSignedPct(d.historyCoverageAfter - d.historyCoverageBefore),
    },
  ];

  const before = sim.before.history.risk;
  const after = sim.after.history.risk;
  const sameWeeks = before.weeks.length === after.weeks.length &&
    before.weeks.every((week, index) => after.weeks[index] === week);
  const a = before.rows[0], b = after.rows[0];
  const unavailable = translateKey(lang, 'risk.unmatched');
  const vol = (v: number | null) => v === null ? '—' : formatPct(v, 2) + '%';
  rows.push({
    key: 'weeklyVolatility', label: translateKey(lang, 'risk.volLabel', { currency: ccy }),
    beforeText: vol(before.weeklyVolatility), afterText: vol(after.weeklyVolatility),
    deltaText: sameWeeks && before.weeklyVolatility !== null && after.weeklyVolatility !== null
      ? points(after.weeklyVolatility - before.weeklyVolatility, lang) : unavailable,
  }, {
    key: 'riskLeader', label: translateKey(lang, 'risk.compare', { currency: ccy }),
    beforeText: a ? a.id + ' ' + formatPct(a.share, 2) + '%' : '—',
    afterText: b ? b.id + ' ' + formatPct(b.share, 2) + '%' : '—',
    deltaText: !sameWeeks || !a || !b ? unavailable : a.id !== b.id
      ? translateKey(lang, 'risk.changed') : points(b.share - a.share, lang),
  });

  const warnings: TranslatedSimulationView['warnings'] = [];

  if (d.isPureDenominatorDilution) {
    warnings.push({
      kind: 'dilution',
      title: translateKey(lang, 'simulator.warnDilutionTitle'),
      body: translateKey(lang, 'simulator.warnDilutionBody', {
        beforePct: formatPct(d.pressuredWeightBefore),
        afterPct: formatPct(d.pressuredWeightAfter),
        beforeTotal: formatCurrencyAmount(sim.before.portfolio.totalBaseValue, ccy),
        afterTotal: formatCurrencyAmount(sim.after.portfolio.totalBaseValue, ccy),
        beforeAmt: formatCurrencyAmount(d.pressuredAmountBefore, ccy),
        afterAmt: formatCurrencyAmount(d.pressuredAmountAfter, ccy),
      }),
    });
  } else if (
    d.pressuredAmountAfter < d.pressuredAmountBefore - 1e-2 &&
    !d.targetIsUnknownInScenario
  ) {
    warnings.push({
      kind: 'genuine_reduction',
      title: translateKey(lang, 'simulator.genuineReductionTitle'),
      body: translateKey(lang, 'simulator.genuineReductionBody', {
        beforeAmt: formatCurrencyAmount(d.pressuredAmountBefore, ccy),
        afterAmt: formatCurrencyAmount(d.pressuredAmountAfter, ccy),
        beforePct: formatPct(d.pressuredWeightBefore),
        afterPct: formatPct(d.pressuredWeightAfter),
      }),
    });
  }

  if (d.targetIsUnknownInScenario && sim.spec.mode !== 'trim_holding') {
    const targetName = getDisplayInfo(sim.spec.targetTicker, lang).name;
    warnings.push({
      kind: 'unknown_target',
      title: translateKey(lang, 'simulator.warnUnknownTitle'),
      body: translateKey(lang, 'simulator.warnUnknownBody', {
        target: `${targetName} (${canonicalizeTicker(sim.spec.targetTicker)})`,
        unknownPct: formatPct(d.unknownWeightAfter),
        unknownAmt: formatCurrencyAmount(d.unknownAmountAfter, ccy),
      }),
    });
  }

  if (d.newlyIncreasedScenarios.length > 0) {
    const items = d.newlyIncreasedScenarios
      .map(
        (s) =>
          `${pickText(s.scenarioName, lang)} (+${formatCurrencyAmount(s.pressuredAmountDelta, ccy)})`,
      )
      .join(sep);
    warnings.push({
      kind: 'other_scenarios',
      title: translateKey(lang, 'simulator.warnNewScenariosTitle'),
      body: translateKey(lang, 'simulator.warnNewScenariosBody', { items }),
    });
  }

  return {
    currency: ccy,
    scenarioShortName: scShort,
    rows,
    warnings,
  };
}
