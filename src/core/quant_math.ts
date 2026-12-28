/**
 * Pure numerical quantitative math primitives.
 *
 * Architectural boundary:
 * - Accepts only numeric arrays, date-keyed return maps, and opaque string IDs.
 * - Contains ZERO stock names, sector names, benchmark ticker literals, or UI copy.
 */

export const DEFAULT_MIN_VALID_WEEKS = 8;

export interface DailyPricePoint {
  date: string;
  close: number | null;
}

export interface WeeklyClosePoint {
  week: string;
  close: number;
}

export type ReturnSeriesMap = Map<string, number>;

export interface AlignedPair {
  weeks: string[];
  x: number[];
  y: number[];
}

export interface OLSResult {
  status: 'ok' | 'insufficient_data' | 'zero_variance';
  n: number;
  alpha: number | null;
  beta: number | null;
  rSquared: number | null;
  seBeta: number | null;
  tStat: number | null;
  pValue: number | null;
  residuals: number[];
}

export interface ResidualSeriesResult {
  status: 'ok' | 'insufficient_data';
  validWeeks: number;
  betaToBenchmark: number | null;
  rSquaredToBenchmark: number | null;
  residuals: ReturnSeriesMap;
}

export interface OrthogonalFactorResult {
  status: 'ok' | 'insufficient_data';
  validWeeks: number;
  betaToBenchmark: number | null;
  factorReturns: ReturnSeriesMap;
}

export interface PairwiseCorrelationMetric {
  status: 'ok' | 'insufficient_data' | 'self';
  corr: number | null;
  validWeeks: number;
}

export interface FactorExposureMetric {
  status: 'ok' | 'insufficient_data';
  beta: number | null;
  tStat: number | null;
  pValue: number | null;
  rSquared: number | null;
  validWeeks: number;
}

export interface ConcentrationMetrics {
  activeCount: number;
  hhi: number;
  effectiveHoldingsN: number;
  top1Weight: number;
  top3Weight: number;
}

export interface LeaveOutBasketResult {
  returns: ReturnSeriesMap;
  remainingIds: string[];
  excludedOverlapIds: string[];
  totalCount: number;
  coverageRatio: number;
}

export interface HistoricalSubperiodStats {
  status: 'ok' | 'insufficient_data';
  evaluatedWeeks: number;
  availableWeightRatio: number;
  isPartialSubportfolio: boolean;
  includedIds: string[];
  excludedIds: string[];
  cumulativeReturn: number | null;
  maxDrawdown: number | null;
  jointDownWeeks: number;
}

// ============================================================================
// 1. Concentration & Currency Return Math
// ============================================================================

/**
 * Computes capital concentration metrics from non-negative holding values.
 * Only positive entries (> 0) participate. Returns exact floating-point metrics.
 */
export function computeConcentrationMetrics(positiveValues: number[]): ConcentrationMetrics {
  const clean = positiveValues.filter((v) => Number.isFinite(v) && v > 0);
  const total = clean.reduce((s, v) => s + v, 0);
  if (clean.length === 0 || total <= 0) {
    return {
      activeCount: 0,
      hhi: 0,
      effectiveHoldingsN: 0,
      top1Weight: 0,
      top3Weight: 0,
    };
  }

  const weights = clean.map((v) => v / total).sort((a, b) => b - a);
  const hhi = weights.reduce((s, w) => s + w * w, 0);
  const effectiveHoldingsN = hhi > 0 ? 1 / hhi : 0;
  const top1Weight = weights[0] ?? 0;
  const top3Weight = weights.slice(0, 3).reduce((s, w) => s + w, 0);

  return {
    activeCount: weights.length,
    hhi,
    effectiveHoldingsN,
    top1Weight,
    top3Weight,
  };
}

/**
 * Exact base-currency simple return from local simple return and FX simple return,
 * where FX is quoted as base-currency units per 1 unit of foreign currency:
 * r_base = (1 + r_local) * (1 + r_fx) - 1
 */
