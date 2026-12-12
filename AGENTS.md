# Portfolio X-Ray — Project Rules

## 1. Four-Layer Architecture & Anti-Jargon Boundary
- Keep the 4-layer boundary strict: `config/market_universe.json` → `scripts/build_factors.ts` (`data/market_factors.json`) → `src/core/quant_math.ts` → `src/services/data_loader.ts` → `src/presenters/text_translator.ts`.
- `src/core/quant_math.ts` must contain **zero** stock names, sector names, ticker literals, or UI copy.
- **Never** leak statistical jargon (`残差`, `β`, `p-value`, `Spearman`, `OLS`, `W-FRI`, `Pairwise`) into frontend components (`src/components/*`), even if asked for a quick metric badge. Always translate into plain language in `src/presenters/text_translator.ts`.

## 2. Bilingual i18n & Market Color Convention
- **Zero** `lang === 'en'` / `lang === 'zh'` ternaries anywhere in TSX or presenters. Put all static copy in `src/locales/zh.json` & `src/locales/en.json` via `t()`, and domain copy as `{ "zh": "...", "en": "..." }` in `config/market_universe.json`.
- Charts and cards must render **only** the active language (`zh` or `en`), never mixed bilingual text.
- Always use `palette` from `useI18n()` for directional colors (`zh`: Red-Up / Green-Down; `en`: Green-Up / Red-Down).

## Workflow Skills
- `quant-engine-pipeline`: Cross-market `W-FRI` alignment, pairwise deletion, `< 8` weeks guard, and `build:factors` cold-data workflow.
- `plain-language-translator`: Thresholds and templates for translating residual correlation and factor exposure into plain-language UI copy.
- `bilingual-finance-i18n`: Updating `locales/*.json`, `{ zh, en }` universe configs, and `palette` directional colors.
- `verify-and-preview`: Project-specific `build:factors`, `typecheck && build`, and `中`/`EN` + `ANT` browser verification.
