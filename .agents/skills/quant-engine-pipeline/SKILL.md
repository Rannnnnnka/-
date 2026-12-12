---
name: quant-engine-pipeline
description: >-
  Use when modifying market benchmarks, adding reference stocks or theme baskets,
  or updating cross-market correlation and factor precomputation in config/market_universe.json,
  scripts/build_factors.ts, src/core/quant_math.ts, or src/services/data_loader.ts.
---

# Quant Engine & Cold-Data Pipeline

## Steps
1. **Edit Config Only**: Add new markets, suffix-to-benchmark mappings (`^GSPC`, `.T` -> `^N225` with `1306.T` fallback, `.HK` -> `^HSI`, `.SS/.SH/.SZ` -> `000300.SS`), theme baskets, or reference stocks in `config/market_universe.json`.
2. **Maintain Math Purity**: Keep `src/core/quant_math.ts` free of ticker literals, sector names, or UI text. All cross-market series must:
   - Resample to weekly Friday (`W-FRI`) log returns.
   - Use **pairwise deletion** (`alignPairwise`), never global wide-table `dropna`.
   - Enforce `min_valid_weeks = 8` (return `insufficient_data` when `< 8` weeks, never `NaN` or throw).
   - Orthogonalize theme baskets against `orthogonal_benchmark` before factor regression.
3. **Regenerate Cold Cache**: Run `npm run build:factors` (or `npm run build:factors:live` for Yahoo Finance refresh) to update `data/market_factors.json`.
4. **Verify**: Run `npm run typecheck` and check `data/market_factors.json` meta counts and short-history fallback (e.g., `ANT` -> `insufficient_data`).
