import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Info, Play, X } from 'lucide-react';
import { useI18n } from '@/i18n';

const chapters = ['overview','risk','scenario','network','history','trade'] as const;
interface Props {
  slide: number;
  go: (n: number) => void;
  summary: () => void;
  info: () => void;
}

export default function StudioNav({slide, go, summary, info}: Props) {
  const {lang, setLang, t} = useI18n();
  const [active, setActive] = useState('overview');
  useEffect(()=>{
    if (slide >= 0) return;
    const listen = () => {
      const visible = chapters.filter(id => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) <= 135);
      setActive(visible[visible.length-1] ?? 'overview');
    };
    listen();
    window.addEventListener('scroll', listen, { passive:true });
    return () => window.removeEventListener('scroll', listen);
  },[slide]);
  useEffect(()=>{
    if(slide < 0) return;
    const key = (e: KeyboardEvent) => {
      if (e.key==='Escape') go(-1);
      if ((e.target as HTMLElement)?.closest('select,input,textarea')) return;
      if (e.key==='ArrowRight' && slide<2) go(slide+1);
      if (e.key==='ArrowLeft' && slide>0) go(slide-1);
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  }, [slide,go]);
  return <header className="studio-nav">
    <div>
      <h1><a href={slide<0?'#overview':'#'} onClick={e=>{if(slide>=0){e.preventDefault();go(0)}}}>
        <svg viewBox="0 0 36 36" width="33" height="33" aria-hidden="true">
          {[11,17,23].map((y,i)=><ellipse key={y} cx="18" cy={y} rx="14" ry="6" stroke={['#fff','#a4cdff','#827bff'][i]}
            fill="none" strokeWidth="2.4" transform={`rotate(-20 18 ${y})`}/>)}
        </svg>
        {t('studio.brand')}
      </a></h1>
      {slide<0 ? <>
        <nav aria-label={t('overview.title')}>
          {chapters.map(id=><a key={id} href={'#'+id} aria-current={active===id?'location':undefined}>{t('studio.'+id)}</a>)}
        </nav>
        <div className="nav-tools">
          <button onClick={()=>setLang(({zh:'en',en:'zh'} as const)[lang])} title={t('header.langSwitchAria')}>{t('studio.language')}</button>
          <button onClick={summary} title={t('header.copySummary')} aria-label={t('header.copySummary')}><Copy size={16}/></button>
          <button onClick={info} title={t('header.disclaimer')} aria-label={t('header.disclaimer')}><Info size={17}/></button>
          <button className="play" title={t('studio.presentHint')} onClick={()=>go(0)}><Play size={12} fill="currentColor"/>{t('studio.present')}</button>
        </div>
      </> : <div className="nav-tools">
        <button disabled={slide===0} onClick={()=>go(slide-1)} aria-label={t('studio.prev')}><ChevronLeft/></button>
        <span>{slide+1} / 3</span>
        <button disabled={slide===2} onClick={()=>go(slide+1)} aria-label={t('studio.next')}><ChevronRight/></button>
        <button onClick={()=>go(-1)} aria-label={t('studio.exit')}><X/></button>
      </div>}
    </div>
  </header>;
}
