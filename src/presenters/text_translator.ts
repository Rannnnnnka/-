/**
 * 人话翻译层（src/presenters/text_translator.ts）
 *
 * 职责边界：
 * 1. 调用纯数学层（core/quant_math.ts）对加载层（services/data_loader.ts）的数据执行计算。
 * 2. 结合配置层（config/market_universe.json）的文案模板，将所有统计指标彻底翻译为普通投资者一眼能懂的
 *    自然语言结论、百分比联动度与风格标签。
 * 3. 输出给前端视图的数据对象中，严禁直接暴露“残差 / β 系数 / p 值 / Spearman / OLS”等统计学黑话。
 */

import type { Asset } from '@/data/portfolioData';
import {
  computePairwiseSpearmanMatrix,
  computeWeightedPortfolioResiduals,
  regressOnFactors,
} from '@/core/quant_math';
import {
  MARKET_UNIVERSE,
  loadWindowDataSync,
  resolveMarketConfig,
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

export interface TranslatedHeatmapCell {
  tickerA: string;
  tickerB: string;
  band: LinkageBand;
  /** 百分比联动度展示文本（例如 "+74%"、"-38%"、"暂不评估"） */
  displayText: string;
  /** 简短人话状态标签（强同向联动 / 独立波动 / 反向对冲等） */
  bandLabel: string;
  /** 是否触发跨行业隐性抱团高亮 */
  isHiddenCluster: boolean;
  /** 单元格悬停或点击时显示的完整白话解读 */
  plainSummary: string;
}

export interface HiddenClusterAlertCard {
  id: string;
  tag: string;
  assetA: Asset;
  assetB: Asset;
  /** 转化后的百分比联动度（0~100） */
  linkagePct: number;
  /** 直接面向普通投资者的白话预警文案 */
  message: string;
  /** 所属市场提示 */
  marketNote: string;
}

export type ThemeTendency = 'positive' | 'negative' | 'neutral' | 'unavailable';

export interface TranslatedThemeCard {
  themeId: string;
  themeName: string;
  shortName: string;
  tendency: ThemeTendency;
  /** 是否属于有实际驱动力的显著风格（不显著的在前端自动置灰折叠） */
  isSignificant: boolean;
  /** 归一化后的可视化柱长（-100 到 +100，向右顺风车、向左跷跷板，不暴露原始统计系数） */
  barScore: number;
  /** 直观的风格标签（例如“搭上 AI 顺风车”、“AI 资金跷跷板”） */
  headlineLabel: string;
  /** 方向大白话标签（顺风车效应 / 资金跷跷板 / 独立波动） */
  directionBadge: string;
  /** 点击柱条后展开的白话详细解读 */
  plainDescription: string;
  /** 该主题篮子的代表标的中文名或代码 */
  representativeNames: string[];
}

export interface UnavailableAssetNotice {
  ticker: string;
  name: string;
  message: string;
}

export interface TranslatedPortfolioAnalysis {
  windowWeeks: RollingWindowWeeks;
  windowLabel: string;
  periodPhrase: string;
  isCrossMarket: boolean;
  marketLabels: string[];
  unavailableAssets: UnavailableAssetNotice[];
  heatmapCells: Record<string, Record<string, TranslatedHeatmapCell>>;
  hiddenClusterAlerts: HiddenClusterAlertCard[];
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

/** 根据配置中的模板替换占位符 */
function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : '',
  );
}

/** 将相关系数映射为普通用户可直觉理解的分档标签 */
function classifyLinkageBand(corr: number): { band: LinkageBand; label: string } {
  const legend = MARKET_UNIVERSE.ui_copy.heatmap_legend;
  if (corr > 0.5) return { band: 'strong_positive', label: legend.strong_positive };
  if (corr >= 0.25) return { band: 'mild_positive', label: '偏同向联动' };
  if (corr > -0.25) return { band: 'neutral', label: legend.neutral };
  if (corr > -0.5) return { band: 'mild_negative', label: '偏反向分散' };
  return { band: 'strong_negative', label: legend.negative };
}

/**
 * 将纯数值主题暴露指标翻译为去统计学化的风格卡片
 *
 * 严格遵循翻译规则：
 * - beta > 0.3 且 p < 0.1  -> 正向顺风车（ui_labels.positive）
 * - beta < -0.3 且 p < 0.1 -> 负向资金跷跷板（ui_labels.negative）
 * - p >= 0.1 或 |beta| <= 0.3 -> 中性独立行情（ui_labels.neutral，前端自动置灰折叠）
 */