export function convertLocalToBaseSimpleReturn(
  localSimpleReturn: number,
  fxSimpleReturn: number,
): number {
  return (1 + localSimpleReturn) * (1 + fxSimpleReturn) - 1;
}

/**
 * Converts a weekly log-return series in local currency into base-currency log returns
 * using a weekly FX log-return series (base currency per 1 unit of local currency).
 * Because ln(P_t * FX_t / (P_{t-1} * FX_{t-1})) = ln(P_t / P_{t-1}) + ln(FX_t / FX_{t-1}),
 * exact log-return addition equals ln((1 + r_local_simple) * (1 + r_fx_simple)).
 * Only weeks where BOTH asset and FX single-week returns exist are emitted.
 */
export function convertLogReturnsToBaseCurrency(
  localLogReturns: ReturnSeriesMap,
  fxLogReturns: ReturnSeriesMap | null,
  isSameCurrency: boolean,
): ReturnSeriesMap {
  if (isSameCurrency) {
    return new Map(localLogReturns);
  }
  const out: ReturnSeriesMap = new Map();
  if (!fxLogReturns) return out;

  for (const [week, rLocal] of localLogReturns.entries()) {
    const rFx = fxLogReturns.get(week);
    if (rFx !== undefined && Number.isFinite(rLocal) && Number.isFinite(rFx)) {
      out.set(week, rLocal + rFx);
    }
  }
  return out;
}

// ============================================================================
// 2. Weekly Friday (W-FRI) Alignment & Strict Single-Week Returns
// ============================================================================

/**
 * Maps any ISO date YYYY-MM-DD to its week-ending Friday (W-FRI).
 * Mon-Fri map forward to that week's Friday; Sat/Sun roll back to prior Friday.
 */
export function toWeekEndingFriday(isoDate: string): string | null {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v))) return null;
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(dt.getTime())) return null;

  const dow = dt.getUTCDay();
  const delta = dow >= 1 && dow <= 5 ? 5 - dow : dow === 6 ? -1 : -2;
  dt.setUTCDate(dt.getUTCDate() + delta);

  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Resamples daily close prices to W-FRI weekly closes using the last valid
 * positive trading close in each week.
 */
export function resampleToWeeklyFriday(daily: DailyPricePoint[]): WeeklyClosePoint[] {
  if (!Array.isArray(daily) || daily.length === 0) return [];

  const validSorted = daily
    .filter(
      (p) =>
        p !== null &&
        typeof p === 'object' &&
        typeof p.date === 'string' &&
        p.close !== null &&
        Number.isFinite(p.close) &&
        p.close > 0,
    )
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const byWeek = new Map<string, number>();
  for (const pt of validSorted) {
    const friday = toWeekEndingFriday(pt.date);
    if (friday) byWeek.set(friday, pt.close as number);
  }

  return [...byWeek.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([week, close]) => ({ week, close }));
}

/**
 * Computes STRICT single-week log returns r_t = ln(P_t / P_{t-1}) from W-FRI closes.
 * Multi-week returns across full-week market closures (weekGap !== 1) are excluded
 * so 2-week cumulative returns are never mixed with 1-week returns.
 */
export function computeWeeklyLogReturns(daily: DailyPricePoint[]): ReturnSeriesMap {
  const weekly = resampleToWeeklyFriday(daily);
  const returns: ReturnSeriesMap = new Map();

  for (let i = 1; i < weekly.length; i++) {
    const prev = weekly[i - 1];
    const curr = weekly[i];
    const prevMs = Date.parse(`${prev.week}T00:00:00Z`);
    const currMs = Date.parse(`${curr.week}T00:00:00Z`);
    const weekGap = Math.round((currMs - prevMs) / (7 * 24 * 3600 * 1000));
    if (weekGap !== 1) continue;

    const r = Math.log(curr.close / prev.close);
    if (Number.isFinite(r)) {
      returns.set(curr.week, r);
    }
  }
  return returns;
}

