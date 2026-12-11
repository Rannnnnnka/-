/**
 * 人话翻译层（src/presenters/text_translator.ts）
 *
 * 职责边界：
 * 1. 调用纯数学层（core/quant_math.ts）对加载层（services/data_loader.ts）的数据执行计算。
 * 2. 结合配置层（config/market_universe.json）的双语模板与 lang 参数，将所有统计指标彻底翻译为
 *    普通投资者一眼能懂的自然语言结论（中文或英文），严禁向前端暴露任何统计学术语。
 */

import type { Asset } from '@/data/portfolioData';
import {
  computePairwiseSpearmanMatrix,
  computeWeightedPortfolioResiduals,
  regressOnFactors,
} from '@/core/quant_math';
import { pickText, type Lang } from '@/i18n';
import {
  MARKET_UNIVERSE,
  getLocalizedStockField,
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
  displayText: string;
  bandLabel: string;
  isHiddenCluster: boolean;
  plainSummary: string;
}

export interface HiddenClusterAlertCard {
  id: string;
  tag: string;
  assetA: Asset;
  assetB: Asset;
  nameA: string;
  nameB: string;
  sectorA: string;
  sectorB: string;
  marketA: string;
  marketB: string;
  linkagePct: number;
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
}

export interface UnavailableAssetNotice {
  ticker: string;
  name: string;
  message: string;
}

export interface TranslatedPortfolioAnalysis {
  lang: Lang;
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

const BAND_LABELS: Record<Lang, Record<'mild_positive' | 'mild_negative' | 'self' | 'unavailable', string>> = {
  zh: {
    mild_positive: '偏同向联动',
    mild_negative: '偏反向分散',
    self: '同一标的',
    unavailable: '数据不足',
  },
  en: {
    mild_positive: 'Mild Co-Move',
    mild_negative: 'Mild Offset',
    self: 'Self',
    unavailable: 'N/A',
  },
};

const CELL_TEXT_TEMPLATES: Record<
  Lang,
  {
    selfDisplay: string;
    unavailableDisplay: string;
    selfSummary: string;
    unavailablePairSummary: string;
    mildPosSummary: string;
    negSummary: string;
    neutralSummary: string;
    sameMarketNote: string;
    crossMarketNote: string;
    unavailableThemeLabel: string;
    unavailableThemeBadge: string;
  }
> = {
  zh: {
    selfDisplay: '自身',
    unavailableDisplay: '暂不评估',
    selfSummary: '「{name}」已剔除所属{bench}的整体涨跌影响。',
    unavailablePairSummary: '「{nameA}」与「{nameB}」之间无法配对评估：{reason}',
    mildPosSummary: '剔除各自大盘涨跌后，「{nameA}」与「{nameB}」{period}同向联动度为 {pct}%（{label}）。',
    negSummary: '剔除各自大盘涨跌后，「{nameA}」与「{nameB}」{period}呈反向走势（反向联动 {pct}%），有一定对冲分散效果。',
    neutralSummary: '剔除各自大盘涨跌后，「{nameA}」与「{nameB}」{period}走势基本独立，分散效果较好。',
    sameMarketNote: '同属{mktA}，跨「{secA} / {secB}」两个传统行业',
    crossMarketNote: '横跨{mktA}与{mktB}，表面分属「{secA} / {secB}」',
    unavailableThemeLabel: '暂不参与风格评估',
    unavailableThemeBadge: '数据不足',
  },
  en: {
    selfDisplay: 'Self',
    unavailableDisplay: 'N/A',
    selfSummary: 'Broad index swings from {bench} have been stripped out for {name}.',
    unavailablePairSummary: 'Cannot evaluate co-movement between {nameA} and {nameB}: {reason}',
    mildPosSummary: 'After stripping broad market moves, {nameA} and {nameB} moved together {pct}% of the way over {period} ({label}).',
    negSummary: 'After stripping broad market moves, {nameA} and {nameB} moved inversely ({pct}% offset) over {period}, adding diversification.',
    neutralSummary: 'After stripping broad market moves, {nameA} and {nameB} traded largely independently over {period}.',
    sameMarketNote: 'Both in {mktA}, across {secA} & {secB} sectors',
    crossMarketNote: 'Spans {mktA} & {mktB} across {secA} / {secB}',
    unavailableThemeLabel: 'Excluded (insufficient data)',
    unavailableThemeBadge: 'Unavailable',
  },
};

function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    vars[key] !== undefined ? String(vars[key]) : '',
  );
}

