import { useState } from 'react';
import { ArrowDown, Eye, EyeOff, PencilLine } from 'lucide-react';
import { useI18n } from '@/i18n';
import type { PortfolioDiagnosticSnapshot } from '@/lib/portfolio_engine';
import { formatCurrencyAmount, formatPct } from '@/presenters/text_translator';
import AllocationLens from './AllocationLens';

interface Props {
  snapshot: PortfolioDiagnosticSnapshot;
  editing: boolean;
  presenting: boolean;
  onToggle: () => void;
  presetName?: string;
}

export function PortfolioOverview({ snapshot, editing, presenting, onToggle, presetName }: Props) {
  const { t } = useI18n();
  const [hidden, hide] = useState(false);
  const { portfolio, history } = snapshot;
  const { baseCurrency, activeHoldings, concentration, totalBaseValue } = portfolio;
  const count = activeHoldings.length;
  const metrics = [
    [t('studio.positions'), count],
    [t('overview.largest'), count ? formatPct(concentration.top1Weight) + '%' : '—'],
    [t('studio.cover'), count ? formatPct(history.coveredHoldingsWeight,0) + '%' : '—'],
  ];
  const value = formatCurrencyAmount(totalBaseValue, baseCurrency).replace(/^JPY /,'¥');
  return (
    <section aria-labelledby="overview-heading" className="hero">
      <div className="hero-copy">
        <div className="hero-context">
          <span className="status-light" />
          {presetName ? t('overview.sample', { name:presetName }) : t('studio.current')}
        </div>
        <h2 id="overview-heading">
          {presenting ? t('studio.allocation') : t('studio.total') + ' · ' + baseCurrency}
          {!presenting && <button onClick={()=>hide(!hidden)} aria-label={t(hidden?'studio.show':'studio.hide')}>
            {hidden ? <EyeOff size={18}/> : <Eye size={18}/>}
          </button>}
        </h2>
        {presenting ? <div className="present-name">{presetName || t('overview.title')}</div> :
          <div className="hero-number" style={{fontSize:`min(${Math.min(5.9, 60/value.length)}vw, ${Math.min(88, 815/value.length)}px)`}}>
            {hidden ? <span aria-label={t('studio.private')}>••••••</span> : value}
          </div>}
        <dl>{metrics.map(([key,v])=><div key={key}><dt>{key}</dt><dd>{v}</dd></div>)}</dl>
        {!presenting && <div className="hero-actions">
          <button aria-controls="holdings-editor" aria-expanded={editing} onClick={onToggle}>
            <PencilLine size={16}/>{t(editing?'overview.done':'overview.edit')}
          </button>
          <a href="#risk">{t('studio.riskLink')} <ArrowDown size={15}/></a>
        </div>}
        {portfolio.invalidEntries.length>0 && <p role="alert" className="mt-3 text-sm text-amber-300">
          {t('overview.excluded',{count:portfolio.invalidEntries.length})}</p>}
      </div>
      <AllocationLens snapshot={snapshot}/>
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
  const pct=formatPct(buckets.pressured.weight);
  return (
    <div key={scenario.id} className="scenario-display">
      <div className="scenario-orbit">
        <svg viewBox="0 0 260 260" aria-hidden="true">
          {Array.from({length:100},(_,i)=>{
            const lit = i < Math.round(buckets.pressured.weight*100);
            return <path key={i} d={i%5===0?'M130 7 V31':'M130 11 V27'} transform={`rotate(${i*3.6} 130 130)`}
              stroke={lit?palette.hurtTextHex:'#464650'} strokeWidth="3" strokeLinecap="round"
              style={{animationDelay:i*6+'ms'}}/>;
          })}
        </svg>
        <div><strong>{pct}%</strong><span>{t('studio.pressure')}</span></div>
      </div>
      <div>
        <p>{t('studio.basis',{time:pick(scenario.horizon)})}</p>
        <h3>{pick(scenario.name)}</h3>
        <p>{buckets.pressured.tickers.join(t('meta.listSeparator'))}</p>
        <ul>{groups.map(({name,bucket,color})=><li key={name}>
          <i style={{background:color}}/>{name}<strong>{formatPct(bucket.weight)}%</strong>
        </li>)}</ul>
        <p>{t('overview.scope')}</p>
      </div>
    </div>
  );
}