export function recordToReturnMap(rec: Record<string, number> | undefined | null): ReturnSeriesMap {
  const map: ReturnSeriesMap = new Map();
  if (!rec) return map;
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      map.set(k, v);
    }
  }
  return map;
}

export function returnMapToRecord(map: ReturnSeriesMap, decimals = 6): Record<string, number> {
  const out: Record<string, number> = {};
  const factor = Math.pow(10, decimals);
  for (const k of [...map.keys()].sort()) {
    const v = map.get(k);
    if (v !== undefined && Number.isFinite(v)) {
      out[k] = Math.round(v * factor) / factor;
    }
  }
  return out;
}

/**
 * Strict pairwise deletion alignment between two series within an optional week window.
 */
export function alignPairwise(
  seriesA: ReturnSeriesMap,
  seriesB: ReturnSeriesMap,
  allowedWeeks?: Set<string>,
): AlignedPair {
  const weeks: string[] = [];
  const x: number[] = [];
  const y: number[] = [];

  for (const w of [...seriesA.keys()].sort()) {
    if (allowedWeeks && !allowedWeeks.has(w)) continue;
    const va = seriesA.get(w);
    const vb = seriesB.get(w);
    if (va !== undefined && vb !== undefined && Number.isFinite(va) && Number.isFinite(vb)) {
      weeks.push(w);
      x.push(va);
      y.push(vb);
    }
  }
  return { weeks, x, y };
}

// ============================================================================
// 3. OLS Regression, Student-t p-Value, and Spearman Rank Correlation
// ============================================================================

function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zz = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i++) {
    x += p[i] / (zz + i);
  }
  const t = zz + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
  const MAX_ITER = 200;
  const EPS = 3e-12;
  const FPMIN = 1e-30;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITER; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

export function studentTTwoSidedPValue(tStat: number, df: number): number {
  if (!Number.isFinite(tStat) || df <= 0) return 1;
  if (tStat === 0) return 1;
  const x = df / (df + tStat * tStat);
  return Math.max(0, Math.min(1, regularizedIncompleteBeta(x, df / 2, 0.5)));
}

export function runOLS(
  x: number[],
  y: number[],
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): OLSResult {
  const n = Math.min(x.length, y.length);
  if (n < minSamples) {
    return {
      status: 'insufficient_data',
      n,
      alpha: null,
      beta: null,
      rSquared: null,
      seBeta: null,
      tStat: null,
      pValue: null,
      residuals: [],
    };
  }

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }

  if (sxx <= 1e-18) {
    return {
      status: 'zero_variance',
      n,
      alpha: null,
      beta: null,
      rSquared: null,
      seBeta: null,
      tStat: null,
      pValue: null,
      residuals: [],
    };
  }

  const beta = sxy / sxx;
  const alpha = meanY - beta * meanX;
  const residuals = new Array<number>(n);
  let sse = 0;
  for (let i = 0; i < n; i++) {
    const eps = y[i] - (alpha + beta * x[i]);
    residuals[i] = eps;
    sse += eps * eps;
  }

  const df = n - 2;
  const rSquared = syy > 1e-18 ? Math.max(0, Math.min(1, 1 - sse / syy)) : 0;
  const mse = df > 0 ? sse / df : 0;
  const seBeta = Math.sqrt(Math.max(0, mse / sxx));

  let tStat: number;
  let pValue: number;
  if (seBeta <= 1e-15) {
    tStat = Math.abs(beta) <= 1e-15 ? 0 : Math.sign(beta) * 1e6;
    pValue = Math.abs(beta) <= 1e-15 ? 1 : 0;
  } else {
    tStat = beta / seBeta;
    pValue = studentTTwoSidedPValue(tStat, df);
  }

  return {
    status: 'ok',
    n,
    alpha,
    beta,
    rSquared,
    seBeta,
    tStat,
    pValue,
    residuals,
  };
}

function toAverageRanks(values: number[]): number[] {
  const n = values.length;
  const indexed = values.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k].idx] = avgRank;
    i = j + 1;
  }
  return ranks;
}

