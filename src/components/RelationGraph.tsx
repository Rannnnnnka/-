import { useMemo } from 'react';
import type { Asset } from '@/data/portfolioData';
import { useI18n } from '@/i18n';
import type { RelationLine } from '@/lib/analysis';
import { getLocalizedStockField } from '@/services/data_loader';

interface Props {
  assets: Asset[];
  lines: RelationLine[];
  shockStates: Record<string, number>;
  shockActive: boolean;
  selectedTicker: string | null;
  onSelect: (ticker: string) => void;
}

const W = 720;
const H = 460;
const NODE_W = 128;
const NODE_H = 44;

export default function RelationGraph({
  assets,
  lines,
  shockStates,
  shockActive,
  selectedTicker,
  onSelect,
}: Props) {
  const { lang, t, palette } = useI18n();

  const polarityStyle: Record<
    string,
    { stroke: string; dash?: string; label: string; badge: string }
  > = {
    complement: {
      stroke: palette.complementStroke,
      label: t('graph.legendComplement'),
      badge: t('graph.nodeBadgeComplement'),
    },
    substitute: {
      stroke: palette.substituteStroke,
      dash: '6 4',
      label: t('graph.legendSubstitute'),
      badge: t('graph.nodeBadgeSubstitute'),
    },
    mixed: {
      stroke: palette.mixedStroke,
      label: t('graph.legendMixed'),
      badge: t('graph.nodeBadgeMixed'),
    },
  };

  const positions = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    const n = assets.length;
    if (n === 0) return pos;
    if (n <= 7) {
      const cx = W / 2;
      const cy = H / 2;
      const rx = Math.min(280, 120 + n * 22);
      const ry = Math.min(170, 90 + n * 14);
      assets.forEach((a, i) => {
        const angle = (2 * Math.PI * i) / n - Math.PI / 2;
        pos.set(a.ticker, { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
      });
    } else {
      const outer = assets.slice(0, Math.ceil(n / 2));
      const inner = assets.slice(Math.ceil(n / 2));
      outer.forEach((a, i) => {
        const angle = (2 * Math.PI * i) / outer.length - Math.PI / 2;
        pos.set(a.ticker, { x: W / 2 + 280 * Math.cos(angle), y: H / 2 + 165 * Math.sin(angle) });
      });
      inner.forEach((a, i) => {
        const angle = (2 * Math.PI * i) / inner.length - Math.PI / 2 + 0.35;
        pos.set(a.ticker, { x: W / 2 + 140 * Math.cos(angle), y: H / 2 + 80 * Math.sin(angle) });
      });
    }
    return pos;
  }, [assets]);

  const glow = (ticker: string): { filter: string; opacity: number } => {
    if (!shockActive) return { filter: 'none', opacity: 1 };
    const d = shockStates[ticker] ?? 0;
    if (d >= 2) return { filter: palette.hurtGlowStrong, opacity: 1 };
    if (d === 1) return { filter: palette.hurtGlowMild, opacity: 1 };
    if (d <= -2) return { filter: palette.gainGlowStrong, opacity: 1 };
    if (d === -1) return { filter: palette.gainGlowMild, opacity: 1 };
    return { filter: 'none', opacity: 0.35 };
  };

  const shockMark = (ticker: string): string => {
    if (!shockActive) return '';
    const d = shockStates[ticker] ?? 0;
    if (d >= 2) return '↓↓';
    if (d === 1) return '↓';
    if (d <= -2) return '↑↑';
    if (d === -1) return '↑';
    return '';
  };

  const shockColor = (ticker: string): string => {
    const d = shockStates[ticker] ?? 0;
    if (d > 0) return palette.hurtTextHex;
    if (d < 0) return palette.gainTextHex;
    return '#94A3B8';
  };

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[560px]" style={{ height: 'auto' }}>
        <defs>
          <marker id="arrow-none" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" />
        </defs>

        {lines.map((line) => {
          const p1 = positions.get(line.a);
          const p2 = positions.get(line.b);
          if (!p1 || !p2) return null;
          const style =
            line.kind === 'edge' && line.polarity
              ? polarityStyle[line.polarity]
              : {
                  stroke: palette.macroStroke,
                  dash: '2 5',
                  label: t('graph.legendMacro'),
                  badge: t('graph.nodeBadgeMacro'),
                };
          const mx = (p1.x + p2.x) / 2;
          const my = (p1.y + p2.y) / 2;
          return (
            <g key={line.key}>
              <line
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={style.stroke}
                strokeWidth={line.kind === 'edge' ? 1.5 + line.strength * 0.35 : 1}
                strokeDasharray={style.dash}
                opacity={0.8}
              />
              <circle cx={mx} cy={my} r={14} fill="#0B0F19" opacity={0.9} />
              <text
                x={mx}
                y={my + 3.5}
                textAnchor="middle"
                fontSize={9}
                fill={style.stroke}
                fontWeight={600}
              >
                {style.badge}
              </text>
              <line
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke="transparent"
                strokeWidth={16}
                style={{ cursor: 'help' }}
              >
                <title>{`${line.relationType}: ${line.explanation}`}</title>
              </line>
            </g>
          );
        })}

        {assets.map((a) => {
          const p = positions.get(a.ticker);
          if (!p) return null;
          const g = glow(a.ticker);
          const isSel = selectedTicker === a.ticker;
          const mark = shockMark(a.ticker);
          const markColor = shockColor(a.ticker);
          const stockName = getLocalizedStockField(a.ticker, 'name', a.name, lang);
          const stockMarket = getLocalizedStockField(a.ticker, 'market', a.market, lang);
          const maxChars = lang === 'en' ? 11 : 6;
          const displayName =
            stockName.length > maxChars ? `${stockName.slice(0, maxChars)}…` : stockName;
          return (
            <g
              key={a.ticker}
              transform={`translate(${p.x - NODE_W / 2}, ${p.y - NODE_H / 2})`}
              style={{ cursor: 'pointer' }}
              onClick={() => onSelect(a.ticker)}
            >
              <rect
                width={NODE_W}
                height={NODE_H}
                rx={10}
                fill={isSel ? '#1E293B' : '#111827'}
                stroke={isSel ? '#38BDF8' : '#1F2937'}
                strokeWidth={isSel ? 2 : 1}
                filter={g.filter}
                opacity={g.opacity}
              />
              <text x={10} y={18} fontSize={12.5} fill="#F1F5F9" fontWeight={600}>
                {displayName}
              </text>
              <text x={10} y={34} fontSize={10} fill="#64748B">
                {a.ticker} · {stockMarket}
              </text>
              {mark && (
                <text x={NODE_W - 10} y={22} textAnchor="end" fontSize={14} fontWeight={700} fill={markColor}>
                  {mark}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      <div className="flex flex-wrap gap-3 px-4 pb-3 text-xs text-slate-400">
        {Object.entries(polarityStyle).map(([k, v]) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <svg width="26" height="8">
              <line x1="0" y1="4" x2="26" y2="4" stroke={v.stroke} strokeWidth="2" strokeDasharray={v.dash} />
            </svg>
            {v.label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <svg width="26" height="8">
            <line x1="0" y1="4" x2="26" y2="4" stroke={palette.macroStroke} strokeWidth="1.5" strokeDasharray="2 5" />
          </svg>
          {t('graph.legendMacro')}
        </span>
      </div>
      {shockActive && <div className="px-4 pb-4 text-xs text-slate-500">{t('graph.shockHint')}</div>}
    </div>
  );
}
