/**
 * Unified Security Master Registry (src/data/security_master.ts)
 *
 * Single source of truth for:
 * - Exchange + Code canonical resolution (`NASDAQ:NVDA`, `HKEX:0700`, `SSE:600519`, `SZSE:300308`, `TSE:6857`)
 * - Preserving HK leading zeros (`0700.HK`, `0005.HK`) and cross-exchange code disambiguation
 * - Fast indexed search scaling cleanly to 500–1,000+ securities
 * - Runtime registration of newly added stocks & CSV-imported securities with zero React/math edits
 */

import rawMaster from '@config/security_master.json';
import type {
  CurrencyCode,
  ExchangeCode,
  MarketRegionCode,
  SecurityAssetType,
  SecurityMasterFile,
  SecurityMasterRecord,
} from '@/services/market_data/types';
import {
  buildInternalSecurityId,
  formatCanonicalTicker,
  formatYahooSymbol,
} from '@/services/market_data/yahoo_adapter';

export const STATIC_SECURITY_MASTER = rawMaster as SecurityMasterFile;

export interface SecuritySearchEntry {
  record: SecurityMasterRecord;
  searchBlob: string;
}

export class SecurityMasterRegistry {
  private byInternalId = new Map<string, SecurityMasterRecord>();
  private byTicker = new Map<string, SecurityMasterRecord>();
  private byProviderSymbol = new Map<string, SecurityMasterRecord>();
  private searchIndex: SecuritySearchEntry[] = [];

  constructor(initialRecords: SecurityMasterRecord[]) {
    for (const rec of initialRecords) {
      this.upsert(rec);
    }
  }

  private buildSearchBlob(rec: SecurityMasterRecord): string {
    return [
      rec.internal_id,
      rec.ticker,
      rec.code,
      rec.exchange,
      rec.name.zh,
      rec.name.en,
      rec.market.zh,
      rec.market.en,
      rec.sector.zh,
      rec.sector.en,
      rec.camp.zh,
      rec.camp.en,
      ...Object.values(rec.provider_symbols),
    ]
      .join(' ')
      .toLowerCase();
  }

  upsert(record: SecurityMasterRecord): SecurityMasterRecord {
    const normalized: SecurityMasterRecord = {
      ...record,
      internal_id: buildInternalSecurityId(record.code, record.exchange),
      ticker: record.ticker || formatCanonicalTicker(record.code, record.exchange),
      provider_symbols: {
        yahoo: formatYahooSymbol(record.code, record.exchange),
        ...record.provider_symbols,
      },
    };
    this.byInternalId.set(normalized.internal_id, normalized);
    this.byTicker.set(normalized.ticker.toUpperCase(), normalized);
    for (const sym of Object.values(normalized.provider_symbols)) {
      this.byProviderSymbol.set(sym.toUpperCase(), normalized);
    }
    const existingIdx = this.searchIndex.findIndex(
      (e) => e.record.internal_id === normalized.internal_id,
    );
    const entry: SecuritySearchEntry = {
      record: normalized,
      searchBlob: this.buildSearchBlob(normalized),
    };
    if (existingIdx >= 0) {
      this.searchIndex[existingIdx] = entry;
    } else {
      this.searchIndex.push(entry);
    }
    return normalized;
  }

  getAll(): SecurityMasterRecord[] {
    return this.searchIndex.map((e) => e.record);
  }

  size(): number {
    return this.byInternalId.size;
  }

  getByInternalId(internalId: string): SecurityMasterRecord | null {
    return this.byInternalId.get(internalId.trim().toUpperCase()) ?? null;
  }

  getByCodeAndExchange(code: string, exchange: ExchangeCode): SecurityMasterRecord | null {
    return this.byInternalId.get(buildInternalSecurityId(code, exchange)) ?? null;
  }

  /**
   * Resolves a security from ANY identifier: internal ID (`HKEX:0700`), canonical ticker (`0700.HK`),
   * or vendor symbol (`600519.SS`).
   */
  resolve(identifier: string): SecurityMasterRecord | null {
    const clean = identifier.trim().toUpperCase();
    if (!clean) return null;
    if (this.byInternalId.has(clean)) return this.byInternalId.get(clean)!;
    if (this.byTicker.has(clean)) return this.byTicker.get(clean)!;
    if (this.byProviderSymbol.has(clean)) return this.byProviderSymbol.get(clean)!;
    // Handle SSE `.SS` <-> `.SH` alias
    if (clean.endsWith('.SS')) {
      const sh = `${clean.slice(0, -3)}.SH`;
      if (this.byTicker.has(sh)) return this.byTicker.get(sh)!;
    }
    // Handle HK unpadded numeric input (`700.HK` -> `0700.HK`)
    if (clean.endsWith('.HK')) {
      const rawCode = clean.slice(0, -3);
      if (/^\d+$/.test(rawCode)) {
        const padded = `${rawCode.padStart(4, '0')}.HK`;
        if (this.byTicker.has(padded)) return this.byTicker.get(padded)!;
      }
    }
    return null;
  }

