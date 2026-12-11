import { useState } from 'react';
import { X, TrendingUp, TrendingDown } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Cell, ResponsiveContainer, Tooltip } from 'recharts';
import type { Asset } from '@/data/portfolioData';
import { factors, FACTOR_IDS } from '@/data/portfolioData';
import { FACTOR_I18N } from '@/data/bilingualCatalog';
import { useI18n } from '@/i18n';
import { getLocalizedStockField } from '@/services/data_loader';
import { marketBadgeColor } from '@/lib/analysis';

interface Props {
  asset: Asset;
  shockDirection: number | null;
  onClose: () => void;
}

const SEGMENT_COLORS = ['#38BDF8', '#F59E0B', '#34D399', '#F472B6', '#A78BFA', '#F87171'];

export default function AssetDrawer({ asset, shockDirection, onClose }: Props) {
  const { lang, t, palette } = useI18n();
  const [showAll, setShowAll] = useState(false);

  const stockName = getLocalizedStockField(asset.ticker, 'name', asset.name, lang);
  const stockMarket = getLocalizedStockField(asset.ticker, 'market', asset.market, lang);
  const stockSector = getLocalizedStockField(asset.ticker, 'sector', asset.gics_sector, lang);
  const stockCamp = getLocalizedStockField(asset.ticker, 'camp', asset.true_camp, lang);

  const segData = [...asset.segments]
    .sort((a, b) => b.share - a.share)
    .map((s, i) => ({ ...s, fill: SEGMENT_COLORS[i % SEGMENT_COLORS.length] }));

  const factorRows = FACTOR_IDS.map((id) => {
    const f = factors.find((x) => x.id === id)!;
    const i18n = FACTOR_I18N[id];
    return {
      ...f,
      name: i18n ? i18n.name[lang] : f.name,
      description: i18n ? i18n.description[lang] : f.description,
      score: asset.factors[id] ?? 0,
    };
  });
  const visibleFactors = showAll ? factorRows : factorRows.slice(0, 4);
  const hiddenStrong = factorRows.filter(
    (r) => Math.abs(r.score) === 2 && !showAll && factorRows.slice(0, 4).every((v) => v.id !== r.id),
  );

  return (
    <div className="border-t border-line bg-[#0E1422] p-4 sm:p-6">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold text-slate-100">{stockName}</h3>
            <span className="text-xs text-slate-400">{asset.ticker}</span>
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
          onClick={onClose}
          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/5 hover:text-slate-200"
          aria-label={t('drawer.closeAria')}
        >
          <X size={18} />
        </button>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <h4 className="mb-2 text-sm font-medium text-slate-300">
            {t('drawer.revenueTitle')}
            <span className="ml-2 text-xs font-normal text-slate-500">
              {asset.segments[0]?.period}
            </span>
          </h4>
          <div style={{ height: 190 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={segData} layout="vertical" margin={{ left: 0, right: 36, top: 0, bottom: 0 }}>
                <XAxis type="number" domain={[0, 1]} hide />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={110}
                  tick={{ fill: '#94A3B8', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  formatter={(value) => [`${(Number(value) * 100).toFixed(0)}%`, t('drawer.revenueTooltip')]}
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
                  {segData.map((s, i) => (
                    <Cell key={i} fill={s.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ul className="mt-2 space-y-1">
            {segData.map((s) => (
              <li key={s.name} className="flex items-start gap-2 text-xs text-slate-400">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: s.fill }} />
                <span>
                  <span className="text-slate-200">
                    {s.name} {Math.round(s.share * 100)}%
                  </span>{' '}
                  · {s.note}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h4 className="mb-2 text-sm font-medium text-slate-300">{t('drawer.factorTitle')}</h4>
          <div className="space-y-2">
            {visibleFactors.map((f) => {
              const v = f.score;
              const label = v > 0 ? t('drawer.benefited') : v < 0 ? t('drawer.pressured') : t('drawer.neutral');
              const color = v > 0 ? palette.drawerPosText : v < 0 ? palette.drawerNegText : 'text-slate-500';
              const barColor = v >= 0 ? palette.drawerPosBar : palette.drawerNegBar;
              const width = Math.abs(v) * 50;
              return (
                <div key={f.id} className="flex items-center gap-3">
                  <span className="w-36 shrink-0 truncate text-xs text-slate-400" title={f.description}>
                    {f.name}
                  </span>
                  <div className="relative h-2 flex-1 rounded bg-line/60">
                    <div
                      className={`absolute top-0 h-2 rounded ${v >= 0 ? 'left-1/2' : 'right-1/2'} ${barColor}`}
                      style={{ width: `${width}%` }}
                    />
                    <div className="absolute left-1/2 top-[-3px] h-3.5 w-px bg-slate-600" />
                  </div>
                  <span className={`w-20 shrink-0 text-right text-xs font-medium ${color}`}>
                    {label}
                    {v !== 0 && Math.abs(v) === 2 ? t('drawer.strongSuffix') : ''}
                  </span>
                </div>
              );
            })}
          </div>
          {!showAll && (
            <button
              onClick={() => setShowAll(true)}
              className="mt-3 text-xs text-sky-400 transition-colors hover:text-sky-300"
            >
              {t('drawer.expandFactors')}
            </button>
          )}
          {showAll && hiddenStrong.length === 0 && (
            <button
              onClick={() => setShowAll(false)}
              className="mt-3 text-xs text-slate-500 transition-colors hover:text-slate-300"
            >
              {t('drawer.collapseFactors')}
            </button>
          )}
          {shockDirection !== null && shockDirection !== 0 && (
            <div
              className={`mt-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                shockDirection > 0 ? palette.hurtBadge : palette.gainBadge
              }`}
            >
              {shockDirection > 0 ? <TrendingDown size={16} /> : <TrendingUp size={16} />}
              {t('drawer.shockText', {
                impact: shockDirection > 0 ? t('drawer.impactHurt') : t('drawer.impactGain'),
                magnitude:
                  Math.abs(shockDirection) >= 2
                    ? t('drawer.magnitudeStrong')
                    : t('drawer.magnitudeNormal'),
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
