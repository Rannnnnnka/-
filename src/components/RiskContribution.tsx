import { ChartNoAxesColumn } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { TranslatedDiagnosticView } from '@/presenters/text_translator';
import type { RollingWindowWeeks } from '@/services/data_loader';

interface Props {
  view: TranslatedDiagnosticView['risk'];
  windowWeeks: RollingWindowWeeks;
  onWindow: (weeks: RollingWindowWeeks) => void;
}

export default function RiskContribution({ view, windowWeeks, onWindow }: Props) {
  const { t } = useI18n();
  const { rows } = view;
  const min = Math.min(0, ...rows.map(r => r.share));
  const max = Math.max(0.01, ...rows.flatMap(r => [r.weight, r.share]));
  const position = (x: number) => 100 * (x - min) / (max - min) + '%';

  // Both columns use a common signed axis, including offsets and values above 100%.
  const bar = (value: number, label: string, color: string) => (
    <div className="flex min-w-0 flex-col gap-1.5 text-right tabular-nums">
      <span className="break-all">{label}</span>
      <div aria-hidden="true" className="relative h-2 rounded-sm bg-slate-700/60">
        <div className={'absolute inset-y-0 rounded-sm ' + color}
          style={{ left: position(Math.min(0, value)), width: 100 * Math.abs(value) / (max - min) + '%' }} />
        {min < 0 && <div className="absolute -inset-y-0.5 w-px bg-white/70" style={{ left: position(0) }} />}
      </div>
    </div>
  );
  return (
    <section id="risk" aria-labelledby="risk-title" className="mb-6 scroll-mt-36 rounded-xl border border-line bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="risk-title" className="flex items-center gap-2 text-lg font-semibold text-white">
          <ChartNoAxesColumn size={18} className="text-sky-300" />{t('risk.heading')}
        </h2>
        <div className="flex overflow-hidden rounded-lg border border-slate-700 text-xs">
          {([12, 26] as const).map(n => (
            <button type="button" key={n} aria-pressed={n === windowWeeks} onClick={() => onWindow(n)}
              className="px-3 py-2 text-slate-300 hover:text-white aria-pressed:bg-sky-400/20 aria-pressed:text-sky-200">
              {t('risk.window', { n })}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-xs leading-5 text-slate-400">
        {[view.period, view.range].filter(Boolean).join(' · ')}
        {view.notice && <span className="ml-2 text-amber-300">{view.notice}</span>}
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-base px-4 py-3 text-sm">
        <p className={rows.length ? 'text-slate-100' : 'text-amber-200'}>{view.headline}</p>
        {rows.length > 0 && <p>{t('risk.weekly')} <strong className="ml-1 text-sky-200">{view.volatility}</strong></p>}
        {view.missing && <p className="w-full text-amber-200">{view.missing}</p>}
      </div>
      {rows.length > 0 && <>
        <table className="mt-3 w-full table-fixed text-right text-xs sm:text-sm">
          <thead className="text-slate-400">
            <tr>
              <th className="w-[28%] text-left font-medium">{t('risk.asset')}</th>
              <th className="px-1 py-2 font-medium sm:px-4">{t('risk.capital')}</th>
              <th className="px-1 font-medium sm:px-4">{t('risk.share')}</th>
              <th className="hidden w-44 font-medium md:table-cell">{t('risk.gap')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} className="border-t border-line hover:bg-white/[.025]">
                <th scope="row" className="py-3 pr-2 text-left font-medium text-white">
                  <div className="break-all">{r.id}</div>
                  {r.name !== r.id && <div className="truncate text-xs font-normal text-slate-400" title={r.name}>{r.name}</div>}
                </th>
                <td className="px-1 sm:px-4">{bar(r.weight, r.capitalText, 'bg-slate-400')}</td>
                <td className="px-1 sm:px-4">{bar(r.share, r.shareText, r.share < 0 ? 'bg-violet-400' : 'bg-sky-400')}</td>
                <td className="hidden tabular-nums md:table-cell">{r.gapText}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {min < 0 && <p className="mt-3 text-sm text-violet-200">{t('risk.offset')}</p>}
        <p className="mt-3 text-xs leading-5 text-slate-400">{t('risk.method')} {t('risk.limits')}</p>
      </>}
    </section>
  );
}
