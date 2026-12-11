import { useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Globe2,
  ShieldAlert,
} from 'lucide-react';
import type { Asset } from '@/data/portfolioData';
import { useI18n, type MarketPalette } from '@/i18n';
import {
  MARKET_UNIVERSE,
  getLocalizedStockField,
  type RollingWindowWeeks,
} from '@/services/data_loader';
import type {
  LinkageBand,
  TranslatedPortfolioAnalysis,
} from '@/presenters/text_translator';
import { marketBadgeColor } from '@/lib/analysis';

interface Props {
  assets: Asset[];
  analysis: TranslatedPortfolioAnalysis;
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
  assets,
  analysis,
  windowWeeks,
  onChangeWindow,
  onSelectAsset,
}: Props) {
  const { lang, t, pick, palette } = useI18n();
  const tableCaptionId = useId();
  const [activeCell, setActiveCell] = useState<{ a: string; b: string } | null>(null);

  const inspectedCell = useMemo(() => {
    if (!activeCell) return null;
    return analysis.heatmapCells[activeCell.a]?.[activeCell.b] ?? null;
  }, [activeCell, analysis.heatmapCells]);

  return (
    <section className="mb-6 rounded-xl border border-line bg-card p-5">
      {/* 标题与时间窗口切换 */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <ShieldAlert size={16} className="text-rose-400" aria-hidden="true" />
              {t('xray.title')}
            </h2>
            <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-300">
              {t('xray.badge')}
            </span>
            {analysis.isCrossMarket && (
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300">
                <Globe2 size={11} aria-hidden="true" />
                {t('xray.crossMarketBadge', { markets: analysis.marketLabels.join(' / ') })}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('xray.subtitle')}</p>
        </div>

        <div
          className="inline-flex shrink-0 self-start overflow-hidden rounded-lg border border-line bg-base"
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
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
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

      {/* 异常边界友好提示（新股上市时间短或暂无行情） */}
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
                  {item.name} ({item.ticker})
                </strong>
                : {item.message}
              </p>
            ))}
          </div>
        </div>
      )}

      {assets.length < 2 ? (
        <div className="mt-4 flex h-40 items-center justify-center rounded-lg border border-dashed border-line bg-base/60 text-xs text-slate-500">
          {t('xray.emptyNotice')}
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          {/* 上半部分（置顶）：触发“隐性抱团”的跨行业预警卡片 */}
          <div>
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-medium text-slate-200">
                <AlertTriangle size={14} className="text-rose-400" aria-hidden="true" />
                {t('xray.alertsTitle', { window: analysis.windowLabel })}
              </span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  analysis.hiddenClusterAlerts.length > 0
                    ? 'bg-rose-500/15 text-rose-300'
                    : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {analysis.hiddenClusterAlerts.length > 0
                  ? t('xray.alertsCount', { count: analysis.hiddenClusterAlerts.length })
                  : t('xray.alertsNone')}
              </span>
            </div>

            {analysis.hiddenClusterAlerts.length === 0 ? (
              <div className="flex items-center gap-3 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-3 text-xs text-emerald-200">
                <CheckCircle2 size={18} className="shrink-0 text-emerald-400" aria-hidden="true" />
                <span>{t('xray.alertsSafe', { period: analysis.periodPhrase })}</span>
              </div>
            ) : (
              <ul className="grid gap-2.5 md:grid-cols-2">
                {analysis.hiddenClusterAlerts.map((alert) => (
                  <li
                    key={alert.id}
                    className="rounded-lg border border-rose-500/35 bg-rose-500/[0.07] p-3.5 transition-colors hover:border-rose-400/60"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-rose-500/50 bg-rose-500/25 px-2 py-0.5 text-[10px] font-bold text-rose-100">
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
                      <span className="rounded-md bg-rose-500/20 px-2 py-0.5 text-xs font-bold text-rose-200">
                        {t('xray.linkageLabel', { pct: alert.linkagePct })}
                      </span>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-slate-200">{alert.message}</p>
                    <p className="mt-1.5 text-[11px] text-slate-500">{alert.marketNote}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 下半部分：持仓联动度热力图 */}
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-300">
                {t('xray.heatmapTitle', { window: analysis.windowLabel })}
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-sm ${palette.heatmapStrongPos.legendDot}`} />
                  {analysis.legendLabels.strongPositive}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-sm ${palette.heatmapNeutral.legendDot}`} />
                  {analysis.legendLabels.neutral}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className={`h-2.5 w-2.5 rounded-sm ${palette.heatmapStrongNeg.legendDot}`} />
                  {analysis.legendLabels.negative}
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
                    {assets.map((col) => {
                      const colName = getLocalizedStockField(col.ticker, 'name', col.name, lang);
                      const colSector = getLocalizedStockField(col.ticker, 'sector', col.gics_sector, lang);
                      return (
                        <th
                          key={col.ticker}
                          scope="col"
                          className="sticky top-0 z-10 min-w-[86px] border-b border-line bg-[#0E1422] px-2 py-2 text-center font-medium text-slate-200"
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
                  {assets.map((row) => {
                    const rowName = getLocalizedStockField(row.ticker, 'name', row.name, lang);
                    const rowMarket = getLocalizedStockField(row.ticker, 'market', row.market, lang);
                    const rowSector = getLocalizedStockField(row.ticker, 'sector', row.gics_sector, lang);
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
                        {assets.map((col) => {
                          const colName = getLocalizedStockField(col.ticker, 'name', col.name, lang);
                          const cell = analysis.heatmapCells[row.ticker]?.[col.ticker];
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
                                className={`flex h-11 w-full flex-col items-center justify-center rounded-md px-1 transition-all focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
                                  tone.bg
                                } ${tone.text} ${
                                  cell.isHiddenCluster ? 'ring-1 ring-amber-400/85' : ''
                                } ${isSelected ? 'ring-2 ring-sky-400' : ''}`}
                              >
                                <span className="leading-tight">{cell.displayText}</span>
                                {cell.isHiddenCluster ? (
                                  <span className="mt-0.5 text-[9px] leading-none text-amber-200">
                                    {pick(MARKET_UNIVERSE.ui_copy.hidden_cluster_tag)}
                                  </span>
                                ) : cell.band !== 'self' && cell.band !== 'unavailable' ? (
                                  <span className="mt-0.5 text-[9px] leading-none opacity-80">
                                    {cell.bandLabel}
                                  </span>
                                ) : null}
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

            {/* 底部白话联动解读条 */}
            <div className="mt-2.5 min-h-[42px] rounded-lg border border-line bg-base px-3.5 py-2.5 text-xs text-slate-300">
              {inspectedCell ? (
                <span>{inspectedCell.plainSummary}</span>
              ) : (
                <span className="text-slate-500">{t('xray.cellHoverHint')}</span>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
