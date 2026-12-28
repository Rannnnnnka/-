import RiskContribution from '@/components/RiskContribution';
import { PortfolioOverview, ScenarioBreakdown } from '@/components/PortfolioOverview';
import { convertRows, fromBase, percentState, rowCurrency, withAmount, type EditorRow, type MoneyBasis } from '@/lib/holding_editor';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  FileText,
  Filter,
  FlaskConical,
  HelpCircle,
  Layers,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Search,
  Shield,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import AssetDrawer from '@/components/AssetDrawer';
import DataManagementModal from '@/components/DataManagementModal';
import HiddenCorrelationXRay from '@/components/HiddenCorrelationXRay';
import RelationGraph from '@/components/RelationGraph';
import ThemeExposureRadar from '@/components/ThemeExposureRadar';
import TradeSimulator from '@/components/TradeSimulator';
import { DISCLAIMER_TEXT, FACTOR_I18N, PRESET_I18N } from '@/data/bilingualCatalog';
import { FACTOR_IDS, assets, presets, type Asset } from '@/data/portfolioData';
import { securityMasterRegistry } from '@/data/security_master';
import { useI18n, type Lang } from '@/i18n';
import { marketBadgeColor } from '@/lib/analysis';
import {
  ECONOMIC_KNOWLEDGE,
  buildPortfolioDiagnosticSnapshot,
  type DiagnosticOptions,
  type EtfDisclosureRecord,
  type RawHoldingInput,
  type ScenarioBucket,
} from '@/lib/portfolio_engine';
import {
  formatCurrencyAmount,
  formatPct,
  translateDiagnosticSnapshot,
} from '@/presenters/text_translator';
import {
  canonicalizeTicker,
  ensureHotStocksLoaded,
  ensureMarketDatasetLoaded,
  getDatasetSync,
  isMarketDatasetReady,
  resolveFxRateToBase,
  getLocalizedMarketGroup,
  getLocalizedStockField,
  type CurrencyCode,
  type MarketDataMode,
  type RollingWindowWeeks,
} from '@/services/data_loader';

const DEFAULT_AMOUNT = 10000;
const PIE_COLORS = [
  '#38BDF8',
  '#34D399',
  '#F59E0B',
  '#F472B6',
  '#A78BFA',
  '#F87171',
  '#64748B',
  '#E879F9',
  '#4ADE80',
  '#FB923C',
];

const MARKET_GROUPS = ['美股', 'A股', '日股', '港股', '全球对冲'];
const BASE_CURRENCIES: CurrencyCode[] = ['CNY', 'USD', 'JPY', 'HKD'];
const LANG_OPTIONS: Array<{ code: Lang; label: string }> = [
  { code: 'zh', label: '中' },
  { code: 'en', label: 'EN' },
];

const SAMPLE_CUSTOM_ETF_JSON = JSON.stringify(
  {
    ticker: 'SOXX_PARTIAL',
    name: { zh: '半导体示例 ETF（部分披露）', en: 'Sample Semi ETF (Partial Disclosure)' },
    asset_class: { zh: '股票型 ETF', en: 'Equity ETF' },
    as_of: '2026-11-30',
    source: { zh: '基金月度前两大重仓披露样本', en: 'Sample Top-2 Monthly Holdings Disclosure' },
    is_complete: false,
    constituents: [
      {
        ticker: 'NVDA',
        name: { zh: '英伟达', en: 'NVIDIA' },
        weight: 0.25,
      },
      {
        ticker: 'TSM',
        name: { zh: '台积电', en: 'TSMC' },
        weight: 0.5,
      },
    ],
  },
  null,
  2,
);

const groupMasterSecurities = (q: string) => {
  const matched = securityMasterRegistry.search(q, 120);
  return MARKET_GROUPS.map((g) => ({
    group: g,
    items: matched.filter((rec) => rec.market.zh.startsWith(g)),
  })).filter((g) => g.items.length > 0);
};

