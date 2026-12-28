import { useState } from 'react';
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
  const [choice, choose] = useState('');
  const { rows } = view;
  const selected = rows.find(r=>r.id===choice) ?? rows[0];
  const min = Math.min(0, ...rows.map(r => r.share));
  const max = Math.max(.01, ...rows.flatMap(r => [r.weight,r.share]));
  const pos = (x:number) => 100*(x-min)/(max-min)+'%';
  const bar = (v:number, name:string) =>
    <div className="scale" aria-hidden="true">
      <div className={name} style={{ left:pos(Math.min(v,0)),width:100*Math.abs(v)/(max-min)+'%',transformOrigin:v<0?'right':'left' }}/>
      {min<0 && <i style={{left:pos(0)}}/>}
    </div>;

  return <section id="risk" aria-labelledby="risk-title">
    <div className="risk-top">
      <h2 id="risk-title">{t('risk.heading')}</h2>
      <div className="period">
        {([12,26] as const).map(n=><button key={n} aria-pressed={n===windowWeeks}
          onClick={()=>{choose('');onWindow(n)}}>{t('risk.window',{n})}</button>)}
      </div>
    </div>
    <p className="risk-meta">{[view.period,view.range].filter(Boolean).join(' · ')}
      {view.notice && <span>{view.notice}</span>}</p>
    {selected ? <div className="risk-layout">
      <div className="risk-focus">
        <div key={selected.id + windowWeeks}>
          <h3>{t('studio.lead',{id:selected.id})}</h3>
          <strong>{selected.shareText}</strong>
          <p>{t('risk.capital')} {selected.capitalText}</p>
          <p>{t('risk.gap')} {selected.gapText}</p>
        </div>
        <div className="weekly">{t('risk.weekly')} <b>{view.volatility}</b></div>
      </div>
      <div className="risk-plot">
        <div className="risk-key"><span>{t('risk.capital')}</span><span>{t('risk.share')}</span></div>
        {rows.map(r=><button key={r.id} aria-pressed={r===selected} onClick={()=>choose(r.id)}>
          <span className="plot-name"><b>{r.id}</b>{r.name!==r.id && <small title={r.name}>{r.name}</small>}</span>
          <div className="plot-pair">{bar(r.weight,'funds')}{bar(r.share,r.share<0?'offset':'share')}</div>
          <span className="plot-values">
            <span><span className="sr-only">{t('risk.capital')}</span>{r.capitalText}</span>
            <b><span className="sr-only">{t('risk.share')}</span>{r.shareText}</b>
          </span>
        </button>)}
      </div>
    </div> : <div className="risk-empty"><p>{view.headline}</p><p>{view.missing}</p></div>}
    {min<0 && <p className="offset-note">{t('risk.offset')}</p>}
    {selected && <details><summary>{t('studio.method')}</summary><p>{t('risk.method')} {t('risk.limits')}</p></details>}
  </section>;
}