function pearsonCorrelation(x: number[], y: number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 2) return null;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  if (denom <= 1e-18) return null;
  return Math.max(-1, Math.min(1, cov / denom));
}

export function spearmanCorrelation(
  x: number[],
  y: number[],
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): number | null {
  const n = Math.min(x.length, y.length);
  if (n < minSamples) return null;
  return pearsonCorrelation(toAverageRanks(x.slice(0, n)), toAverageRanks(y.slice(0, n)));
}

// ============================================================================
// 4. Residuals, Self-Overlap-Free Theme Baskets, Matrices & Stress Subperiods
// ============================================================================

export function extractBenchmarkResiduals(
  assetReturns: ReturnSeriesMap | undefined,
  benchmarkReturns: ReturnSeriesMap | undefined,
  allowedWeeks: Set<string>,
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): ResidualSeriesResult {
  if (!assetReturns || !benchmarkReturns || assetReturns.size === 0 || benchmarkReturns.size === 0) {
    return {
      status: 'insufficient_data',
      validWeeks: 0,
      betaToBenchmark: null,
      rSquaredToBenchmark: null,
      residuals: new Map(),
    };
  }

  const aligned = alignPairwise(benchmarkReturns, assetReturns, allowedWeeks);
  const ols = runOLS(aligned.x, aligned.y, minSamples);
  if (ols.status !== 'ok') {
    return {
      status: 'insufficient_data',
      validWeeks: aligned.weeks.length,
      betaToBenchmark: null,
      rSquaredToBenchmark: null,
      residuals: new Map(),
    };
  }

  const residuals: ReturnSeriesMap = new Map();
  for (let i = 0; i < aligned.weeks.length; i++) {
    residuals.set(aligned.weeks[i], ols.residuals[i]);
  }

  return {
    status: 'ok',
    validWeeks: aligned.weeks.length,
    betaToBenchmark: ols.beta,
    rSquaredToBenchmark: ols.rSquared,
    residuals,
  };
}

export function computeEqualWeightBasketReturns(
  memberReturnMaps: ReturnSeriesMap[],
  sortedWeeks: string[],
): ReturnSeriesMap {
  const basketReturns: ReturnSeriesMap = new Map();
  for (const week of sortedWeeks) {
    let sum = 0;
    let count = 0;
    for (const m of memberReturnMaps) {
      const val = m.get(week);
      if (val !== undefined && Number.isFinite(val)) {
        sum += val;
        count++;
      }
    }
    if (count > 0) {
      basketReturns.set(week, sum / count);
    }
  }
  return basketReturns;
}

/**
 * Computes equal-weighted basket returns after stripping excluded IDs
 * (removes self-mechanical correlation when tested asset(s) belong to the basket).
 */
export function computeLeaveOutBasketReturns(
  memberIds: string[],
  returnsById: Record<string, ReturnSeriesMap | undefined>,
  excludedIds: Set<string>,
  sortedWeeks: string[],
): LeaveOutBasketResult {
  const remainingIds: string[] = [];
  const excludedOverlapIds: string[] = [];

  for (const id of memberIds) {
    if (excludedIds.has(id)) {
      excludedOverlapIds.push(id);
    } else if (returnsById[id] && returnsById[id]!.size > 0) {
      remainingIds.push(id);
    }
  }

  const totalCount = memberIds.length;
  const coverageRatio = totalCount > 0 ? remainingIds.length / totalCount : 0;
  if (remainingIds.length === 0) {
    return {
      returns: new Map(),
      remainingIds,
      excludedOverlapIds,
      totalCount,
      coverageRatio: 0,
    };
  }

  const maps = remainingIds.map((id) => returnsById[id]!);
  return {
    returns: computeEqualWeightBasketReturns(maps, sortedWeeks),
    remainingIds,
    excludedOverlapIds,
    totalCount,
    coverageRatio,
  };
}

