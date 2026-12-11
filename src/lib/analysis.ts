import { assets, edges, factors, FACTOR_IDS } from '@/data/portfolioData';
import type { Asset, Edge } from '@/data/portfolioData';
import { getEdgeI18n, FACTOR_I18N } from '@/data/bilingualCatalog';
import { translateKey, type Lang } from '@/i18n';
import { getLocalizedStockField } from '@/services/data_loader';

export interface RelationLine {
  key: string;
  a: string;
  b: string;
  kind: 'edge' | 'macro';
  polarity?: Edge['polarity'];
  relationType: string;
  explanation: string;
  strength: number;
}

export function marketBadgeColor(market: string): string {
  if (market.startsWith('美股') || market.startsWith('US')) {
    return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  }
  if (market === 'A股' || market === 'China A') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  }
  if (market === '日股' || market === 'Japan') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  if (market === '港股' || market === 'Hong Kong') {
    return 'bg-violet-500/15 text-violet-300 border-violet-500/30';
  }
  return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
}

/** 已选标的之间的全部连线：edges 优先，其次隐形宏观共振（同因子同向 |2|） */
export function buildRelations(selected: Asset[], lang: Lang = 'zh'): RelationLine[] {
  const tickers = new Set(selected.map((a) => a.ticker));
  const lines: RelationLine[] = [];
  const seen = new Set<string>();

  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  for (const e of edges) {
    if (tickers.has(e.source) && tickers.has(e.target)) {
      const key = pairKey(e.source, e.target);
      if (seen.has(key)) continue;
      seen.add(key);
      const localized = getEdgeI18n(e.source, e.target, lang);
      lines.push({
        key: `edge-${e.source}-${e.target}`,
        a: e.source,
        b: e.target,
        kind: 'edge',
        polarity: e.polarity,
        relationType: localized?.relation_type ?? e.relation_type,
        explanation: localized?.explanation ?? e.explanation,
        strength: e.strength,
      });
    }
  }

  for (let i = 0; i < selected.length; i++) {
    for (let j = i + 1; j < selected.length; j++) {
      const a = selected[i];
      const b = selected[j];
      const key = pairKey(a.ticker, b.ticker);
      if (seen.has(key)) continue;
      const shared = FACTOR_IDS.find(
        (f) => a.factors[f] !== 0 && a.factors[f] === b.factors[f] && Math.abs(a.factors[f]) === 2,
      );
      if (shared) {
        const f = factors.find((x) => x.id === shared);
        const factorName = f ? FACTOR_I18N[f.id]?.name[lang] ?? f.name : shared;
        const sign = a.factors[shared] > 0 ? '+2' : '-2';
        lines.push({
          key: `macro-${a.ticker}-${b.ticker}`,
          a: a.ticker,
          b: b.ticker,
          kind: 'macro',
          relationType: translateKey(lang, 'graph.macroRelationType'),
          explanation: translateKey(lang, 'graph.macroExplanation', {
            factor: factorName,
            sign,
          }),
          strength: 3,
        });
      }
    }
  }
  return lines;
}

export interface CampStat {
  name: string;
  count: number;
  weightPct: number;
}

export interface Diagnosis {
  score: number;
  grade: string;
  gradeColor: string;
  markets: string[];
  sectors: string[];
  camps: CampStat[];
  topCamp: CampStat | null;
  headline: string;
  detail: string;
  hedgeBonus: number;
  concentrationPenalty: number;
}