function translateThemeExposures(
  metricsByThemeId: Record<
    string,
    {
      status: 'ok' | 'insufficient_data';
      beta: number | null;
      pValue: number | null;
    }
  >,
): TranslatedThemeCard[] {
  const { theme_min_abs_beta, theme_max_p_value } = MARKET_UNIVERSE.thresholds;
  const copy = MARKET_UNIVERSE.ui_copy;
  const refStocks = MARKET_UNIVERSE.reference_stocks;

  return MARKET_UNIVERSE.themes.map((theme) => {
    const metric = metricsByThemeId[theme.id];
    const representativeNames = theme.tickers.map((t) => refStocks[t]?.name ?? t);

    if (!metric || metric.status !== 'ok' || metric.beta === null || metric.pValue === null) {
      return {
        themeId: theme.id,
        themeName: theme.name,
        shortName: theme.short_name,
        tendency: 'unavailable',
        isSignificant: false,
        barScore: 0,
        headlineLabel: '暂不参与风格评估',
        directionBadge: '数据不足',
        plainDescription: copy.insufficient_data_message,
        representativeNames,
      };
    }

    const { beta, pValue } = metric;

    if (beta > theme_min_abs_beta && pValue < theme_max_p_value) {
      // 将显著正向驱动强度映射至 +25 ~ +100 的可视化得分（不直接暴露原始统计系数）
      const score = Math.round(Math.min(100, Math.max(25, (beta / 1.2) * 85)));
      return {
        themeId: theme.id,
        themeName: theme.name,
        shortName: theme.short_name,
        tendency: 'positive',
        isSignificant: true,
        barScore: score,
        headlineLabel: theme.ui_labels.positive,
        directionBadge: copy.radar_direction.positive,
        plainDescription: theme.ui_labels.positive_desc,
        representativeNames,
      };
    }

    if (beta < -theme_min_abs_beta && pValue < theme_max_p_value) {
      const score = -Math.round(Math.min(100, Math.max(25, (Math.abs(beta) / 1.2) * 85)));
      return {
        themeId: theme.id,
        themeName: theme.name,
        shortName: theme.short_name,
        tendency: 'negative',
        isSignificant: true,
        barScore: score,
        headlineLabel: theme.ui_labels.negative,
        directionBadge: copy.radar_direction.negative,
        plainDescription: theme.ui_labels.negative_desc,
        representativeNames,
      };
    }

    // 不显著或幅度过弱：归类为独立行情，前端自动置灰折叠
    const mildScore = Math.round(Math.max(-14, Math.min(14, beta * 18)));
    return {
      themeId: theme.id,
      themeName: theme.name,
      shortName: theme.short_name,
      tendency: 'neutral',
      isSignificant: false,
      barScore: mildScore,
      headlineLabel: theme.ui_labels.neutral,
      directionBadge: copy.radar_direction.neutral,
      plainDescription: theme.ui_labels.neutral_desc,
      representativeNames,
    };
  });
}

/**
 * 主翻译入口：生成完全“去统计学化”的前端分析视图数据
 */
