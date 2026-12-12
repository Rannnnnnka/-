---
name: plain-language-translator
description: >-
  Use when updating src/presenters/text_translator.ts or UI copy for Hidden Correlation X-Ray
  and Hidden Style Radar so statistical outputs are translated into plain language without jargon.
---

# Plain-Language Financial Translator

## Steps
1. **Keep Jargon Out of UI**: Never pass or render `残差`, `β`, `p-value`, `Spearman`, `OLS`, `W-FRI`, or `Pairwise` in React components.
2. **Apply Translation Thresholds** (read from `config/market_universe.json` -> `thresholds`):
   - **Co-Movement Alerts**: Report both cross-sector (`Hidden Overlap`) and same-sector (`Same-Sector Concentration`) pairs when `corr >= 0.5`, expressing the correlation honestly as a plain-language direction + coefficient (e.g. `强同向，系数 +0.69` / `偏同向，系数 +0.42`) — **never** write `"69% 的时间同涨同跌"`, `"联动度 69%"`, or `"能对冲 69% 的损失"`.
   - **Theme Style Attribution** (after stripping self-overlap from theme baskets):
     - `beta > 0.3` and `p < 0.1` -> `ui_labels.positive` (Tailwind)
     - `beta < -0.3` and `p < 0.1` -> `ui_labels.negative` (Capital Rotation)
     - Otherwise -> `ui_labels.neutral` (auto-collapsed & muted in Radar UI)
   - **Short History (`< 8` weeks)**: Emit `ui_copy.insufficient_data_message` without breaking other pairs.
3. **Verify**: Audit `src/components/HiddenCorrelationXRay.tsx` and `src/components/ThemeExposureRadar.tsx` to ensure zero forbidden statistical terms appear.
