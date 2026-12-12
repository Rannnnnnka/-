import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  Layers,
  PieChart as PieIcon,
  Radar,
  Sparkles,
} from 'lucide-react';
import { useI18n, type MarketPalette } from '@/i18n';
import { marketBadgeColor } from '@/lib/analysis';
import type { ActiveHolding } from '@/lib/portfolio_engine';
import {
  formatPct,
  type ThemeTendency,
  type TranslatedPortfolioAnalysis,
  type TranslatedThemeCard,
} from '@/presenters/text_translator';
import { getLocalizedStockField } from '@/services/data_loader';

interface Props {
  activeHoldings: ActiveHolding[];
  cohortCoverageWeight: number;
  analysis: TranslatedPortfolioAnalysis;
}

function getBarColor(tendency: ThemeTendency, palette: MarketPalette): string {
  switch (tendency) {
    case 'positive':
      return palette.positiveBarHex;
    case 'negative':
      return palette.negativeBarHex;
    case 'neutral':
      return palette.neutralBarHex;
    case 'unavailable':
      return palette.unavailableBarHex;
  }
}

function getTendencyBadgeStyle(tendency: ThemeTendency, palette: MarketPalette): string {
  if (tendency === 'positive') return palette.radarPosBadge;
  if (tendency === 'negative') return palette.radarNegBadge;
  if (tendency === 'unavailable') return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
  return 'border-slate-700 bg-slate-800/70 text-slate-400';
}

function getTendencyCardStyle(tendency: ThemeTendency, palette: MarketPalette): string {
  if (tendency === 'positive') return palette.radarPosCard;
  if (tendency === 'negative') return palette.radarNegCard;
  return 'border-line bg-base';
}

