/**
 * Atomic CSV Import / Export & Schema Validator (src/lib/csv_io.ts)
 *
 * Shared by CLI (`scripts/csv_cli.ts`), browser Data Management modal, and unit tests.
 * Supports 5 structured entities: `securities`, `segments`, `drivers`, `exposures`, `relations`.
 *
 * Guarantees:
 * - Pre-import validation checks unknown securities, duplicate IDs/keys, share bounds `(0, 1]`
 *   and per-ticker sum `<= 1.01`, ISO dates (`YYYY-MM-DD`), source attribution, and enum values.
 * - Produces a dry-run diff (`toAdd`, `toUpdate`, `errors`) and NEVER mutates existing data when
 *   `errors.length > 0`.
 */

import type {
  ExchangeCode,
  SecurityAssetType,
  SecurityMasterRecord,
} from '@/services/market_data/types';
import {
  buildInternalSecurityId,
  formatCanonicalTicker,
  formatYahooSymbol,
} from '@/services/market_data/yahoo_adapter';

export type CsvEntityType = 'securities' | 'segments' | 'drivers' | 'exposures' | 'relations';

export interface CsvValidationError {
  rowNumber: number;
  field: string;
  message: string;
}

export interface CsvImportPreview<T = Record<string, unknown>> {
  ok: boolean;
  entityType: CsvEntityType;
  totalRows: number;
  toAdd: T[];
  toUpdate: T[];
  errors: CsvValidationError[];
}

const VALID_EXCHANGES = new Set<ExchangeCode>([
  'NASDAQ',
  'NYSE',
  'NYSEARCA',
  'TSE',
  'HKEX',
  'SSE',
  'SZSE',
]);
const VALID_EVIDENCE = new Set([
  'disclosed_fact',
  'analyst_inference',
  'demo_assumption',
  'pending_verification',
  'insufficient_data',
]);
const VALID_REVIEW = new Set(['approved', 'pending_review', 'rejected']);
const VALID_REL_TYPES = new Set([
  'substitutes',
  'complements',
  'supply_chain',
  'shared_demand',
  'shared_cost',
  'macro_exposure',
]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * RFC-4180 compliant CSV parser (handles quoted fields, escaped `""`, CRLF/LF, UTF-8 BOM).
 */
export function parseCsvText(rawText: string): { headers: string[]; rows: Record<string, string>[] } {
  const text = rawText.replace(/^\uFEFF/, '');
  const matrix: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) matrix.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) matrix.push(row);

  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0].map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = matrix[r][c] ?? '';
    }
    rows.push(obj);
  }
  return { headers, rows };
}

function escapeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function serializeCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  return lines.join('\n') + '\n';
}

export function exportSecuritiesToCsv(securities: SecurityMasterRecord[]): string {
  const headers = [
    'internal_id',
    'ticker',
    'code',
    'exchange',
    'yahoo_symbol',
    'name_zh',
    'name_en',
    'region',
    'currency',
    'sector_zh',
    'sector_en',
    'asset_type',
    'data_status',
    'updated_at',
  ];
  const rows = securities.map((s) => ({
    internal_id: s.internal_id,
    ticker: s.ticker,
    code: s.code,
    exchange: s.exchange,
    yahoo_symbol: s.provider_symbols.yahoo ?? '',
    name_zh: s.name.zh,
    name_en: s.name.en,
    region: s.region,
    currency: s.currency,
    sector_zh: s.sector.zh,
    sector_en: s.sector.en,
    asset_type: s.asset_type,
    data_status: s.data_status,
    updated_at: s.updated_at,
  }));
  return serializeCsv(headers, rows);
}

