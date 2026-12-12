import { useId, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  FlaskConical,
  Globe2,
  ShieldAlert,
} from 'lucide-react';
import type { HistoricalSubperiodStats } from '@/core/quant_math';
import { useI18n, type MarketPalette } from '@/i18n';
import { marketBadgeColor } from '@/lib/analysis';
import type { ActiveHolding } from '@/lib/portfolio_engine';
import type {
  HistoricalCorrViewMode,
  LinkageBand,
  TranslatedPortfolioAnalysis,
} from '@/presenters/text_translator';
import { formatPct } from '@/presenters/text_translator';
import {
  MARKET_UNIVERSE,
  getLocalizedStockField,
  type CurrencyCode,
  type RollingWindowWeeks,
} from '@/services/data_loader';

interface Props {
  activeHoldings: ActiveHolding[];
  analysis: TranslatedPortfolioAnalysis;
  subperiodStats: HistoricalSubperiodStats;
  returnCurrencyBasis: 'local' | 'base_currency' | 'base_paused_missing_fx';
  baseCurrency: CurrencyCode;
  useBaseCurrencyReturns: boolean;
  onToggleBaseCurrencyReturns: (next: boolean) => void;
  windowWeeks: RollingWindowWeeks;
  onChangeWindow: (w: RollingWindowWeeks) => void;
  onSelectAsset?: (ticker: string) => void;
}

function bandStyle(band: LinkageBand, palette: MarketPalette): { bg: string; text: string } {
  switch (band) {
    case 'self':
      return { bg: 'bg-slate-800/70', text: 'text-slate-500' };
    case 'unavailable':
      return { bg: 'bg-slate-900/80', text: 'text-slate-500' };
    case 'strong_positive':
      return { bg: palette.heatmapStrongPos.bg, text: palette.heatmapStrongPos.text };
    case 'mild_positive':
      return palette.heatmapMildPos;
    case 'neutral':
      return { bg: palette.heatmapNeutral.bg, text: palette.heatmapNeutral.text };
    case 'mild_negative':
      return palette.heatmapMildNeg;
    case 'strong_negative':
      return { bg: palette.heatmapStrongNeg.bg, text: palette.heatmapStrongNeg.text };
  }
}

