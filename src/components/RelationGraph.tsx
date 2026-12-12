import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, GitBranch, Layers, Network } from 'lucide-react';
import { FACTOR_I18N } from '@/data/bilingualCatalog';
import { FACTOR_IDS } from '@/data/portfolioData';
import { useI18n, type Lang } from '@/i18n';
import { marketBadgeColor } from '@/lib/analysis';
import type {
  ActiveHolding,
  DerivedSharedDriverClue,
  EconomicRelationRecord,
  PairRelationGroup,
  RelationCategory,
  ScenarioBucket,
} from '@/lib/portfolio_engine';
import { formatPct } from '@/presenters/text_translator';
import { getLocalizedStockField } from '@/services/data_loader';

interface Props {
  activeHoldings: ActiveHolding[];
  pairGroups: PairRelationGroup[];
  derivedDriverClues?: DerivedSharedDriverClue[];
  scenarioBucketsByTicker: Record<string, ScenarioBucket>;
  selectedTicker: string | null;
  onSelectTicker: (ticker: string) => void;
}

const W = 720;
const H = 430;
const NODE_W = 132;
const NODE_H = 48;

const MAX_CHARS_BY_LANG: Record<Lang, number> = {
  zh: 6,
  en: 12,
};

const BUCKET_MARK: Record<ScenarioBucket, string> = {
  pressured: '↓',
  benefited: '↑',
  limited: '·',
  unknown: '?',
};