export function diagnose(
  selected: Asset[],
  weights: Record<string, number>,
  lang: Lang = 'zh',
): Diagnosis {
  const n = selected.length;
  const totalAmt = selected.reduce((s, a) => s + (weights[a.ticker] ?? 0), 0);
  if (n === 0 || totalAmt <= 0) {
    return {
      score: 0,
      grade: translateKey(lang, 'diagnosis.grade.empty'),
      gradeColor: 'text-slate-400',
      markets: [],
      sectors: [],
      camps: [],
      topCamp: null,
      headline: translateKey(lang, 'diagnosis.headlineEmpty'),
      detail: '',
      hedgeBonus: 0,
      concentrationPenalty: 0,
    };
  }
  const w = (a: Asset) => (weights[a.ticker] ?? 0) / totalAmt;

  const markets = [
    ...new Set(selected.map((a) => getLocalizedStockField(a.ticker, 'market', a.market, lang))),
  ];
  const sectors = [
    ...new Set(selected.map((a) => getLocalizedStockField(a.ticker, 'sector', a.gics_sector, lang))),
  ];

  const campW = new Map<string, number>();
  const campCount = new Map<string, number>();
  for (const a of selected) {
    const campName = getLocalizedStockField(a.ticker, 'camp', a.true_camp, lang);
    campW.set(campName, (campW.get(campName) ?? 0) + w(a));
    campCount.set(campName, (campCount.get(campName) ?? 0) + 1);
  }
  const camps: CampStat[] = [...campW.entries()]
    .map(([name, cw]) => ({
      name,
      count: campCount.get(name) ?? 0,
      weightPct: Math.round(cw * 1000) / 10,
    }))
    .sort((x, y) => y.weightPct - x.weightPct);
  const topCamp = camps[0] ?? null;

  let samePairW = 0;
  let totalPairW = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const p = w(selected[i]) * w(selected[j]);
      totalPairW += p;
      if (selected[i].true_camp === selected[j].true_camp) samePairW += p;
    }
  }
  let concentrationPenalty = totalPairW > 0 ? (samePairW / totalPairW) * 55 : 0;

  const fxPositiveW = selected
    .filter((a) => a.factors['usd_strength'] > 0)
    .reduce((s, a) => s + w(a), 0);
  if (n >= 3 && fxPositiveW > 0.6) {
    concentrationPenalty += 18 + fxPositiveW * 10;
  }

  const relationLines = buildRelations(selected, lang);
  const wOf = new Map(selected.map((a) => [a.ticker, w(a)]));
  const pairW = (t1: string, t2: string) => (wOf.get(t1) ?? 0) * (wOf.get(t2) ?? 0);
  const scale = n * n;
  const macroW = relationLines
    .filter((r) => r.kind === 'macro')
    .reduce((s, r) => s + pairW(r.a, r.b), 0);
  const complementW = relationLines
    .filter((r) => r.kind === 'edge' && r.polarity === 'complement')
    .reduce((s, r) => s + pairW(r.a, r.b), 0);
  concentrationPenalty += Math.min(20, macroW * 4 * scale + complementW * 2.5 * scale);

  const substituteW = relationLines
    .filter((r) => r.polarity === 'substitute')
    .reduce((s, r) => s + pairW(r.a, r.b), 0);
  let hedgeBonus = 0;
  for (const f of factors) {
    let pos = 0;
    let neg = 0;
    for (const a of selected) {
      if (a.factors[f.id] > 0) pos += w(a);
      else if (a.factors[f.id] < 0) neg += w(a);
    }
    if (pos > 0 && neg > 0) hedgeBonus += 3;
  }
  hedgeBonus += substituteW * 24 * scale;
  hedgeBonus = Math.min(25, hedgeBonus);

  let score = 100 - concentrationPenalty + hedgeBonus;
  score = Math.max(5, Math.min(100, Math.round(score)));

  const grade =
    score >= 75
      ? translateKey(lang, 'diagnosis.grade.trueDiv')
      : score >= 50
        ? translateKey(lang, 'diagnosis.grade.partialDiv')
        : score >= 30
          ? translateKey(lang, 'diagnosis.grade.pseudoDiv')
          : translateKey(lang, 'diagnosis.grade.highPseudoDiv');
  const gradeColor =
    score >= 75 ? 'text-emerald-400' : score >= 50 ? 'text-amber-400' : 'text-rose-400';

  const campJoiner = lang === 'en' ? ' & ' : ' 和 ';
  const campText = camps
    .slice(0, 2)
    .map((c) => (lang === 'en' ? `[${c.name}]` : `【${c.name}】`))
    .join(campJoiner);
  const concentrated = totalPairW > 0 && samePairW / totalPairW >= 0.4 && topCamp !== null;
  const headline = concentrated
    ? translateKey(lang, 'diagnosis.headlineConcentrated', {
        markets: markets.length,
        sectors: sectors.length,
        topPct: topCamp!.weightPct,
        camps: campText,
      })
    : translateKey(lang, 'diagnosis.headlineDiversified', {
        markets: markets.length,
        sectors: sectors.length,
      });

  const detail = concentrated
    ? translateKey(
        lang,
        substituteW > 0 ? 'diagnosis.detailConcentratedHedged' : 'diagnosis.detailConcentratedUnhedged',
        {
          topPct: topCamp!.weightPct,
          topName: topCamp!.name,
          count: topCamp!.count,
        },
      )
    : substituteW > 0
      ? translateKey(lang, 'diagnosis.detailDiversifiedHedged')
      : '';

  return {
    score,
    grade,
    gradeColor,
    markets,
    sectors,
    camps,
    topCamp,
    headline,
    detail,
    hedgeBonus: Math.round(hedgeBonus),
    concentrationPenalty: Math.round(concentrationPenalty),
  };
}