export default function HiddenCorrelationXRay({
  activeHoldings,
  analysis,
  subperiodStats,
  returnCurrencyBasis,
  baseCurrency,
  useBaseCurrencyReturns,
  onToggleBaseCurrencyReturns,
  windowWeeks,
  onChangeWindow,
  onSelectAsset,
}: Props) {
  const { lang, t, pick, palette } = useI18n();
  const tableCaptionId = useId();
  const [corrMode, setCorrMode] = useState<HistoricalCorrViewMode>('market_adjusted');
  const [activeCell, setActiveCell] = useState<{ a: string; b: string } | null>(null);

  const activeMatrix =
    corrMode === 'market_adjusted'
      ? analysis.marketAdjustedHeatmapCells
      : analysis.rawHeatmapCells;

  const inspectedCell = useMemo(() => {
    if (!activeCell) return null;
    return activeMatrix[activeCell.a]?.[activeCell.b] ?? null;
  }, [activeCell, activeMatrix]);

  return (
    <section className="mb-6 rounded-xl border border-line bg-card p-5">
      {/* 标题与窗口/口径切换栏 */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <ShieldAlert size={16} className="text-sky-400" aria-hidden="true" />
              {t('xray.title')}
            </h2>
            <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300">
              {t('xray.badge')}
            </span>
            {analysis.isSimulated && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                <FlaskConical size={11} aria-hidden="true" />
                {t('dataBanner.demoBadge')}
              </span>
            )}
            {analysis.isCrossMarket && (
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-base px-2 py-0.5 text-[11px] text-slate-300">
                <Globe2 size={11} aria-hidden="true" />
                {t('xray.crossMarketBadge', { markets: analysis.marketLabels.join(' / ') })}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('xray.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          {/* 原始联动 vs 扣大盘联动 */}
          <div
            className="inline-flex overflow-hidden rounded-lg border border-line bg-base"
            role="group"
            aria-label={t('xray.corrModeAria')}
          >
            <button
              type="button"
              aria-pressed={corrMode === 'market_adjusted'}
              onClick={() => setCorrMode('market_adjusted')}
              className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                corrMode === 'market_adjusted'
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t('xray.corrModeResidual')}
            </button>
            <button
              type="button"
              aria-pressed={corrMode === 'raw'}
              onClick={() => setCorrMode('raw')}
              className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                corrMode === 'raw'
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t('xray.corrModeRaw')}
            </button>
          </div>

          {/* 当地币种 vs 本位币收益 */}
          <div className="inline-flex overflow-hidden rounded-lg border border-line bg-base">
            <button
              type="button"
              aria-pressed={!useBaseCurrencyReturns}
              onClick={() => onToggleBaseCurrencyReturns(false)}
              className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                !useBaseCurrencyReturns
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t('xray.ccyBasisLocal')}
            </button>
            <button
              type="button"
              aria-pressed={useBaseCurrencyReturns}
              onClick={() => onToggleBaseCurrencyReturns(true)}
              className={`px-2.5 py-1.5 text-xs font-medium transition-colors ${
                useBaseCurrencyReturns
                  ? 'bg-sky-500/20 text-sky-200'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t('xray.ccyBasisBase', { ccy: baseCurrency })}
            </button>
          </div>

          {/* 12周 / 26周窗口切换 */}
          <div
            className="inline-flex shrink-0 overflow-hidden rounded-lg border border-line bg-base"
            role="group"
            aria-label={t('xray.periodAria')}
          >
            {MARKET_UNIVERSE.alignment.windows.map((opt) => {
              const active = windowWeeks === opt.weeks;
              return (
                <button
                  key={opt.weeks}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeWindow(opt.weeks)}
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-xs font-medium transition-colors ${
                    active ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <CalendarClock size={12} aria-hidden="true" />
                  {pick(opt.label)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {returnCurrencyBasis === 'base_paused_missing_fx' && (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
          {t('xray.ccyPausedNotice')}
        </div>
      )}

      {/* 异常边界友好提示（新股上市时间短 < 8 周或暂无行情） */}
      {analysis.unavailableAssets.length > 0 && (
        <div
          role="status"
          className="mt-3 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="space-y-0.5">
            {analysis.unavailableAssets.map((item) => (
              <p key={item.ticker}>
                <strong className="text-amber-100">
                  {item.name} ({item.ticker} · {item.weightPct}%)
                </strong>
                : {item.message} ({item.validWeeks}w)
              </p>
            ))}
          </div>
        </div>
      )}

      {activeHoldings.length < 2 ? (
        <div className="mt-4 flex h-40 items-center justify-center rounded-lg border border-dashed border-line bg-base/60 text-xs text-slate-500">
          {t('xray.emptyNotice')}
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          {/* 1. 跨行业 + 同行业 + 窗口反转预警卡片 */}
          <div>
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-medium text-slate-200">
                <AlertTriangle size={14} className="text-amber-400" aria-hidden="true" />
                {t('xray.alertsTitle', { window: analysis.windowLabel })}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  analysis.coMovementAlerts.length > 0
                    ? 'bg-amber-500/15 text-amber-200'
                    : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {analysis.coMovementAlerts.length > 0
                  ? t('xray.alertsCount', { count: analysis.coMovementAlerts.length })
                  : t('xray.alertsNone')}
              </span>
            </div>

            {analysis.coMovementAlerts.length === 0 ? (
              <div className="flex items-center gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 text-xs text-emerald-200">
                <CheckCircle2 size={18} className="shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{t('xray.alertsSafe', { period: analysis.periodPhrase })}</span>
              </div>
            ) : (
              <ul className="grid gap-2.5 md:grid-cols-2">
                {analysis.coMovementAlerts.map((alert) => (
                  <li
                    key={alert.id}
                    className="rounded-lg border border-line bg-base p-3.5 transition-colors hover:border-slate-600"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            alert.alertKind === 'window_reversal'
                              ? 'border-amber-500/50 bg-amber-500/20 text-amber-100'
                              : 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                          }`}
                        >
                          {alert.tag}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${marketBadgeColor(
                            alert.marketA,
                          )}`}
                        >
                          {alert.nameA} · {alert.sectorA}
                        </span>
                        <span className="text-xs text-slate-500">↔</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${marketBadgeColor(
                            alert.marketB,
                          )}`}
                        >
                          {alert.nameB} · {alert.sectorB}
                        </span>
                      </div>
                      <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-xs font-bold text-white">
                        {alert.coeffText}
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-slate-200">{alert.message}</p>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span>{alert.marketNote}</span>
                      <span className="rounded bg-card px-2 py-0.5 text-[10px] text-slate-300">
                        {alert.benchmarkPaused ? t('xray.benchmarkPausedTag') : alert.stabilityLabel}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 2. 两两相关系数矩阵 */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-300">
                {corrMode === 'market_adjusted'
                  ? t('xray.heatmapTitleResidual', { window: analysis.windowLabel })
                  : t('xray.heatmapTitleRaw', { window: analysis.windowLabel })}
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-sm ${palette.heatmapStrongPos.legendDot}`} />
                  {analysis.legendLabels.strongPositive} (≥ +0.50)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-sm ${palette.heatmapNeutral.legendDot}`} />
                  {analysis.legendLabels.neutral} (-0.25 ~ +0.25)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-sm ${palette.heatmapStrongNeg.legendDot}`} />
                  {analysis.legendLabels.negative} (≤ -0.50)
                </span>
              </div>
            </div>

            <div
              tabIndex={0}
              role="region"
              aria-labelledby={tableCaptionId}
              className="overflow-x-auto rounded-lg border border-line bg-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
            >
              <table className="w-full border-separate border-spacing-0 text-xs">
                <caption id={tableCaptionId} className="sr-only">
                  {t('xray.heatmapCaption', { window: analysis.windowLabel })}
                </caption>
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="sticky left-0 top-0 z-20 border-b border-r border-line bg-[#0E1422] px-3 py-2 text-left font-medium text-slate-400"
                    >
                      {t('xray.cornerHeader')}
                    </th>
                    {activeHoldings.map((col) => {
                      const colName = getLocalizedStockField(
                        col.ticker,
                        'name',
                        col.asset?.name ?? col.ticker,
                        lang,
                      );
                      const colSector = getLocalizedStockField(
                        col.ticker,
                        'sector',
                        col.asset?.gics_sector ?? '—',
                        lang,
                      );
                      return (
                        <th
                          key={col.ticker}
                          scope="col"
                          className="sticky top-0 z-10 min-w-[90px] border-b border-line bg-[#0E1422] px-2 py-2 text-center font-medium text-slate-200"
                        >
                          <div className="truncate">{colName}</div>
                          <div className="truncate text-[10px] font-normal text-slate-500">
                            {colSector}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {activeHoldings.map((row) => {
                    const rowName = getLocalizedStockField(
                      row.ticker,
                      'name',
                      row.asset?.name ?? row.ticker,
                      lang,
                    );
                    const rowMarket = getLocalizedStockField(
                      row.ticker,
                      'market',
                      row.asset?.market ?? 'US',
                      lang,
                    );
                    const rowSector = getLocalizedStockField(
                      row.ticker,
                      'sector',
                      row.asset?.gics_sector ?? '—',
                      lang,
                    );
                    return (
                      <tr key={row.ticker}>
                        <th
                          scope="row"
                          className="sticky left-0 z-10 border-b border-r border-line bg-[#0E1422] px-3 py-2 text-left font-medium text-slate-200"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectAsset?.(row.ticker)}
                            className="text-left transition-colors hover:text-sky-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                          >
                            <div className="whitespace-nowrap">{rowName}</div>
                            <div className="whitespace-nowrap text-[10px] font-normal text-slate-500">
                              {rowMarket} · {rowSector}
                            </div>
                          </button>
                        </th>
                        {activeHoldings.map((col) => {
                          const colName = getLocalizedStockField(
                            col.ticker,
                            'name',
                            col.asset?.name ?? col.ticker,
                            lang,
                          );
                          const cell = activeMatrix[row.ticker]?.[col.ticker];
                          if (!cell) {
                            return <td key={col.ticker} className="border-b border-line p-1" />;
                          }
                          const tone = bandStyle(cell.band, palette);
                          const isSelected =
                            activeCell?.a === row.ticker && activeCell?.b === col.ticker;

                          return (
                            <td
                              key={col.ticker}
                              className="border-b border-line/60 p-1 text-center align-middle"
                            >
                              <button
                                type="button"
                                onMouseEnter={() => setActiveCell({ a: row.ticker, b: col.ticker })}
                                onFocus={() => setActiveCell({ a: row.ticker, b: col.ticker })}
                                onClick={() => setActiveCell({ a: row.ticker, b: col.ticker })}
                                aria-label={t('xray.cellAria', {
                                  nameA: rowName,
                                  nameB: colName,
                                  value: cell.displayText,
                                  label: cell.bandLabel,
                                })}
                                className={`flex h-12 w-full flex-col items-center justify-center rounded-md px-1 transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
                                  tone.bg
                                } ${tone.text} ${
                                  cell.isNotableAlert ? 'ring-1 ring-amber-400/80' : ''
                                } ${isSelected ? 'ring-2 ring-sky-400' : ''}`}
                              >
                                <span className="font-mono leading-tight">{cell.displayText}</span>
                                {cell.band !== 'self' && (
                                  <span className="mt-0.5 text-[9px] leading-none opacity-85">
                                    {cell.bandLabel}
                                    {cell.validWeeks > 0 ? ` · ${cell.validWeeks}w` : ''}
                                  </span>
                                )}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-2.5 min-h-[42px] rounded-lg border border-line bg-base px-3.5 py-2.5 text-xs text-slate-300">
              {inspectedCell ? (
                <span>{inspectedCell.plainSummary}</span>
              ) : (
                <span className="text-slate-500">{t('xray.cellHoverHint')}</span>
              )}
            </div>
          </div>

          {/* 3. 固定子组合历史区间回撤与共同下跌周回放 */}
          <div className="rounded-lg border border-line bg-base p-4">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-200">
              <Activity size={14} className="text-sky-400" />
              {t('xray.subperiodTitle', { window: analysis.windowLabel })}
              <span className="text-[11px] font-normal text-slate-400">
                ({analysis.dateRangeText})
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">{t('xray.subperiodDesc')}</p>

            {subperiodStats.status !== 'ok' ? (
              <p className="mt-2.5 text-xs text-amber-300">{t('xray.subperiodInsufficient')}</p>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">{t('xray.subperiodReturn')}</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
                    {((subperiodStats.cumulativeReturn ?? 0) * 100 >= 0 ? '+' : '') +
                      ((subperiodStats.cumulativeReturn ?? 0) * 100).toFixed(1)}
                    %
                  </div>
                </div>
                <div className="rounded-lg border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">{t('xray.subperiodMaxDD')}</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
                    {((subperiodStats.maxDrawdown ?? 0) * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded-lg border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">{t('xray.subperiodJointDown')}</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
                    {subperiodStats.jointDownWeeks} / {subperiodStats.evaluatedWeeks}
                  </div>
                </div>
                <div className="rounded-lg border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">{t('xray.subperiodCoverage')}</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
                    {formatPct(subperiodStats.availableWeightRatio)}%
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
