import { assets, edges, factors, FACTOR_IDS } from '@/data/portfolioData';
import type { Asset, Edge } from '@/data/portfolioData';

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
  if (market.startsWith('美股')) return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  if (market === 'A股') return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
  if (market === '日股') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (market === '港股') return 'bg-violet-500/15 text-violet-300 border-violet-500/30';
  return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
}

/** 已选标的之间的全部连线：edges 优先，其次隐形宏观共振（同因子同向 |2|） */
export function buildRelations(selected: Asset[]): RelationLine[] {
  const tickers = new Set(selected.map((a) => a.ticker));
  const lines: RelationLine[] = [];
  const seen = new Set<string>();

  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  for (const e of edges) {
    if (tickers.has(e.source) && tickers.has(e.target)) {
      const key = pairKey(e.source, e.target);
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push({
        key: `edge-${e.source}-${e.target}`,
        a: e.source,
        b: e.target,
        kind: 'edge',
        polarity: e.polarity,
        relationType: e.relation_type,
        explanation: e.explanation,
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
        lines.push({
          key: `macro-${a.ticker}-${b.ticker}`,
          a: a.ticker,
          b: b.ticker,
          kind: 'macro',
          relationType: '隐形宏观共振',
          explanation: `两只股票在「${f ? f.name : shared}」这个宏观因素上同向共振（同为${a.factors[shared] > 0 ? '+2' : '-2'}），一荣俱荣、一损俱损。`,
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

/**
 * 真实分散度得分（资金权重加权版）：
 * 同一 true_camp 的资金集中度扣分 + 隐形宏观共振扣分 - 替代/对冲加分。
 * weights: ticker -> 投入金额（内部自动归一化）。
 */
export function diagnose(selected: Asset[], weights: Record<string, number>): Diagnosis {
  const n = selected.length;
  const totalAmt = selected.reduce((s, a) => s + (weights[a.ticker] ?? 0), 0);
  if (n === 0 || totalAmt <= 0) {
    return {
      score: 0,
      grade: '—',
      gradeColor: 'text-slate-400',
      markets: [],
      sectors: [],
      camps: [],
      topCamp: null,
      headline: '请先选择持仓，开始诊断。',
      detail: '',
      hedgeBonus: 0,
      concentrationPenalty: 0,
    };
  }
  const w = (a: Asset) => (weights[a.ticker] ?? 0) / totalAmt;

  const markets = [...new Set(selected.map((a) => a.market))];
  const sectors = [...new Set(selected.map((a) => a.gics_sector))];

  // 按资金占比聚合阵营
  const campW = new Map<string, number>();
  const campCount = new Map<string, number>();
  for (const a of selected) {
    campW.set(a.true_camp, (campW.get(a.true_camp) ?? 0) + w(a));
    campCount.set(a.true_camp, (campCount.get(a.true_camp) ?? 0) + 1);
  }
  const camps: CampStat[] = [...campW.entries()]
    .map(([name, cw]) => ({
      name,
      count: campCount.get(name) ?? 0,
      weightPct: Math.round(cw * 1000) / 10,
    }))
    .sort((x, y) => y.weightPct - x.weightPct);
  const topCamp = camps[0] ?? null;

  // 资金加权集中度：同阵营两两资金乘积 / 全部两两资金乘积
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

  // 隐形汇率暴露扣分：多数资金同押「美元走强/日元贬值」
  const fxPositiveW = selected
    .filter((a) => a.factors['usd_strength'] > 0)
    .reduce((s, a) => s + w(a), 0);
  if (n >= 3 && fxPositiveW > 0.6) {
    concentrationPenalty += 18 + fxPositiveW * 10;
  }

  // 隐形宏观共振扣分（按资金乘积折算，等权时与旧口径一致）
  const relationLines = buildRelations(selected);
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

  // 加分：天然对冲（substitute 连线，按资金乘积）+ 主要因子上一正一负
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
      ? '真分散'
      : score >= 50
        ? '部分分散'
        : score >= 30
          ? '伪分散'
          : '高度伪分散';
  const gradeColor =
    score >= 75 ? 'text-emerald-400' : score >= 50 ? 'text-amber-400' : 'text-rose-400';

  const campText = camps
    .slice(0, 2)
    .map((c) => `【${c.name}】`)
    .join(' 和 ');
  const concentrated = totalPairW > 0 && samePairW / totalPairW >= 0.4 && topCamp !== null;
  const headline = concentrated
    ? `你表面分散在 ${markets.length} 个市场、${sectors.length} 个传统行业，但底层有 ${topCamp!.weightPct}% 的资金集中在 ${campText}，存在明显的伪分散风险`
    : `你分散在 ${markets.length} 个市场、${sectors.length} 个传统行业，底层阵营也足够分散，未发现明显的伪分散集中`;

  const detail = concentrated
    ? `${topCamp!.weightPct}% 的资金压在${topCamp!.name}（${topCamp!.count} 只标的）。${substituteW > 0 ? `组合里存在天然对冲关系，略微缓解了集中风险。` : '组合内没有任何对冲关系，一旦该阵营逻辑逆转会整体承压。'}`
    : substituteW > 0
      ? `组合里有天然对冲关系，底层风险互相对冲，结构健康。`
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

/** 隐形汇率暴露：按资金权重统计押注「美元走强/日元贬值」的比例 */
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
  direction: number; // -2..2，已考虑 invert_for_shock
}

/** direction = 受损程度：正数受损（红 ↓），负数受益（绿 ↑） */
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

/** 对冲解药：从未选标的里挑 3 个，在最脆弱因子上方向相反或有 substitute 连线 */
export function recommendRemedies(selected: Asset[], factorId: string | null): RemedyPick[] {
  if (selected.length < 2) return [];
  const inPortfolio = new Set(selected.map((a) => a.ticker));

  // 找最脆弱因子：组合内受损标的数量最多的因子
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
      if (score < 0) reasons.push(`在「${weakFactor.name}」上方向相反，天然抗跌`);
      if (hasSubstitute) reasons.push('与现有持仓存在替代/对冲关系');
      picks.push({ asset: cand, reason: reasons.join('；') });
    }
  }
  picks.sort(
    (a, b) =>
      damage(a.asset.factors[weakFactor.id] ?? 0) - damage(b.asset.factors[weakFactor.id] ?? 0),
  );
  return picks.slice(0, 3);
}