export function orthogonalizeFactor(
  basketReturns: ReturnSeriesMap,
  benchmarkReturns: ReturnSeriesMap | undefined,
  allowedWeeks: Set<string>,
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): OrthogonalFactorResult {
  if (!benchmarkReturns || basketReturns.size < minSamples) {
    return {
      status: 'insufficient_data',
      validWeeks: basketReturns.size,
      betaToBenchmark: null,
      factorReturns: new Map(),
    };
  }

  const aligned = alignPairwise(benchmarkReturns, basketReturns, allowedWeeks);
  const ols = runOLS(aligned.x, aligned.y, minSamples);
  if (ols.status !== 'ok') {
    return {
      status: 'insufficient_data',
      validWeeks: aligned.weeks.length,
      betaToBenchmark: null,
      factorReturns: new Map(),
    };
  }

  const factorReturns: ReturnSeriesMap = new Map();
  for (let i = 0; i < aligned.weeks.length; i++) {
    factorReturns.set(aligned.weeks[i], ols.residuals[i]);
  }

  return {
    status: 'ok',
    validWeeks: aligned.weeks.length,
    betaToBenchmark: ols.beta,
    factorReturns,
  };
}

/**
 * Computes pairwise Spearman correlation matrix directly on raw return maps (before stripping benchmarks).
 */
export function computeRawPairwiseSpearmanMatrix(
  ids: string[],
  returnsById: Record<string, ReturnSeriesMap | undefined>,
  allowedWeeks: Set<string>,
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): Record<string, Record<string, PairwiseCorrelationMetric>> {
  const matrix: Record<string, Record<string, PairwiseCorrelationMetric>> = {};

  for (let i = 0; i < ids.length; i++) {
    const idA = ids[i];
    matrix[idA] = {};
    const mapA = returnsById[idA];
    const countA = mapA ? [...mapA.keys()].filter((w) => allowedWeeks.has(w)).length : 0;

    for (let j = 0; j < ids.length; j++) {
      const idB = ids[j];
      if (i === j) {
        const ok = countA >= minSamples;
        matrix[idA][idB] = {
          status: ok ? 'self' : 'insufficient_data',
          corr: ok ? 1 : null,
          validWeeks: countA,
        };
        continue;
      }

      const mapB = returnsById[idB];
      if (!mapA || !mapB) {
        matrix[idA][idB] = {
          status: 'insufficient_data',
          corr: null,
          validWeeks: 0,
        };
        continue;
      }

      const aligned = alignPairwise(mapA, mapB, allowedWeeks);
      const rho = spearmanCorrelation(aligned.x, aligned.y, minSamples);
      if (rho === null || aligned.weeks.length < minSamples) {
        matrix[idA][idB] = {
          status: 'insufficient_data',
          corr: null,
          validWeeks: aligned.weeks.length,
        };
      } else {
        matrix[idA][idB] = {
          status: 'ok',
          corr: rho,
          validWeeks: aligned.weeks.length,
        };
      }
    }
  }
  return matrix;
}

export function computePairwiseSpearmanMatrix(
  ids: string[],
  residualsById: Record<string, ResidualSeriesResult>,
  allowedWeeks: Set<string>,
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): Record<string, Record<string, PairwiseCorrelationMetric>> {
  const matrix: Record<string, Record<string, PairwiseCorrelationMetric>> = {};

  for (let i = 0; i < ids.length; i++) {
    const idA = ids[i];
    matrix[idA] = {};
    const resA = residualsById[idA];

    for (let j = 0; j < ids.length; j++) {
      const idB = ids[j];
      if (i === j) {
        matrix[idA][idB] = {
          status: resA && resA.status === 'ok' ? 'self' : 'insufficient_data',
          corr: resA && resA.status === 'ok' ? 1 : null,
          validWeeks: resA?.validWeeks ?? 0,
        };
        continue;
      }

      const resB = residualsById[idB];
      if (!resA || !resB || resA.status !== 'ok' || resB.status !== 'ok') {
        matrix[idA][idB] = {
          status: 'insufficient_data',
          corr: null,
          validWeeks: Math.min(resA?.validWeeks ?? 0, resB?.validWeeks ?? 0),
        };
        continue;
      }

      const aligned = alignPairwise(resA.residuals, resB.residuals, allowedWeeks);
      const rho = spearmanCorrelation(aligned.x, aligned.y, minSamples);
      if (rho === null || aligned.weeks.length < minSamples) {
        matrix[idA][idB] = {
          status: 'insufficient_data',
          corr: null,
          validWeeks: aligned.weeks.length,
        };
      } else {
        matrix[idA][idB] = {
          status: 'ok',
          corr: rho,
          validWeeks: aligned.weeks.length,
        };
      }
    }
  }
  return matrix;
}