  /**
   * Fast substring search across pre-indexed lowercase blobs.
   * Limits results by default so 1,000+ securities render instantaneously in dropdowns.
   */
  search(query: string, limit = 60): SecurityMasterRecord[] {
    const q = query.trim().toLowerCase();
    if (!q) {
      return this.searchIndex.slice(0, limit).map((e) => e.record);
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    const out: SecurityMasterRecord[] = [];
    for (let i = 0; i < this.searchIndex.length; i++) {
      const item = this.searchIndex[i];
      let matched = true;
      for (let t = 0; t < tokens.length; t++) {
        if (!item.searchBlob.includes(tokens[t])) {
          matched = false;
          break;
        }
      }
      if (matched) {
        out.push(item.record);
        if (out.length >= limit) break;
      }
    }
    return out;
  }
}

export const securityMasterRegistry = new SecurityMasterRegistry(
  STATIC_SECURITY_MASTER.securities,
);

export const EXCHANGE_DEFAULTS: Record<
  ExchangeCode,
  {
    region: MarketRegionCode;
    currency: CurrencyCode;
    country: string;
    marketLabel: { zh: string; en: string };
  }
> = {
  NASDAQ: { region: 'US', currency: 'USD', country: 'US', marketLabel: { zh: '美股', en: 'US' } },
  NYSE: { region: 'US', currency: 'USD', country: 'US', marketLabel: { zh: '美股', en: 'US' } },
  NYSEARCA: { region: 'US', currency: 'USD', country: 'US', marketLabel: { zh: '美股', en: 'US' } },
  TSE: { region: 'JP', currency: 'JPY', country: 'JP', marketLabel: { zh: '日股', en: 'Japan' } },
  HKEX: {
    region: 'HK',
    currency: 'HKD',
    country: 'HK',
    marketLabel: { zh: '港股', en: 'Hong Kong' },
  },
  SSE: { region: 'CN', currency: 'CNY', country: 'CN', marketLabel: { zh: 'A股', en: 'China A' } },
  SZSE: { region: 'CN', currency: 'CNY', country: 'CN', marketLabel: { zh: 'A股', en: 'China A' } },
};

export function createSecurityMasterRecord(input: {
  code: string;
  exchange: ExchangeCode;
  nameZh?: string;
  nameEn?: string;
  sectorZh?: string;
  sectorEn?: string;
  assetType?: SecurityAssetType;
  currency?: CurrencyCode;
  dataStatus?: SecurityMasterRecord['data_status'];
  providerSymbols?: Record<string, string>;
}): SecurityMasterRecord {
  const defaults = EXCHANGE_DEFAULTS[input.exchange];
  const cleanCode = input.code.trim().toUpperCase().replace(/\.(SS|SH|SZ|HK|T)$/i, '');
  const normalizedCode =
    input.exchange === 'HKEX' && /^\d+$/.test(cleanCode)
      ? cleanCode.padStart(4, '0')
      : cleanCode;
  const ticker = formatCanonicalTicker(normalizedCode, input.exchange);
  const displayNameEn = input.nameEn?.trim() || ticker;
  const displayNameZh = input.nameZh?.trim() || displayNameEn;

  return {
    internal_id: buildInternalSecurityId(normalizedCode, input.exchange),
    ticker,
    code: normalizedCode,
    exchange: input.exchange,
    provider_symbols: {
      yahoo: formatYahooSymbol(normalizedCode, input.exchange),
      ...input.providerSymbols,
    },
    name: { zh: displayNameZh, en: displayNameEn },
    market: defaults.marketLabel,
    region: defaults.region,
    currency: input.currency ?? defaults.currency,
    country: defaults.country,
    sector: {
      zh: input.sectorZh?.trim() || '待补充行业',
      en: input.sectorEn?.trim() || 'Pending Sector Audit',
    },
    camp: {
      zh: '待补充主驱动',
      en: 'Pending Driver Audit',
    },
    asset_type: input.assetType ?? 'equity',
    ipo_date: null,
    data_status: input.dataStatus ?? 'pending_fundamentals',
    updated_at: new Date().toISOString().slice(0, 10),
  };
}