function classifyLinkageBand(corr: number, lang: Lang): { band: LinkageBand; label: string } {
  const legend = MARKET_UNIVERSE.ui_copy.heatmap_legend;
  if (corr > 0.5) return { band: 'strong_positive', label: pickText(legend.strong_positive, lang) };
  if (corr >= 0.25) return { band: 'mild_positive', label: BAND_LABELS[lang].mild_positive };
  if (corr > -0.25) return { band: 'neutral', label: pickText(legend.neutral, lang) };
  if (corr > -0.5) return { band: 'mild_negative', label: BAND_LABELS[lang].mild_negative };
  return { band: 'strong_negative', label: pickText(legend.negative, lang) };
}

function translateThemeExposures(
  metricsByThemeId: Record<
    string,
    {
      status: 'ok' | 'insufficient_data';
      beta: number | null;
      pValue: number | null;
    }
  >,
  lang: Lang,
): TranslatedThemeCard[] {
  const { theme_min_abs_beta, theme_max_p_value } = MARKET_UNIVERSE.thresholds;
  const copy = MARKET_UNIVERSE.ui_copy;
  const refStocks = MARKET_UNIVERSE.reference_stocks;
  const tmpl = CELL_TEXT_TEMPLATES[lang];

  return MARKET_UNIVERSE.themes.map((theme) => {
    const metric = metricsByThemeId[theme.id];
    const representativeNames = theme.tickers.map((t) =>
      refStocks[t] ? pickText(refStocks[t].name, lang) : t,
    );

    if (!metric || metric.status !== 'ok' || metric.beta === null || metric.pValue === null) {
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
        representativeNames,
      };
    }

    const { beta, pValue } = metric;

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
        representativeNames,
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
        representativeNames,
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
      representativeNames,
    };
  });
}