export default function RelationGraph({
  activeHoldings,
  pairGroups,
  derivedDriverClues = [],
  scenarioBucketsByTicker,
  selectedTicker,
  onSelectTicker,
}: Props) {
  const { lang, t, pick, palette } = useI18n();
  const [viewMode, setViewMode] = useState<'relations' | 'drivers'>('relations');
  const [selectedPairKey, setSelectedPairKey] = useState<string | null>(null);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);

  useEffect(() => {
    if (pairGroups.length === 0) {
      setSelectedPairKey(null);
      return;
    }
    if (!selectedPairKey || !pairGroups.some((g) => g.pairKey === selectedPairKey)) {
      // Auto-select multi-relation pair first so users immediately see rich evidence
      const multi = pairGroups.find((g) => g.relations.length > 1) ?? pairGroups[0];
      setSelectedPairKey(multi.pairKey);
    }
  }, [pairGroups, selectedPairKey]);

  const relationTypeStyle: Record<
    RelationCategory,
    { stroke: string; dash?: string; label: string }
  > = {
    complements: {
      stroke: palette.complementStroke,
      label: t('graph.type_complements'),
    },
    supply_chain: {
      stroke: '#38BDF8',
      label: t('graph.type_supply_chain'),
    },
    shared_demand: {
      stroke: palette.macroStroke,
      dash: '4 3',
      label: t('graph.type_shared_demand'),
    },
    substitutes: {
      stroke: palette.substituteStroke,
      dash: '6 4',
      label: t('graph.type_substitutes'),
    },
    shared_cost: {
      stroke: palette.mixedStroke,
      dash: '3 3',
      label: t('graph.type_shared_cost'),
    },
    macro_exposure: {
      stroke: '#A78BFA',
      dash: '2 4',
      label: t('graph.type_macro_exposure'),
    },
  };

  const positions = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    const n = activeHoldings.length;
    if (n === 0) return pos;
    if (n === 1) {
      pos.set(activeHoldings[0].ticker, { x: W / 2, y: H / 2 });
      return pos;
    }
    if (n <= 7) {
      const cx = W / 2;
      const cy = H / 2;
      const rx = Math.min(265, 125 + n * 22);
      const ry = Math.min(155, 85 + n * 13);
      activeHoldings.forEach((h, i) => {
        const angle = (2 * Math.PI * i) / n - Math.PI / 2;
        pos.set(h.ticker, { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
      });
    } else {
      const outer = activeHoldings.slice(0, Math.ceil(n / 2));
      const inner = activeHoldings.slice(Math.ceil(n / 2));
      outer.forEach((h, i) => {
        const angle = (2 * Math.PI * i) / outer.length - Math.PI / 2;
        pos.set(h.ticker, { x: W / 2 + 270 * Math.cos(angle), y: H / 2 + 155 * Math.sin(angle) });
      });
      inner.forEach((h, i) => {
        const angle = (2 * Math.PI * i) / inner.length - Math.PI / 2 + 0.35;
        pos.set(h.ticker, { x: W / 2 + 135 * Math.cos(angle), y: H / 2 + 78 * Math.sin(angle) });
      });
    }
    return pos;
  }, [activeHoldings]);

  // Shared drivers view hubs: drivers connected to >= 1 active holding with |score| >= 1
  const activeDrivers = useMemo(() => {
    return FACTOR_IDS.map((fId) => {
      const info = FACTOR_I18N[fId];
      const members = activeHoldings.filter((h) => Math.abs(h.asset?.factors[fId] ?? 0) >= 1);
      return {
        id: fId,
        label: info ? pick(info.name) : fId,
        members,
      };
    }).filter((d) => d.members.length > 0);
  }, [activeHoldings, pick]);

  useEffect(() => {
    if (activeDrivers.length > 0 && (!selectedDriverId || !activeDrivers.some((d) => d.id === selectedDriverId))) {
      setSelectedDriverId(activeDrivers[0].id);
    }
  }, [activeDrivers, selectedDriverId]);

  const activeDriverHub = useMemo(
    () => activeDrivers.find((d) => d.id === selectedDriverId) ?? activeDrivers[0] ?? null,
    [activeDrivers, selectedDriverId],
  );

  const selectedPairGroup = useMemo(
    () => pairGroups.find((g) => g.pairKey === selectedPairKey) ?? null,
    [pairGroups, selectedPairKey],
  );

  const nodeStyleForBucket = (
    ticker: string,
  ): { filter: string; opacity: number; mark: string; markColor: string } => {
    const bucket = scenarioBucketsByTicker[ticker] ?? 'unknown';
    if (bucket === 'pressured') {
      return {
        filter: palette.hurtGlowMild,
        opacity: 1,
        mark: BUCKET_MARK.pressured,
        markColor: palette.hurtTextHex,
      };
    }
    if (bucket === 'benefited') {
      return {
        filter: palette.gainGlowMild,
        opacity: 1,
        mark: BUCKET_MARK.benefited,
        markColor: palette.gainTextHex,
      };
    }
    if (bucket === 'limited') {
      return {
        filter: 'none',
        opacity: 0.78,
        mark: BUCKET_MARK.limited,
        markColor: '#94A3B8',
      };
    }
    return {
      filter: 'none',
      opacity: 0.88,
      mark: BUCKET_MARK.unknown,
      markColor: '#FBBF24',
    };
  };

  const getName = (ticker: string) => {
    const h = activeHoldings.find((x) => x.ticker === ticker);
    return getLocalizedStockField(ticker, 'name', h?.asset?.name ?? ticker, lang);
  };

  const getMarket = (ticker: string) => {
    const h = activeHoldings.find((x) => x.ticker === ticker);
    return getLocalizedStockField(ticker, 'market', h?.asset?.market ?? 'US', lang);
  };

  const renderEvidenceBadge = (rel: EconomicRelationRecord) => {
    const tone =
      rel.evidence_type === 'disclosed_fact'
        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
        : rel.evidence_type === 'analyst_inference'
          ? 'border-sky-500/40 bg-sky-500/15 text-sky-200'
          : 'border-amber-500/40 bg-amber-500/15 text-amber-200';
    return (
      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${tone}`}>
        {t(`evidence.${rel.evidence_type}`)}
      </span>
    );
  };

  return (
    <div className="flex flex-col">
      {/* 视角切换：公司经济关系 vs 共同驱动 */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 pt-3">
        <div
          className="inline-flex overflow-hidden rounded-lg border border-line bg-base"
          role="group"
        >
          <button
            type="button"
            aria-pressed={viewMode === 'relations'}
            onClick={() => setViewMode('relations')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
              viewMode === 'relations'
                ? 'bg-sky-500/20 text-sky-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <GitBranch size={12} />
            {t('comparison.graphViewRelations')}
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'drivers'}
            onClick={() => setViewMode('drivers')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
              viewMode === 'drivers'
                ? 'bg-sky-500/20 text-sky-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Network size={12} />
            {t('comparison.graphViewDrivers')}
          </button>
        </div>

        {viewMode === 'drivers' && activeDrivers.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {activeDrivers.map((drv) => (
              <button
                key={drv.id}
                type="button"
                onClick={() => setSelectedDriverId(drv.id)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                  activeDriverHub?.id === drv.id
                    ? 'border-sky-500/50 bg-sky-500/15 text-sky-200'
                    : 'border-line bg-base text-slate-400 hover:text-slate-200'
                }`}
              >
                {drv.label} ({drv.members.length})
              </button>
            ))}
          </div>
        )}
      </div>

      {/* SVG 关系/驱动拓扑 */}
      <div className="min-w-0 overflow-x-auto px-2">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full">
          {viewMode === 'relations' &&
            pairGroups.map((grp) => {
              const p1 = positions.get(grp.tickerA);
              const p2 = positions.get(grp.tickerB);
              if (!p1 || !p2) return null;
              const primaryRel = grp.relations[0];
              const style = relationTypeStyle[primaryRel.type];
              const isSel = selectedPairKey === grp.pairKey;
              const mx = (p1.x + p2.x) / 2;
              const my = (p1.y + p2.y) / 2;
              const count = grp.relations.length;
              const badgeText =
                count > 1 ? `×${count}` : style.label.slice(0, 4);

              return (
                <g
                  key={grp.pairKey}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedPairKey(grp.pairKey)}
                >
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke={isSel ? '#38BDF8' : style.stroke}
                    strokeWidth={isSel ? 2.8 : count > 1 ? 2.3 : 1.7}
                    strokeDasharray={count > 1 ? undefined : style.dash}
                    opacity={isSel ? 1 : 0.78}
                  />
                  {/* 宽热区方便手指轻触与点击 */}
                  <line
                    x1={p1.x}
                    y1={p1.y}
                    x2={p2.x}
                    y2={p2.y}
                    stroke="transparent"
                    strokeWidth={18}
                  />
                  <rect
                    x={mx - 20}
                    y={my - 11}
                    width={40}
                    height={22}
                    rx={11}
                    fill={isSel ? '#0284C7' : '#0B0F19'}
                    stroke={isSel ? '#7DD3FC' : style.stroke}
                    strokeWidth={1.2}
                  />
                  <text
                    x={mx}
                    y={my + 3.5}
                    textAnchor="middle"
                    fontSize={9.5}
                    fill={isSel ? '#FFFFFF' : style.stroke}
                    fontWeight={700}
                  >
                    {badgeText}
                  </text>
                </g>
              );
            })}

          {viewMode === 'drivers' && activeDriverHub && (
            <g>
              {activeDriverHub.members.map((h) => {
                const p = positions.get(h.ticker);
                if (!p) return null;
                const score = h.asset?.factors[activeDriverHub.id] ?? 0;
                const stroke = score > 0 ? palette.positiveBarHex : palette.negativeBarHex;
                return (
                  <line
                    key={`drv-${h.ticker}`}
                    x1={W / 2}
                    y1={H / 2}
                    x2={p.x}
                    y2={p.y}
                    stroke={stroke}
                    strokeWidth={Math.abs(score) >= 2 ? 2.4 : 1.4}
                    strokeDasharray={score < 0 ? '5 4' : undefined}
                    opacity={0.82}
                  />
                );
              })}
              <rect
                x={W / 2 - 78}
                y={H / 2 - 24}
                width={156}
                height={48}
                rx={24}
                fill="#0F172A"
                stroke="#38BDF8"
                strokeWidth={2}
              />
              <text
                x={W / 2}
                y={H / 2 - 4}
                textAnchor="middle"
                fontSize={10}
                fill="#7DD3FC"
                fontWeight={600}
              >
                {t('graph.driverHubCenter')}
              </text>
              <text
                x={W / 2}
                y={H / 2 + 12}
                textAnchor="middle"
                fontSize={11}
                fill="#F8FAFC"
                fontWeight={700}
              >
                {activeDriverHub.label.slice(0, 14)}
              </text>
            </g>
          )}

          {activeHoldings.map((h) => {
            const p = positions.get(h.ticker);
            if (!p) return null;
            const st = nodeStyleForBucket(h.ticker);
            const isSel = selectedTicker === h.ticker;
            const stockName = getName(h.ticker);
            const stockMarket = getMarket(h.ticker);
            const maxChars = MAX_CHARS_BY_LANG[lang];
            const displayName =
              stockName.length > maxChars ? `${stockName.slice(0, maxChars)}…` : stockName;

            return (
              <g
                key={h.ticker}
                transform={`translate(${p.x - NODE_W / 2}, ${p.y - NODE_H / 2})`}
                style={{ cursor: 'pointer' }}
                onClick={() => onSelectTicker(h.ticker)}
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx={10}
                  fill={isSel ? '#1E293B' : '#111827'}
                  stroke={isSel ? '#38BDF8' : '#1F2937'}
                  strokeWidth={isSel ? 2 : 1}
                  filter={st.filter}
                  opacity={st.opacity}
                />
                <text x={10} y={19} fontSize={12} fill="#F1F5F9" fontWeight={600}>
                  {displayName}
                </text>
                <text x={10} y={35} fontSize={9.5} fill="#94A3B8">
                  {h.ticker} · {formatPct(h.weight)}% · {stockMarket}
                </text>
                <text
                  x={NODE_W - 10}
                  y={22}
                  textAnchor="end"
                  fontSize={14}
                  fontWeight={700}
                  fill={st.markColor}
                >
                  {st.mark}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* 图例 */}
      <div className="flex flex-wrap gap-3 px-5 pb-2 text-[11px] text-slate-400">
        {Object.entries(relationTypeStyle).map(([k, v]) => (
          <span key={k} className="inline-flex items-center gap-1.5">
            <svg width="22" height="8">
              <line
                x1="0"
                y1="4"
                x2="22"
                y2="4"
                stroke={v.stroke}
                strokeWidth="2"
                strokeDasharray={v.dash}
              />
            </svg>
            {v.label}
          </span>
        ))}
      </div>

      {/* 移动端与键盘友好的连线胶囊选择器 + 多关系展开证据面板 */}
      <div className="border-t border-line px-5 py-3.5">
        {pairGroups.length === 0 ? (
          <p className="text-xs leading-relaxed text-slate-500">{t('graph.noRelations')}</p>
        ) : (
          <>
            <p className="mb-2 text-[11px] text-slate-400">{t('graph.clickEdgeHint')}</p>
            <div className="flex flex-wrap gap-1.5">
              {pairGroups.map((grp) => {
                const active = selectedPairKey === grp.pairKey;
                return (
                  <button
                    key={grp.pairKey}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedPairKey(grp.pairKey)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 ${
                      active
                        ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                        : 'border-line bg-base text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <span>
                      {getName(grp.tickerA)} ↔ {getName(grp.tickerB)}
                    </span>
                    {grp.relations.length > 1 && (
                      <span className="rounded-full bg-sky-500/25 px-1.5 py-0.2 text-[10px] font-semibold text-sky-200">
                        {t('graph.multiBadge', { count: grp.relations.length })}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {selectedPairGroup && (
              <div className="mt-3 space-y-2.5 rounded-lg border border-line bg-base p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                    <Layers size={13} className="text-sky-400" />
                    {t('graph.selectedPairTitle', {
                      nameA: `${getName(selectedPairGroup.tickerA)} (${selectedPairGroup.tickerA})`,
                      nameB: `${getName(selectedPairGroup.tickerB)} (${selectedPairGroup.tickerB})`,
                      count: selectedPairGroup.relations.length,
                    })}
                  </span>
                  <div className="flex gap-1.5">
                    {[selectedPairGroup.tickerA, selectedPairGroup.tickerB].map((tk) => (
                      <span
                        key={tk}
                        className={`rounded border px-1.5 py-0.5 text-[10px] ${marketBadgeColor(
                          getMarket(tk),
                        )}`}
                      >
                        {tk}
                      </span>
                    ))}
                  </div>
                </div>

                {selectedPairGroup.relations.map((rel) => (
                  <div
                    key={rel.id}
                    className="rounded-lg border border-line/80 bg-card/70 p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-white">
                          {t(`graph.type_${rel.type}`)}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {rel.report_period}
                        </span>
                      </div>
                      {renderEvidenceBadge(rel)}
                    </div>

                    <p className="mt-2 leading-relaxed text-slate-200">{pick(rel.summary)}</p>

                    <div className="mt-2 grid gap-1.5 text-[11px] text-slate-400 sm:grid-cols-2">
                      <div>
                        <strong className="text-slate-300">{t('graph.fieldBusinesses')}</strong>
                        {pick(rel.businesses)}
                      </div>
                      <div>
                        <strong className="text-slate-300">{t('graph.fieldRegionHorizon')}</strong>
                        {pick(rel.region)} · {pick(rel.horizon)}
                      </div>
                      <div>
                        <strong className="text-slate-300">{t('graph.fieldFirstChannel')}</strong>
                        {t(`channels.${rel.first_channel}`)}
                      </div>
                      <div>
                        <strong className="text-slate-300">{t('graph.fieldConditions')}</strong>
                        {pick(rel.conditions)}
                      </div>
                    </div>

                    <div className="mt-1.5 text-[11px] text-slate-400">
                      <strong className="text-amber-300/90">{t('graph.fieldInvalidation')}</strong>
                      {pick(rel.invalidation)}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      <strong className="text-slate-300">{t('graph.fieldCounterexample')}</strong>
                      {pick(rel.counterexample)}
                    </div>

                    {rel.source_url && (
                      <a
                        href={rel.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-sky-400 hover:text-sky-300"
                      >
                        <ExternalLink size={11} />
                        {t('graph.sourceLink')}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* 1 跳推导：当前持仓共享经济驱动候选线索（与直接商业关系分离，绝不重复计数） */}
        {derivedDriverClues.length > 0 && (
          <div className="mt-3.5 border-t border-line pt-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-sky-300">
              <Network size={12} />
              {t('graph.derivedCluesTitle')}
            </div>
            <div className="space-y-2">
              {derivedDriverClues.slice(0, 4).map((clue) => (
                <div
                  key={clue.driverId}
                  className="rounded-lg border border-line/80 bg-base p-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-slate-100">
                      {pick(clue.driverName)}{' '}
                      <span className="font-mono text-[11px] text-sky-300">
                        ({formatPct(clue.combinedWeight)}%)
                      </span>
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                        clue.directionSummary === 'same_direction'
                          ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                          : 'border-sky-500/40 bg-sky-500/15 text-sky-200'
                      }`}
                    >
                      {clue.directionSummary === 'same_direction'
                        ? t('graph.derivedSameDir')
                        : t('graph.derivedOppDir')}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {clue.contributingExposures.map((exp) => (
                      <span
                        key={`${clue.driverId}-${exp.ticker}`}
                        className="rounded border border-line bg-card px-1.5 py-0.5 text-[10px] text-slate-300"
                      >
                        {getName(exp.ticker)} ({exp.ticker} · {formatPct(exp.weight)}%)
                      </span>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                    {pick(clue.derivationNote)}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        <p className="mt-2.5 text-[11px] text-slate-500">{t('graph.shockHint')}</p>
      </div>
    </div>
  );
}
