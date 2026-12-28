import { inferAssetCurrency, resolveFxRateToBase, type ColdFactorsDataset, type CurrencyCode } from '@/services/data_loader';

export interface EditorRow {
  rowId: string;
  ticker: string;
  rawInput: string;
  numericAmount: number;
}

export interface MoneyBasis {
  base: CurrencyCode;
  mode: 'unified_base' | 'native_asset_currency';
}

export function rowCurrency(ticker: string, basis: MoneyBasis) {
  return basis.mode === 'unified_base' ? basis.base : inferAssetCurrency(ticker);
}

// Keep full precision in state. Only round the string shown in the amount field.
export function withAmount(row: EditorRow, numericAmount: number): EditorRow {
  const rounded = Number(numericAmount.toFixed(6));
  return { ...row, numericAmount, rawInput: String(rounded || numericAmount) };
}

export function convertRows(rows: EditorRow[], from: MoneyBasis, to: MoneyBasis, dataset: ColdFactorsDataset) {
  const result: EditorRow[] = [];
  for (const row of rows) {
    const src = rowCurrency(row.ticker, from);
    const dst = rowCurrency(row.ticker, to);
    if (src === dst || row.numericAmount === 0) {
      result.push(row);
      continue;
    }
    const { rate } = resolveFxRateToBase(src, dst, dataset);
    if (!rate || !Number.isFinite(row.numericAmount * rate)) return null;
    result.push(withAmount(row, row.numericAmount * rate));
  }
  return result;
}

export function percentState(rows: EditorRow[], basis: MoneyBasis, dataset: ColdFactorsDataset, fallback: number) {
  const converted = convertRows(rows, basis, { ...basis, mode: 'unified_base' }, dataset);
  if (!converted) return null;
  const values = converted.map(r => r.numericAmount > 0 ? r.numericAmount : 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  const anchor = total || fallback;
  const drafts = Object.fromEntries(rows.map((row, i) =>
    [row.rowId, String(Number((100 * values[i] / anchor).toFixed(4)))]));
  return { anchor, drafts };
}

export function fromBase(row: EditorRow, amount: number, basis: MoneyBasis, dataset: ColdFactorsDataset) {
  const { rate } = resolveFxRateToBase(rowCurrency(row.ticker, basis), basis.base, dataset);
  return rate ? withAmount(row, amount / rate) : null;
}