export default function App() {
  const { lang, setLang, t, pick, palette } = useI18n();

  const [editorRows, setEditorRows] = useState<EditorRow[]>(() =>
    presets[0].tickers.map(ticker => ({
      rowId: ticker, ticker, rawInput: String(DEFAULT_AMOUNT), numericAmount: DEFAULT_AMOUNT,
    })),
  );
  const [undoRows, setUndoRows] = useState<EditorRow[] | null>(null);
  const [weightMode, setWeightMode] = useState<'amount' | 'percent'>('amount');
  const [percentDrafts, setPercentDrafts] = useState<Record<string, string>>({});
  const [percentAnchorTotal, setPercentAnchorTotal] = useState<number>(50000);

  const [baseCurrency, setBaseCurrency] = useState<CurrencyCode>('CNY');
  const [inputCurrencyMode, setInputCurrencyMode] = useState<
    'unified_base' | 'native_asset_currency'
  >('unified_base');
  const [portfolioViewMode, setPortfolioViewMode] = useState<'instrument' | 'look_through'>(
    'instrument',
  );
  const [marketDataMode, setMarketDataMode] = useState<MarketDataMode>('real');
  const [useBaseCurrencyReturns, setUseBaseCurrencyReturns] = useState<boolean>(false);

  const [scenarioId, setScenarioId] = useState<string>('ai_capex_slowdown');
  const [windowWeeks, setWindowWeeks] = useState<RollingWindowWeeks>(12);
  const [leftTab, setLeftTab] = useState<'distribution' | 'drivers'>('distribution');
  const [driverFilterId, setDriverFilterId] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [showPicker, setShowPicker] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(presets[0].id);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);

  const [showDisclaimer, setShowDisclaimer] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [showMethodology, setShowMethodology] = useState(false);

  const [showEtfModal, setShowEtfModal] = useState(false);
  const [showDataModal, setShowDataModal] = useState(false);
  const [customEtfs, setCustomEtfs] = useState<Record<string, EtfDisclosureRecord>>({});
  const [etfJsonDraft, setEtfJsonDraft] = useState<string>(SAMPLE_CUSTOM_ETF_JSON);
  const [etfFeedback, setEtfFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const [hotDataTick, setHotDataTick] = useState(0);
  const [datasetTick, setDatasetTick] = useState(0);
  const [isRetryingQuotes, setIsRetryingQuotes] = useState(false);

  const byTicker = useMemo(() => new Map(assets.map((a) => [a.ticker, a])), []);

  const MAX_ASSETS = 14;

  const dataset = getDatasetSync(marketDataMode);
  const basis: MoneyBasis = { base: baseCurrency, mode: inputCurrencyMode };
  const [fxError, setFxError] = useState(false);
  const [editing, setEditing] = useState(false);
  const ready = isMarketDatasetReady(marketDataMode);
  const changeBasis = (next: MoneyBasis) => {
    const rows = convertRows(editorRows, basis, next, dataset);
    const undo = undoRows && convertRows(undoRows, basis, next, dataset);
    const { rate } = resolveFxRateToBase(baseCurrency, next.base, dataset);
    if (!rows || (undoRows && !undo) || !rate) {
      setFxError(true);
      return;
    }
    setEditorRows(rows);
    setUndoRows(undo);
    setPercentAnchorTotal(total => total * rate);
    setBaseCurrency(next.base);
    setInputCurrencyMode(next.mode);
    setFxError(false);
  };

  const makeRowsFromEntries = (entries: RawHoldingInput[]): EditorRow[] =>
    entries.map((e, idx) => withAmount({
      rowId: `${canonicalizeTicker(e.ticker)}-${idx}-${Date.now()}`,
      ticker: canonicalizeTicker(e.ticker), rawInput: '', numericAmount: 0,
    }, e.amount));

  const syncPercentDraftsFromRows = (rows: EditorRow[]) => {
    const state = percentState(rows, basis, dataset, DEFAULT_AMOUNT * Math.max(1, rows.length));
    if (!state) {
      setWeightMode('amount');
      setFxError(true);
      return false;
    }
    setPercentAnchorTotal(state.anchor);
    setPercentDrafts(state.drafts);
    setFxError(false);
    return true;
  };

  const replaceFromBase = (entries: RawHoldingInput[]) => {
    const rows = convertRows(makeRowsFromEntries(entries), { base: baseCurrency, mode: 'unified_base' }, basis, dataset);
    if (!rows) {
      setFxError(true);
      return false;
    }
    setEditorRows(rows);
    syncPercentDraftsFromRows(rows);
    setUndoRows(null);
    return true;
  };

  const loadPreset = (id: string) => {
    const preset = presets.find((p) => p.id === id);
    if (!preset) return;
    if (!replaceFromBase(preset.tickers.map(ticker => ({ ticker, amount: DEFAULT_AMOUNT })))) return;
    setSelectedPresetId(id);
    setSelectedNode(null);
    if (id === 'ai_cross_market_trap') {
      setScenarioId('ai_capex_slowdown');
    } else if (id === 'us_jp_fx_resonance') {
      setScenarioId('jpy_spike_usd_weak');
    } else {
      setScenarioId('global_recession');
    }
  };

  const switchWeightMode = (nextMode: 'amount' | 'percent') => {
    if (nextMode === weightMode) return;
    if (nextMode === 'percent') {
      // Switching Amount -> Percent initializes display drafts without altering underlying weights
      if (!syncPercentDraftsFromRows(editorRows)) return;
    }
    setWeightMode(nextMode);
  };

  const toggleAsset = (ticker: string) => {
    const canon = canonicalizeTicker(ticker);
    const exists = editorRows.some((r) => r.ticker === canon);
    let nextRows: EditorRow[];
    if (exists) {
      nextRows = editorRows.filter((r) => r.ticker !== canon);
      if (selectedNode === canon) setSelectedNode(null);
    } else {
      if (editorRows.length >= MAX_ASSETS) return;
      const [row] = makeRowsFromEntries([{ ticker: canon, amount: DEFAULT_AMOUNT }]);
      const converted = fromBase(row, DEFAULT_AMOUNT, basis, dataset);
      if (!converted) return setFxError(true);
      nextRows = [...editorRows, converted];
    }
    setEditorRows(nextRows);
    syncPercentDraftsFromRows(nextRows);
    setSelectedPresetId(null);
  };

  const removeRow = (rowId: string, ticker: string) => {
    const nextRows = editorRows.filter((r) => r.rowId !== rowId);
    setEditorRows(nextRows);
    syncPercentDraftsFromRows(nextRows);
    setSelectedPresetId(null);
    if (selectedNode === ticker) setSelectedNode(null);
  };

  const resetEqual = () => {
    const total = portfolio.totalBaseValue || DEFAULT_AMOUNT * editorRows.length;
    replaceFromBase(editorRows.map(({ ticker }) => ({ ticker, amount: total / editorRows.length })));
    setSelectedPresetId(null);
  };

  const clearAll = () => {
    setEditorRows([]);
    setUndoRows(null);
    setFxError(false);
    setPercentDrafts({});
    setSelectedPresetId(null);
    setSelectedNode(null);
  };

  const updateRowAmount = (rowId: string, rawText: string) => {
    const parsed = rawText.trim() === '' ? 0 : Number(rawText);
    const nextRows = editorRows.map((r) =>
      r.rowId === rowId ? { ...r, rawInput: rawText, numericAmount: parsed } : r,
    );
    setEditorRows(nextRows);
    setFxError(false);
    setSelectedPresetId(null);
  };

  const updateRowPercent = (rowId: string, rawPctText: string) => {
    const row = editorRows.find(r => r.rowId === rowId);
    if (!row) return;
    const next = fromBase(row, Number(rawPctText) / 100 * percentAnchorTotal, basis, dataset);
    if (!next) return setFxError(true);
    setPercentDrafts(prev => ({ ...prev, [rowId]: rawPctText }));
    setEditorRows(prev => prev.map(r => r.rowId === rowId ? next : r));
    setSelectedPresetId(null);
  };

  const percentDraftSum = useMemo(() => {
    if (weightMode !== 'percent') return 100;
    return editorRows.reduce((s, r) => {
      const v = Number(percentDrafts[r.rowId] ?? 0);
      return Number.isFinite(v) && v > 0 ? s + v : s;
    }, 0);
  }, [weightMode, editorRows, percentDrafts]);

  const normalizePercentInputsTo100 = () => {
    if (percentDraftSum <= 0) return;
    const rows: EditorRow[] = [];
    for (const row of editorRows) {
      const share = Number(percentDrafts[row.rowId] ?? 0) / percentDraftSum;
      if (!Number.isFinite(share) || share < 0) return;
      const next = fromBase(row, share * percentAnchorTotal, basis, dataset);
      if (!next) return setFxError(true);
      rows.push(next);
    }
    setEditorRows(rows);
    syncPercentDraftsFromRows(rows);
  };

  // Raw entries passed into the single unified engine
  const rawHoldingInputs: RawHoldingInput[] = useMemo(
    () =>
      editorRows.map((r) => ({
        ticker: r.ticker,
        amount: r.numericAmount,
      })),
    [editorRows],
  );

  const diagnosticOptions: DiagnosticOptions = useMemo(
    () => ({
      baseCurrency,
      inputCurrencyMode,
      scenarioId,
      windowWeeks,
      marketDataMode,
      useBaseCurrencyReturns,
      customEtfDisclosures: customEtfs,
    }),
    [
      baseCurrency,
      inputCurrencyMode,
      scenarioId,
      windowWeeks,
      marketDataMode,
      useBaseCurrencyReturns,
      customEtfs,
    ],
  );

  // 按需异步加载隔离的真实/演示行情分包（首次加载绝不拉取 201KB 演示数据）
  useEffect(() => {
    let cancelled = false;
    ensureMarketDatasetLoaded(marketDataMode).then(() => {
      if (!cancelled) {
        setDatasetTick((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [marketDataMode]);

  // 热数据按需加载（仅在真实行情模式下对不在冷缓存且非自定义导入 ETF 的代码尝试按需加载）
  useEffect(() => {
    if (marketDataMode !== 'real') return;
    let cancelled = false;
    const tickers = editorRows.map((r) => r.ticker).filter((tk) => !customEtfs[tk]);
    ensureMarketDatasetLoaded('real')
      .then(() => ensureHotStocksLoaded(tickers, 'real'))
      .then((updated) => {
        if (!cancelled && updated) {
          setHotDataTick((v) => v + 1);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [editorRows, marketDataMode, customEtfs]);

  const switchDataMode = (mode: MarketDataMode) => {
    if (mode === marketDataMode) return;
    setWeightMode('amount');
    setFxError(false);
    setMarketDataMode(mode);
  };

  const handleRetryQuotes = async () => {
    setIsRetryingQuotes(true);
    const tickers = editorRows.map((r) => r.ticker).filter((tk) => !customEtfs[tk]);
    const updated = await ensureHotStocksLoaded(tickers, 'real');
    if (updated) setHotDataTick((v) => v + 1);
    setIsRetryingQuotes(false);
  };

  // 单一诊断快照（所有图表、预警、标题、调仓和复制摘要的唯一真相源）
  const snapshot = useMemo(
    () => buildPortfolioDiagnosticSnapshot(rawHoldingInputs, diagnosticOptions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rawHoldingInputs, diagnosticOptions, hotDataTick, datasetTick],
  );

  const translatedView = useMemo(
    () => translateDiagnosticSnapshot(snapshot, lang),
    [snapshot, lang],
  );

  const { portfolio, activeScenarioEval, rankedRisks } = snapshot;

  const scenarioBucketsByTicker = useMemo(
    () =>
      Object.fromEntries(
        activeScenarioEval.holdings.map((h) => [h.ticker, h.bucket]),
      ) as Record<string, ScenarioBucket>,
    [activeScenarioEval.holdings],
  );

  const industryScenarios = useMemo(
    () => ECONOMIC_KNOWLEDGE.scenarios.filter((s) => s.category === 'industry_mechanism'),
    [],
  );
  const macroScenarios = useMemo(
    () => ECONOMIC_KNOWLEDGE.scenarios.filter((s) => s.category === 'macro_shock'),
    [],
  );

  // 饼图数据：支持切换「工具视角」与「ETF 底层穿透视角」
  const { sectorData, marketData } = useMemo(() => {
    const secMap = new Map<string, number>();
    const mktMap = new Map<string, number>();

    if (portfolioViewMode === 'look_through') {
      for (const p of portfolio.lookThrough.penetratedHoldings) {
        const sec = pick(p.sectorLabel);
        const mkt = pick(p.marketLabel);
        secMap.set(sec, (secMap.get(sec) ?? 0) + p.baseValue);
        mktMap.set(mkt, (mktMap.get(mkt) ?? 0) + p.baseValue);
      }
    } else {
      for (const h of portfolio.activeHoldings) {
        const sec = getLocalizedStockField(
          h.ticker,
          'sector',
          h.asset?.gics_sector ?? '—',
          lang,
        );
        const mkt = getLocalizedStockField(h.ticker, 'market', h.asset?.market ?? 'US', lang);
        secMap.set(sec, (secMap.get(sec) ?? 0) + h.baseValue);
        mktMap.set(mkt, (mktMap.get(mkt) ?? 0) + h.baseValue);
      }
    }

    return {
      sectorData: [...secMap.entries()].map(([name, value]) => ({ name, value })),
      marketData: [...mktMap.entries()].map(([name, value]) => ({ name, value })),
    };
  }, [portfolioViewMode, portfolio, lang, pick]);

  const filteredDriverHoldings = useMemo(() => {
    if (!driverFilterId) return portfolio.activeHoldings;
    return portfolio.activeHoldings.filter(
      (h) => Math.abs(h.asset?.factors[driverFilterId] ?? 0) >= 1,
    );
  }, [portfolio.activeHoldings, driverFilterId]);

  const searchResults = useMemo(
    () => groupMasterSecurities(query),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [query, hotDataTick, datasetTick],
  );

  const handleApplySimulatedTrade = (proposedEntries: RawHoldingInput[]) => {
    setUndoRows(editorRows);
    const nextRows = makeRowsFromEntries(proposedEntries);
    setEditorRows(nextRows);
    syncPercentDraftsFromRows(nextRows);
    setSelectedPresetId(null);
  };

  const handleUndoTrade = () => {
    if (!undoRows) return;
    setEditorRows(undoRows);
    syncPercentDraftsFromRows(undoRows);
    setUndoRows(null);
  };

  const handleRegisterCustomEtfJson = () => {
    try {
      const parsed = JSON.parse(etfJsonDraft) as EtfDisclosureRecord;
      const tk = canonicalizeTicker(parsed.ticker ?? '');
      if (
        !tk ||
        !parsed.as_of ||
        !Array.isArray(parsed.constituents) ||
        parsed.constituents.length === 0 ||
        parsed.constituents.some((c) => typeof c.weight !== 'number' || c.weight <= 0 || c.weight > 1)
      ) {
        setEtfFeedback({ ok: false, msg: t('etfModal.jsonError') });
        return;
      }
      const record: EtfDisclosureRecord = {
        ticker: tk,
        name: parsed.name ?? { zh: tk, en: tk },
        asset_class: parsed.asset_class ?? { zh: '自定义 ETF', en: 'Custom ETF' },
        as_of: parsed.as_of,
        source: parsed.source ?? { zh: '用户导入披露', en: 'User Imported Disclosure' },
        is_complete: Boolean(parsed.is_complete),
        constituents: parsed.constituents,
      };
      setCustomEtfs((prev) => ({ ...prev, [tk]: record }));
      setEtfFeedback({ ok: true, msg: t('etfModal.jsonSuccess', { ticker: tk }) });
    } catch {
      setEtfFeedback({ ok: false, msg: t('etfModal.jsonError') });
    }
  };

  const handleLoadLookThroughSample = () => {
    const sample = JSON.parse(SAMPLE_CUSTOM_ETF_JSON) as EtfDisclosureRecord;
    setCustomEtfs((prev) => ({ ...prev, [sample.ticker]: sample }));
    if (!replaceFromBase([
      { ticker: 'NVDA', amount: 10000 },
      { ticker: 'SOXX_PARTIAL', amount: 40000 },
      { ticker: 'KO', amount: 50000 },
    ])) return;
    setPortfolioViewMode('look_through');
    setSelectedPresetId(null);
    setShowEtfModal(false);
  };

  const copySummaryToClipboard = async () => {
    try {
      await navigator.clipboard.writeText(translatedView.copiedSummaryText);
      setSummaryCopied(true);
      setTimeout(() => setSummaryCopied(false), 2000);
    } catch {
      /* ignore clipboard error */
    }
  };

  const selectedNodeImpact = selectedNode
    ? activeScenarioEval.holdings.find((h) => h.ticker === selectedNode) ?? null
    : null;

  const hasAnyEtfWrapper = portfolio.activeHoldings.some((h) => h.isEtfWrapper);

  const renderBucketBadge = (bucket: ScenarioBucket) => {
    if (bucket === 'pressured') {
      return (
        <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${palette.hurtBadge}`}>
          <TrendingDown size={12} />
          {t('pillars.bucketPressured')}
        </span>
      );
    }
    if (bucket === 'benefited') {
      return (
        <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${palette.gainBadge}`}>
          <TrendingUp size={12} />
          {t('pillars.bucketBenefited')}
        </span>
      );
    }
    if (bucket === 'limited') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-slate-600/70 bg-slate-800/80 px-2.5 py-0.5 text-xs font-medium text-slate-300">
          <Minus size={12} />
          {t('pillars.bucketLimited')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-200">
        <HelpCircle size={12} />
        {t('pillars.bucketUnknown')}
      </span>
    );
  };

  return (
    <div className="min-h-screen bg-base text-slate-200">
      {/* 顶部导航栏 */}
      <header className="sticky top-0 z-40 border-b border-line bg-base/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15">
              <ScanSearch className="h-5 w-5 text-sky-400" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-white sm:text-base">{t('header.title')}</h1>
              <p className="hidden text-[11px] text-slate-400 lg:block">{t('header.subtitle')}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 真实行情 vs 演示模式切换 */}
            <div
              className="inline-flex shrink-0 overflow-hidden rounded-lg border border-line bg-card"
              role="group"
              aria-label={t('header.dataModeAria')}
            >
              <button
                type="button"
                aria-pressed={marketDataMode === 'real'}
                onClick={() => switchDataMode('real')}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  marketDataMode === 'real'
                    ? 'bg-emerald-500/20 text-emerald-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Database size={12} />
                {t('header.modeReal')}
              </button>
              <button
                type="button"
                aria-pressed={marketDataMode === 'demo'}
                onClick={() => switchDataMode('demo')}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  marketDataMode === 'demo'
                    ? 'bg-amber-500/25 text-amber-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <FlaskConical size={12} />
                {t('header.modeDemo')}
              </button>
            </div>

            {/* 中 / EN 语言切换 */}
            <div
              className="inline-flex shrink-0 overflow-hidden rounded-lg border border-line bg-card"
              role="group"
              aria-label={t('header.langSwitchAria')}
            >
              {LANG_OPTIONS.map((opt) => {
                const active = lang === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setLang(opt.code)}
                    className={`px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      active ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              aria-label={t('header.copySummary')}
              onClick={() => setShowSummary(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-sky-500/40 hover:text-sky-300"
            >
              <Copy size={13} />
              <span className="hidden sm:inline">{t('header.copySummary')}</span>
            </button>

            <button
              type="button"
              aria-label={t('header.disclaimer')}
              onClick={() => setShowDisclaimer(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-slate-200"
            >
              <FileText size={13} />
              <span className="hidden sm:inline">{t('header.disclaimer')}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
        {/* 0. 数据来源与模拟演示隔离横幅 */}
        {translatedView.historical.isSimulated ? (
          <div className="mb-5 flex flex-col justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-500/15 px-4 py-3 text-xs text-amber-100 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5">
              <FlaskConical size={16} className="mt-0.5 shrink-0 text-amber-300" />
              <div>
                <span className="mr-2 rounded bg-amber-500/30 px-2 py-0.5 font-bold text-amber-100">
                  {t('dataBanner.demoBadge')}
                </span>
                <span>{t('dataBanner.demoBody')}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => switchDataMode('real')}
              className="shrink-0 rounded-lg border border-amber-400/50 bg-base/70 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-base"
            >
              {t('dataBanner.switchToReal')}
            </button>
          </div>
        ) : (
          <div className="mb-5 flex flex-col justify-between gap-2 rounded-xl border border-line bg-card/80 px-4 py-2.5 text-xs text-slate-300 sm:flex-row sm:items-center">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200">
                <Database size={11} />
                {t('dataBanner.realBadge')}
              </span>
              <span className="text-slate-400">
                {t('dataBanner.realBody', {
                  source: translatedView.historical.dataSourceSummary,
                  range: translatedView.historical.dateRangeText,
                  updatedAt: translatedView.historical.generatedAt,
                })}
              </span>
              {translatedView.historical.isStale && (
                <span
                  title={t('dataBanner.staleHint')}
                  className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-200"
                >
                  {t('dataBanner.staleBadge', {
                    updatedAt: translatedView.historical.generatedAt,
                  })}
                </span>
              )}
            </div>
            {snapshot.history.missingOrShortHoldings.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-amber-300">
                  {t('dataBanner.missingSummary', {
                    count: snapshot.history.missingOrShortHoldings.length,
                    pct: formatPct(1 - snapshot.history.coveredHoldingsWeight),
                  })}
                </span>
                <button
                  type="button"
                  onClick={handleRetryQuotes}
                  disabled={isRetryingQuotes}
                  className="inline-flex items-center gap-1 rounded border border-line bg-base px-2.5 py-1 text-[11px] text-sky-300 hover:border-sky-500/40"
                >
                  <RefreshCw size={11} className={isRetryingQuotes ? 'animate-spin' : ''} />
                  {isRetryingQuotes ? t('dataBanner.retrying') : t('dataBanner.retryFetch')}
                </button>
              </div>
            )}
          </div>
        )}

        <PortfolioOverview snapshot={snapshot} editing={editing} onToggle={() => setEditing(!editing)}
          presetName={selectedPresetId ? pick(PRESET_I18N[selectedPresetId]?.name) : undefined} />

        <section hidden={!editing} id="holdings-editor" className="mb-6 rounded-xl border border-line bg-card p-4 sm:p-5">
          {fxError && <p role="alert" className="mb-3 text-sm text-amber-300">{t('overview.fxError')}</p>}
          {/* 示例组合 */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-medium uppercase tracking-wider text-slate-500">
              {t('picker.presetsLabel')}
            </span>
            {presets.map((p) => {
              const pI18n = PRESET_I18N[p.id];
              const pName = pI18n ? pick(pI18n.name) : p.name;
              const pTag = pI18n ? pick(pI18n.tag) : p.tag;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => loadPreset(p.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all ${
                    selectedPresetId === p.id
                      ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                      : 'border-line bg-base text-slate-300 hover:border-sky-500/40 hover:text-sky-300'
                  }`}
                >
                  {pName}
                  <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300">
                    {pTag}
                  </span>
                </button>
              );
            })}

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowDataModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/20"
              >
                <Plus size={13} />
                {t('picker.dataManageBtn')}
              </button>
              <button
                type="button"
                onClick={() => setShowEtfModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/20"
              >
                <Layers size={13} />
                {t('picker.etfImportBtn')}
              </button>
            </div>
          </div>

          {selectedPresetId && PRESET_I18N[selectedPresetId] && (
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              {pick(PRESET_I18N[selectedPresetId].description)}
            </p>
          )}

          {/* 本位币、金额口径与 ETF 穿透视角栏 */}
          <div className="mt-3.5 grid gap-2.5 rounded-lg border border-line bg-base p-3 text-xs lg:grid-cols-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="shrink-0 text-slate-400">{t('picker.baseCurrencyLabel')}:</span>
              <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-line bg-card">
                {BASE_CURRENCIES.map((ccy) => (
                  <button
                    key={ccy}
                    type="button"
                    disabled={!ready}
                    aria-pressed={baseCurrency === ccy}
                    onClick={() => changeBasis({ ...basis, base: ccy })}
                    className={`px-2 py-1 text-[11px] font-semibold ${
                      baseCurrency === ccy
                        ? 'bg-sky-500/20 text-sky-200'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {ccy}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-slate-400">{t('picker.currencyModeLabel')}:</span>
              <select
                aria-label={t('picker.currencyModeLabel')}
                value={inputCurrencyMode}
                disabled={!ready}
                onChange={e => changeBasis({ ...basis, mode: e.target.value as MoneyBasis['mode'] })}
                className="w-full min-w-0 max-w-full flex-1 truncate rounded-md border border-line bg-card px-2 py-1 text-xs text-slate-200"
              >
                <option value="unified_base">{t('picker.currencyModeUnified')}</option>
                <option value="native_asset_currency">{t('picker.currencyModeNative')}</option>
              </select>
            </div>

            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-slate-400">{t('picker.viewModeLabel')}:</span>
              <select
                aria-label={t('picker.viewModeLabel')}
                value={portfolioViewMode}
                onChange={(e) =>
                  setPortfolioViewMode(e.target.value as 'instrument' | 'look_through')
                }
                className="w-full min-w-0 max-w-full flex-1 truncate rounded-md border border-line bg-card px-2 py-1 text-xs text-slate-200"
              >
                <option value="instrument">{t('picker.viewInstrument')}</option>
                <option value="look_through">{t('picker.viewLookThrough')}</option>
              </select>
            </div>
          </div>

          {/* 搜索添加栏 */}
          <div className="mt-3.5">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search
                  size={16}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  value={query}
                  onFocus={() => setShowPicker(true)}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setShowPicker(true);
                  }}
                  placeholder={t('picker.searchPlaceholder')}
                  className="w-full rounded-lg border border-line bg-base py-2.5 pl-10 pr-8 text-sm text-white placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
                />
                {showPicker && (
                  <button
                    type="button"
                    onClick={() => setShowPicker(false)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300"
                    aria-label={t('modals.closeAria')}
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={resetEqual}
                  disabled={editorRows.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-base px-3.5 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-sky-500/40 hover:text-sky-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <RotateCcw size={13} />
                  {t('picker.resetEqual')}
                </button>
                <button
                  type="button"
                  onClick={clearAll}
                  disabled={editorRows.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-base px-3.5 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:border-rose-500/40 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 size={13} />
                  {t('picker.clearAll')}
                </button>
              </div>
            </div>

            {showPicker && (
              <div className="mt-3 rounded-lg border border-line bg-base p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  {MARKET_GROUPS.map((g) => (
                    <span
                      key={g}
                      className={`rounded border px-1.5 py-0.5 text-[10px] ${marketBadgeColor(g)}`}
                    >
                      {getLocalizedMarketGroup(g, lang)}
                    </span>
                  ))}
                  <span className="ml-auto text-[11px] text-slate-400">
                    {t('picker.selectedCount', {
                      count: editorRows.length,
                      max: MAX_ASSETS,
                      active: portfolio.activeHoldings.length,
                    })}
                  </span>
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {searchResults.length === 0 && (
                    <p className="py-4 text-center text-xs text-slate-500">
                      {t('picker.noMatch', { query })}
                    </p>
                  )}
                  {searchResults.map(({ group, items }) => (
                    <div key={group} className="mb-2">
                      <div className="mb-1 flex items-center gap-2">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${marketBadgeColor(
                            group,
                          )}`}
                        >
                          {getLocalizedMarketGroup(group, lang)}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {t('picker.countUnit', { count: items.length })}
                        </span>
                        <div className="h-px flex-1 bg-line" />
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                        {items.map((rec) => {
                          const isSel = editorRows.some((r) => r.ticker === rec.ticker);
                          const disabled = !isSel && editorRows.length >= MAX_ASSETS;
                          const stockName = pick(rec.name);
                          const stockCamp = pick(rec.camp);
                          return (
                            <button
                              key={rec.internal_id}
                              type="button"
                              onClick={() => toggleAsset(rec.ticker)}
                              disabled={disabled}
                              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                                isSel
                                  ? 'border-sky-500/50 bg-sky-500/10 text-sky-200'
                                  : disabled
                                    ? 'cursor-not-allowed border-line bg-card/50 text-slate-600'
                                    : 'border-line bg-card text-slate-300 hover:border-slate-600'
                              }`}
                            >
                              <span className="min-w-0 truncate">
                                {stockName} <span className="text-slate-500">{rec.ticker}</span>
                              </span>
                              <span className="flex shrink-0 items-center gap-1">
                                <span className="hidden rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400 xl:inline">
                                  {stockCamp}
                                </span>
                                {isSel ? (
                                  <Check size={13} className="text-sky-400" />
                                ) : (
                                  <Plus size={13} />
                                )}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 校验错误与重复合并提示 */}
          {portfolio.invalidEntries.length > 0 && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200">
              <AlertTriangle size={14} className="shrink-0 text-rose-400" />
              <span>{t(portfolio.invalidEntries.some(e => e.reason === 'missing_fx_rate') ? 'overview.fxError' : 'picker.invalidNegative')}</span>
            </div>
          )}
          {portfolio.mergedDuplicateTickers.length > 0 && (
            <div className="mt-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-200">
              {t('picker.mergedDuplicates', {
                tickers: portfolio.mergedDuplicateTickers.join(', '),
              })}
            </div>
          )}

          {/* 持仓金额 / 比例编辑列表 */}
          {editorRows.length === 0 ? (
            <div className="mt-4 flex flex-col items-center justify-center rounded-lg border border-dashed border-line bg-base/60 px-4 py-9 text-center">
              <Search size={22} className="mb-2.5 text-slate-600" />
              <p className="text-sm font-medium text-slate-300">{t('picker.emptyTitle')}</p>
              <p className="mt-1 text-xs text-slate-500">{t('picker.emptyHint')}</p>
            </div>
          ) : (
            <div className="mt-4">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                  <Wallet size={13} className="text-sky-400" />
                  {t('picker.holdingsTitle', {
                    active: portfolio.activeHoldings.length,
                    totalCount: editorRows.length,
                  })}
                </span>

                <div className="inline-flex overflow-hidden rounded-lg border border-line">
                  <button
                    type="button"
                    aria-pressed={weightMode === 'amount'}
                    onClick={() => switchWeightMode('amount')}
                    className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      weightMode === 'amount'
                        ? 'bg-sky-500/20 text-sky-200'
                        : 'bg-base text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t('picker.modeAmount')}
                  </button>
                  <button
                    type="button"
                    disabled={!ready || portfolio.invalidEntries.length > 0}
                    aria-pressed={weightMode === 'percent'}
                    onClick={() => switchWeightMode('percent')}
                    className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      weightMode === 'percent'
                        ? 'bg-sky-500/20 text-sky-200'
                        : 'bg-base text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t('picker.modePercent')}
                  </button>
                </div>
              </div>

              {weightMode === 'percent' && (
                <div className="mb-2.5 flex flex-col justify-between gap-2 rounded-lg border border-line bg-base px-3.5 py-2 text-xs sm:flex-row sm:items-center">
                  <div>
                    <span className="font-semibold text-slate-200">
                      {t('picker.percentSumBar', {
                        sum: percentDraftSum.toFixed(1),
                        rem: (100 - percentDraftSum).toFixed(1),
                      })}
                    </span>
                    {Math.abs(percentDraftSum - 100) > 0.05 && (
                      <p className="mt-0.5 text-[11px] text-amber-300">
                        {t('picker.percentHintNot100')}
                      </p>
                    )}
                  </div>
                  {Math.abs(percentDraftSum - 100) > 0.05 && percentDraftSum > 0 && (
                    <button
                      type="button"
                      onClick={normalizePercentInputsTo100}
                      className="shrink-0 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                    >
                      {t('picker.normalize100')}
                    </button>
                  )}
                </div>
              )}

              <div className="grid gap-2 lg:grid-cols-2">
                {editorRows.map((row) => {
                  const catAsset: Asset | null = byTicker.get(row.ticker) ?? null;
                  const customEtf = customEtfs[row.ticker];
                  const activeItem = portfolio.activeHoldings.find((h) => h.ticker === row.ticker);
                  const isZero = row.numericAmount === 0;
                  const isInvalid = !Number.isFinite(row.numericAmount) || row.numericAmount < 0;
                  const stockName = customEtf
                    ? pick(customEtf.name)
                    : getLocalizedStockField(row.ticker, 'name', catAsset?.name ?? row.ticker, lang);
                  const stockMarket = customEtf
                    ? 'ETF'
                    : getLocalizedStockField(row.ticker, 'market', catAsset?.market ?? 'US', lang);

                  return (
                    <div
                      key={row.rowId}
                      className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border px-3 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] ${
                        isInvalid
                          ? 'border-rose-500/60 bg-rose-500/10'
                          : isZero
                            ? 'border-dashed border-line bg-base/40 opacity-75'
                            : 'border-line bg-base'
                      }`}
                    >
                      <span
                        className={`shrink-0 rounded border px-1 py-0.5 text-[10px] ${marketBadgeColor(
                          stockMarket,
                        )}`}
                      >
                        {stockMarket}
                      </span>
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => setSelectedNode(row.ticker)}
                          className="max-w-full truncate text-left text-sm font-medium text-slate-200 hover:text-sky-300"
                        >
                          {stockName}
                          <span className="ml-1 text-slate-500">{row.ticker}</span>
                        </button>
                        <div className="text-xs tabular-nums text-slate-400">
                          {isZero ? (
                            <span className="text-amber-300">{t('picker.zeroBadge')}</span>
                          ) : activeItem ? (
                            [t('picker.weightPct', { pct: formatPct(activeItem.weight, 2) }), baseCurrency, formatCurrencyAmount(activeItem.baseValue, baseCurrency)].join('  ')
                          ) : (
                            '—'
                          )}
                        </div>
                      </div>

                      <div className="col-span-3 row-start-2 flex items-center justify-end gap-2 sm:col-span-1 sm:col-start-3 sm:row-start-1">
                        {weightMode === 'amount' && (
                          <span className="text-xs font-medium text-sky-300">{rowCurrency(row.ticker, basis)}</span>
                        )}
                        {weightMode === 'amount' ? (
                          <input
                            type="number"
                            step="any"
                            aria-label={row.ticker + ' ' + rowCurrency(row.ticker, basis)}
                            value={row.rawInput}
                            onChange={(e) => updateRowAmount(row.rowId, e.target.value)}
                            className="min-w-0 flex-1 tabular-nums sm:w-36 sm:flex-none rounded-md border border-line bg-card px-2 py-1.5 text-right text-xs text-white focus:border-sky-500/50 focus:outline-none"
                          />
                        ) : (
                          <div className="relative w-full sm:w-32">
                            <input
                              type="number"
                              step="any"
                              aria-label={row.ticker + ' %'}
                              value={percentDrafts[row.rowId] ?? '0'}
                              onChange={(e) => updateRowPercent(row.rowId, e.target.value)}
                              className="w-full rounded-md border border-line bg-card py-1.5 pl-2 pr-5 text-right text-xs text-white focus:border-sky-500/50 focus:outline-none"
                            />
                            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400">
                              %
                            </span>
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => removeRow(row.rowId, row.ticker)}
                        className="col-start-3 row-start-1 p-1.5 text-slate-400 transition-colors hover:text-rose-400 sm:col-start-4"
                        aria-label={t('picker.removeAria', { name: stockName })}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>

              {portfolio.activeHoldings.length === 0 && !portfolio.invalidEntries.length ? (
                <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                  <strong>{t('picker.allZeroTitle')}</strong>：{t('picker.allZeroHint')}
                </div>
              ) : (
                <p className="mt-2.5 text-[11px] leading-relaxed text-slate-400">
                  {t('picker.fxHelperNote', {
                    currency: portfolio.baseCurrency,
                    total: formatCurrencyAmount(portfolio.totalBaseValue, portfolio.baseCurrency),
                  })}
                </p>
              )}
            </div>
          )}
        </section>

        {/* 2. 首屏可核查结论 + 情景选择器 + 三大可解释支柱（替代旧 0–100 总分） */}
        <section id="scenario" className="mb-6 scroll-mt-36 rounded-xl border border-line bg-card p-5">
          <div className="flex flex-col gap-3 border-b border-line pb-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Shield size={17} className="text-sky-400" />
              <span className="text-xs font-bold uppercase tracking-wider text-sky-300">
                {t('conclusion.eyebrow')}
              </span>
              <span className="rounded-full border border-line bg-base px-2.5 py-0.5 text-[11px] text-slate-300">
                {t('conclusion.horizonLabel', {
                  horizon: pick(activeScenarioEval.scenario.horizon),
                })}
              </span>
            </div>

            <div className="flex w-full min-w-0 flex-wrap items-center gap-2 lg:w-auto">
              <label htmlFor="scenario-picker" className="shrink-0 text-xs font-medium text-slate-300">
                {t('conclusion.scenarioPickerLabel')}
              </label>
              <select
                id="scenario-picker"
                value={snapshot.activeScenarioId}
                onChange={(e) => setScenarioId(e.target.value)}
                className="w-full min-w-0 max-w-full flex-auto truncate rounded-lg border border-sky-500/40 bg-base px-3 py-1.5 text-xs font-semibold text-sky-100 focus:border-sky-400 focus:outline-none sm:w-auto sm:max-w-md"
              >
                <optgroup label={t('conclusion.groupIndustry')}>
                  {industryScenarios.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {pick(sc.name)}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={t('conclusion.groupMacro')}>
                  {macroScenarios.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {pick(sc.name)}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          </div>

          {portfolio.activeHoldings.length > 0 && <ScenarioBreakdown snapshot={snapshot} />}
          <details className="mt-5 border-t border-line pt-4" open={portfolio.activeHoldings.length === 0}>
            <summary className="cursor-pointer text-sm font-medium text-sky-200">{t('overview.details')}</summary>
          <p className="mt-4 text-sm leading-relaxed text-slate-100 sm:text-base">
            {translatedView.headlineParagraph}
          </p>

          {portfolio.activeHoldings.length > 0 && (
            <div className="mt-3 grid gap-2 text-[11px] text-slate-400 md:grid-cols-2">
              <div>{t('conclusion.ceterisLabel', { text: pick(activeScenarioEval.scenario.ceteris_paribus) })}</div>
              <div>{t('conclusion.channelsLabel', { text: pick(activeScenarioEval.scenario.primary_channels) })}</div>
            </div>
          )}

          {/* 仓位覆盖率 vs 可核实纯营收口径业务敞口对照条 */}
          {portfolio.activeHoldings.length > 0 && activeScenarioEval.revenueExposureAudit && (
            <div className="mt-4 rounded-lg border border-line bg-base p-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-200">
                  {t('conclusion.revenueAuditTitle')}
                </span>
                <span className="text-[11px] text-slate-400">
                  {t('conclusion.evidenceSummaryLabel', {
                    text: translatedView.evidenceMixSummary,
                  })}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">
                    {t('conclusion.positionCoverageLabel')}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-white">
                    {formatPct(activeScenarioEval.revenueExposureAudit.matchedPositionWeight)}% (
                    {formatCurrencyAmount(
                      activeScenarioEval.revenueExposureAudit.matchedPositionAmount,
                      portfolio.baseCurrency,
                    )}
                    )
                  </div>
                </div>
                <div className="rounded border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">
                    {t('conclusion.verifiedRevLabel')}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-sky-300">
                    ≥ {formatPct(activeScenarioEval.revenueExposureAudit.verifiedRevenueExposureWeight)}% (
                    {formatCurrencyAmount(
                      activeScenarioEval.revenueExposureAudit.verifiedRevenueExposureAmount,
                      portfolio.baseCurrency,
                    )}
                    )
                  </div>
                </div>
                <div className="rounded border border-line bg-card px-3 py-2">
                  <div className="text-[11px] text-slate-400">
                    {t('conclusion.unverifiedGapLabel')}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-amber-300">
                    {formatPct(activeScenarioEval.revenueExposureAudit.unverifiedMatchedPositionWeight)}%
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 三大可解释结果支柱 */}
          {portfolio.activeHoldings.length > 0 && (
            <div className="mt-5 grid gap-4 lg:grid-cols-3">
              {/* 支柱 1：资金集中度 */}
              <div className="rounded-xl border border-line bg-base p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  {t('pillars.concTitle')}
                </h3>
                <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">{t('pillars.concTop1')}</div>
                    <div className="mt-1 font-mono text-base font-bold text-white">
                      {formatPct(portfolio.concentration.top1Weight)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">{t('pillars.concTop3')}</div>
                    <div className="mt-1 font-mono text-base font-bold text-white">
                      {formatPct(portfolio.concentration.top3Weight)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">{t('pillars.concEffN')}</div>
                    <div className="mt-1 font-mono text-base font-bold text-sky-300">
                      {portfolio.concentration.effectiveHoldingsN.toFixed(2)}
                    </div>
                  </div>
                </div>

                {portfolio.lookThrough.penetratedEtfs.length > 0 && (
                  <div className="mt-2.5 rounded border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
                    {t('pillars.concLookThroughN', {
                      n: portfolio.lookThrough.concentrationAfterLookThrough.effectiveHoldingsN.toFixed(
                        2,
                      ),
                      top1: formatPct(
                        portfolio.lookThrough.concentrationAfterLookThrough.top1Weight,
                      ),
                    })}
                  </div>
                )}

                <p className="mt-2.5 text-[11px] leading-relaxed text-slate-400">
                  {t('pillars.concNote')}
                </p>
                {hasAnyEtfWrapper && (
                  <p className="mt-1.5 text-[11px] text-amber-300/90">{t('pillars.concEtfNote')}</p>
                )}
              </div>

              {/* 支柱 2：情景共同风险（四分类恒等于 100%） */}
              <div className="rounded-xl border border-line bg-base p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  {t('pillars.riskTitle')}
                </h3>

                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[11px] text-slate-400">{t('pillars.bucketPressured')}</div>
                    <div className="mt-0.5 font-mono font-bold text-white">
                      {formatPct(activeScenarioEval.buckets.pressured.weight)}%
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {formatCurrencyAmount(
                        activeScenarioEval.buckets.pressured.amount,
                        portfolio.baseCurrency,
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[11px] text-slate-400">{t('pillars.bucketBenefited')}</div>
                    <div className="mt-0.5 font-mono font-bold text-white">
                      {formatPct(activeScenarioEval.buckets.benefited.weight)}%
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {formatCurrencyAmount(
                        activeScenarioEval.buckets.benefited.amount,
                        portfolio.baseCurrency,
                      )}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[11px] text-slate-400">{t('pillars.bucketLimited')}</div>
                    <div className="mt-0.5 font-mono font-bold text-slate-200">
                      {formatPct(activeScenarioEval.buckets.limited.weight)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[11px] text-slate-400">{t('pillars.bucketUnknown')}</div>
                    <div className="mt-0.5 font-mono font-bold text-amber-300">
                      {formatPct(activeScenarioEval.buckets.unknown.weight)}%
                    </div>
                  </div>
                </div>

                <div className="mt-3">
                  <div className="text-[11px] text-slate-400">{t('pillars.topSharedLabel')}</div>
                  {rankedRisks.topSharedScenarios.length === 0 ? (
                    <p className="mt-1 text-[11px] text-slate-500">{t('pillars.noSharedScenario')}</p>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {rankedRisks.topSharedScenarios.slice(0, 3).map((ev) => (
                        <button
                          key={ev.scenario.id}
                          type="button"
                          onClick={() => setScenarioId(ev.scenario.id)}
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                            ev.scenario.id === snapshot.activeScenarioId
                              ? 'border-sky-500/60 bg-sky-500/20 text-sky-100'
                              : 'border-line bg-card text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          {pick(ev.scenario.short_name)} · {formatPct(ev.buckets.pressured.weight)}%
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {rankedRisks.singleStockConcentrationRisks.length > 0 && (
                  <div className="mt-2.5 border-t border-line pt-2 text-[11px] text-amber-200/90">
                    <span>{t('pillars.singleHeavyLabel')}</span>{' '}
                    {rankedRisks.singleStockConcentrationRisks
                      .map((h) => `${h.ticker} (${formatPct(h.weight)}%)`)
                      .join(', ')}
                  </div>
                )}
              </div>

              {/* 支柱 3：历史行情独立检验概览 */}
              <div className="rounded-xl border border-line bg-base p-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  {t('pillars.histTitle')}
                </h3>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">{t('pillars.histWindow')}</div>
                    <div className="mt-1 font-semibold text-white">
                      {translatedView.historical.windowLabel}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">{t('pillars.histCoverage')}</div>
                    <div className="mt-1 font-mono font-bold text-sky-300">
                      {formatPct(snapshot.history.coveredHoldingsWeight)}%
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">{t('pillars.histPairsFlagged')}</div>
                    <div className="mt-1 font-mono font-bold text-white">
                      {translatedView.historical.coMovementAlerts.length}
                    </div>
                  </div>
                  <div className="rounded-lg border border-line bg-card p-2.5">
                    <div className="text-[10px] text-slate-400">
                      {t('pillars.histSubperiodDrawdown')}
                    </div>
                    <div className="mt-1 font-mono font-bold text-white">
                      {snapshot.history.subperiodStats.status === 'ok'
                        ? `${((snapshot.history.subperiodStats.maxDrawdown ?? 0) * 100).toFixed(1)}%`
                        : '—'}
                    </div>
                  </div>
                </div>
                <p className="mt-2.5 text-[11px] leading-relaxed text-slate-400">
                  {t('pillars.histNote')}
                </p>
              </div>
            </div>
          )}
          </details>
        </section>

        <RiskContribution view={translatedView.risk} windowWeeks={windowWeeks} onWindow={setWindowWeeks} />

        {/* 3. 左栏（表面分布 + 这些公司靠什么赚钱驱动矩阵） vs 右栏（传导图谱 + 个股抽屉） */}
        <section id="network" className="mb-6 grid scroll-mt-36 gap-4 lg:grid-cols-2">
          {/* 左栏 */}
          <div className="flex min-w-0 flex-col rounded-xl border border-line bg-card p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  {t('comparison.leftTitle')}
                </h2>
                <p className="mt-1 text-xs text-slate-400">{t('comparison.leftSubtitle')}</p>
              </div>

              <div className="inline-flex overflow-hidden rounded-lg border border-line bg-base">
                <button
                  type="button"
                  aria-pressed={leftTab === 'distribution'}
                  onClick={() => setLeftTab('distribution')}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                    leftTab === 'distribution'
                      ? 'bg-sky-500/20 text-sky-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t('comparison.tabDistribution')}
                </button>
                <button
                  type="button"
                  aria-pressed={leftTab === 'drivers'}
                  onClick={() => setLeftTab('drivers')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium transition-colors ${
                    leftTab === 'drivers'
                      ? 'bg-sky-500/20 text-sky-200'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <BarChart3 size={12} />
                  {t('comparison.tabDrivers')}
                </button>
              </div>
            </div>

            {portfolio.activeHoldings.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-slate-600">
                {t('comparison.emptyHoldings')}
              </div>
            ) : leftTab === 'distribution' ? (
              <div className="mt-4 flex-1">
                {portfolioViewMode === 'look_through' && (
                  <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-[11px] text-sky-200">
                    <Layers size={11} />
                    {t('comparison.lookThroughActiveBadge')}
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-[1fr,auto] sm:items-center">
                  <div style={{ height: 220 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={sectorData}
                          dataKey="value"
                          nameKey="name"
                          innerRadius={52}
                          outerRadius={86}
                          paddingAngle={3}
                          stroke="#0B0F19"
                        >
                          {sectorData.map((_, i) => (
                            <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          formatter={(value, name) => {
                            const total = sectorData.reduce((s, d) => s + d.value, 0);
                            const pct =
                              total > 0 ? ((Number(value) / total) * 100).toFixed(1) : '0';
                            return [
                              `${pct}% (${formatCurrencyAmount(Number(value), portfolio.baseCurrency)})`,
                              name,
                            ];
                          }}
                          contentStyle={{
                            background: '#0B0F19',
                            border: '1px solid #1F2937',
                            borderRadius: 8,
                            fontSize: 12,
                          }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="mb-1 font-medium text-slate-300">
                      {t('comparison.sectorBreakdown')}
                    </div>
                    {sectorData.map((s, i) => {
                      const total = sectorData.reduce((acc, d) => acc + d.value, 0);
                      const pct = total > 0 ? (s.value / total) * 100 : 0;
                      return (
                        <div key={s.name} className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-sm"
                            style={{ background: PIE_COLORS[i % PIE_COLORS.length] }}
                          />
                          <span className="text-slate-300">{s.name}</span>
                          <span className="text-slate-500">{pct.toFixed(1)}%</span>
                        </div>
                      );
                    })}

                    <div className="mb-1 mt-3 border-t border-line pt-3 font-medium text-slate-300">
                      {t('comparison.marketBreakdown')}
                    </div>
                    {marketData.map((m) => {
                      const total = marketData.reduce((acc, d) => acc + d.value, 0);
                      const pct = total > 0 ? (m.value / total) * 100 : 0;
                      return (
                        <div key={m.name} className="flex items-center gap-2">
                          <span className="text-slate-300">{m.name}</span>
                          <span className="text-slate-500">{pct.toFixed(1)}%</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {portfolioViewMode === 'look_through' &&
                  portfolio.lookThrough.penetratedHoldings.length > 0 && (
                    <div className="mt-4 rounded-lg border border-line bg-base p-3 text-xs">
                      <div className="mb-1.5 font-semibold text-slate-200">
                        {t('picker.viewLookThrough')}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {portfolio.lookThrough.penetratedHoldings.map((ph) => (
                          <span
                            key={ph.ticker}
                            className={`rounded border px-2 py-0.5 text-[11px] ${
                              ph.isUndisclosedRemainder
                                ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                                : 'border-line bg-card text-slate-200'
                            }`}
                          >
                            {pick(ph.displayName)} ({formatPct(ph.weight)}%)
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                <div className="mt-4 rounded-lg border border-line bg-base px-4 py-3 text-xs leading-relaxed text-slate-400">
                  {t('comparison.leftFooter')}
                </div>
              </div>
            ) : (
              /* 「这些公司靠什么赚钱」可展开业务分部与驱动因素矩阵（点击驱动列筛选关联公司） */
              <div className="mt-4 flex-1 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span className="flex items-center gap-1">
                    <Filter size={12} className="text-sky-400" />
                    {t('comparison.driverFilterHint')}
                  </span>
                  {driverFilterId && (
                    <button
                      type="button"
                      onClick={() => setDriverFilterId(null)}
                      className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-sky-200"
                    >
                      {t('comparison.clearDriverFilter', {
                        driver: pick(FACTOR_I18N[driverFilterId]?.name) || driverFilterId,
                      })}
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-lg border border-line bg-base">
                  <table className="w-full min-w-[600px] text-xs">
                    <thead>
                      <tr className="border-b border-line bg-[#0E1422] text-left text-slate-400">
                        <th className="px-3 py-2 font-medium">{t('comparison.colCompany')}</th>
                        <th className="px-3 py-2 font-medium">{t('comparison.colMainSegments')}</th>
                        {FACTOR_IDS.slice(0, 6).map((fId) => {
                          const active = driverFilterId === fId;
                          const label = FACTOR_I18N[fId] ? pick(FACTOR_I18N[fId].name) : fId;
                          return (
                            <th key={fId} className="px-1.5 py-2 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setDriverFilterId((prev) => (prev === fId ? null : fId))
                                }
                                className={`rounded px-1.5 py-1 text-[10px] font-semibold transition-colors ${
                                  active
                                    ? 'bg-sky-500/30 text-sky-100 ring-1 ring-sky-400'
                                    : 'text-slate-300 hover:bg-white/5'
                                }`}
                              >
                                {label.slice(0, 8)}
                              </button>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDriverHoldings.map((h) => {
                        const segs = ECONOMIC_KNOWLEDGE.segments_by_ticker[h.ticker] ?? [];
                        const hasProfit = segs.some((s) => s.accounting_basis === 'profit');
                        const sName = getLocalizedStockField(
                          h.ticker,
                          'name',
                          h.asset?.name ?? h.ticker,
                          lang,
                        );
                        return (
                          <tr key={h.ticker} className="border-b border-line/60 align-top">
                            <td className="px-3 py-2.5">
                              <button
                                type="button"
                                onClick={() => setSelectedNode(h.ticker)}
                                className="text-left font-semibold text-slate-100 hover:text-sky-300"
                              >
                                {sName}
                              </button>
                              <div className="text-[10px] text-slate-400">
                                {h.ticker} · {formatPct(h.weight)}%
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              {segs.length === 0 ? (
                                <span className="text-amber-300">
                                  {t('evidence.insufficient_data')}
                                </span>
                              ) : (
                                <div className="space-y-1">
                                  {segs.slice(0, 2).map((sg) => (
                                    <div key={sg.id} className="text-[11px] text-slate-300">
                                      {pick(sg.name)} ({Math.round(sg.share * 100)}%)
                                    </div>
                                  ))}
                                  <div className="flex flex-wrap gap-1 text-[10px]">
                                    <span
                                      className={`rounded px-1.5 py-0.2 ${
                                        hasProfit
                                          ? 'bg-amber-500/15 text-amber-200'
                                          : 'bg-white/5 text-slate-400'
                                      }`}
                                    >
                                      {hasProfit
                                        ? t('comparison.basisProfit')
                                        : t('comparison.basisRevenue')}
                                    </span>
                                    <span className="rounded bg-white/5 px-1.5 py-0.2 text-slate-400">
                                      {segs[0].period}
                                    </span>
                                  </div>
                                </div>
                              )}
                            </td>
                            {FACTOR_IDS.slice(0, 6).map((fId) => {
                              const val = h.asset?.factors[fId];
                              const display =
                                val === undefined || val === 0
                                  ? '?'
                                  : val === 2
                                    ? '↑↑'
                                    : val === 1
                                      ? '↑'
                                      : val === -2
                                        ? '↓↓'
                                        : '↓';
                              const cls =
                                val === undefined || val === 0
                                  ? 'text-slate-600'
                                  : val > 0
                                    ? palette.drawerPosText
                                    : palette.drawerNegText;
                              return (
                                <td
                                  key={fId}
                                  className={`px-1.5 py-2.5 text-center font-mono text-xs font-bold ${cls}`}
                                >
                                  {display}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* 右栏：经济关系与共同驱动拓扑图谱 */}
          <div className="flex min-w-0 flex-col rounded-xl border border-line bg-card">
            <div className="p-5 pb-0">
              <h2 className="text-base font-semibold text-slate-100">
                {t('comparison.rightTitle')}
              </h2>
              <p className="mt-1 text-xs text-slate-400">{t('comparison.rightSubtitle')}</p>
            </div>
            {portfolio.activeHoldings.length === 0 ? (
              <div className="flex h-72 items-center justify-center text-sm text-slate-600">
                {t('comparison.emptyHoldings')}
              </div>
            ) : (
              <div className="flex-1">
                <RelationGraph
                  activeHoldings={portfolio.activeHoldings}
                  pairGroups={snapshot.relations.groupedByPair}
                  derivedDriverClues={snapshot.derivedDriverClues}
                  scenarioBucketsByTicker={scenarioBucketsByTicker}
                  selectedTicker={selectedNode}
                  onSelectTicker={(tk) => setSelectedNode((prev) => (prev === tk ? null : tk))}
                />
              </div>
            )}
            {selectedNode && (
              <AssetDrawer
                ticker={selectedNode}
                asset={byTicker.get(selectedNode) ?? null}
                scenarioImpact={selectedNodeImpact}
                activeScenarioName={pick(activeScenarioEval.scenario.name)}
                activeRelations={snapshot.relations.allRelations}
                onClose={() => setSelectedNode(null)}
              />
            )}
          </div>
        </section>

        {/* 4. 独立历史行情验证（热力图 + 区间回撤 + 剔除自我重叠的主题雷达） */}
        <div id="history" className="scroll-mt-36" />
        <HiddenCorrelationXRay
          activeHoldings={portfolio.activeHoldings}
          analysis={translatedView.historical}
          subperiodStats={snapshot.history.subperiodStats}
          returnCurrencyBasis={snapshot.history.returnCurrencyBasis}
          baseCurrency={portfolio.baseCurrency}
          useBaseCurrencyReturns={useBaseCurrencyReturns}
          onToggleBaseCurrencyReturns={setUseBaseCurrencyReturns}
          windowWeeks={windowWeeks}
          onChangeWindow={setWindowWeeks}
          onSelectAsset={(tk) => setSelectedNode(tk)}
        />

        <ThemeExposureRadar
          activeHoldings={portfolio.activeHoldings}
          cohortCoverageWeight={snapshot.history.portfolioCohortCoverageWeight}
          analysis={translatedView.historical}
        />

        {/* 5. 分情景单标的传导路径明细表 */}
        {portfolio.activeHoldings.length > 0 && (
          <section className="mb-6 rounded-xl border border-line bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  {t('scenarios.title')} · {pick(activeScenarioEval.scenario.name)}
                </h2>
                <p className="mt-1 text-xs text-slate-400">{t('scenarios.subtitle')}</p>
              </div>
            </div>

            <div className="mt-4 overflow-x-auto rounded-lg border border-line bg-base">
              <table className="w-full min-w-[680px] text-xs">
                <thead>
                  <tr className="border-b border-line bg-[#0E1422] text-left text-slate-400">
                    <th className="px-3.5 py-2.5 font-medium">{t('scenarios.colHolding')}</th>
                    <th className="px-3.5 py-2.5 font-medium">{t('scenarios.colBucket')}</th>
                    <th className="px-3.5 py-2.5 font-medium">{t('scenarios.colChannel')}</th>
                    <th className="px-3.5 py-2.5 font-medium">{t('scenarios.colLag')}</th>
                    <th className="px-3.5 py-2.5 font-medium">{t('scenarios.colEvidence')}</th>
                    <th className="px-3.5 py-2.5 font-medium">{t('scenarios.colRationale')}</th>
                  </tr>
                </thead>
                <tbody>
                  {activeScenarioEval.holdings.map((item) => {
                    const cat = byTicker.get(item.ticker);
                    const sName = getLocalizedStockField(
                      item.ticker,
                      'name',
                      cat?.name ?? item.ticker,
                      lang,
                    );
                    const rowBg =
                      item.bucket === 'pressured'
                        ? palette.hurtRowBg
                        : item.bucket === 'benefited'
                          ? palette.gainRowBg
                          : '';
                    return (
                      <tr key={item.ticker} className={`border-b border-line/60 align-top ${rowBg}`}>
                        <td className="px-3.5 py-3">
                          <button
                            type="button"
                            onClick={() => setSelectedNode(item.ticker)}
                            className="text-left font-semibold text-slate-100 hover:text-sky-300"
                          >
                            {sName}
                          </button>
                          <div className="text-[11px] text-slate-400">
                            {item.ticker} · {formatPct(item.weight)}% (
                            {formatCurrencyAmount(item.baseValue, portfolio.baseCurrency)})
                          </div>
                        </td>
                        <td className="px-3.5 py-3">{renderBucketBadge(item.bucket)}</td>
                        <td className="px-3.5 py-3 text-slate-300">
                          {t(`channels.${item.firstChannel}`)}
                        </td>
                        <td className="px-3.5 py-3 text-slate-300">{pick(item.lag)}</td>
                        <td className="px-3.5 py-3">
                          <span className="rounded border border-line bg-card px-2 py-0.5 text-[10px] text-slate-300">
                            {t(`evidence.${item.evidenceType}`)}
                          </span>
                        </td>
                        <td className="max-w-md px-3.5 py-3 leading-relaxed text-slate-200">
                          <div>{pick(item.rationale)}</div>
                          {item.opposingRationale && (
                            <div className="mt-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
                              {pick(item.opposingRationale)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* 6. 可撤销的模拟调仓（替代旧固定对冲解药推荐） */}
        <div id="trade" className="scroll-mt-36" />
        {ready && <TradeSimulator
          currentEntries={rawHoldingInputs}
          activeHoldings={portfolio.activeHoldings}
          totalBaseValue={portfolio.totalBaseValue}
          baseCurrency={portfolio.baseCurrency}
          diagnosticOptions={diagnosticOptions}
          canUndo={undoRows !== null}
          onApplyProposed={handleApplySimulatedTrade}
          onUndo={handleUndoTrade}
        />}

        {/* 7. 可展开计算口径、证据分级与边界说明 */}
        <section className="mb-6 rounded-xl border border-line bg-card">
          <button
            type="button"
            aria-expanded={showMethodology}
            onClick={() => setShowMethodology((v) => !v)}
            className="flex w-full items-center justify-between px-5 py-4 text-left text-sm font-medium text-slate-200 hover:text-white"
          >
            <span className="flex items-center gap-2">
              <BookOpen size={16} className="text-sky-400" />
              {t('methodology.toggleTitle')}
            </span>
            {showMethodology ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          {showMethodology && (
            <div className="grid gap-4 border-t border-line p-5 text-xs leading-relaxed text-slate-300 md:grid-cols-2">
              <div className="rounded-lg border border-line bg-base p-3.5">
                <h4 className="font-semibold text-slate-100">{t('methodology.item1Title')}</h4>
                <p className="mt-1 text-slate-400">{t('methodology.item1Body')}</p>
              </div>
              <div className="rounded-lg border border-line bg-base p-3.5">
                <h4 className="font-semibold text-slate-100">{t('methodology.item2Title')}</h4>
                <p className="mt-1 text-slate-400">{t('methodology.item2Body')}</p>
              </div>
              <div className="rounded-lg border border-line bg-base p-3.5">
                <h4 className="font-semibold text-slate-100">{t('methodology.item3Title')}</h4>
                <p className="mt-1 text-slate-400">{t('methodology.item3Body')}</p>
              </div>
              <div className="rounded-lg border border-line bg-base p-3.5">
                <h4 className="font-semibold text-slate-100">{t('methodology.item4Title')}</h4>
                <p className="mt-1 text-slate-400">{t('methodology.item4Body')}</p>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* 页脚 */}
      <footer className="border-t border-line py-6">
        <p className="mx-auto max-w-7xl px-4 text-xs leading-relaxed text-slate-500 sm:px-6">
          {t('footer.text', {
            disclaimer: DISCLAIMER_TEXT[lang],
            version: String(ECONOMIC_KNOWLEDGE.meta.schema_version ?? '1.0'),
            updatedAt: String(ECONOMIC_KNOWLEDGE.meta.generated_at ?? '2026-12-12'),
            assets: Object.keys(ECONOMIC_KNOWLEDGE.segments_by_ticker).length,
            relations: ECONOMIC_KNOWLEDGE.relations.length,
          })}
        </p>
      </footer>

      {/* 新增证券 & CSV 导入导出弹窗 */}
      {showDataModal && (
        <DataManagementModal
          onClose={() => setShowDataModal(false)}
          onSecurityAdded={(rec) => {
            if (!editorRows.some((r) => r.ticker === rec.ticker)) {
              toggleAsset(rec.ticker);
            }
            setHotDataTick((v) => v + 1);
          }}
          onDataMutated={() => {
            setHotDataTick((v) => v + 1);
            setDatasetTick((v) => v + 1);
          }}
        />
      )}

      {/* ETF 穿透与自定义成分 JSON 导入弹窗 */}
      {showEtfModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          onClick={() => setShowEtfModal(false)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-line bg-card p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <Layers size={17} className="text-sky-400" />
                {t('etfModal.title')}
              </h3>
              <button
                type="button"
                onClick={() => setShowEtfModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-200"
                aria-label={t('modals.closeAria')}
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-400">{t('etfModal.subtitle')}</p>

            <div className="mt-4 rounded-lg border border-line bg-base p-3.5 text-xs">
              <div className="font-semibold text-slate-200">{t('etfModal.builtInTitle')}</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {Object.values({
                  ...ECONOMIC_KNOWLEDGE.etf_disclosures,
                  ...customEtfs,
                }).map((d) => (
                  <span
                    key={d.ticker}
                    className="rounded border border-line bg-card px-2.5 py-1 text-[11px] text-slate-300"
                  >
                    <strong>{d.ticker}</strong> · {pick(d.asset_class)} ({d.as_of})
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={handleLoadLookThroughSample}
                className="mt-3 rounded-lg bg-sky-500/20 px-3.5 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/30"
              >
                {t('etfModal.loadSampleBtn')}
              </button>
            </div>

            <div className="mt-4">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                {t('etfModal.customJsonLabel')}
              </label>
              <textarea
                rows={9}
                value={etfJsonDraft}
                onChange={(e) => setEtfJsonDraft(e.target.value)}
                className="w-full rounded-lg border border-line bg-base p-3 font-mono text-xs text-slate-200 focus:border-sky-500/50 focus:outline-none"
              />
              {etfFeedback && (
                <p
                  className={`mt-2 text-xs ${
                    etfFeedback.ok ? 'text-emerald-300' : 'text-rose-300'
                  }`}
                >
                  {etfFeedback.msg}
                </p>
              )}
              <button
                type="button"
                onClick={handleRegisterCustomEtfJson}
                className="mt-3 rounded-lg border border-sky-500/40 bg-sky-500/15 px-4 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
              >
                {t('etfModal.applyJsonBtn')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 免责与方法说明弹窗 */}
      {showDisclaimer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setShowDisclaimer(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-line bg-card p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <FileText size={17} className="text-sky-400" />
                {t('modals.disclaimerTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setShowDisclaimer(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-200"
                aria-label={t('modals.closeAria')}
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-sm leading-relaxed text-slate-300">{DISCLAIMER_TEXT[lang]}</p>
            <p className="mt-3 text-xs leading-relaxed text-slate-400">
              {t('modals.disclaimerNote')}
            </p>
          </div>
        </div>
      )}

      {/* 复制结构化诊断摘要弹窗 */}
      {showSummary && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setShowSummary(false)}
        >
          <div
            className="w-full max-w-xl rounded-xl border border-line bg-card p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <Copy size={16} className="text-sky-400" />
                {t('modals.summaryTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setShowSummary(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-200"
                aria-label={t('modals.closeAria')}
              >
                <X size={16} />
              </button>
            </div>
            <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-base p-4 text-xs leading-relaxed text-slate-200">
              {translatedView.copiedSummaryText}
            </pre>
            <button
              type="button"
              onClick={copySummaryToClipboard}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500/20 py-2.5 text-sm font-medium text-sky-200 transition-colors hover:bg-sky-500/30"
            >
              {summaryCopied ? <Check size={15} /> : <Copy size={15} />}
              {summaryCopied ? t('modals.copiedButton') : t('modals.copyButton')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
