/**
 * 市场徽标样式辅助函数（保留在 src/lib/analysis.ts 供各组件复用）。
 * 核心持仓归一化、情景风险聚合、历史联动检验与模拟调仓已统一迁移至 src/lib/portfolio_engine.ts。
 */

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