/**
 * Computes fixed-cohort portfolio residual series WITHOUT silently changing cohort composition
 * from week to week. Only holdings with valid residual coverage across the window are included
 * in the evaluated subportfolio; returns both the series and exact coverage ratio.
 */
export function computeFixedCohortPortfolioSeries(
  ids: string[],
  weightsById: Record<string, number>,
  seriesById: Record<string, ReturnSeriesMap | undefined>,
  sortedWeeks: string[],
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): {
  series: ReturnSeriesMap;
  includedIds: string[];
  excludedIds: string[];
  coveredWeightRatio: number;
} {
  const totalWeight = ids.reduce((s, id) => s + Math.max(0, weightsById[id] ?? 0), 0);
  if (ids.length === 0 || totalWeight <= 0) {
    return { series: new Map(), includedIds: [], excludedIds: [...ids], coveredWeightRatio: 0 };
  }

  const allowed = new Set(sortedWeeks);
  const includedIds: string[] = [];
  const excludedIds: string[] = [];
  let coveredWeight = 0;

  for (const id of ids) {
    const w = Math.max(0, weightsById[id] ?? 0);
    if (w <= 0) continue;
    const s = seriesById[id];
    const count = s ? [...s.keys()].filter((wk) => allowed.has(wk)).length : 0;
    if (s && count >= minSamples) {
      includedIds.push(id);
      coveredWeight += w;
    } else {
      excludedIds.push(id);
    }
  }

  const out: ReturnSeriesMap = new Map();
  if (includedIds.length === 0 || coveredWeight <= 0) {
    return { series: out, includedIds, excludedIds, coveredWeightRatio: 0 };
  }

  // Strictly require ALL included cohort members to be present on a given week
  // so weights remain constant and never silently shift across weeks!
  for (const week of sortedWeeks) {
    let allPresent = true;
    let weightedSimple = 0;
    for (const id of includedIds) {
      const logR = seriesById[id]?.get(week);
      if (logR === undefined || !Number.isFinite(logR)) {
        allPresent = false;
        break;
      }
      const normW = Math.max(0, weightsById[id] ?? 0) / coveredWeight;
      weightedSimple += normW * (Math.exp(logR) - 1);
    }
    if (allPresent && weightedSimple > -1) {
      out.set(week, Math.log(1 + weightedSimple));
    }
  }

  return {
    series: out,
    includedIds,
    excludedIds,
    coveredWeightRatio: coveredWeight / totalWeight,
  };
}

