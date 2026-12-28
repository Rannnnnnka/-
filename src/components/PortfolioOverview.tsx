import { PencilLine, Check } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { PortfolioDiagnosticSnapshot } from '@/lib/portfolio_engine';
import { formatCurrencyAmount, formatPct } from '@/presenters/text_translator';

interface Props {
  snapshot: PortfolioDiagnosticSnapshot;
  editing: boolean;
  onToggle: () => void;
  presetName?: string;
}

export function PortfolioOverview({ snapshot, editing, onToggle, presetName }: Props) {
  const { t } = useI18n();
  const { portfolio, history } = snapshot;
  const { baseCurrency, activeHoldings, concentration, totalBaseValue } = portfolio;
  const count = activeHoldings.length;
  const metrics = [
    [t('overview.value', { currency: baseCurrency }), formatCurrencyAmount(totalBaseValue, baseCurrency)],
    [t('overview.positions'), count],
    [t('overview.largest'), count ? formatPct(concentration.top1Weight) + '%' : '—'],
    [t('overview.coverage'), count ? formatPct(history.coveredHoldingsWeight) + '%' : '—'],
  ];
  return (
    <section aria-labelledby="overview-heading" className="mb-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="overview-heading" className="text-xl font-semibold text-white sm:text-2xl">{t('overview.title')}</h2>
          {presetName && <span className="rounded-md bg-sky-400/10 px-2 py-1 text-xs text-sky-200">
            {t('overview.sample', { name: presetName })}
          </span>}
        </div>
        <button type="button" aria-controls="holdings-editor" aria-expanded={editing} onClick={onToggle}
          className="inline-flex items-center gap-2 rounded-lg bg-sky-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-200">
          {editing ? <Check size={16} /> : <PencilLine size={16} />}
          {t(editing ? 'overview.done' : 'overview.edit')}
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-slate-700/60 sm:grid-cols-4">
        {metrics.map(([label, value]) => (
          <div key={label} className="bg-card px-4 py-4 first:bg-sky-950 sm:px-5">
            <dt className="text-xs text-slate-300 sm:text-sm">{label}</dt>
            <dd className="mt-1 break-words text-xl font-semibold tabular-nums tracking-tight text-white sm:text-2xl">{value}</dd>
          </div>
        ))}
      </dl>
      {portfolio.invalidEntries.length > 0 && <p role="alert" className="mt-3 text-sm text-amber-300">{t('overview.excluded', {count: portfolio.invalidEntries.length})}</p>}
      <nav aria-label={t('overview.title')} className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-sky-200">
        {['scenario', 'risk', 'network', 'history', 'trade'].map(id =>
          <a key={id} href={'#' + id} className="hover:text-white hover:underline">{t('overview.' + id)}</a>)}
      </nav>
    </section>
  );
}

export function ScenarioBreakdown({ snapshot }: Pick<Props, 'snapshot'>) {
  const { t, palette, pick } = useI18n();
  const { buckets, scenario } = snapshot.activeScenarioEval;
  const groups = [
    { name: t('pillars.bucketPressured'), bucket: buckets.pressured, color: palette.negativeBarHex },
    { name: t('pillars.bucketBenefited'), bucket: buckets.benefited, color: palette.positiveBarHex },
    { name: t('pillars.bucketLimited'), bucket: buckets.limited, color: '#94a3b8' },
    { name: t('pillars.bucketUnknown'), bucket: buckets.unknown, color: '#fbbf24' },
  ];
  return (
    <div className="mt-5">
      <h2 className="text-lg font-semibold leading-snug text-white sm:text-xl">
        {t('overview.exposure', { name: pick(scenario.name), pct: formatPct(buckets.pressured.weight) })}
      </h2>
      <p className="mt-1 text-sm text-slate-400">
        {buckets.pressured.count > 0 && buckets.pressured.tickers.join(t('meta.listSeparator')) + ' · '}
        {t('overview.scope')}
      </p>
      <div aria-hidden="true" className="mt-4 flex h-3 overflow-hidden rounded-full bg-base">
        {groups.map(({ name, bucket, color }) => <div key={name}
          style={{ width: bucket.weight * 100 + '%', backgroundColor: color }} />)}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-3 text-sm text-slate-300 sm:flex sm:flex-wrap sm:gap-x-7">
        {groups.map(({ name, bucket, color }) => (
          <li key={name} className="flex flex-wrap items-center gap-2">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
            {name}<strong className="font-medium tabular-nums text-white">{formatPct(bucket.weight)}%</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
