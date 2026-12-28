import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  RotateCcw,
  Undo2,
} from 'lucide-react';
import { assets as catalogAssets } from '@/data/portfolioData';
import { useI18n } from '@/i18n';
import {
  simulatePortfolioAdjustment,
  type ActiveHolding,
  type DiagnosticOptions,
  type RawHoldingInput,
  type TradeAdjustmentMode,
} from '@/lib/portfolio_engine';
import { formatPct, translateTradeSimulation } from '@/presenters/text_translator';
import { getLocalizedStockField, type CurrencyCode } from '@/services/data_loader';

interface Props {
  currentEntries: RawHoldingInput[];
  activeHoldings: ActiveHolding[];
  totalBaseValue: number;
  baseCurrency: CurrencyCode;
  diagnosticOptions: DiagnosticOptions;
  canUndo: boolean;
  onApplyProposed: (proposedEntries: RawHoldingInput[]) => void;
  onUndo: () => void;
}

export default function TradeSimulator({
  currentEntries,
  activeHoldings,
  totalBaseValue,
  baseCurrency,
  diagnosticOptions,
  canUndo,
  onApplyProposed,
  onUndo,
}: Props) {
  const { lang, t } = useI18n();
  const [mode, setMode] = useState<TradeAdjustmentMode>('rebalance_fixed_capital');
  const [targetTicker, setTargetTicker] = useState<string>('KO');
  const [amountInput, setAmountInput] = useState<string>('10000');
  const [fundingMethod, setFundingMethod] = useState<'pro_rata' | 'specific'>('pro_rata');
  const [selectedSources, setSelectedSources] = useState<string[]>([]);

  // Default target ticker: pick an unheld defensive/low-overlap stock when in buy modes, or top holding when trimming
  useEffect(() => {
    if (mode === 'trim_holding') {
      if (activeHoldings.length > 0 && !activeHoldings.some((h) => h.ticker === targetTicker)) {
        setTargetTicker(activeHoldings[0].ticker);
      }
      return;
    }
    const heldSet = new Set(activeHoldings.map((h) => h.ticker));
    if (heldSet.has(targetTicker) && activeHoldings.length <= 1) {
      const candidate = catalogAssets.find((a) => !heldSet.has(a.ticker));
      if (candidate) setTargetTicker(candidate.ticker);
    }
  }, [mode, activeHoldings, targetTicker]);

  useEffect(() => {
    if (totalBaseValue > 0) {
      setAmountInput(String(Math.round(totalBaseValue * 0.2)));
    }
  }, [totalBaseValue]);

  const parsedAmount = Number(amountInput);

  const candidateTargets = useMemo(() => {
    if (mode === 'trim_holding') {
      return activeHoldings.map((h) => ({
        ticker: h.ticker,
        label: `${getLocalizedStockField(h.ticker, 'name', h.asset?.name ?? h.ticker, lang)} (${h.ticker})`,
      }));
    }
    return catalogAssets.map((a) => ({
      ticker: a.ticker,
      label: `${getLocalizedStockField(a.ticker, 'name', a.name, lang)} (${a.ticker}) · ${getLocalizedStockField(a.ticker, 'sector', a.gics_sector, lang)}`,
    }));
  }, [mode, activeHoldings, lang]);

  const simulation = useMemo(
    () =>
      simulatePortfolioAdjustment(
        currentEntries,
        {
          mode,
          targetTicker,
          amountBase: parsedAmount,
          fundingMethod,
          fundingSourceTickers: selectedSources,
        },
        { ...diagnosticOptions, bypassCache: true },
      ),
    // Async price loads replace activeHoldings even when the editor inputs stay fixed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      currentEntries,
      activeHoldings,
      mode,
      targetTicker,
      parsedAmount,
      fundingMethod,
      selectedSources,
      diagnosticOptions,
    ],
  );

  const translatedSim = useMemo(
    () => (simulation.status === 'ok' ? translateTradeSimulation(simulation, lang) : null),
    [simulation, lang],
  );

  const toggleSourceTicker = (tk: string) => {
    setSelectedSources((prev) =>
      prev.includes(tk) ? prev.filter((x) => x !== tk) : [...prev, tk],
    );
  };

  const resetPreview = () => {
    setMode('rebalance_fixed_capital');
    setFundingMethod('pro_rata');
    setSelectedSources([]);
    setAmountInput(totalBaseValue > 0 ? String(Math.round(totalBaseValue * 0.2)) : '10000');
  };

  return (
    <section className="mb-6 rounded-xl border border-line bg-card p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-100">
              <ArrowRightLeft size={16} className="text-sky-400" />
              {t('simulator.title')}
            </h2>
            <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] text-sky-300">
              {t('simulator.previewBadge')}
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">{t('simulator.subtitle')}</p>
        </div>

        {canUndo && (
          <button
            type="button"
            onClick={onUndo}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/25"
          >
            <Undo2 size={13} />
            {t('simulator.undoBtn')}
          </button>
        )}
      </div>

      {/* 调仓参数表单 */}
      <div className="mt-4 grid gap-3 rounded-lg border border-line bg-base p-4 md:grid-cols-3">
        <div className="min-w-0">
          <label className="mb-1 block text-xs font-medium text-slate-300">
            {t('simulator.modeLabel')}
          </label>
          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as TradeAdjustmentMode)}
            className="w-full min-w-0 max-w-full truncate rounded-lg border border-line bg-card px-3 py-2 text-xs text-slate-100 focus:border-sky-500/50 focus:outline-none"
          >
            <option value="rebalance_fixed_capital">{t('simulator.modeRebalance')}</option>
            <option value="add_external_capital">{t('simulator.modeAddCash')}</option>
            <option value="trim_holding">{t('simulator.modeTrim')}</option>
          </select>
        </div>

        <div className="min-w-0">
          <label className="mb-1 block text-xs font-medium text-slate-300">
            {t('simulator.targetAssetLabel')}
          </label>
          <select
            value={targetTicker}
            onChange={(e) => setTargetTicker(e.target.value)}
            className="w-full min-w-0 max-w-full truncate rounded-lg border border-line bg-card px-3 py-2 text-xs text-slate-100 focus:border-sky-500/50 focus:outline-none"
          >
            {candidateTargets.map((item) => (
              <option key={item.ticker} value={item.ticker}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between">
            <label className="text-xs font-medium text-slate-300">
              {t('simulator.amountLabel', { ccy: baseCurrency })}
            </label>
            {totalBaseValue > 0 && (
              <button
                type="button"
                onClick={() => setAmountInput(String(Math.round(totalBaseValue * 0.2)))}
                className="text-[11px] text-sky-400 hover:text-sky-300"
              >
                {t('simulator.quick20Pct')}
              </button>
            )}
          </div>
          <input
            type="number"
            min={0}
            step="any"
            value={amountInput}
            onChange={(e) => setAmountInput(e.target.value)}
            className="w-full rounded-lg border border-line bg-card px-3 py-2 text-xs text-white focus:border-sky-500/50 focus:outline-none"
          />
        </div>

        {mode === 'rebalance_fixed_capital' && activeHoldings.length > 0 && (
          <div className="border-t border-line pt-3 md:col-span-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-medium text-slate-300">
                {t('simulator.fundingMethodLabel')}:
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="radio"
                  name="fundingMethod"
                  checked={fundingMethod === 'pro_rata'}
                  onChange={() => setFundingMethod('pro_rata')}
                />
                {t('simulator.fundingProRata')}
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-300">
                <input
                  type="radio"
                  name="fundingMethod"
                  checked={fundingMethod === 'specific'}
                  onChange={() => setFundingMethod('specific')}
                />
                {t('simulator.fundingSpecific')}
              </label>
            </div>

            {fundingMethod === 'specific' && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-slate-400">{t('simulator.pickSourcesHint')}</span>
                {activeHoldings
                  .filter((h) => h.ticker !== targetTicker)
                  .map((h) => {
                    const checked = selectedSources.includes(h.ticker);
                    const sName = getLocalizedStockField(
                      h.ticker,
                      'name',
                      h.asset?.name ?? h.ticker,
                      lang,
                    );
                    return (
                      <button
                        key={h.ticker}
                        type="button"
                        aria-pressed={checked}
                        onClick={() => toggleSourceTicker(h.ticker)}
                        className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                          checked
                            ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                            : 'border-line bg-card text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sName} ({h.ticker} · {formatPct(h.weight)}%)
                      </button>
                    );
                  })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 校验提示或前后对比结果 */}
      {simulation.status !== 'ok' ? (
        <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          {simulation.status === 'missing_fx_rate' && t('overview.fxError')}
          {simulation.status === 'invalid_holdings' && t('picker.invalidNegative')}
          {simulation.status === 'invalid_amount' && t('simulator.errInvalidAmount')}
          {simulation.status === 'insufficient_source_funds' && t('simulator.errInsufficientFunds')}
          {simulation.status === 'empty_portfolio' && t('simulator.errEmptyPortfolio')}
        </div>
      ) : (
        translatedSim && (
          <div className="mt-4 space-y-3">
            {/* 关键风险变化解读横幅（仅分母变大 / 换入未知标的 / 实质减压 / 其他情景增加） */}
            {translatedSim.warnings.map((w, idx) => {
              const isGood = w.kind === 'genuine_reduction';
              return (
                <div
                  key={`${w.kind}-${idx}`}
                  className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-xs leading-relaxed ${
                    isGood
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  {isGood ? (
                    <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-400" />
                  ) : (
                    <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-400" />
                  )}
                  <span>
                    <strong>{w.title}</strong>
                    {w.body}
                  </span>
                </div>
              );
            })}

            {/* 前后对比表 */}
            <div className="overflow-x-auto rounded-lg border border-line bg-base">
              <table className="w-full min-w-[540px] text-xs">
                <thead>
                  <tr className="border-b border-line bg-[#0E1422] text-left text-slate-400">
                    <th className="px-4 py-2.5 font-medium">
                      {t('simulator.colMetric', { scenario: translatedSim.scenarioShortName })}
                    </th>
                    <th className="px-4 py-2.5 font-medium">{t('simulator.colBefore')}</th>
                    <th className="px-4 py-2.5 font-medium">{t('simulator.colAfter')}</th>
                    <th className="px-4 py-2.5 font-medium">{t('simulator.colDelta')}</th>
                  </tr>
                </thead>
                <tbody>
                  {translatedSim.rows.map((row) => (
                    <tr key={row.key} className="border-b border-line/60">
                      <td className="px-4 py-2.5 font-medium text-slate-200">{row.label}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-400">{row.beforeText}</td>
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-100">
                        {row.afterText}
                      </td>
                      <td className="px-4 py-2.5 text-sky-300">{row.deltaText}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={resetPreview}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-base px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-600"
              >
                <RotateCcw size={13} />
                {t('simulator.resetBtn')}
              </button>
              <button
                type="button"
                onClick={() => onApplyProposed(simulation.proposedEntries)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/25 px-4 py-2 text-xs font-semibold text-sky-200 transition-colors hover:bg-sky-500/35"
              >
                <CheckCircle2 size={14} />
                {t('simulator.applyBtn')}
              </button>
            </div>
          </div>
        )
      )}
    </section>
  );
}
