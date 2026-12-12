import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  MARKET_PALETTES,
  pickText,
  translateKey,
  type Lang,
  type LocalizedText,
  type MarketPalette,
} from '@/i18n/core';

export type { Lang, LocalizedText, MarketPalette };

const STORAGE_KEY = 'portfolio_xray_lang';

const HTML_LANG_TAG: Record<Lang, string> = {
  zh: 'zh-CN',
  en: 'en',
};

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
    document.documentElement.lang = HTML_LANG_TAG[lang];
    document.title = translateKey(lang, 'meta.pageTitle');
  }, [lang]);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => translateKey(lang, key, params),
    [lang],
  );

  const pick = useCallback(
    (value: LocalizedText | undefined | null) => pickText(value, lang),
    [lang],
  );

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

// eslint-disable-next-line react-refresh/only-export-components
export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
