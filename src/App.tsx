import { useEffect, useMemo, useState } from 'react';
import {
  Shield,
  ScanSearch,
  Copy,
  Check,
  Search,
  X,
  Plus,
  Zap,
  AlertTriangle,
  FileText,
  RotateCcw,
  Trash2,
  Wallet,
} from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import RelationGraph from '@/components/RelationGraph';
import AssetDrawer from '@/components/AssetDrawer';
import HiddenCorrelationXRay from '@/components/HiddenCorrelationXRay';
import ThemeExposureRadar from '@/components/ThemeExposureRadar';
import {
  assets,
  factors,
  presets,
  meta,
  type Asset,
} from '@/data/portfolioData';
import {
  buildRelations,
  diagnose,
  checkFxExposure,
  applyShock,
  recommendRemedies,
  marketBadgeColor,
} from '@/lib/analysis';
import {
  ensureHotStocksLoaded,
  type RollingWindowWeeks,
} from '@/services/data_loader';
import { buildTranslatedPortfolioAnalysis } from '@/presenters/text_translator';

const PIE_COLORS = ['#38BDF8', '#34D399', '#F59E0B', '#F472B6', '#A78BFA', '#F87171', '#64748B', '#E879F9', '#4ADE80', '#FB923C'];

const MARKET_GROUPS = ['美股', 'A股', '日股', '港股', '全球对冲'];

const groupAssets = (q: string) => {
  const query = q.trim().toLowerCase();
  const filtered = query
    ? assets.filter(
        (a) =>
          a.name.toLowerCase().includes(query) ||
          a.ticker.toLowerCase().includes(query) ||
          a.market.toLowerCase().includes(query) ||
          a.true_camp.toLowerCase().includes(query),
      )
    : assets;
  return MARKET_GROUPS.map((g) => ({
    group: g,
    items: filtered.filter((a) => a.market.startsWith(g)),
  })).filter((g) => g.items.length > 0);
};