export function regressOnFactors(
  targetResiduals: ReturnSeriesMap,
  factorsById: Record<string, OrthogonalFactorResult>,
  allowedWeeks: Set<string>,
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): Record<string, FactorExposureMetric> {
  const out: Record<string, FactorExposureMetric> = {};

  for (const [factorId, factor] of Object.entries(factorsById)) {
    if (!factor || factor.status !== 'ok' || targetResiduals.size < minSamples) {
      out[factorId] = {
        status: 'insufficient_data',
        beta: null,
        tStat: null,
        pValue: null,
        rSquared: null,
        validWeeks: Math.min(targetResiduals.size, factor?.validWeeks ?? 0),
      };
      continue;
    }

    const aligned = alignPairwise(factor.factorReturns, targetResiduals, allowedWeeks);
    const ols = runOLS(aligned.x, aligned.y, minSamples);
    if (ols.status !== 'ok' || ols.beta === null || ols.pValue === null) {
      out[factorId] = {
        status: 'insufficient_data',
        beta: null,
        tStat: null,
        pValue: null,
        rSquared: null,
        validWeeks: aligned.weeks.length,
      };
    } else {
      out[factorId] = {
        status: 'ok',
        beta: ols.beta,
        tStat: ols.tStat,
        pValue: ols.pValue,
        rSquared: ols.rSquared,
        validWeeks: aligned.weeks.length,
      };
    }
  }
  return out;
}

/**
 * Simulates buy-and-hold (drifting from initial target weights without silent weekly redistribution)
 * over a selected historical window to evaluate cumulative return, max drawdown, and joint-down weeks.
 */
export function computeSubperiodDrawdownStats(
  ids: string[],
  weightsById: Record<string, number>,
  logReturnsById: Record<string, ReturnSeriesMap | undefined>,
  sortedWeeks: string[],
  minSamples = DEFAULT_MIN_VALID_WEEKS,
): HistoricalSubperiodStats {
  const cohort = computeFixedCohortPortfolioSeries(
    ids,
    weightsById,
    logReturnsById,
    sortedWeeks,
    minSamples,
  );

  if (cohort.includedIds.length === 0 || cohort.coveredWeightRatio <= 0) {
    return {
      status: 'insufficient_data',
      evaluatedWeeks: 0,
      availableWeightRatio: 0,
      isPartialSubportfolio: cohort.excludedIds.length > 0,
      includedIds: cohort.includedIds,
      excludedIds: cohort.excludedIds,
      cumulativeReturn: null,
      maxDrawdown: null,
      jointDownWeeks: 0,
    };
  }

  // Buy-and-hold wealth path starting from initial normalized weights of included cohort
  const totalIncludedWeight = cohort.includedIds.reduce(
    (s, id) => s + Math.max(0, weightsById[id] ?? 0),
    0,
  );
  const holdingsWealth = new Map<string, number>();
  for (const id of cohort.includedIds) {
    holdingsWealth.set(id, Math.max(0, weightsById[id] ?? 0) / totalIncludedWeight);
  }

  let validWeeksCount = 0;
  let peakWealth = 1.0;
  let maxDrawdown = 0;
  let jointDownWeeks = 0;

  for (const week of sortedWeeks) {
    let allPresent = true;
    for (const id of cohort.includedIds) {
      const r = logReturnsById[id]?.get(week);
      if (r === undefined || !Number.isFinite(r)) {
        allPresent = false;
        break;
      }
    }
    if (!allPresent) continue;

    validWeeksCount++;
    let allDown = true;
    let totalWealth = 0;
    for (const id of cohort.includedIds) {
      const r = logReturnsById[id]!.get(week)!;
      if (r >= 0) allDown = false;
      const nextW = (holdingsWealth.get(id) ?? 0) * Math.exp(r);
      holdingsWealth.set(id, nextW);
      totalWealth += nextW;
    }

    if (cohort.includedIds.length >= 2 && allDown) {
      jointDownWeeks++;
    }
    if (totalWealth > peakWealth) peakWealth = totalWealth;
    const dd = peakWealth > 0 ? (totalWealth - peakWealth) / peakWealth : 0;
    if (dd < maxDrawdown) maxDrawdown = dd;
  }

  if (validWeeksCount < minSamples) {
    return {
      status: 'insufficient_data',
      evaluatedWeeks: validWeeksCount,
      availableWeightRatio: cohort.coveredWeightRatio,
      isPartialSubportfolio: cohort.excludedIds.length > 0,
      includedIds: cohort.includedIds,
      excludedIds: cohort.excludedIds,
      cumulativeReturn: null,
      maxDrawdown: null,
      jointDownWeeks: 0,
    };
  }

  let finalWealth = 0;
  for (const v of holdingsWealth.values()) finalWealth += v;

  return {
    status: 'ok',
    evaluatedWeeks: validWeeksCount,
    availableWeightRatio: cohort.coveredWeightRatio,
    isPartialSubportfolio: cohort.excludedIds.length > 0,
    includedIds: cohort.includedIds,
    excludedIds: cohort.excludedIds,
    cumulativeReturn: finalWealth - 1,
    maxDrawdown,
    jointDownWeeks,
  };
}