export function buildTranslatedPortfolioAnalysis(
  selectedAssets: Asset[],
  amounts: Record<string, number>,
  windowWeeks: RollingWindowWeeks,
): TranslatedPortfolioAnalysis {
  const tickers = selectedAssets.map((a) => a.ticker);
  const windowCfg =
    MARKET_UNIVERSE.alignment.windows.find((w) => w.weeks === windowWeeks) ??
    MARKET_UNIVERSE.alignment.windows[0];
  const thresholds = MARKET_UNIVERSE.thresholds;
  const copy = MARKET_UNIVERSE.ui_copy;

  // 1. 从冷热加载层获取对齐后的周频数据与预计算因子
  const loaded = loadWindowDataSync(tickers, windowWeeks);

  // 2. 识别持仓覆盖的市场列表
  const regionSet = new Set<string>();
  const marketLabels: string[] = [];
  for (const a of selectedAssets) {
    const { region, market } = resolveMarketConfig(a.ticker);
    if (!regionSet.has(region)) {
      regionSet.add(region);
      marketLabels.push(market.label);
    }
  }

  // 3. 收集上市时间较短或暂无数据的标的（友好提示，不影响其他标的）
  const unavailableAssets: UnavailableAssetNotice[] = [];
  for (const a of selectedAssets) {
    const res = loaded.residualsByTicker[a.ticker];
    if (!res || res.status !== 'ok') {
      unavailableAssets.push({
        ticker: a.ticker,
        name: a.name,
        message: copy.insufficient_data_message,
      });
    }
  }

  // 4. 调用纯数学层计算两两配对联动度矩阵，并翻译为百分比热力图 + 跨行业“隐性抱团”预警卡片
  const rawMatrix = computePairwiseSpearmanMatrix(
    tickers,
    loaded.residualsByTicker,
    loaded.allowedWeeks,
    thresholds.min_valid_weeks,
  );

  const heatmapCells: Record<string, Record<string, TranslatedHeatmapCell>> = {};
  const hiddenClusterAlerts: HiddenClusterAlertCard[] = [];

  for (let i = 0; i < selectedAssets.length; i++) {
    const a = selectedAssets[i];
    heatmapCells[a.ticker] = {};

    for (let j = 0; j < selectedAssets.length; j++) {
      const b = selectedAssets[j];
      const cell = rawMatrix[a.ticker]?.[b.ticker];

      if (i === j) {
        const selfOk = cell?.status === 'self';
        heatmapCells[a.ticker][b.ticker] = {
          tickerA: a.ticker,
          tickerB: b.ticker,
          band: selfOk ? 'self' : 'unavailable',
          displayText: selfOk ? '自身' : '暂不评估',
          bandLabel: selfOk ? '同一标的' : '数据不足',
          isHiddenCluster: false,
          plainSummary: selfOk
            ? `「${a.name}」已剔除所属${resolveMarketConfig(a.ticker).market.benchmark_name}的整体涨跌影响。`
            : `「${a.name}」：${copy.insufficient_data_message}`,
        };
        continue;
      }

      if (!cell || cell.status !== 'ok' || cell.corr === null) {
        heatmapCells[a.ticker][b.ticker] = {
          tickerA: a.ticker,
          tickerB: b.ticker,
          band: 'unavailable',
          displayText: '暂不评估',
          bandLabel: '数据不足',
          isHiddenCluster: false,
          plainSummary: `「${a.name}」与「${b.name}」之间无法配对评估：${copy.insufficient_data_message}`,
        };
        continue;
      }

      const corr = cell.corr;
      const pct = Math.round(corr * 100);
      const absPct = Math.abs(pct);
      const { band, label } = classifyLinkageBand(corr);
      const diffSector = a.gics_sector !== b.gics_sector;
      const isHiddenCluster = diffSector && corr > thresholds.hidden_cluster_corr;

      const plainSummary = isHiddenCluster
        ? formatTemplate(copy.hidden_cluster_template, {
            stockA: `「${a.name}（${a.gics_sector}）」`,
            stockB: `「${b.name}（${b.gics_sector}）」`,
            period: windowCfg.period_phrase,
            pct: absPct,
          })
        : corr > 0.25
          ? `剔除各自大盘涨跌后，「${a.name}」与「${b.name}」${windowCfg.period_phrase}同向联动度为 ${absPct}%（${label}）。`
          : corr < -0.25
            ? `剔除各自大盘涨跌后，「${a.name}」与「${b.name}」${windowCfg.period_phrase}呈反向走势（反向联动 ${absPct}%），有一定对冲分散效果。`
            : `剔除各自大盘涨跌后，「${a.name}」与「${b.name}」${windowCfg.period_phrase}走势基本独立，分散效果较好。`;

      heatmapCells[a.ticker][b.ticker] = {
        tickerA: a.ticker,
        tickerB: b.ticker,
        band,
        displayText: `${pct >= 0 ? '+' : ''}${pct}%`,
        bandLabel: label,
        isHiddenCluster,
        plainSummary,
      };

      if (j > i && isHiddenCluster) {
        const mktA = resolveMarketConfig(a.ticker).market.label;
        const mktB = resolveMarketConfig(b.ticker).market.label;
        hiddenClusterAlerts.push({
          id: `${a.ticker}__${b.ticker}`,
          tag: copy.hidden_cluster_tag,
          assetA: a,
          assetB: b,
          linkagePct: absPct,
          message: plainSummary,
          marketNote:
            mktA === mktB
              ? `同属${mktA}，跨「${a.gics_sector} / ${b.gics_sector}」两个传统行业`
              : `横跨${mktA}与${mktB}，表面分属「${a.gics_sector} / ${b.gics_sector}」`,
        });
      }
    }
  }

  hiddenClusterAlerts.sort((x, y) => y.linkagePct - x.linkagePct);

  // 5. 计算整体持仓组合（市值加权）与单只持仓股的主题驱动，并翻译为自然语言风格卡片
  const portfolioResiduals = computeWeightedPortfolioResiduals(
    tickers,
    amounts,
    loaded.residualsByTicker,
    loaded.sortedWeeks,
  );
  const rawPortfolioThemes = regressOnFactors(
    portfolioResiduals,
    loaded.orthogonalFactorsById,
    loaded.allowedWeeks,
    thresholds.min_valid_weeks,
  );
  const portfolioThemes = translateThemeExposures(rawPortfolioThemes);

  const assetThemesByTicker: Record<string, TranslatedThemeCard[]> = {};
  for (const a of selectedAssets) {
    const res = loaded.residualsByTicker[a.ticker];
    const rawAssetThemes = regressOnFactors(
      res?.status === 'ok' ? res.residuals : new Map(),
      loaded.orthogonalFactorsById,
      loaded.allowedWeeks,
      thresholds.min_valid_weeks,
    );
    assetThemesByTicker[a.ticker] = translateThemeExposures(rawAssetThemes);
  }

  return {
    windowWeeks,
    windowLabel: windowCfg.label,
    periodPhrase: windowCfg.period_phrase,
    isCrossMarket: regionSet.size > 1,
    marketLabels,
    unavailableAssets,
    heatmapCells,
    hiddenClusterAlerts,
    portfolioThemes,
    assetThemesByTicker,
    legendLabels: {
      strongPositive: copy.heatmap_legend.strong_positive,
      neutral: copy.heatmap_legend.neutral,
      negative: copy.heatmap_legend.negative,
    },
    directionLabels: {
      positive: copy.radar_direction.positive,
      negative: copy.radar_direction.negative,
      neutral: copy.radar_direction.neutral,
    },
  };
}
