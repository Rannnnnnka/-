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
  ChevronDown,
  ChevronUp,
  Layers,
  PieChart as PieIcon,
  Radar,
  Sparkles,
} from 'lucide-react';
import type { Asset } from '@/data/portfolioData';
import type {
  ThemeTendency,
  TranslatedPortfolioAnalysis,
  TranslatedThemeCard,
} from '@/presenters/text_translator';
import { marketBadgeColor } from '@/lib/analysis';

interface Props {
  assets: Asset[];
  amounts: Record<string, number>;
  analysis: TranslatedPortfolioAnalysis;
}

const TENDENCY_BAR_COLOR: Record<ThemeTendency, string> = {
  positive: '#38BDF8', // 向右：顺风车效应（正向联动）
  negative: '#34D399', // 向左：资金跷跷板（反向对冲）
  neutral: '#475569', // 置灰：关联不显著（独立波动）
  unavailable: '#334155',
};

function tendencyBadgeStyle(tendency: ThemeTendency): string {
  if (tendency === 'positive') {
    return 'border-sky-500/40 bg-sky-500/15 text-sky-200';
  }
  if (tendency === 'negative') {
    return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200';
  }
  if (tendency === 'unavailable') {
    return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
  }
  return 'border-slate-700 bg-slate-800/70 text-slate-400';
}