export default function App() {
  const [selected, setSelected] = useState<Asset[]>([]);
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [weightMode, setWeightMode] = useState<'amount' | 'percent'>('amount');
  const [query, setQuery] = useState('');
  const [showPicker, setShowPicker] = useState(true);
  const [shockId, setShockId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showDisclaimer, setShowDisclaimer] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [summaryCopied, setSummaryCopied] = useState(false);
  const [windowWeeks, setWindowWeeks] = useState<RollingWindowWeeks>(12);
  const [hotDataTick, setHotDataTick] = useState(0);

  const byTicker = useMemo(() => new Map(assets.map((a) => [a.ticker, a])), []);

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);

  const DEFAULT_AMOUNT = 10000;
  const MAX_ASSETS = 12;

  const equalAmounts = (tickers: string[]) =>
    Object.fromEntries(tickers.map((t) => [t, DEFAULT_AMOUNT]));

  const loadPreset = (id: string) => {
    const preset = presets.find((p) => p.id === id);
    if (!preset) return;
    setSelectedPresetId(id);
    const next = preset.tickers.map((t) => byTicker.get(t)!).filter(Boolean);
    setSelected(next);
    setAmounts(equalAmounts(next.map((a) => a.ticker)));
    setShockId(null);
    setSelectedNode(null);
  };

  // 默认加载第一个预设
  useEffect(() => {
    loadPreset(presets[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleAsset = (asset: Asset) => {
    setSelected((prev) => {
      const exists = prev.some((a) => a.ticker === asset.ticker);
      if (exists) return prev.filter((a) => a.ticker !== asset.ticker);
      if (prev.length >= MAX_ASSETS) return prev;
      return [...prev, asset];
    });
    setAmounts((prev) => {
      if (prev[asset.ticker]) {
        const next = { ...prev };
        delete next[asset.ticker];
        return next;
      }
      return { ...prev, [asset.ticker]: DEFAULT_AMOUNT };
    });
    setSelectedPresetId(null);
  };

  const removeAsset = (ticker: string) => {
    setSelected((prev) => prev.filter((a) => a.ticker !== ticker));
    setAmounts((prev) => {
      const next = { ...prev };
      delete next[ticker];
      return next;
    });
    if (selectedNode === ticker) setSelectedNode(null);
  };

  const resetEqual = () => setAmounts(equalAmounts(selected.map((a) => a.ticker)));

  const clearAll = () => {
    setSelected([]);
    setAmounts({});
    setSelectedPresetId(null);
    setSelectedNode(null);
    setShockId(null);
  };

  const setAmount = (ticker: string, value: number) => {
    setAmounts((prev) => ({ ...prev, [ticker]: Math.max(0, value || 0) }));
    setSelectedPresetId(null);
  };

  const totalAmount = selected.reduce((s, a) => s + (amounts[a.ticker] ?? 0), 0);
  const weightOf = (ticker: string) =>
    totalAmount > 0 ? ((amounts[ticker] ?? 0) / totalAmount) * 100 : 0;

  const diagnosis = useMemo(() => diagnose(selected, amounts), [selected, amounts]);
  const fxWarning = useMemo(() => checkFxExposure(selected, amounts), [selected, amounts]);
  const lines = useMemo(() => buildRelations(selected), [selected]);
  const shockRows = useMemo(() => applyShock(selected, shockId), [selected, shockId]);
  const shockStates = useMemo(
    () => Object.fromEntries(shockRows.map((r) => [r.asset.ticker, r.direction])),
    [shockRows],
  );
  const remedies = useMemo(() => recommendRemedies(selected, shockId), [selected, shockId]);

  // 热数据按需加载：若持仓包含未在离线冷数据池中的标的，仅拉取该单只标的行情
  useEffect(() => {
    let cancelled = false;
    const tickers = selected.map((a) => a.ticker);
    ensureHotStocksLoaded(tickers).then((updated) => {
      if (!cancelled && updated) {
        setHotDataTick((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  // 调用翻译层输出完全“去统计学化”的前端分析视图模型
  const translatedAnalysis = useMemo(
    () => buildTranslatedPortfolioAnalysis(selected, amounts, windowWeeks),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selected, amounts, windowWeeks, hotDataTick],
  );

  const activeShock = factors.find((f) => f.id === shockId) ?? null;

  const sectorData = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of selected)
      map.set(a.gics_sector, (map.get(a.gics_sector) ?? 0) + (amounts[a.ticker] ?? 0));
    return [...map.entries()].map(([name, value]) => ({ name, value }));
  }, [selected, amounts]);

  const marketData = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of selected) map.set(a.market, (map.get(a.market) ?? 0) + (amounts[a.ticker] ?? 0));
    return [...map.entries()].map(([name, value]) => ({ name, value }));
  }, [selected, amounts]);

  const nodeAsset = selectedNode ? byTicker.get(selectedNode) ?? null : null;
  const nodeShock = selectedNode && shockId ? shockStates[selectedNode] ?? 0 : null;

  const searchResults = useMemo(() => groupAssets(query), [query]);

  const summaryText = useMemo(() => {
    const names = selected.map((a) => `${a.name}(${a.ticker})`).join('、');
    return [
      `【持仓 X 光机诊断报告】`,
      `持仓：${names || '（空）'}`,
      `真实分散度得分：${diagnosis.score}/100（${diagnosis.grade}）`,
      diagnosis.topCamp ? `核心集中：${diagnosis.topCamp.weightPct}% 的资金压在「${diagnosis.topCamp.name}」` : '',
      translatedAnalysis.hiddenClusterAlerts.length > 0
        ? `跨行业隐性抱团（${translatedAnalysis.windowLabel}）：${translatedAnalysis.hiddenClusterAlerts
            .slice(0, 2)
            .map((a) => `${a.assetA.name}×${a.assetB.name}(联动度 ${a.linkagePct}%)`)
            .join('、')}`
        : '',
      fxWarning.triggered ? `⚠ ${fxWarning.positivePct}% 的资金隐含强美元/弱日元共振风险` : '',
      activeShock ? `情景测试「${activeShock.shock_label}」：受损 ${shockRows.filter((r) => r.direction > 0).length} 只，受益 ${shockRows.filter((r) => r.direction < 0).length} 只` : '',
      `表面市场数：${diagnosis.markets.length}｜表面行业数：${diagnosis.sectors.length}｜总投入：${totalAmount.toLocaleString()}`,
      meta.disclaimer,
    ]
      .filter(Boolean)
      .join('\n');
  }, [selected, diagnosis, fxWarning, activeShock, shockRows, meta.disclaimer, translatedAnalysis, totalAmount]);

  const copySummary = async () => {
    try {
      await navigator.clipboard.writeText(summaryText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = summaryText;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const copyFromModal = async () => {
    try {
      await navigator.clipboard.writeText(summaryText);
      setSummaryCopied(true);
      setTimeout(() => setSummaryCopied(false), 2000);
    } catch {
      /* noop */
    }
  };

  const scoreRing = (score: number) => {
    const r = 52;
    const c = 2 * Math.PI * r;
    const pct = score / 100;
    const color = score >= 75 ? '#34D399' : score >= 50 ? '#F59E0B' : '#F87171';
    return (
      <svg width="128" height="128" viewBox="0 0 128 128" className="shrink-0">
        <circle cx="64" cy="64" r={r} fill="none" stroke="#1F2937" strokeWidth="10" />
        <circle
          cx="64"
          cy="64"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${c * pct} ${c}`}
          transform="rotate(-90 64 64)"
          style={{ transition: 'stroke-dasharray 0.6s ease, stroke 0.3s ease' }}
        />
        <text x="64" y="62" textAnchor="middle" fontSize="30" fontWeight="700" fill={color}>
          {score}
        </text>
        <text x="64" y="82" textAnchor="middle" fontSize="11" fill="#64748B">
          真实分散度
        </text>
      </svg>
    );
  };

  return (
    <div className="min-h-screen bg-base text-slate-200">
      {/* 顶部导航 */}
      <header className="sticky top-0 z-40 border-b border-line bg-base/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15">
              <ScanSearch className="h-5 w-5 text-sky-400" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-white sm:text-base">
                持仓 X 光机 · 跨市场伪分散诊断
              </h1>
              <p className="hidden text-[11px] text-slate-500 sm:block">
                看穿行业标签，找出你组合里真正同涨同跌的底层绑定
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowSummary(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-sky-500/40 hover:text-sky-300"
            >
              <Copy size={13} />
              复制诊断摘要
            </button>
            <button
              onClick={() => setShowDisclaimer(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-slate-200"
            >
              <FileText size={13} />
              免责声明
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {/* 1. 预设 + 选择栏 */}
        <section className="mb-6 rounded-xl border border-line bg-card p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-medium uppercase tracking-wider text-slate-500">
              一键体验预设
            </span>
            {presets.map((p) => (
              <div key={p.id}>
                <button
                  onClick={() => loadPreset(p.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-all ${
                    selectedPresetId === p.id
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-200'
                      : 'border-line bg-base text-slate-300 hover:border-sky-500/40 hover:text-sky-300'
                  }`}
                >
                  {p.name}
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                      p.tag === '对冲示范'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-rose-500/15 text-rose-400'
                    }`}
                  >
                    {p.tag}
                  </span>
                </button>
              </div>
            ))}
          </div>
          {presets.find((p) => p.id === selectedPresetId) && (
            <p className="mt-2.5 text-xs leading-relaxed text-slate-500">
              {presets.find((p) => p.id === selectedPresetId)!.description}
            </p>
          )}

          <div className="mt-4 border-t border-line pt-4">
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
                  placeholder="输入中文名、股票代码或市场添加持仓（如：茅台 / 7203 / NVDA）..."
                  className="w-full rounded-lg border border-line bg-base py-3 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-500/50 focus:outline-none"
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={resetEqual}
                  disabled={selected.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-base px-3.5 py-3 text-xs font-medium text-slate-300 transition-colors hover:border-sky-500/40 hover:text-sky-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <RotateCcw size={13} />
                  重置等权
                </button>
                <button
                  onClick={clearAll}
                  disabled={selected.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-base px-3.5 py-3 text-xs font-medium text-slate-300 transition-colors hover:border-rose-500/40 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Trash2 size={13} />
                  清空持仓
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
                      {g}
                    </span>
                  ))}
                  <span className="ml-auto text-[11px] text-slate-500">
                    已选 {selected.length}/{MAX_ASSETS} 只（最多 12 只）
                  </span>
                </div>
                <div className="max-h-72 overflow-y-auto">
                  {searchResults.length === 0 && (
                    <p className="py-4 text-center text-xs text-slate-500">
                      没有匹配「{query}」的标的，试试「茅台」「7203」「美股」等关键词
                    </p>
                  )}
                  {searchResults.map(({ group, items }) => (
                    <div key={group} className="mb-2">
                      <div className="mb-1 flex items-center gap-2">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${marketBadgeColor(group)}`}
                        >
                          {group}
                        </span>
                        <span className="text-[10px] text-slate-600">{items.length} 只</span>
                        <div className="h-px flex-1 bg-line" />
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                        {items.map((a) => {
                          const isSel = selected.some((s) => s.ticker === a.ticker);
                          const disabled = !isSel && selected.length >= MAX_ASSETS;
                          return (
                            <button
                              key={a.ticker}
                              onClick={() => toggleAsset(a)}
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
                                {a.name}{' '}
                                <span className="text-slate-500">{a.ticker}</span>
                              </span>
                              <span className="flex shrink-0 items-center gap-1">
                                <span className="hidden rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400 xl:inline">
                                  {a.true_camp}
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

          {selected.length === 0 ? (
            <div className="mt-4 flex flex-col items-center justify-center rounded-lg border border-dashed border-line bg-base/60 px-4 py-10 text-center">
              <Search size={22} className="mb-3 text-slate-600" />
              <p className="text-sm font-medium text-slate-300">持仓已清空</p>
              <p className="mt-1 text-xs text-slate-500">
                在上方搜索框输入关键词添加标的，或点击顶部的「一键体验预设」快速查看诊断效果
              </p>
            </div>
          ) : (
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
                  <Wallet size={13} className="text-slate-500" />
                  已选持仓（{selected.length}）
                </span>
                <div className="inline-flex overflow-hidden rounded-lg border border-line">
                  <button
                    onClick={() => setWeightMode('amount')}
                    className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      weightMode === 'amount'
                        ? 'bg-sky-500/15 text-sky-300'
                        : 'bg-base text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    按金额
                  </button>
                  <button
                    onClick={() => setWeightMode('percent')}
                    className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      weightMode === 'percent'
                        ? 'bg-sky-500/15 text-sky-300'
                        : 'bg-base text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    按比例 %
                  </button>
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {selected.map((a) => {
                  const pct = weightOf(a.ticker);
                  return (
                    <div
                      key={a.ticker}
                      className="flex items-center gap-2 rounded-lg border border-line bg-base px-3 py-2"
                    >
                      <span
                        className={`shrink-0 rounded border px-1 py-0.5 text-[10px] ${marketBadgeColor(a.market)}`}
                      >
                        {a.market}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-slate-200">
                          {a.name}
                          <span className="ml-1 text-slate-500">{a.ticker}</span>
                        </div>
                        <div className="text-[10px] text-slate-500">
                          占比 {pct.toFixed(1)}%
                        </div>
                      </div>
                      {weightMode === 'amount' ? (
                        <input
                          type="number"
                          min={0}
                          value={amounts[a.ticker] ?? 0}
                          onChange={(e) => setAmount(a.ticker, Number(e.target.value))}
                          className="w-24 shrink-0 rounded-md border border-line bg-card px-2 py-1.5 text-right text-xs text-white focus:border-sky-500/50 focus:outline-none"
                        />
                      ) : (
                        <span className="w-24 shrink-0 rounded-md border border-line bg-card px-2 py-1.5 text-right text-xs text-white">
                          {pct.toFixed(1)}%
                        </span>
                      )}
                      <button
                        onClick={() => removeAsset(a.ticker)}
                        className="shrink-0 text-slate-500 transition-colors hover:text-rose-400"
                        aria-label={`移除 ${a.name}`}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
              {totalAmount > 0 && (
                <p className="mt-2 text-[11px] text-slate-500">
                  总投入 {totalAmount.toLocaleString()}（统一货币口径），所有诊断已按资金占比加权计算
                </p>
              )}
            </div>
          )}
        </section>

        {/* 2. 合并版诊断横幅：得分圆环 + 诊断结论 */}
        <section className="mb-6 rounded-xl border border-line bg-card p-5">
          <div className="grid gap-5 lg:grid-cols-[auto,1fr]">
            {/* 左：得分圆环 */}
            <div className="flex items-center gap-4">
              {scoreRing(diagnosis.score)}
              <div className="min-w-0">
                <div className={`text-xl font-bold ${diagnosis.gradeColor}`}>{diagnosis.grade}</div>
                <div className="mt-1 whitespace-nowrap text-[11px] leading-relaxed text-slate-500">
                  集中扣分 −{diagnosis.concentrationPenalty}
                  <br />
                  对冲加分 +{diagnosis.hedgeBonus}
                </div>
              </div>
            </div>

            {/* 右：诊断结论 */}
            <div className="min-w-0">
              <h2 className="mb-1.5 flex items-center gap-2 text-sm font-medium text-slate-300">
                <Shield size={15} className="text-sky-400" />
                诊断结论
              </h2>
              <p className="text-base leading-relaxed text-slate-100">{diagnosis.headline}</p>
              {diagnosis.detail && (
                <p className="mt-1.5 text-sm leading-relaxed text-slate-400">{diagnosis.detail}</p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {diagnosis.camps.map((c) => (
                  <span
                    key={c.name}
                    className={`rounded-full border px-2.5 py-1 text-xs ${
                      c === diagnosis.topCamp
                        ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                        : 'border-line bg-base text-slate-400'
                    }`}
                  >
                    {c.name} · {c.weightPct}%
                  </span>
                ))}
              </div>
              {fxWarning.triggered ? (
                <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-200">
                  <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber-400" />
                  <span>
                    <strong>隐形汇率暴露预警：</strong>
                    当前持仓隐含强美元/弱日元共振风险 —— {fxWarning.positivePct}% 的资金都押注
                    「美元走强/日元贬值」这个方向，一旦日元暴力升值，整个组合可能同步承压。
                  </span>
                </div>
              ) : (
                selected.length >= 3 && (
                  <div className="mt-3 flex items-center gap-2.5 rounded-lg border border-line bg-base px-4 py-2 text-xs text-slate-500">
                    美元/日元方向暴露未超过 60%，暂无汇率共振预警。
                  </div>
                )
              )}
            </div>
          </div>
        </section>

        {/* 3. 左右双栏真相对比 */}
        <section className="mb-6 grid gap-4 lg:grid-cols-2">
          {/* 左栏 */}
          <div className="rounded-xl border border-line bg-card p-5">
            <h2 className="text-base font-semibold text-slate-100">你以为的分散</h2>
            <p className="mb-4 mt-1 text-xs text-slate-500">传统行业视角（GICS）—— 按资金占比统计，看起来各自无关</p>
            {selected.length === 0 ? (
              <div className="flex h-64 items-center justify-center text-sm text-slate-600">
                请先选择持仓
              </div>
            ) : (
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
                          const pct = total > 0 ? ((Number(value) / total) * 100).toFixed(1) : '0';
                          return [`${pct}%（${Number(value).toLocaleString()}）`, name];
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
                  <div className="mb-1 font-medium text-slate-400">行业资金占比</div>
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
                  <div className="mb-1 mt-3 border-t border-line pt-3 font-medium text-slate-400">
                    市场资金占比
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
            )}
            <div className="mt-4 rounded-lg border border-line bg-base px-4 py-3 text-xs leading-relaxed text-slate-500">
              行业标签只告诉你「它们做什么」，不告诉你「它们靠什么赚钱」。翻到右栏看真实答案。
            </div>
          </div>

          {/* 右栏 */}
          <div className="flex flex-col rounded-xl border border-line bg-card">
            <div className="p-5 pb-0">
              <h2 className="text-base font-semibold text-slate-100">真实的底层绑定</h2>
              <p className="mt-1 text-xs text-slate-500">
                互补 / 替代 / 隐形宏观共振图谱 —— 悬停连线看大白话解释，点击节点看营收真相
              </p>
            </div>
            {selected.length === 0 ? (
              <div className="flex h-72 items-center justify-center text-sm text-slate-600">
                请先选择持仓
              </div>
            ) : (
              <div className="flex-1">
                <RelationGraph
                  assets={selected}
                  lines={lines}
                  shockStates={shockStates}
                  shockActive={!!shockId}
                  selectedTicker={selectedNode}
                  onSelect={(t) => setSelectedNode((v) => (v === t ? null : t))}
                />
              </div>
            )}
            {nodeAsset && (
              <AssetDrawer
                asset={nodeAsset}
                shockDirection={nodeShock}
                onClose={() => setSelectedNode(null)}
              />
            )}
          </div>
        </section>

        {/* 3.5 板块一：隐藏关联透视镜（防伪分散风险） */}
        <HiddenCorrelationXRay
          assets={selected}
          analysis={translatedAnalysis}
          windowWeeks={windowWeeks}
          onChangeWindow={setWindowWeeks}
          onSelectAsset={(t) => setSelectedNode(t)}
        />

        {/* 3.6 板块二：组合隐形风格雷达（看清谁在驱动涨跌） */}
        <ThemeExposureRadar
          assets={selected}
          amounts={amounts}
          analysis={translatedAnalysis}
        />

        {/* 4. What-If 沙盘 */}
        <section className="mb-6 rounded-xl border border-line bg-card p-5">
          <h2 className="text-base font-semibold text-slate-100">单变量情景压力测试</h2>
          <p className="mb-4 mt-1 text-xs text-slate-500">
            点击任意一个宏观冲击按钮，图谱和下方列表会同步亮出谁受损、谁受益。再次点击取消。
          </p>
          <div className="flex flex-wrap gap-2">
            {factors.map((f) => (
              <button
                key={f.id}
                onClick={() => setShockId((v) => (v === f.id ? null : f.id))}
                title={f.description}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-medium transition-all ${
                  shockId === f.id
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-200 shadow-[0_0_14px_rgba(245,158,11,0.25)]'
                    : 'border-line bg-base text-slate-300 hover:border-slate-600'
                }`}
              >
                <Zap size={12} className={shockId === f.id ? 'text-amber-400' : 'text-slate-500'} />
                {f.shock_label}
              </button>
            ))}
          </div>

          {activeShock && (
            <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-xs leading-relaxed text-amber-200/90">
              正在模拟「{activeShock.shock_label}」。{activeShock.invert_for_shock && '（已按逆向情景自动换算涨跌方向）'}
              {activeShock.description}
            </div>
          )}

          {selected.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-slate-500">
                    <th className="pb-2 pr-3 font-medium">标的</th>
                    <th className="pb-2 pr-3 font-medium">市场</th>
                    <th className="pb-2 pr-3 font-medium">真实阵营</th>
                    <th className="pb-2 text-right font-medium">情景影响</th>
                  </tr>
                </thead>
                <tbody>
                  {shockRows.map(({ asset, direction }) => {
                    const hurt = direction > 0;
                    const gain = direction < 0;
                    return (
                      <tr
                        key={asset.ticker}
                        className={`border-b border-line/50 transition-colors ${
                          hurt
                            ? 'bg-rose-500/5'
                            : gain
                              ? 'bg-emerald-500/5'
                              : 'opacity-50'
                        }`}
                      >
                        <td className="py-2.5 pr-3">
                          <button
                            onClick={() => setSelectedNode(asset.ticker)}
                            className="font-medium text-slate-200 transition-colors hover:text-sky-300"
                          >
                            {asset.name}
                          </button>
                        </td>
                        <td className="py-2.5 pr-3 text-xs text-slate-400">{asset.market}</td>
                        <td className="py-2.5 pr-3 text-xs text-slate-400">{asset.true_camp}</td>
                        <td className="py-2.5 text-right">
                          {direction === 0 ? (
                            <span className="text-xs text-slate-600">中性</span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                                hurt
                                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                              }`}
                            >
                              {hurt ? '受损' : '受益'} {Math.abs(direction) >= 2 ? (hurt ? '↓↓' : '↑↑') : hurt ? '↓' : '↑'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* 对冲解药 */}
          {remedies.length > 0 && (
            <div className="mt-5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-4">
              <h3 className="flex items-center gap-2 text-sm font-medium text-emerald-300">
                对冲解药推荐
              </h3>
              <p className="mt-1 text-xs text-slate-400">
                {activeShock
                  ? `针对当前情景下最脆弱的方向，从你未持有的标的中挑了 3 个可能形成对冲的：`
                  : `根据当前持仓最脆弱的因子，从未持有标的中挑了 3 个：`}
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                {remedies.map(({ asset, reason }) => (
                  <div
                    key={asset.ticker}
                    className="rounded-lg border border-line bg-card p-3 text-xs"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className={`rounded border px-1 py-0.5 text-[10px] ${marketBadgeColor(asset.market)}`}>
                        {asset.market}
                      </span>
                      <span className="font-medium text-slate-200">{asset.name}</span>
                      <span className="text-slate-500">{asset.ticker}</span>
                    </div>
                    <p className="mt-1.5 leading-relaxed text-slate-400">{reason}</p>
                    <button
                      onClick={() => toggleAsset(asset)}
                      className="mt-2.5 w-full rounded-md bg-emerald-500/15 py-1.5 text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25"
                    >
                      + 一键加入测试
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>

      {/* 底部免责声明 */}
      <footer className="border-t border-line py-6">
        <p className="mx-auto max-w-7xl px-4 text-xs leading-relaxed text-slate-600 sm:px-6">
          {meta.disclaimer} 数据版本 v{meta.version}（{meta.updated_at}），共收录 {meta.total_assets} 个标的与{' '}
          {meta.total_edges} 条关系连线。
        </p>
      </footer>

      {/* 免责声明弹窗 */}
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
                免责声明
              </h3>
              <button
                onClick={() => setShowDisclaimer(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-200"
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-sm leading-relaxed text-slate-300">{meta.disclaimer}</p>
            <p className="mt-3 text-xs leading-relaxed text-slate-500">
              本工具展示的营收拆分与因子敏感度均为教育演示口径的简化建模，可能与真实财报存在差异。据此操作，风险自担。
            </p>
          </div>
        </div>
      )}

      {/* 复制诊断摘要弹窗 */}
      {showSummary && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setShowSummary(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-line bg-card p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
                <Copy size={16} className="text-sky-400" />
                诊断摘要
              </h3>
              <button
                onClick={() => setShowSummary(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-200"
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-base p-4 text-xs leading-relaxed text-slate-300">
              {summaryText}
            </pre>
            <button
              onClick={copyFromModal}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500/20 py-2.5 text-sm font-medium text-sky-300 transition-colors hover:bg-sky-500/30"
            >
              {summaryCopied ? <Check size={15} /> : <Copy size={15} />}
              {summaryCopied ? '已复制，去分享吧' : '一键复制到剪贴板'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
