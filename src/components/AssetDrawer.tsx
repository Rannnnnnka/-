import { useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  HelpCircle,
  Minus,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { FACTOR_I18N } from '@/data/bilingualCatalog';
import { FACTOR_IDS, factors, type Asset } from '@/data/portfolioData';
import { useI18n } from '@/i18n';
import { marketBadgeColor } from '@/lib/analysis';
import {
  ECONOMIC_KNOWLEDGE,
  type EconomicRelationRecord,
  type HoldingScenarioImpact,
} from '@/lib/portfolio_engine';
import { getLocalizedStockField } from '@/services/data_loader';

interface Props {
  ticker: string;
  asset: Asset | null;
  scenarioImpact: HoldingScenarioImpact | null;
  activeScenarioName: string;
  activeRelations: EconomicRelationRecord[];
  onClose: () => void;
}

const SEGMENT_COLORS = ['#38BDF8', '#F59E0B', '#34D399', '#F472B6', '#A78BFA', '#F87171'];

export default function AssetDrawer({
  ticker,
  asset,
  scenarioImpact,
  activeScenarioName,
  activeRelations,
  onClose,
}: Props) {
  const { lang, t, pick, palette } = useI18n();
  const [showAllFactors, setShowAllFactors] = useState(false);

  const stockName = getLocalizedStockField(ticker, 'name', asset?.name ?? ticker, lang);
  const stockMarket = getLocalizedStockField(ticker, 'market', asset?.market ?? 'US', lang);
  const stockSector = getLocalizedStockField(ticker, 'sector', asset?.gics_sector ?? '—', lang);
  const stockCamp = getLocalizedStockField(ticker, 'camp', asset?.true_camp ?? '—', lang);

  const auditedSegments = ECONOMIC_KNOWLEDGE.segments_by_ticker[ticker] ?? [];
  const hasProfitBasis = auditedSegments.some((s) => s.accounting_basis === 'profit');

  const segData = [...auditedSegments]
    .sort((a, b) => b.share - a.share)
    .map((s, i) => ({
      ...s,
      localizedName: pick(s.name),
      localizedDriver: pick(s.driver_label),
      localizedNote: pick(s.source_note),
      fill: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
    }));

  const relatedEdges = activeRelations.filter(
    (r) => r.source === ticker || r.target === ticker,
  );

  const factorRows = FACTOR_IDS.map((id) => {
    const f = factors.find((x) => x.id === id)!;
    const i18n = FACTOR_I18N[id];
    return {
      ...f,
      localizedName: i18n ? pick(i18n.name) : f.name,
      localizedDesc: i18n ? pick(i18n.description) : f.description,
      score: asset?.factors[id] ?? 0,
    };
  });
  const visibleFactors = showAllFactors ? factorRows : factorRows.slice(0, 4);

  const renderScenarioImpactCard = (imp: HoldingScenarioImpact) => {
    const badgeClass =
      imp.bucket === 'pressured'
        ? palette.hurtBadge
        : imp.bucket === 'benefited'
          ? palette.gainBadge
          : imp.bucket === 'limited'
            ? 'border-slate-600/60 bg-slate-800/70 text-slate-300'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-200';

    const bucketLabel =
      imp.bucket === 'pressured'
        ? t('pillars.bucketPressured')
        : imp.bucket === 'benefited'
          ? t('pillars.bucketBenefited')
          : imp.bucket === 'limited'
            ? t('pillars.bucketLimited')
            : t('pillars.bucketUnknown');

    return (
      <div className="mb-4 rounded-lg border border-line bg-base p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-slate-200">
            {t('drawer.scenarioCardTitle', { scenario: activeScenarioName })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-semibold ${badgeClass}`}>
              {imp.bucket === 'pressured' && <TrendingDown size={13} />}
              {imp.bucket === 'benefited' && <TrendingUp size={13} />}
              {imp.bucket === 'limited' && <Minus size={13} />}
              {imp.bucket === 'unknown' && <HelpCircle size={13} />}
              {bucketLabel}
            </span>
            <span className="rounded-full border border-line bg-card px-2 py-0.5 text-[10px] text-slate-300">
              {t(`evidence.${imp.evidenceType}`)}
            </span>
          </div>
        </div>
        <p className="mt-2 leading-relaxed text-slate-200">{pick(imp.rationale)}</p>
        {imp.opposingRationale && (
          <p className="mt-1.5 rounded border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 leading-relaxed text-amber-200/90">
            {pick(imp.opposingRationale)}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-400">
          <span>
            {t('drawer.firstChannelLabel', {
              channel: t(`channels.${imp.firstChannel}`),
            })}
          </span>
          <span>·</span>
          <span>{pick(imp.lag)}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="border-t border-line bg-[#0E1422] p-4 sm:p-6">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold text-slate-100">{stockName}</h3>
            <span className="text-xs text-slate-400">{ticker}</span>
            <span className={`rounded-full border px-2 py-0.5 text-[11px] ${marketBadgeColor(stockMarket)}`}>
              {stockMarket}
            </span>
            <span className="rounded-full border border-slate-600/60 px-2 py-0.5 text-[11px] text-slate-300">
              {stockSector}
            </span>
          </div>
          <p className="mt-1.5 text-sm text-slate-400">
            {t('drawer.trueCamp')}
            <span className="text-slate-200">{stockCamp}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
          aria-label={t('drawer.closeAria')}
        >
          <X size={18} />
        </button>
      </div>

      {scenarioImpact && renderScenarioImpactCard(scenarioImpact)}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* 左栏：业务分部口径审计 */}
        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium text-slate-200">{t('drawer.segmentsTitle')}</h4>
            {segData[0] && (
              <span className="text-xs text-slate-400">
                {segData[0].period} · {segData[0].currency} ·{' '}
                {hasProfitBasis ? t('comparison.basisProfit') : t('comparison.basisRevenue')}
              </span>
            )}
          </div>

          {hasProfitBasis && (
            <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" />
              <span>{t('drawer.profitBasisWarning')}</span>
            </div>
          )}

          {segData.length > 0 && (
            <>
              <div style={{ height: Math.max(150, segData.length * 44 + 24) }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={segData}
                    layout="vertical"
                    margin={{ left: 0, right: 28, top: 4, bottom: 4 }}
                  >
                    <XAxis type="number" domain={[0, 1]} hide />
                    <YAxis
                      type="category"
                      dataKey="localizedName"
                      width={132}
                      tick={{ fill: '#CBD5E1', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      formatter={(value) => [
                        `${(Number(value) * 100).toFixed(1)}%`,
                        t('drawer.shareTooltip'),
                      ]}
                      contentStyle={{
                        background: '#0B0F19',
                        border: '1px solid #1F2937',
                        borderRadius: 8,
                        fontSize: 12,
                      }}
                      labelStyle={{ color: '#E2E8F0' }}
                      itemStyle={{ color: '#E2E8F0' }}
                    />
                    <Bar dataKey="share" radius={[0, 4, 4, 0]} barSize={18}>
                      {segData.map((s) => (
                        <Cell key={s.id} fill={s.fill} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <ul className="mt-2.5 space-y-2">
                {segData.map((s) => (
                  <li key={s.id} className="rounded-lg border border-line bg-base p-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-medium text-slate-100">
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ background: s.fill }}
                        />
                        {s.localizedName} ({(s.share * 100).toFixed(1)}%)
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="rounded border border-line bg-card px-1.5 py-0.5 text-[10px] text-slate-300">
                          {s.accounting_basis === 'profit'
                            ? t('comparison.basisProfit')
                            : t('comparison.basisRevenue')}
                        </span>
                        <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-200">
                          {t(`evidence.${s.evidence_type}`)}
                        </span>
                      </div>
                    </div>
                    <p className="mt-1 leading-relaxed text-slate-300">{s.localizedNote}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span>{s.localizedDriver}</span>
                      <span>·</span>
                      <span>
                        {t('drawer.firstChannelLabel', {
                          channel: t(`channels.${s.first_channel}`),
                        })}
                      </span>
                      {s.source_url && (
                        <a
                          href={s.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                        >
                          <ExternalLink size={10} />
                          {t('graph.sourceLink')}
                        </a>
                      )}
                    </div>
                    {s.demand_attributions.length > 0 && (
                      <div className="mt-1.5 border-t border-line/70 pt-1.5 text-[11px] text-slate-400">
                        {s.demand_attributions.map((da) => (
                          <div key={da.demand_id}>
                            <strong className="text-slate-300">{t('drawer.demandAttrTitle')}</strong>{' '}
                            {da.attributable_share !== null
                              ? `${(da.attributable_share * 100).toFixed(0)}% · ${pick(da.note)}`
                              : `${t('drawer.demandAttrUnverified')} (${pick(da.note)})`}
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {/* 右栏：与当前组合的关系 + 8 维常规敏感方向 */}
        <div className="space-y-5">
          <div>
            <h4 className="mb-2 text-sm font-medium text-slate-200">{t('drawer.relationsTitle')}</h4>
            {relatedEdges.length === 0 ? (
              <p className="rounded-lg border border-line bg-base p-3 text-xs text-slate-500">
                {t('drawer.noActiveRelations')}
              </p>
            ) : (
              <div className="space-y-2">
                {relatedEdges.map((rel) => (
                  <div key={rel.id} className="rounded-lg border border-line bg-base p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-slate-100">
                        {rel.source} ↔ {rel.target} · {t(`graph.type_${rel.type}`)}
                      </span>
                      <span className="rounded border border-line bg-card px-1.5 py-0.5 text-[10px] text-slate-300">
                        {t(`evidence.${rel.evidence_type}`)}
                      </span>
                    </div>
                    <p className="mt-1.5 leading-relaxed text-slate-300">{pick(rel.summary)}</p>
                    <p className="mt-1 text-[11px] text-slate-400">
                      <strong className="text-slate-300">{t('graph.fieldCounterexample')}</strong>
                      {pick(rel.counterexample)}
                    </p>
                    {rel.source_url && (
                      <a
                        href={rel.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                      >
                        <ExternalLink size={10} />
                        {t('graph.sourceLink')}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {asset && (
            <div>
              <h4 className="mb-2 text-sm font-medium text-slate-200">{t('drawer.factorTitle')}</h4>
              <div className="space-y-2">
                {visibleFactors.map((f) => {
                  const v = f.score;
                  const label =
                    v > 0
                      ? t('drawer.normalPos')
                      : v < 0
                        ? t('drawer.normalNeg')
                        : t('drawer.normalZero');
                  const color =
                    v > 0
                      ? palette.drawerPosText
                      : v < 0
                        ? palette.drawerNegText
                        : 'text-slate-500';
                  const barColor = v >= 0 ? palette.drawerPosBar : palette.drawerNegBar;
                  const width = Math.abs(v) * 50;
                  return (
                    <div key={f.id} className="flex items-center gap-3">
                      <span
                        className="w-40 shrink-0 truncate text-xs text-slate-400"
                        title={f.localizedDesc}
                      >
                        {f.localizedName}
                      </span>
                      <div className="relative h-2 flex-1 rounded bg-line/60">
                        <div
                          className={`absolute top-0 h-2 rounded ${
                            v >= 0 ? 'left-1/2' : 'right-1/2'
                          } ${barColor}`}
                          style={{ width: `${width}%` }}
                        />
                        <div className="absolute left-1/2 top-[-3px] h-3.5 w-px bg-slate-600" />
                      </div>
                      <span className={`w-28 shrink-0 text-right text-xs font-medium ${color}`}>
                        {label}
                        {Math.abs(v) === 2 ? t('drawer.strongSuffix') : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setShowAllFactors((v) => !v)}
                className="mt-2.5 text-xs text-sky-400 transition-colors hover:text-sky-300"
              >
                {showAllFactors ? t('drawer.collapseFactors') : t('drawer.expandFactors')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