export interface FxWarning {
  triggered: boolean;
  positivePct: number;
}

export function checkFxExposure(selected: Asset[], weights: Record<string, number>): FxWarning {
  const totalAmt = selected.reduce((s, a) => s + (weights[a.ticker] ?? 0), 0);
  if (selected.length < 3 || totalAmt <= 0) return { triggered: false, positivePct: 0 };
  const positiveW = selected
    .filter((a) => a.factors['usd_strength'] > 0)
    .reduce((s, a) => s + (weights[a.ticker] ?? 0), 0);
  const positivePct = Math.round((positiveW / totalAmt) * 1000) / 10;
  return { triggered: positivePct > 60, positivePct };
}

export interface ShockRow {
  asset: Asset;
  raw: number;
  direction: number;
}

export function applyShock(selected: Asset[], factorId: string | null): ShockRow[] {
  if (!factorId) return selected.map((asset) => ({ asset, raw: 0, direction: 0 }));
  const factor = factors.find((f) => f.id === factorId);
  const invert = factor?.invert_for_shock ?? false;
  return selected.map((asset) => {
    const raw = asset.factors[factorId] ?? 0;
    return { asset, raw, direction: invert ? raw : -raw };
  });
}

export interface RemedyPick {
  asset: Asset;
  reason: string;
}

export function recommendRemedies(
  selected: Asset[],
  factorId: string | null,
  lang: Lang = 'zh',
): RemedyPick[] {
  if (selected.length < 2) return [];
  const inPortfolio = new Set(selected.map((a) => a.ticker));

  let weakest = factorId;
  if (!weakest) {
    let bestCount = 0;
    for (const f of factors) {
      const hurt = selected.filter((a) => a.factors[f.id] < 0).length;
      if (hurt > bestCount) {
        bestCount = hurt;
        weakest = f.id;
      }
    }
  }
  if (!weakest) return [];
  const weakFactor = factors.find((f) => f.id === weakest);
  if (!weakFactor) return [];
  const invert = weakFactor.invert_for_shock;
  const damage = (raw: number) => (invert ? raw : -raw);
  const factorName = FACTOR_I18N[weakFactor.id]?.name[lang] ?? weakFactor.name;

  const picks: RemedyPick[] = [];
  for (const cand of assets) {
    if (inPortfolio.has(cand.ticker)) continue;
    const score = damage(cand.factors[weakFactor.id] ?? 0);
    const hasSubstitute = edges.some(
      (e) =>
        e.polarity === 'substitute' &&
        ((e.source === cand.ticker && inPortfolio.has(e.target)) ||
          (e.target === cand.ticker && inPortfolio.has(e.source))),
    );
    if (score < 0 || hasSubstitute) {
      const reasons: string[] = [];
      if (score < 0) {
        reasons.push(translateKey(lang, 'stress.remedyFactorReason', { factor: factorName }));
      }
      if (hasSubstitute) {
        reasons.push(translateKey(lang, 'stress.remedySubstituteReason'));
      }
      picks.push({ asset: cand, reason: reasons.join(lang === 'en' ? '; ' : '；') });
    }
  }
  picks.sort(
    (a, b) =>
      damage(a.asset.factors[weakFactor.id] ?? 0) - damage(b.asset.factors[weakFactor.id] ?? 0),
  );
  return picks.slice(0, 3);
}
