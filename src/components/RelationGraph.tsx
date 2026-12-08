import { useMemo } from 'react';
import type { Asset } from '@/data/portfolioData';
import type { RelationLine } from '@/lib/analysis';
import { marketBadgeColor } from '@/lib/analysis';

interface Props {
  assets: Asset[];
  lines: RelationLine[];
  shockStates: Record<string, number>; // ticker -> direction
  shockActive: boolean;
  selectedTicker: string | null;
  onSelect: (ticker: string) => void;
}

const W = 720;
const H = 460;
const NODE_W = 118;
const NODE_H = 44;

const POLARITY_STYLE: Record<string, { stroke: string; dash?: string; label: string }> = {
  complement: { stroke: '#EF4444', label: '强绑定' },
  substitute: { stroke: '#22C55E', dash: '6 4', label: '替代对冲' },
  mixed: { stroke: '#F59E0B', label: '竞合关系' },
};

export default function RelationGraph({
  assets,
  lines,
  shockStates,
  shockActive,
  selectedTicker,
  onSelect,
}: Props) {
  const positions = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    const n = assets.length;
    if (n === 0) return pos;
    // 双环布局：多标的时外环+内环，避免连线穿过节点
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
    if (d >= 2) return { filter: 'drop-shadow(0 0 10px rgba(239,68,68,0.95))', opacity: 1 };
    if (d === 1) return { filter: 'drop-shadow(0 0 6px rgba(239,68,68,0.55))', opacity: 1 };
    if (d <= -2) return { filter: 'drop-shadow(0 0 10px rgba(34,197,94,0.95))', opacity: 1 };
    if (d === -1) return { filter: 'drop-shadow(0 0 6px rgba(34,197,94,0.55))', opacity: 1 };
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
    if (d > 0) return '#F87171';
    if (d < 0) return '#4ADE80';
    return '#94A3B8';
  };

  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[560px]" style={{ height: 'auto' }}>
        <defs>
          <marker
            id="arrow-none"
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="4"
            orient="auto"
          />
        </defs>

        {lines.map((line) => {
          const p1 = positions.get(line.a);
          const p2 = positions.get(line.b);
          if (!p1 || !p2) return null;
          const style =
            line.kind === 'edge' && line.polarity
              ? POLARITY_STYLE[line.polarity]
              : { stroke: '#FCA5A5', dash: '2 5', label: '隐形宏观共振' };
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
              <circle cx={mx} cy={my} r={13} fill="#0B0F19" opacity={0.9} />
              <text
                x={mx}
                y={my + 3.5}
                textAnchor="middle"
                fontSize={9}
                fill={style.stroke}
                fontWeight={600}
              >
                {line.kind === 'macro' ? '共振' : line.polarity === 'complement' ? '绑定' : line.polarity === 'substitute' ? '对冲' : '竞合'}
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
                <title>{`${line.relationType}：${line.explanation}`}</title>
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
              <text x={10} y={18} fontSize={13} fill="#F1F5F9" fontWeight={600}>
                {a.name.length > 6 ? `${a.name.slice(0, 6)}…` : a.name}
              </text>
              <text x={10} y={34} fontSize={10} fill="#64748B">
                {a.ticker} · {a.market}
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
        {Object.entries(POLARITY_STYLE).map(([k, v]) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <svg width="26" height="8">
              <line x1="0" y1="4" x2="26" y2="4" stroke={v.stroke} strokeWidth="2" strokeDasharray={v.dash} />
            </svg>
            {v.label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <svg width="26" height="8">
            <line x1="0" y1="4" x2="26" y2="4" stroke="#FCA5A5" strokeWidth="1.5" strokeDasharray="2 5" />
          </svg>
          隐形宏观共振
        </span>
      </div>
      {shockActive && (
        <div className="px-4 pb-4 text-xs text-slate-500">
          情景已激活：红色光圈 + ↓ = 受损，绿色光圈 + ↑ = 受益对冲，暗淡 = 中性。悬停连线可查看大白话解释，点击节点查看营收拆分。
        </div>
      )}
    </div>
  );
}