export default function ThemeExposureRadar({
  activeHoldings,
  cohortCoverageWeight,
  analysis,
}: Props) {
  const { lang, t, palette } = useI18n();
  const [scope, setScope] = useState<'portfolio' | 'asset'>('portfolio');
  const [activeTicker, setActiveTicker] = useState<string | null>(null);
  const [selectedThemeId, setSelectedThemeId] = useState<string | null>(null);
  const [showMutedThemes, setShowMutedThemes] = useState(false);

  useEffect(() => {
    if (activeHoldings.length === 0) {
      setActiveTicker(null);
      return;
    }
    if (!activeTicker || !activeHoldings.some((h) => h.ticker === activeTicker)) {
      setActiveTicker(activeHoldings[0].ticker);
    }
  }, [activeHoldings, activeTicker]);

  const allThemes: TranslatedThemeCard[] = useMemo(() => {
    if (scope === 'portfolio') return analysis.portfolioThemes;
    if (!activeTicker) return [];
    return analysis.assetThemesByTicker[activeTicker] ?? [];
  }, [scope, activeTicker, analysis.portfolioThemes, analysis.assetThemesByTicker]);

  const significantThemes = useMemo(
    () => allThemes.filter((tItem) => tItem.isSignificant),
    [allThemes],
  );
  const mutedThemes = useMemo(
    () => allThemes.filter((tItem) => !tItem.isSignificant),
    [allThemes],
  );

  const visibleChartThemes = useMemo(() => {
    if (significantThemes.length === 0) return showMutedThemes ? allThemes : [];
    return showMutedThemes ? allThemes : significantThemes;
  }, [allThemes, significantThemes, showMutedThemes]);

  useEffect(() => {
    if (significantThemes.length > 0) {
      setSelectedThemeId((prev) =>
        prev && allThemes.some((tItem) => tItem.themeId === prev)
          ? prev
          : significantThemes[0].themeId,
      );
    } else if (allThemes.length > 0) {
      setSelectedThemeId(allThemes[0].themeId);
    } else {
      setSelectedThemeId(null);
    }
  }, [significantThemes, allThemes, scope, activeTicker]);

  const activeTheme = useMemo(
    () => allThemes.find((tItem) => tItem.themeId === selectedThemeId) ?? null,
    [allThemes, selectedThemeId],
  );

  const activeHolding = useMemo(
    () => activeHoldings.find((h) => h.ticker === activeTicker) ?? null,
    [activeHoldings, activeTicker],
  );

  const activeAssetUnavailable = useMemo(
    () =>
      scope === 'asset' &&
      activeTicker !== null &&
      analysis.unavailableAssets.some((u) => u.ticker === activeTicker),
    [scope, activeTicker, analysis.unavailableAssets],
  );

  const activeAssetName = activeHolding
    ? getLocalizedStockField(
        activeHolding.ticker,
        'name',
        activeHolding.asset?.name ?? activeHolding.ticker,
        lang,
      )
    : '';
  const activeAssetSector = activeHolding
    ? getLocalizedStockField(
        activeHolding.ticker,
        'sector',
        activeHolding.asset?.gics_sector ?? '—',
        lang,
      )
    : '';

  const mutedSeparator = t('meta.listSeparator');

  return (
    <section className="mb-6 rounded-xl border border-line bg-card p-5">
      {/* 顶部标题与视角切换 */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <Radar size={16} className="text-sky-400" aria-hidden="true" />
              {t('radar.title')}
            </h2>
            <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300">
              {t('radar.badge', { window: analysis.windowLabel })}
            </span>
            {analysis.isSimulated && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                <FlaskConical size={11} aria-hidden="true" />
                {t('dataBanner.demoBadge')}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('radar.subtitle')}</p>
        </div>

        <div
          className="inline-flex shrink-0 self-start overflow-hidden rounded-lg border border-line bg-base"
          role="group"
          aria-label={t('radar.scopeAria')}
        >
          <button
            type="button"
            aria-pressed={scope === 'portfolio'}
            onClick={() => setScope('portfolio')}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-xs font-medium transition-colors ${
              scope === 'portfolio'
                ? 'bg-sky-500/20 text-sky-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <PieIcon size={12} aria-hidden="true" />
            {t('radar.scopePortfolio', { pct: formatPct(cohortCoverageWeight, 0) })}
          </button>
          <button
            type="button"
            aria-pressed={scope === 'asset'}
            onClick={() => setScope('asset')}
            disabled={activeHoldings.length === 0}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              scope === 'asset'
                ? 'bg-sky-500/20 text-sky-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers size={12} aria-hidden="true" />
            {t('radar.scopeAsset')}
          </button>
        </div>
      </div>

      {/* 单股视角：持仓标的切换条 */}
      {scope === 'asset' && activeHoldings.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-base p-2.5">
          <span className="mr-1 text-[11px] text-slate-500">{t('radar.pickStock')}</span>
          {activeHoldings.map((h) => {
            const isSel = h.ticker === activeTicker;
            const isUnavailable = analysis.unavailableAssets.some((u) => u.ticker === h.ticker);
            const stockName = getLocalizedStockField(
              h.ticker,
              'name',
              h.asset?.name ?? h.ticker,
              lang,
            );
            const stockMarket = getLocalizedStockField(
              h.ticker,
              'market',
              h.asset?.market ?? 'US',
              lang,
            );
            return (
              <button
                key={h.ticker}
                type="button"
                aria-pressed={isSel}
                onClick={() => setActiveTicker(h.ticker)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                  isSel
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                    : 'border-line bg-card text-slate-300 hover:border-slate-600'
                }`}
              >
                <span
                  className={`rounded border px-1 py-0.2 text-[10px] ${marketBadgeColor(
                    stockMarket,
                  )}`}
                >
                  {stockMarket}
                </span>
                <span>{stockName}</span>
                <span className="text-[10px] text-slate-500">{formatPct(h.weight)}%</span>
                {isUnavailable && (
                  <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">
                    {t('radar.unavailableTag')}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {activeHoldings.length === 0 ? (
        <div className="mt-4 flex h-44 items-center justify-center rounded-lg border border-dashed border-line bg-base/60 text-xs text-slate-500">
          {t('radar.emptyHoldings')}
        </div>
      ) : activeAssetUnavailable ? (
        <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
          <strong className="text-amber-100">
            {activeAssetName} ({activeHolding?.ticker})
          </strong>
          : {analysis.unavailableAssets.find((u) => u.ticker === activeTicker)?.message}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-slate-200">
              {scope === 'portfolio'
                ? t('radar.portfolioChartTitle')
                : t('radar.assetChartTitle', {
                    name: activeAssetName,
                    sector: activeAssetSector,
                  })}
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-2.5 w-2.5 rounded-sm ${palette.radarPosDot}`} />
                {t('radar.legendRight', { label: analysis.directionLabels.positive })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-2.5 w-2.5 rounded-sm ${palette.radarNegDot}`} />
                {t('radar.legendLeft', { label: analysis.directionLabels.negative })}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-slate-600" />
                {t('radar.legendMuted')}
              </span>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.2fr,1fr]">
            <div className="min-w-0 rounded-lg border border-line bg-base p-4">
              {visibleChartThemes.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center text-center">
                  <Sparkles size={20} className="mb-2 text-slate-500" aria-hidden="true" />
                  <p className="text-sm font-medium text-slate-200">{t('radar.independentTitle')}</p>
                  <p className="mt-1 max-w-md text-xs text-slate-500">
                    {t('radar.independentDesc', {
                      period: analysis.periodPhrase,
                      target:
                        scope === 'portfolio'
                          ? t('radar.targetPortfolio')
                          : t('radar.targetAsset'),
                    })}
                  </p>
                </div>
              ) : (
                <>
                  <div style={{ height: Math.max(150, visibleChartThemes.length * 54 + 32) }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={visibleChartThemes}
                        layout="vertical"
                        margin={{ top: 8, right: 24, left: 12, bottom: 8 }}
                      >
                        <CartesianGrid stroke="#1F2937" strokeDasharray="3 3" horizontal={false} />
                        <XAxis
                          type="number"
                          domain={[-100, 100]}
                          ticks={[-100, -50, 0, 50, 100]}
                          tick={{ fill: '#94A3B8', fontSize: 11 }}
                          tickFormatter={(v: number) =>
                            v === -100
                              ? t('radar.axisNeg')
                              : v === 0
                                ? t('radar.axisZero')
                                : v === 100
                                  ? t('radar.axisPos')
                                  : ''
                          }
                          axisLine={{ stroke: '#334155' }}
                          tickLine={false}
                        />
                        <YAxis
                          type="category"
                          dataKey="shortName"
                          width={110}
                          tick={{ fill: '#E2E8F0', fontSize: 12 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <ReferenceLine x={0} stroke="#64748B" strokeWidth={1.5} />
                        <Tooltip
                          cursor={{ fill: 'rgba(148,163,184,0.08)' }}
                          content={({ active, payload }) => {
                            if (!active || !payload || payload.length === 0) return null;
                            const row = payload[0].payload as TranslatedThemeCard;
                            return (
                              <div className="max-w-xs rounded-lg border border-line bg-[#0B0F19] p-3 text-xs shadow-xl">
                                <div className="font-semibold text-slate-100">{row.themeName}</div>
                                <div className="mt-1 font-medium text-sky-300">
                                  {row.headlineLabel}
                                </div>
                                <p className="mt-1 leading-relaxed text-slate-300">
                                  {row.plainDescription}
                                </p>
                                <p className="mt-1.5 text-[11px] text-slate-500">
                                  {t('radar.tooltipClickHint')}
                                </p>
                              </div>
                            );
                          }}
                        />
                        <Bar
                          dataKey="barScore"
                          radius={[4, 4, 4, 4]}
                          barSize={24}
                          onClick={(barData) => {
                            const id = (barData as unknown as TranslatedThemeCard)?.themeId;
                            if (id) setSelectedThemeId(id);
                          }}
                          style={{ cursor: 'pointer' }}
                        >
                          {visibleChartThemes.map((entry) => (
                            <Cell
                              key={entry.themeId}
                              fill={getBarColor(entry.tendency, palette)}
                              fillOpacity={
                                entry.tendency === 'neutral'
                                  ? 0.45
                                  : selectedThemeId === entry.themeId
                                    ? 1
                                    : 0.8
                              }
                              stroke={selectedThemeId === entry.themeId ? '#F8FAFC' : 'none'}
                              strokeWidth={selectedThemeId === entry.themeId ? 1.5 : 0}
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <p className="mt-2 text-[11px] text-slate-500">{t('radar.chartHint')}</p>
                </>
              )}

              {mutedThemes.length > 0 && (
                <div className="mt-3 border-t border-line pt-3">
                  <button
                    type="button"
                    aria-expanded={showMutedThemes}
                    onClick={() => setShowMutedThemes((v) => !v)}
                    className="flex w-full items-center justify-between rounded-lg border border-line bg-card/70 px-3 py-2 text-xs text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200"
                  >
                    <span>
                      {showMutedThemes
                        ? t('radar.collapseMuted', { count: mutedThemes.length })
                        : t('radar.expandMuted', {
                            count: mutedThemes.length,
                            names: mutedThemes
                              .map((tItem) => tItem.shortName)
                              .join(mutedSeparator),
                          })}
                    </span>
                    {showMutedThemes ? (
                      <ChevronUp size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* 右侧：展开说明 + 自我重叠剔除与剩余参照成分明细 */}
            <div className="flex min-w-0 flex-col gap-2.5">
              {activeTheme ? (
                <div
                  className={`rounded-lg border p-4 ${getTendencyCardStyle(
                    activeTheme.tendency,
                    palette,
                  )}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {activeTheme.themeName}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${getTendencyBadgeStyle(
                        activeTheme.tendency,
                        palette,
                      )}`}
                    >
                      {activeTheme.headlineLabel}
                    </span>
                  </div>

                  {activeTheme.windowReversed && (
                    <div className="mt-2 inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200">
                      <AlertTriangle size={11} />
                      {t('radar.windowReversedBadge')}
                    </div>
                  )}

                  {activeTheme.pausedDueToOverlap && (
                    <div className="mt-2 inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200">
                      <AlertTriangle size={11} />
                      {t('radar.pausedOverlapBadge')}
                    </div>
                  )}

                  <p className="mt-2.5 text-xs leading-relaxed text-slate-200">
                    {activeTheme.plainDescription}
                  </p>

                  {activeTheme.excludedOverlapNames.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-amber-200/90">
                      <span>{t('radar.excludedSelfLabel')}</span>
                      {activeTheme.excludedOverlapNames.map((name) => (
                        <span
                          key={name}
                          className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 line-through"
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-2.5 text-[11px] text-slate-400">
                    <span className="text-slate-500">
                      {t('radar.repStocks', {
                        remaining: activeTheme.remainingCount,
                        total: activeTheme.totalCount,
                      })}
                    </span>
                    {activeTheme.representativeNames.map((name) => (
                      <span
                        key={name}
                        className="rounded bg-white/5 px-1.5 py-0.5 text-slate-300"
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-line bg-base p-4 text-xs text-slate-400">
                  {t('radar.fallbackDetailHint')}
                </div>
              )}

              <div className="space-y-2">
                {significantThemes.map((tItem) => {
                  const isSel = selectedThemeId === tItem.themeId;
                  return (
                    <button
                      key={tItem.themeId}
                      type="button"
                      aria-pressed={isSel}
                      onClick={() => setSelectedThemeId(tItem.themeId)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-left text-xs transition-colors ${
                        isSel
                          ? 'border-sky-500/50 bg-sky-500/10 text-slate-100'
                          : 'border-line bg-base text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <span className="font-medium">
                        {tItem.themeName}{' '}
                        <span className="text-[10px] text-slate-400">
                          ({tItem.remainingCount}/{tItem.totalCount})
                        </span>
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${getTendencyBadgeStyle(
                          tItem.tendency,
                          palette,
                        )}`}
                      >
                        {tItem.headlineLabel}
                      </span>
                    </button>
                  );
                })}

                {showMutedThemes &&
                  mutedThemes.map((tItem) => {
                    const isSel = selectedThemeId === tItem.themeId;
                    return (
                      <button
                        key={tItem.themeId}
                        type="button"
                        aria-pressed={isSel}
                        onClick={() => setSelectedThemeId(tItem.themeId)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-left text-xs opacity-75 transition-colors hover:opacity-100 ${
                          isSel
                            ? 'border-slate-500 bg-slate-800/80 text-slate-200'
                            : 'border-line bg-base/60 text-slate-400 hover:border-slate-600'
                        }`}
                      >
                        <span>
                          {tItem.themeName}{' '}
                          <span className="text-[10px] text-slate-500">
                            ({tItem.remainingCount}/{tItem.totalCount})
                          </span>
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] ${getTendencyBadgeStyle(
                            tItem.tendency,
                            palette,
                          )}`}
                        >
                          {tItem.headlineLabel}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
