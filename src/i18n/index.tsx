import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import zhMessages from '@/locales/zh.json';
import enMessages from '@/locales/en.json';

export type Lang = 'zh' | 'en';

export type LocalizedText = string | { zh: string; en: string };

const STORAGE_KEY = 'portfolio_xray_lang';

const MESSAGES: Record<Lang, typeof zhMessages> = {
  zh: zhMessages,
  en: enMessages,
};

/**
 * 金融涨跌色语义配置：
 * - 中文模式（zh）：红涨绿跌（正向联动/受损告警用红色系，反向对冲/收益用绿色系）
 * - 英文模式（en）：绿涨红跌（国际惯例 Green Up / Red Down）
 */
export interface MarketPalette {
  /** 正向联动 / 顺风车柱条颜色 */
  positiveBarHex: string;
  /** 反向对冲 / 跷跷板柱条颜色 */
  negativeBarHex: string;
  /** 置灰柱条颜色 */
  neutralBarHex: string;
  unavailableBarHex: string;
  /** 图谱强绑定连线 */
  complementStroke: string;
  /** 图谱替代对冲连线 */
  substituteStroke: string;
  /** 图谱竞合连线 */
  mixedStroke: string;
  /** 图谱隐形宏观共振连线 */
  macroStroke: string;
  /** 情景受损光晕/文字 */
  hurtGlowStrong: string;
  hurtGlowMild: string;
  hurtTextHex: string;
  hurtRowBg: string;
  hurtBadge: string;
  /** 情景受益光晕/文字 */
  gainGlowStrong: string;
  gainGlowMild: string;
  gainTextHex: string;
  gainRowBg: string;
  gainBadge: string;
  /** 雷达右侧（正向顺风车）图例与卡片 */
  radarPosDot: string;
  radarPosBadge: string;
  radarPosCard: string;
  /** 雷达左侧（负向跷跷板）图例与卡片 */
  radarNegDot: string;
  radarNegBadge: string;
  radarNegCard: string;
  /** 热力图分档样式（强同向 / 偏同向 / 独立 / 偏反向 / 强反向） */
  heatmapStrongPos: { bg: string; text: string; legendDot: string };
  heatmapMildPos: { bg: string; text: string };
  heatmapNeutral: { bg: string; text: string; legendDot: string };
  heatmapMildNeg: { bg: string; text: string };
  heatmapStrongNeg: { bg: string; text: string; legendDot: string };
  /** 因子抽屉正负条 */
  drawerPosText: string;
  drawerPosBar: string;
  drawerNegText: string;
  drawerNegBar: string;
}

const ZH_PALETTE: MarketPalette = {
  // 中文惯例：红涨绿跌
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
  // 英文国际惯例：绿涨红跌 (Green Up / Red Down)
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

/** 从双语对象中按语言读取文本 */
export function pickText(value: LocalizedText | undefined | null, lang: Lang): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value[lang] ?? value.zh ?? '';
}

/** 根据点分路径（如 "header.title"）读取词条并替换 {param} 占位符 */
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

interface I18nContextValue {
  lang: Lang;
  setLang: (next: Lang) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  pick: (value: LocalizedText | undefined | null) => string;
  palette: MarketPalette;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialLang(): Lang {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    /* ignore storage errors */
  }
  return 'zh';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readInitialLang);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = translateKey(lang, 'meta.pageTitle');
  }, [lang]);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => translateKey(lang, key, params),
    [lang],
  );

  const pick = useCallback((value: LocalizedText | undefined | null) => pickText(value, lang), [lang]);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      setLang,
      t,
      pick,
      palette: MARKET_PALETTES[lang],
    }),
    [lang, setLang, t, pick],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
