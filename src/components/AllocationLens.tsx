import { useId, useState } from 'react';
import { useI18n } from '@/i18n';
import type { PortfolioDiagnosticSnapshot } from '@/lib/portfolio_engine';
import { formatPct } from '@/presenters/text_translator';
import { getLocalizedStockField } from '@/services/data_loader';

const hues = [207, 173, 249, 283, 222, 36, 332, 190, 150, 265, 310, 54, 232, 130];
// Explicit sRGB keeps exported SVG and the browser on the same palette.
function tint(hue: number, saturation: number, lightness: number) {
  const light = lightness / 100;
  const amplitude = saturation / 100 * Math.min(light, 1-light);
  return '#' + [0,8,4].map(channel => {
    const k = (channel + hue / 30) % 12;
    const value = light - amplitude * Math.max(-1,Math.min(k-3,9-k,1));
    return Math.round(value * 255).toString(16).padStart(2,'0');
  }).join('');
}
const turn = Math.PI * 2;
const radius = 210;
const hole = 119;
const depth = 49;
const tilt = -.245;

// Orthographic projection. The angle in the plane of the ring encodes capital weight.
function point(angle: number, r: number, z = 0) {
  const x = Math.cos(angle) * r, y = Math.sin(angle) * r * .68 + z;
  return [360 + x * Math.cos(tilt) - y * Math.sin(tilt), 221 + x * Math.sin(tilt) + y * Math.cos(tilt)];
}

function arc(start: number, end: number, r: number, z = 0) {
  return 'A' + [r, r * .68, tilt * 180 / Math.PI, +(Math.abs(end - start) > Math.PI), +(end > start), ...point(end, r, z)].join(' ');
}

function face(start: number, end: number, r: number, inner: number, z = 0) {
  return 'M' + point(start, r, z) + arc(start, end, r, z) +
    'L' + point(end, inner, z) + arc(end, start, inner, z) + 'Z';
}

function wall(start: number, end: number, r: number) {
  return 'M' + point(start, r) + arc(start, end, r) +
    'L' + point(end, r, depth) + arc(end, start, r, depth) + 'Z';
}

