---
name: bilingual-finance-i18n
description: >-
  Use when adding or editing UI text, stock names, presets, factors, or directional colors
  across zh and en modes in src/locales/, src/i18n/, config/market_universe.json, or components.
---

# Bilingual Finance i18n & Color Conventions

## Steps
1. **Static Copy**: Add matching keys to both `src/locales/zh.json` and `src/locales/en.json`. Render in JSX strictly via `t('key', params)` from `useI18n()`. Never write `lang === 'en' ? '...' : '...'` in components.
2. **Dynamic Domain Copy**: Store `{ "zh": "...", "en": "..." }` in `config/market_universe.json` (and `src/data/bilingualCatalog.ts` for presets/factors/edges) and resolve via `pickText()` / `getLocalizedStockField()`.
3. **Single-Language Charts**: Charts and badges must show only the active language (`zh` or `en`), never mixed bilingual strings.
4. **Market Color Convention**: Always read colors from `palette` (`useI18n()`):
   - `zh`: Red-Up / Green-Down
   - `en`: Green-Up / Red-Down
5. **Verify**: Check key parity between `zh.json` and `en.json`, and test `中 / EN` toggle + `localStorage` persistence in the browser.
