/**
 * 纯函数双语核心层（无 React / JSX 依赖，可在 Node 离线脚本、单元测试与前端共享复用）
 */
import zhMessages from '@/locales/zh.json';
import enMessages from '@/locales/en.json';

export type Lang = 'zh' | 'en';
export type LocalizedText = string | { zh: string; en: string };

const MESSAGES: Record<Lang, typeof zhMessages> = {
  zh: zhMessages,
  en: enMessages,
};

/**
 * 金融涨跌色语义配置：
 * - 中文模式（zh）：红涨绿跌
 * - 英文模式（en）：绿涨红跌（Green Up / Red Down）
 */
export interface MarketPalette {
  positiveBarHex: string;
  negativeBarHex: string;
  neutralBarHex: string;
  unavailableBarHex: string;
  complementStroke: string;
  substituteStroke: string;
  mixedStroke: string;
  macroStroke: string;
  hurtGlowStrong: string;
  hurtGlowMild: string;
  hurtTextHex: string;
  hurtRowBg: string;
  hurtBadge: string;
  gainGlowStrong: string;
  gainGlowMild: string;
  gainTextHex: string;
  gainRowBg: string;
  gainBadge: string;
  radarPosDot: string;
  radarPosBadge: string;
  radarPosCard: string;
  radarNegDot: string;
  radarNegBadge: string;
  radarNegCard: string;
  heatmapStrongPos: { bg: string; text: string; legendDot: string };
  heatmapMildPos: { bg: string; text: string };
  heatmapNeutral: { bg: string; text: string; legendDot: string };
  heatmapMildNeg: { bg: string; text: string };
  heatmapStrongNeg: { bg: string; text: string; legendDot: string };
  drawerPosText: string;
  drawerPosBar: string;
  drawerNegText: string;
  drawerNegBar: string;
}

const ZH_PALETTE: MarketPalette = {
  positiveBarHex: '#F43F5E',
  negativeBarHex: '#10B981',
  neutralBarHex: '#475569',
  unavailableBarHex: '#334155',
  complementStroke: '#EF4444',
  substituteStroke: '#22C55E',
  mixedStroke: '#F59E0B',
  macroStroke: '#FCA5A5',
  hurtGlowStrong: 'drop-shadow(0 0 10px rgba(34,197,94,0.95))',
  hurtGlowMild: 'drop-shadow(0 0 6px rgba(34,197,94,0.55))',
  hurtTextHex: '#4ADE80',
  hurtRowBg: 'bg-emerald-500/5',
  hurtBadge: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  gainGlowStrong: 'drop-shadow(0 0 10px rgba(239,68,68,0.95))',
  gainGlowMild: 'drop-shadow(0 0 6px rgba(239,68,68,0.55))',
  gainTextHex: '#F87171',
  gainRowBg: 'bg-rose-500/5',
  gainBadge: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  radarPosDot: 'bg-rose-400',
  radarPosBadge: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  radarPosCard: 'border-rose-500/40 bg-rose-500/[0.08]',
  radarNegDot: 'bg-emerald-400',
  radarNegBadge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  radarNegCard: 'border-emerald-500/40 bg-emerald-500/[0.08]',
  heatmapStrongPos: {
    bg: 'bg-rose-500/40',
    text: 'text-rose-100 font-semibold',
    legendDot: 'bg-rose-500/45 ring-1 ring-rose-400/80',
  },
  heatmapMildPos: { bg: 'bg-amber-500/20', text: 'text-amber-200' },
  heatmapNeutral: { bg: 'bg-slate-800/45', text: 'text-slate-400', legendDot: 'bg-slate-700' },
  heatmapMildNeg: { bg: 'bg-emerald-500/20', text: 'text-emerald-200' },
  heatmapStrongNeg: {
    bg: 'bg-emerald-500/35',
    text: 'text-emerald-100 font-semibold',
    legendDot: 'bg-emerald-500/40',
  },
  drawerPosText: 'text-rose-400',
  drawerPosBar: 'bg-rose-500/70',
  drawerNegText: 'text-emerald-400',
  drawerNegBar: 'bg-emerald-500/70',
};

const EN_PALETTE: MarketPalette = {
  positiveBarHex: '#10B981',
  negativeBarHex: '#F43F5E',
  neutralBarHex: '#475569',
  unavailableBarHex: '#334155',
  complementStroke: '#10B981',
  substituteStroke: '#F43F5E',
  mixedStroke: '#F59E0B',
  macroStroke: '#6EE7B7',
  hurtGlowStrong: 'drop-shadow(0 0 10px rgba(239,68,68,0.95))',
  hurtGlowMild: 'drop-shadow(0 0 6px rgba(239,68,68,0.55))',
  hurtTextHex: '#F87171',
  hurtRowBg: 'bg-rose-500/5',
  hurtBadge: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
  gainGlowStrong: 'drop-shadow(0 0 10px rgba(34,197,94,0.95))',
  gainGlowMild: 'drop-shadow(0 0 6px rgba(34,197,94,0.55))',
  gainTextHex: '#4ADE80',
  gainRowBg: 'bg-emerald-500/5',
  gainBadge: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  radarPosDot: 'bg-emerald-400',
  radarPosBadge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  radarPosCard: 'border-emerald-500/40 bg-emerald-500/[0.08]',
  radarNegDot: 'bg-rose-400',
  radarNegBadge: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  radarNegCard: 'border-rose-500/40 bg-rose-500/[0.08]',
  heatmapStrongPos: {
    bg: 'bg-emerald-500/35',
    text: 'text-emerald-100 font-semibold',
    legendDot: 'bg-emerald-500/40 ring-1 ring-emerald-400/80',
  },
  heatmapMildPos: { bg: 'bg-teal-500/20', text: 'text-teal-200' },
  heatmapNeutral: { bg: 'bg-slate-800/45', text: 'text-slate-400', legendDot: 'bg-slate-700' },
  heatmapMildNeg: { bg: 'bg-rose-500/20', text: 'text-rose-200' },
  heatmapStrongNeg: {
    bg: 'bg-rose-500/35',
    text: 'text-rose-100 font-semibold',
    legendDot: 'bg-rose-500/40',
  },
  drawerPosText: 'text-emerald-400',
  drawerPosBar: 'bg-emerald-500/70',
  drawerNegText: 'text-rose-400',
  drawerNegBar: 'bg-rose-500/70',
};

export const MARKET_PALETTES: Record<Lang, MarketPalette> = {
  zh: ZH_PALETTE,
  en: EN_PALETTE,
};

export function pickText(value: LocalizedText | undefined | null, lang: Lang): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value[lang] ?? value.zh ?? '';
}

export function translateKey(
  lang: Lang,
  key: string,
  params?: Record<string, string | number>,
): string {
  const parts = key.split('.');
  let cur: unknown = MESSAGES[lang];
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in cur) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      cur = undefined;
      break;
    }
  }
  if (typeof cur !== 'string') return key;
  if (!params) return cur;
  return cur.replace(/\{(\w+)\}/g, (_, k: string) =>
    params[k] !== undefined ? String(params[k]) : '',
  );
}