export default function AllocationLens({ snapshot }: { snapshot: PortfolioDiagnosticSnapshot }) {
  const { t, lang } = useI18n();
  const uid = useId().replace(/:/g, '');
  const [pinned, pin] = useState('');
  const [hover, preview] = useState('');
  const { portfolio, history } = snapshot;
  const items = portfolio.activeHoldings;
  const selected = items.find(h => h.ticker === (hover || pinned));
  const risk = history.risk.rows.find(r => r.id === selected?.ticker);
  let cursor = -Math.PI * .68;
  const slices = items.map(({ticker, weight}, i) => {
    const sweep = turn * weight;
    const gap = items.length === 1 ? .00001 : Math.min(.014, sweep * .045);
    const mid = cursor + sweep / 2;
    const start = cursor + gap, end = cursor + sweep - gap;
    cursor += sweep;
    const [x, y] = point(mid, 172);
    const hue = hues[i % hues.length];
    return { ticker, weight, hue, start, end, mid, x, y, index: i, labelY: y };
  });

  // Separate leader labels on each side without displacing the data itself.
  for (const left of [true, false]) {
    const side = slices.filter(s => (s.x < 360) === left).sort((a,b) => a.y - b.y);
    let last = -20;
    side.forEach((s, i) => {
      s.labelY = Math.min(439 - (side.length - 1 - i) * 55, Math.max(last + 55, 232 + (s.y - 221) * 1.42));
      last = s.labelY;
    });
  }
  const compact = items.length <= 8 && items.every(h => h.ticker.length <= 11);
  const toggle = (id: string) => {
    preview('');
    pin(old => old === id ? '' : id);
  };
  const label = (id: string, weight: number) => id + ' ' + formatPct(weight, 2) + '%';
  return (
    <figure className="lens" aria-label={t('studio.allocation')}
      onPointerMove={event=>{
        if (event.pointerType !== 'mouse') return;
        const box = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX-box.left)/box.width - .5;
        const y = (event.clientY-box.top)/box.height - .5;
        event.currentTarget.style.setProperty('--yaw', x*7+'deg');
        event.currentTarget.style.setProperty('--pitch', -y*6+'deg');
      }}
      onPointerLeave={event=>{
        event.currentTarget.style.removeProperty('--yaw');
        event.currentTarget.style.removeProperty('--pitch');
        preview('');
      }}>
      <svg className="lens-art" viewBox="0 0 720 480" aria-hidden="true">
        <defs>
          <radialGradient id={uid+'pool'}>
            <stop stopColor="#648aff" stopOpacity=".48"/><stop offset=".6" stopColor="#4545fa" stopOpacity=".22"/>
            <stop offset="1" stopColor="#0c1021" stopOpacity="0"/>
          </radialGradient>
          <linearGradient id={uid+'glaze'} gradientUnits="userSpaceOnUse" x1="160" y1="90" x2="543" y2="285">
            <stop stopColor="white" stopOpacity=".55"/><stop offset=".2" stopColor="white" stopOpacity="0"/>
            <stop offset=".45" stopColor="white" stopOpacity=".06"/><stop offset=".51" stopColor="white" stopOpacity=".30"/>
            <stop offset=".63" stopColor="white" stopOpacity="0"/><stop offset="1" stopColor="white" stopOpacity=".28"/>
          </linearGradient>
          {slices.map(({hue,index}) => (
            <g key={index}>
              <linearGradient id={uid+'top'+index} x1=".12" y1="0" x2=".87" y2="1">
                <stop stopColor={tint(hue-16,100,87)}/>
                <stop offset=".36" stopColor={tint(hue,98,67)}/>
                <stop offset=".81" stopColor={tint(hue+10,94,50)}/>
                <stop offset="1" stopColor={tint(hue,100,76)}/>
              </linearGradient>
              <linearGradient id={uid+'edge'+index} x1="0" y1="0" x2="1" y2="0">
                {[28,60,38,22,32,64,34].map((l,k) => <stop key={k} offset={[0,.09,.25,.58,.78,.965,1][k]}
                  stopColor={tint(hue+8,91,l)}/>)}
              </linearGradient>
            </g>
          ))}
        </defs>
        <ellipse cx="374" cy="373" rx="237" ry="73" opacity=".65" fill={`url(#${uid}pool)`} transform="rotate(-11 374 373)"/>
        {!items.length && <ellipse cx="360" cy="237" rx="164" ry="112" stroke="#262932" strokeWidth="80" fill="none" transform="rotate(-14 360 237)"/>}
        {/* Paint all lower surfaces before the top faces. Sorting whole wedges
            can hide a small neighbour when one position spans half the ring. */}
        {(['base','wall','top'] as const).map(layer => slices.map(({start,end,index,ticker,mid})=>{
          const active = selected?.ticker === ticker;
          const side = `url(#${uid}edge${index})`;
          return <g key={layer+ticker} style={{cursor:'pointer'}}
            onPointerEnter={e=>{if(e.pointerType==='mouse') preview(ticker)}} onPointerLeave={()=>preview('')}
            onClick={()=>toggle(ticker)}>
            {layer === 'top' && <path d={face(start,end,radius,hole)} fill="transparent"/>}
            <g className="lens-slice"
              style={{ transform: active ? `translate(${Math.cos(mid)*10}px, ${Math.sin(mid)*7-16}px)` : 'none', opacity: selected && !active ? .6 : 1 }}>
            {layer === 'base' && <>
            <path d={face(start,end,radius,hole,depth)} fill={side}/>
            {[start,end].map(a=><path key={a} d={'M'+point(a,radius)+'L'+point(a,hole)+'L'+point(a,hole,depth)+'L'+point(a,radius,depth)+'Z'} fill={side}/>)}
            </>}
            {layer === 'wall' && [-Math.PI,0,Math.PI,turn].map((a,k)=>{
              const s=Math.max(a,start), e=Math.min(a+Math.PI,end);
              if(s>=e) return null;
              const r=k%2 ? radius : hole;
              return <g key={k}>
                <path d={wall(s,e,r)} fill={side} stroke="white" strokeOpacity=".16" strokeWidth=".8"/>
                {[3,depth-5,depth-2].map(z=><path key={z} d={'M'+point(s,r,z)+arc(s,e,r,z)} fill="none" stroke="white" strokeOpacity=".26" strokeWidth=".8"/>)}
              </g>;
            })}
            {layer === 'top' && <>
            <path d={face(start,end,radius,hole)} fill={`url(#${uid}top${index})`} stroke="white" strokeOpacity=".68" strokeWidth="1.2"/>
            <path d={face(start,end,radius-2,hole+2)} fill={`url(#${uid}glaze)`}/>
            {[hole+3,hole+6,radius-5,radius-2].map(r=><path key={r} d={'M'+point(start,r)+arc(start,end,r)} fill="none" stroke="white" strokeOpacity=".36" strokeWidth=".8"/>)}
            </>}
            </g>
          </g>;
        }))}
        {compact && slices.map(({ticker,weight,x,y,labelY,hue})=>{
          const left=x<360, end=left?122:598;
          const current = selected?.ticker === ticker;
          const tx=left?end-7:end+7;
          return <g key={ticker} className="lens-label" opacity={selected && !current ? .52 : 1} onClick={()=>toggle(ticker)}
            onPointerEnter={e=>{if(e.pointerType==='mouse') preview(ticker)}} onPointerLeave={()=>preview('')}>
            <path d={`M${x} ${y} L${left?151:569} ${labelY} H${end}`} stroke="#d8e4ff" strokeOpacity=".66" fill="none"/>
            <circle cx={x} cy={y} r="3.5" fill="white" stroke="#182743" strokeOpacity=".35" strokeWidth="2"/>
            <text x={tx} y={labelY-3} textAnchor={left?'end':'start'} fill="#fff" fontWeight="600" fontSize="16">{ticker}</text>
            <text x={tx} y={labelY+18} textAnchor={left?'end':'start'} fill={tint(hue,95,80)} fontSize="16">{formatPct(weight)}%</text>
          </g>;
        })}
      </svg>
      <div className={'lens-options ' + (compact ? 'compact' : '')}>
        {slices.map(s=><button type="button" key={s.ticker} aria-pressed={s.ticker===pinned}
          onClick={()=>toggle(s.ticker)} onFocus={e=>{if(e.target.matches(':focus-visible')) preview(s.ticker)}} onBlur={()=>preview('')}>
          <i style={{background:tint(s.hue,96,70)}}/>{label(s.ticker,s.weight)}
        </button>)}
      </div>
      <figcaption aria-live="polite">
        {selected ? <>
          <b>{getLocalizedStockField(selected.ticker,'name',selected.ticker,lang)}</b>
          <span>{t('risk.capital')} {formatPct(selected.weight,2)}%</span>
          <span>{t('risk.share')} {risk ? formatPct(risk.share,2)+'%' : '—'}</span>
        </> : t(items.length ? 'studio.explore' : 'picker.emptyTitle')}
      </figcaption>
    </figure>
  );
}