export interface RiskAttribution {
  status: 'ok' | 'empty' | 'invalid' | 'insufficient_data' | 'flat';
  weeks: string[];
  missingIds: string[];
  weeklyVolatility: number | null;
  rows: Array<{ id: string; weight: number; share: number }>;
}

/**
 * Euler attribution of historical weekly volatility at constant current weights.
 * Cov(r_i, r_p) = (S w)_i. Pair each asset with the same full portfolio
 * series so that covariance terms add to portfolio variance, even with gaps.
 * Input returns are logs, but portfolio aggregation uses simple returns.
 */
export function computeRiskAttribution(
  ids: string[],
  weights: Record<string, number>,
  returns: Record<string, ReturnSeriesMap | null | undefined>,
  weeks: string[],
  minimum = DEFAULT_MIN_VALID_WEEKS,
): RiskAttribution {
  const empty: RiskAttribution = {
    status: 'empty', weeks: [], missingIds: [], weeklyVolatility: null, rows: [],
  };
  if (!ids.length) return empty;
  const minWeeks = Math.max(DEFAULT_MIN_VALID_WEEKS, minimum);
  const values: Record<string, ReturnSeriesMap> = {};
  const dates = [...new Set(weeks)].sort();
  const total = ids.reduce((sum, id) => sum + weights[id], 0);
  if (!Number.isFinite(total) || total <= 0 || ids.some(id => !(weights[id] > 0))) {
    return { ...empty, status: 'invalid' };
  }
  for (const id of ids) {
    const series = new Map<string, number>();
    for (const date of dates) {
      const log = returns[id]?.get(date);
      if (log === undefined || !Number.isFinite(log)) continue;
      const r = Math.expm1(log);
      if (Number.isFinite(r)) series.set(date, r);
    }
    values[id] = series;
  }
  const missingIds = ids.filter(id => values[id].size < minWeeks);
  const portfolio = new Map<string, number>();
  for (const date of dates) {
    let r = 0;
    for (const id of ids) {
      const value = values[id].get(date);
      if (value === undefined) { r = NaN; break; }
      r += weights[id] / total * value;
    }
    if (Number.isFinite(r)) portfolio.set(date, r);
  }
  const used = [...portfolio.keys()];
  const n = used.length;
  if (n < minWeeks) return { ...empty, status: 'insufficient_data', weeks: used, missingIds };
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / n;
  const avg = mean([...portfolio.values()]);
  const sumSquares = [...portfolio.values()].reduce((s, x) => s + (x - avg) ** 2, 0);
  if (!Number.isFinite(sumSquares)) return { ...empty, status: 'invalid' };
  if (sumSquares <= (n - 1) * 1e-24) {
    return { ...empty, weeks: used, status: 'flat', weeklyVolatility: 0 };
  }
  const rows = ids.map(id => {
    const { x, y } = alignPairwise(values[id], portfolio);
    const center = mean(x);
    const cross = x.reduce((s, value, i) => s + (value - center) * (y[i] - avg), 0);
    const weight = weights[id] / total;
    return { id, weight, share: weight * cross / sumSquares };
  });
  if (rows.some(row => !Number.isFinite(row.share))) return { ...empty, status: 'invalid' };
  rows.sort((a, b) => b.share - a.share || a.id.localeCompare(b.id));
  return { status: 'ok', weeks: used, missingIds, weeklyVolatility: Math.sqrt(sumSquares / (n - 1)), rows };
}