export function exportExposuresToCsv(
  exposures: Array<{
    id: string;
    ticker: string;
    business_name: { zh: string; en: string };
    driver_id: string;
    direction: string;
    strength: string;
    region: { zh: string; en: string };
    horizon: { zh: string; en: string };
    evidence_type: string;
    source_url: string | null;
    report_period: string;
    updated_at: string;
    review_status: string;
  }>,
): string {
  const headers = [
    'id',
    'ticker',
    'business_zh',
    'business_en',
    'driver_id',
    'direction',
    'strength',
    'region_zh',
    'region_en',
    'horizon_zh',
    'horizon_en',
    'evidence_type',
    'source_url',
    'report_period',
    'updated_at',
    'review_status',
  ];
  const rows = exposures.map((e) => ({
    id: e.id,
    ticker: e.ticker,
    business_zh: e.business_name.zh,
    business_en: e.business_name.en,
    driver_id: e.driver_id,
    direction: e.direction,
    strength: e.strength,
    region_zh: e.region.zh,
    region_en: e.region.en,
    horizon_zh: e.horizon.zh,
    horizon_en: e.horizon.en,
    evidence_type: e.evidence_type,
    source_url: e.source_url ?? '',
    report_period: e.report_period,
    updated_at: e.updated_at,
    review_status: e.review_status,
  }));
  return serializeCsv(headers, rows);
}

export function exportRelationsToCsv(
  relations: Array<{
    id: string;
    type: string;
    source: string;
    target: string;
    businesses: { zh: string; en: string };
    driver_id: string;
    evidence_type: string;
    source_url: string | null;
    report_period: string;
    updated_at: string;
    summary: { zh: string; en: string };
  }>,
): string {
  const headers = [
    'id',
    'type',
    'source',
    'target',
    'businesses_zh',
    'businesses_en',
    'driver_id',
    'evidence_type',
    'source_url',
    'report_period',
    'updated_at',
    'summary_zh',
    'summary_en',
  ];
  const rows = relations.map((r) => ({
    id: r.id,
    type: r.type,
    source: r.source,
    target: r.target,
    businesses_zh: r.businesses.zh,
    businesses_en: r.businesses.en,
    driver_id: r.driver_id,
    evidence_type: r.evidence_type,
    source_url: r.source_url ?? '',
    report_period: r.report_period,
    updated_at: r.updated_at,
    summary_zh: r.summary.zh,
    summary_en: r.summary.en,
  }));
  return serializeCsv(headers, rows);
}

export interface ValidationContext {
  knownTickers: Set<string>;
  knownDriverIds: Set<string>;
  existingIds: Set<string>;
}

/**
 * Validates CSV rows before import and produces an atomic dry-run preview (`toAdd`, `toUpdate`, `errors`).
 * If `errors.length > 0`, `ok` is `false` and callers MUST NOT apply partial writes.
 */