export default function ThemeExposureRadar({ assets, amounts, analysis }: Props) {
  const [scope, setScope] = useState<'portfolio' | 'asset'>('portfolio');
  const [activeTicker, setActiveTicker] = useState<string | null>(null);
  const [selectedThemeId, setSelectedThemeId] = useState<string | null>(null);
  const [showMutedThemes, setShowMutedThemes] = useState(false);

  useEffect(() => {
    if (assets.length === 0) {
      setActiveTicker(null);
      return;
    }
    if (!activeTicker || !assets.some((a) => a.ticker === activeTicker)) {
      setActiveTicker(assets[0].ticker);
    }
  }, [assets, activeTicker]);

  const totalAmount = useMemo(
    () => assets.reduce((s, a) => s + Math.max(0, amounts[a.ticker] ?? 0), 0),
    [assets, amounts],
  );

  const allThemes: TranslatedThemeCard[] = useMemo(() => {
    if (scope === 'portfolio') return analysis.portfolioThemes;
    if (!activeTicker) return [];
    return analysis.assetThemesByTicker[activeTicker] ?? [];
  }, [scope, activeTicker, analysis.portfolioThemes, analysis.assetThemesByTicker]);

  const significantThemes = useMemo(
    () => allThemes.filter((t) => t.isSignificant),
    [allThemes],
  );
  const mutedThemes = useMemo(
    () => allThemes.filter((t) => !t.isSignificant),
    [allThemes],
  );

  // 图表默认聚焦显著驱动主题；若用户展开不显著主题或全部均不显著，则一并展示（不显著项自动置灰）
  const visibleChartThemes = useMemo(() => {
    if (significantThemes.length === 0) return showMutedThemes ? allThemes : [];
    return showMutedThemes ? allThemes : significantThemes;
  }, [allThemes, significantThemes, showMutedThemes]);

  // 默认选中第一个显著主题便于立即阅读白话解读
  useEffect(() => {
    if (significantThemes.length > 0) {
      setSelectedThemeId((prev) =>
        prev && allThemes.some((t) => t.themeId === prev) ? prev : significantThemes[0].themeId,
      );
    } else {
      setSelectedThemeId(null);
    }
  }, [significantThemes, allThemes, scope, activeTicker]);

  const activeTheme = useMemo(
    () => allThemes.find((t) => t.themeId === selectedThemeId) ?? null,
    [allThemes, selectedThemeId],
  );

  const activeAsset = useMemo(
    () => assets.find((a) => a.ticker === activeTicker) ?? null,
    [assets, activeTicker],
  );

  const activeAssetUnavailable = useMemo(
    () =>
      scope === 'asset' &&
      activeTicker !== null &&
      analysis.unavailableAssets.some((u) => u.ticker === activeTicker),
    [scope, activeTicker, analysis.unavailableAssets],
  );

  return (
    <section className="mb-6 rounded-xl border border-line bg-card p-5">
      {/* 顶部标题与视角切换 */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <Radar size={16} className="text-sky-400" aria-hidden="true" />
              组合隐形风格雷达
            </h2>
            <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300">
              看清谁在驱动涨跌 · {analysis.windowLabel}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            剥离大盘整体涨跌后，直观透视你的持仓究竟搭上了哪条热门主线的顺风车，又与哪些方向形成资金跷跷板。点击柱条可展开白话解读。
          </p>
        </div>

        <div
          className="inline-flex shrink-0 self-start overflow-hidden rounded-lg border border-line bg-base"
          role="group"
          aria-label="风格透视范围"
        >
          <button
            type="button"
            aria-pressed={scope === 'portfolio'}
            onClick={() => setScope('portfolio')}
            className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
              scope === 'portfolio'
                ? 'bg-sky-500/20 text-sky-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <PieIcon size={12} aria-hidden="true" />
            整体持仓组合（市值加权）
          </button>
          <button
            type="button"
            aria-pressed={scope === 'asset'}
            onClick={() => setScope('asset')}
            disabled={assets.length === 0}
            className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:cursor-not-allowed disabled:opacity-40 ${
              scope === 'asset'
                ? 'bg-sky-500/20 text-sky-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers size={12} aria-hidden="true" />
            单只持仓股
          </button>
        </div>
      </div>

      {/* 单股视角：持仓标的切换条 */}
      {scope === 'asset' && assets.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border border-line bg-base p-2.5">
          <span className="mr-1 text-[11px] text-slate-500">切换持仓股：</span>
          {assets.map((a) => {
            const isSel = a.ticker === activeTicker;
            const isUnavailable = analysis.unavailableAssets.some((u) => u.ticker === a.ticker);
            const weightPct =
              totalAmount > 0
                ? ((Math.max(0, amounts[a.ticker] ?? 0) / totalAmount) * 100).toFixed(1)
                : '0.0';
            return (
              <button
                key={a.ticker}
                type="button"
                aria-pressed={isSel}
                onClick={() => setActiveTicker(a.ticker)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
                  isSel
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                    : 'border-line bg-card text-slate-300 hover:border-slate-600'
                }`}
              >
                <span className={`rounded border px-1 py-0.2 text-[10px] ${marketBadgeColor(a.market)}`}>
                  {a.market}
                </span>
                <span>{a.name}</span>
                <span className="text-[10px] text-slate-500">{weightPct}%</span>
                {isUnavailable && (
                  <span className="rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">
                    暂不评估
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {assets.length === 0 ? (
        <div className="mt-4 flex h-44 items-center justify-center rounded-lg border border-dashed border-line bg-base/60 text-xs text-slate-500">
          请先选择持仓标的，查看组合的隐形主题风格倾向。
        </div>
      ) : activeAssetUnavailable ? (
        <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
          <strong className="text-amber-100">
            {activeAsset?.name}（{activeAsset?.ticker}）
          </strong>
          ：{analysis.unavailableAssets.find((u) => u.ticker === activeTicker)?.message}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {/* 方向图例说明 */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-slate-200">
              {scope === 'portfolio'
                ? '整体持仓组合 · 隐形主题驱动倾向'
                : `${activeAsset?.name ?? ''}（${activeAsset?.gics_sector ?? ''}）· 隐形主题驱动倾向`}
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" />
                向右：{analysis.directionLabels.positive}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
                向左：{analysis.directionLabels.negative}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-slate-600" />
                置灰：关联不显著（自动折叠）
              </span>
            </div>
          </div>

          {/* 双向横向柱状图 + 点击展开白话解读 */}
          <div className="grid gap-4 lg:grid-cols-[1.2fr,1fr]">
            <div className="rounded-lg border border-line bg-base p-4">
              {visibleChartThemes.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center text-center">
                  <Sparkles size={20} className="mb-2 text-slate-500" aria-hidden="true" />
                  <p className="text-sm font-medium text-slate-200">走势相对独立，未明显押注单一热门主线</p>
                  <p className="mt-1 max-w-md text-xs text-slate-500">
                    在{analysis.periodPhrase}中，该{scope === 'portfolio' ? '组合' : '标的'}与四大主题均未形成显著的顺风车或资金跷跷板关系。可点击下方按钮展开查看全部主题状态。
                  </p>
                </div>
              ) : (
                <>
                  <div style={{ height: Math.max(150, visibleChartThemes.length * 54 + 32) }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={visibleChartThemes}
                        layout="vertical"
                        margin={{ top: 8, right: 20, left: 8, bottom: 8 }}
                      >
                        <CartesianGrid stroke="#1F2937" strokeDasharray="3 3" horizontal={false} />
                        <XAxis
                          type="number"
                          domain={[-100, 100]}
                          ticks={[-100, -50, 0, 50, 100]}
                          tick={{ fill: '#94A3B8', fontSize: 11 }}
                          tickFormatter={(v: number) =>
                            v === -100
                              ? '强跷跷板'
                              : v === 0
                                ? '中性'
                                : v === 100
                                  ? '强顺风车'
                                  : ''
                          }
                          axisLine={{ stroke: '#334155' }}
                          tickLine={false}
                        />
                        <YAxis
                          type="category"
                          dataKey="shortName"
                          width={86}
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
                                  点击柱条可固定展开完整解读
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
                              fill={TENDENCY_BAR_COLOR[entry.tendency]}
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
                  <p className="mt-2 text-[11px] text-slate-500">
                    提示：点击图中的任意柱条，右侧将展开该主题的白话解读与核心风向标标的。
                  </p>
                </>
              )}

              {/* 关联不显著主题的自动置灰折叠开关 */}
              {mutedThemes.length > 0 && (
                <div className="mt-3 border-t border-line pt-3">
                  <button
                    type="button"
                    aria-expanded={showMutedThemes}
                    onClick={() => setShowMutedThemes((v) => !v)}
                    className="flex w-full items-center justify-between rounded-lg border border-line bg-card/70 px-3 py-2 text-xs text-slate-400 transition-colors hover:border-slate-600 hover:text-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                  >
                    <span>
                      {showMutedThemes
                        ? `收起 ${mutedThemes.length} 个关联不显著的主题`
                        : `已自动折叠 ${mutedThemes.length} 个关联不显著的主题（${mutedThemes
                            .map((t) => t.shortName)
                            .join('、')}）`}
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

            {/* 右侧：点击柱条后展开的白话解读面板 + 快捷切换列表 */}
            <div className="flex flex-col gap-2.5">
              {activeTheme ? (
                <div
                  className={`rounded-lg border p-4 ${
                    activeTheme.tendency === 'positive'
                      ? 'border-sky-500/40 bg-sky-500/[0.08]'
                      : activeTheme.tendency === 'negative'
                        ? 'border-emerald-500/40 bg-emerald-500/[0.08]'
                        : 'border-line bg-base'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-white">
                      {activeTheme.themeName}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${tendencyBadgeStyle(
                        activeTheme.tendency,
                      )}`}
                    >
                      {activeTheme.headlineLabel}
                    </span>
                  </div>
                  <p className="mt-2.5 text-xs leading-relaxed text-slate-200">
                    {activeTheme.plainDescription}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-2.5 text-[11px] text-slate-400">
                    <span className="text-slate-500">该主线代表风向标：</span>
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
                  点击左侧主题柱条或下方风格卡片，展开对应的白话驱动力解读。
                </div>
              )}

              {/* 显著风格快速切换卡片（以及展开后的置灰主题） */}
              <div className="space-y-2">
                {significantThemes.map((t) => {
                  const isSel = selectedThemeId === t.themeId;
                  return (
                    <button
                      key={t.themeId}
                      type="button"
                      aria-pressed={isSel}
                      onClick={() => setSelectedThemeId(t.themeId)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-left text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
                        isSel
                          ? 'border-sky-500/50 bg-sky-500/10 text-slate-100'
                          : 'border-line bg-base text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <span className="font-medium">{t.themeName}</span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${tendencyBadgeStyle(
                          t.tendency,
                        )}`}
                      >
                        {t.headlineLabel}
                      </span>
                    </button>
                  );
                })}

                {showMutedThemes &&
                  mutedThemes.map((t) => {
                    const isSel = selectedThemeId === t.themeId;
                    return (
                      <button
                        key={t.themeId}
                        type="button"
                        aria-pressed={isSel}
                        onClick={() => setSelectedThemeId(t.themeId)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-left text-xs opacity-70 transition-colors hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
                          isSel
                            ? 'border-slate-500 bg-slate-800/80 text-slate-200'
                            : 'border-line bg-base/60 text-slate-400 hover:border-slate-600'
                        }`}
                      >
                        <span>{t.themeName}</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] ${tendencyBadgeStyle(
                            t.tendency,
                          )}`}
                        >
                          {t.headlineLabel}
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
