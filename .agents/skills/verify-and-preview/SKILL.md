---
name: verify-and-preview
description: >-
  Use after completing code edits in Portfolio X-Ray to run cold-data rebuilds,
  static checks, and project-specific browser verification.
---

# Verify & Preview

## Steps
1. **Rebuild & Static Check**: Run `npm run build:factors` if `config/market_universe.json` or `src/core/quant_math.ts` changed, then `npm run typecheck && npm run build`.
2. **Browser Verification** (`npm run dev`, port `5173`, confirm `0` console errors):
   - Toggle `中` / `EN` and reload to verify `localStorage` persistence and Red-Up/Green-Down (`zh`) vs Green-Up/Red-Down (`en`) color flip.
   - Toggle `12W` / `26W` in Hidden Correlation X-Ray and `Portfolio` / `Single Holding` in Hidden Style Radar.
   - Add short-history `Anthropic (ANT)` to confirm `< 8` weeks graceful `"Unavailable"` / `"暂不评估"` fallback without crashing other pairs.