export function validateAndPreviewCsvImport(
  entityType: CsvEntityType,
  csvText: string,
  ctx: ValidationContext,
): CsvImportPreview {
  const { rows } = parseCsvText(csvText);
  const errors: CsvValidationError[] = [];
  const toAdd: Record<string, unknown>[] = [];
  const toUpdate: Record<string, unknown>[] = [];
  const seenKeysInBatch = new Set<string>();

  if (rows.length === 0) {
    errors.push({ rowNumber: 1, field: 'csv', message: 'CSV contains no data rows' });
    return { ok: false, entityType, totalRows: 0, toAdd, toUpdate, errors };
  }

  const segmentSumByTicker = new Map<string, number>();

  rows.forEach((raw, idx) => {
    const rowNumber = idx + 2; // 1-based including header row

    if (entityType === 'securities') {
      const code = (raw.code ?? '').trim().toUpperCase();
      const exchange = (raw.exchange ?? '').trim().toUpperCase() as ExchangeCode;
      if (!code) errors.push({ rowNumber, field: 'code', message: 'Missing security code' });
      if (!VALID_EXCHANGES.has(exchange)) {
        errors.push({ rowNumber, field: 'exchange', message: `Unsupported exchange "${raw.exchange}"` });
      }
      const updatedAt = raw.updated_at || new Date().toISOString().slice(0, 10);
      if (!ISO_DATE_RE.test(updatedAt)) {
        errors.push({ rowNumber, field: 'updated_at', message: `Invalid ISO date "${updatedAt}"` });
      }
      if (!raw.name_zh && !raw.name_en) {
        errors.push({ rowNumber, field: 'name_en', message: 'Provide at least name_zh or name_en' });
      }
      if (code && VALID_EXCHANGES.has(exchange)) {
        const internalId = buildInternalSecurityId(code, exchange);
        if (seenKeysInBatch.has(internalId)) {
          errors.push({ rowNumber, field: 'internal_id', message: `Duplicate security ${internalId} in CSV` });
          return;
        }
        seenKeysInBatch.add(internalId);
        const parsed = {
          internal_id: internalId,
          ticker: raw.ticker?.trim().toUpperCase() || formatCanonicalTicker(code, exchange),
          code: exchange === 'HKEX' && /^\d+$/.test(code) ? code.padStart(4, '0') : code,
          exchange,
          provider_symbols: { yahoo: raw.yahoo_symbol?.trim() || formatYahooSymbol(code, exchange) },
          name: { zh: raw.name_zh || raw.name_en, en: raw.name_en || raw.name_zh },
          sector: { zh: raw.sector_zh || '待补充行业', en: raw.sector_en || 'Pending Sector Audit' },
          asset_type: (raw.asset_type || 'equity') as SecurityAssetType,
          updated_at: updatedAt,
        };
        if (ctx.existingIds.has(internalId) || ctx.knownTickers.has(parsed.ticker)) {
          toUpdate.push(parsed);
        } else {
          toAdd.push(parsed);
        }
      }
      return;
    }

    if (entityType === 'segments') {
      const id = (raw.id ?? '').trim();
      const ticker = (raw.ticker ?? '').trim().toUpperCase();
      const share = Number(raw.share);
      const basis = (raw.accounting_basis ?? '').trim();
      const evType = (raw.evidence_type ?? '').trim();
      const sourceNote = (raw.source_note_zh || raw.source_note_en || raw.source_url || '').trim();

      if (!id) errors.push({ rowNumber, field: 'id', message: 'Missing segment id' });
      if (!ctx.knownTickers.has(ticker)) {
        errors.push({ rowNumber, field: 'ticker', message: `Unknown security "${ticker}"` });
      }
      if (!Number.isFinite(share) || share <= 0 || share > 1) {
        errors.push({ rowNumber, field: 'share', message: `Invalid segment share "${raw.share}" (must be in (0, 1])` });
      } else if (ticker) {
        segmentSumByTicker.set(ticker, (segmentSumByTicker.get(ticker) ?? 0) + share);
      }
      if (basis !== 'revenue' && basis !== 'profit') {
        errors.push({ rowNumber, field: 'accounting_basis', message: `Invalid accounting_basis "${basis}"` });
      }
      if (!VALID_EVIDENCE.has(evType)) {
        errors.push({ rowNumber, field: 'evidence_type', message: `Invalid evidence_type "${evType}"` });
      }
      if (!sourceNote) {
        errors.push({ rowNumber, field: 'source_note', message: 'Missing source note or source_url' });
      }
      if (id) {
        if (seenKeysInBatch.has(id)) {
          errors.push({ rowNumber, field: 'id', message: `Duplicate segment id "${id}" in CSV` });
          return;
        }
        seenKeysInBatch.add(id);
        const rec = { ...raw, id, ticker, share };
        if (ctx.existingIds.has(id)) toUpdate.push(rec);
        else toAdd.push(rec);
      }
      return;
    }

    if (entityType === 'drivers') {
      const id = (raw.id ?? '').trim();
      if (!id) errors.push({ rowNumber, field: 'id', message: 'Missing driver id' });
      if (!raw.name_zh || !raw.name_en) {
        errors.push({ rowNumber, field: 'name_zh', message: 'Drivers require both name_zh and name_en' });
      }
      if (id) {
        if (seenKeysInBatch.has(id)) {
          errors.push({ rowNumber, field: 'id', message: `Duplicate driver id "${id}" in CSV` });
          return;
        }
        seenKeysInBatch.add(id);
        if (ctx.knownDriverIds.has(id)) toUpdate.push(raw);
        else toAdd.push(raw);
      }
      return;
    }

    if (entityType === 'exposures') {
      const id = (raw.id ?? '').trim();
      const ticker = (raw.ticker ?? '').trim().toUpperCase();
      const driverId = (raw.driver_id ?? '').trim();
      const direction = (raw.direction ?? '').trim();
      const evType = (raw.evidence_type ?? '').trim();
      const reviewStatus = (raw.review_status || 'pending_review').trim();
      const updatedAt = raw.updated_at || new Date().toISOString().slice(0, 10);

      if (!id) errors.push({ rowNumber, field: 'id', message: 'Missing exposure id' });
      if (!ctx.knownTickers.has(ticker)) {
        errors.push({ rowNumber, field: 'ticker', message: `Unknown security "${ticker}"` });
      }
      if (!ctx.knownDriverIds.has(driverId)) {
        errors.push({ rowNumber, field: 'driver_id', message: `Unknown driver_id "${driverId}"` });
      }
      if (direction !== 'positive' && direction !== 'negative') {
        errors.push({ rowNumber, field: 'direction', message: `Invalid direction "${direction}"` });
      }
      if (!VALID_EVIDENCE.has(evType)) {
        errors.push({ rowNumber, field: 'evidence_type', message: `Invalid evidence_type "${evType}"` });
      }
      if (!VALID_REVIEW.has(reviewStatus)) {
        errors.push({ rowNumber, field: 'review_status', message: `Invalid review_status "${reviewStatus}"` });
      }
      if (!ISO_DATE_RE.test(updatedAt)) {
        errors.push({ rowNumber, field: 'updated_at', message: `Invalid ISO date "${updatedAt}"` });
      }
      if (evType === 'disclosed_fact' && !raw.source_url?.trim() && !raw.report_period?.trim()) {
        errors.push({ rowNumber, field: 'source_url', message: 'disclosed_fact requires source_url or report_period' });
      }
      if (id) {
        if (seenKeysInBatch.has(id)) {
          errors.push({ rowNumber, field: 'id', message: `Duplicate exposure id "${id}" in CSV` });
          return;
        }
        seenKeysInBatch.add(id);
        if (ctx.existingIds.has(id)) toUpdate.push(raw);
        else toAdd.push(raw);
      }
      return;
    }

    if (entityType === 'relations') {
      const id = (raw.id ?? '').trim();
      const type = (raw.type ?? '').trim();
      const source = (raw.source ?? '').trim().toUpperCase();
      const target = (raw.target ?? '').trim().toUpperCase();
      const evType = (raw.evidence_type ?? '').trim();
      const updatedAt = raw.updated_at || new Date().toISOString().slice(0, 10);

      if (!id) errors.push({ rowNumber, field: 'id', message: 'Missing relation id' });
      if (!VALID_REL_TYPES.has(type)) {
        errors.push({ rowNumber, field: 'type', message: `Invalid relation type "${type}"` });
      }
      if (!ctx.knownTickers.has(source)) {
        errors.push({ rowNumber, field: 'source', message: `Unknown source security "${source}"` });
      }
      if (!ctx.knownTickers.has(target)) {
        errors.push({ rowNumber, field: 'target', message: `Unknown target security "${target}"` });
      }
      if (source && target && source === target) {
        errors.push({ rowNumber, field: 'target', message: 'Self-referential relation is invalid' });
      }
      if (!VALID_EVIDENCE.has(evType)) {
        errors.push({ rowNumber, field: 'evidence_type', message: `Invalid evidence_type "${evType}"` });
      }
      if (!ISO_DATE_RE.test(updatedAt)) {
        errors.push({ rowNumber, field: 'updated_at', message: `Invalid ISO date "${updatedAt}"` });
      }
      if (!raw.summary_zh?.trim() && !raw.summary_en?.trim()) {
        errors.push({ rowNumber, field: 'summary_zh', message: 'Missing economic transmission summary' });
      }
      if (evType === 'disclosed_fact' && !raw.source_url?.trim()) {
        errors.push({ rowNumber, field: 'source_url', message: 'disclosed_fact relation requires source_url' });
      }
      if (id) {
        if (seenKeysInBatch.has(id)) {
          errors.push({ rowNumber, field: 'id', message: `Duplicate relation id "${id}" in CSV` });
          return;
        }
        seenKeysInBatch.add(id);
        if (ctx.existingIds.has(id)) toUpdate.push(raw);
        else toAdd.push(raw);
      }
    }
  });

  if (entityType === 'segments') {
    for (const [tk, sum] of segmentSumByTicker.entries()) {
      if (sum > 1.01) {
        errors.push({
          rowNumber: 0,
          field: 'share',
          message: `Segment shares for ${tk} sum to ${(sum * 100).toFixed(1)}% (> 101%)`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    entityType,
    totalRows: rows.length,
    toAdd,
    toUpdate,
    errors,
  };
}