export function buildTranslatedPortfolioAnalysis(
  selectedAssets: Asset[],
  amounts: Record<string, number>,
  windowWeeks: RollingWindowWeeks,
  lang: Lang = 'zh',
): TranslatedPortfolioAnalysis {
  const tickers = selectedAssets.map((a) => a.ticker);
  const windowCfg =
    MARKET_UNIVERSE.alignment.windows.find((w) => w.weeks === windowWeeks) ??
    MARKET_UNIVERSE.alignment.windows[0];
  const windowLabel = pickText(windowCfg.label, lang);
  const periodPhrase = pickText(windowCfg.period_phrase, lang);
  const thresholds = MARKET_UNIVERSE.thresholds;
  const copy = MARKET_UNIVERSE.ui_copy;
  const tmpl = CELL_TEXT_TEMPLATES[lang];
  const insufficientMsg = pickText(copy.insufficient_data_message, lang);

  const loaded = loadWindowDataSync(tickers, windowWeeks);

  const regionSet = new Set<string>();
  const marketLabels: string[] = [];
  for (const a of selectedAssets) {
    const { region, market } = resolveMarketConfig(a.ticker);
    if (!regionSet.has(region)) {
      regionSet.add(region);
      marketLabels.push(pickText(market.label, lang));
    }
  }

  const unavailableAssets: UnavailableAssetNotice[] = [];
  for (const a of selectedAssets) {
    const res = loaded.residualsByTicker[a.ticker];
    if (!res || res.status !== 'ok') {
      unavailableAssets.push({
        ticker: a.ticker,
        name: getLocalizedStockField(a.ticker, 'name', a.name, lang),
        message: insufficientMsg,
      });
    }
  }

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
    const nameA = getLocalizedStockField(a.ticker, 'name', a.name, lang);
    const sectorA = getLocalizedStockField(a.ticker, 'sector', a.gics_sector, lang);
    const marketA = getLocalizedStockField(a.ticker, 'market', a.market, lang);
    heatmapCells[a.ticker] = {};

    for (let j = 0; j < selectedAssets.length; j++) {
      const b = selectedAssets[j];
      const nameB = getLocalizedStockField(b.ticker, 'name', b.name, lang);
      const sectorB = getLocalizedStockField(b.ticker, 'sector', b.gics_sector, lang);
      const marketB = getLocalizedStockField(b.ticker, 'market', b.market, lang);
      const cell = rawMatrix[a.ticker]?.[b.ticker];

      if (i === j) {
        const selfOk = cell?.status === 'self';
        const benchName = pickText(resolveMarketConfig(a.ticker).market.benchmark_name, lang);
        heatmapCells[a.ticker][b.ticker] = {
          tickerA: a.ticker,
          tickerB: b.ticker,
          band: selfOk ? 'self' : 'unavailable',
          displayText: selfOk ? tmpl.selfDisplay : tmpl.unavailableDisplay,
          bandLabel: selfOk ? BAND_LABELS[lang].self : BAND_LABELS[lang].unavailable,
          isHiddenCluster: false,
          plainSummary: selfOk
            ? formatTemplate(tmpl.selfSummary, { name: nameA, bench: benchName })
            : `${nameA}: ${insufficientMsg}`,
        };
        continue;
      }

      if (!cell || cell.status !== 'ok' || cell.corr === null) {
        heatmapCells[a.ticker][b.ticker] = {
          tickerA: a.ticker,
          tickerB: b.ticker,
          band: 'unavailable',
          displayText: tmpl.unavailableDisplay,
          bandLabel: BAND_LABELS[lang].unavailable,
          isHiddenCluster: false,
          plainSummary: formatTemplate(tmpl.unavailablePairSummary, {
            nameA,
            nameB,
            reason: insufficientMsg,
          }),
        };
        continue;
      }

      const corr = cell.corr;
      const pct = Math.round(corr * 100);
      const absPct = Math.abs(pct);
      const { band, label } = classifyLinkageBand(corr, lang);
      const diffSector = a.gics_sector !== b.gics_sector;
      const isHiddenCluster = diffSector && corr > thresholds.hidden_cluster_corr;

      const plainSummary = isHiddenCluster
        ? formatTemplate(pickText(copy.hidden_cluster_template, lang), {
            stockA: `${nameA} (${sectorA})`,
            stockB: `${nameB} (${sectorB})`,
            period: periodPhrase,
            pct: absPct,
          })
        : corr > 0.25
          ? formatTemplate(tmpl.mildPosSummary, {
              nameA,
              nameB,
              period: periodPhrase,
              pct: absPct,
              label,
            })
          : corr < -0.25
            ? formatTemplate(tmpl.negSummary, {
                nameA,
                nameB,
                period: periodPhrase,
                pct: absPct,
              })
            : formatTemplate(tmpl.neutralSummary, {
                nameA,
                nameB,
                period: periodPhrase,
              });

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
        const mktA = pickText(resolveMarketConfig(a.ticker).market.label, lang);
        const mktB = pickText(resolveMarketConfig(b.ticker).market.label, lang);
        hiddenClusterAlerts.push({
          id: `${a.ticker}__${b.ticker}`,
          tag: pickText(copy.hidden_cluster_tag, lang),
          assetA: a,
          assetB: b,
          nameA,
          nameB,
          sectorA,
          sectorB,
          marketA,
          marketB,
          linkagePct: absPct,
          message: plainSummary,
          marketNote:
            mktA === mktB
              ? formatTemplate(tmpl.sameMarketNote, { mktA, secA: sectorA, secB: sectorB })
              : formatTemplate(tmpl.crossMarketNote, { mktA, mktB, secA: sectorA, secB: sectorB }),
        });
      }
    }
  }

  hiddenClusterAlerts.sort((x, y) => y.linkagePct - x.linkagePct);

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
  const portfolioThemes = translateThemeExposures(rawPortfolioThemes, lang);

  const assetThemesByTicker: Record<string, TranslatedThemeCard[]> = {};
  for (const a of selectedAssets) {
    const res = loaded.residualsByTicker[a.ticker];
    const rawAssetThemes = regressOnFactors(
      res?.status === 'ok' ? res.residuals : new Map(),
      loaded.orthogonalFactorsById,
      loaded.allowedWeeks,
      thresholds.min_valid_weeks,
    );
    assetThemesByTicker[a.ticker] = translateThemeExposures(rawAssetThemes, lang);
  }

  return {
    lang,
    windowWeeks,
    windowLabel,
    periodPhrase,
    isCrossMarket: regionSet.size > 1,
    marketLabels,
    unavailableAssets,
    heatmapCells,
    hiddenClusterAlerts,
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
