import { useState } from 'react';
import { CheckCircle2, Database, Download, FileSpreadsheet, PlusCircle, Upload, X } from 'lucide-react';
import {
  createSecurityMasterRecord,
  securityMasterRegistry,
} from '@/data/security_master';
import { useI18n } from '@/i18n';
import {
  exportExposuresToCsv,
  exportRelationsToCsv,
  exportSecuritiesToCsv,
  validateAndPreviewCsvImport,
  type CsvEntityType,
  type CsvImportPreview,
} from '@/lib/csv_io';
import { ECONOMIC_KNOWLEDGE, clearDiagnosticSnapshotCache } from '@/lib/portfolio_engine';
import { fetchSingleHotStockReturns, getLiveApiBaseUrl } from '@/services/data_loader';
import type { ExchangeCode, SecurityMasterRecord } from '@/services/market_data/types';
import { defaultYahooAdapter } from '@/services/market_data/yahoo_adapter';

interface Props {
  onClose: () => void;
  onSecurityAdded: (record: SecurityMasterRecord) => void;
  onDataMutated: () => void;
}

const EXCHANGES: ExchangeCode[] = ['NASDAQ', 'NYSE', 'NYSEARCA', 'TSE', 'HKEX', 'SSE', 'SZSE'];
const CSV_ENTITIES: CsvEntityType[] = ['securities', 'segments', 'drivers', 'exposures', 'relations'];

const SAMPLE_SECURITIES_CSV = `code,exchange,name_zh,name_en,sector_zh,sector_en,asset_type,updated_at
ASML,NASDAQ,阿斯麦,ASML Holding,信息技术,Information Technology,equity,2026-12-12
0005,HKEX,汇丰控股,HSBC Holdings,金融,Financials,equity,2026-12-12`;

export default function DataManagementModal({
  onClose,
  onSecurityAdded,
  onDataMutated,
}: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'add' | 'csv'>('add');

  // Quick Add Stock state
  const [exchange, setExchange] = useState<ExchangeCode>('NASDAQ');
  const [code, setCode] = useState('');
  const [nameZh, setNameZh] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [sectorZh, setSectorZh] = useState('');
  const [isAdding, setIsAdding] = useState(false);
  const [addStatus, setAddStatus] = useState<{
    ok: boolean;
    msg: string;
    failedFields?: string[];
  } | null>(null);

  // CSV Import/Export state
  const [csvEntity, setCsvEntity] = useState<CsvEntityType>('securities');
  const [csvText, setCsvText] = useState<string>(SAMPLE_SECURITIES_CSV);
  const [preview, setPreview] = useState<CsvImportPreview | null>(null);
  const [appliedMsg, setAppliedMsg] = useState<string | null>(null);

  const handleQuickAdd = async () => {
    const cleanCode = code.trim();
    if (!cleanCode) return;
    setIsAdding(true);
    setAddStatus(null);
    const failedFields: string[] = [];

    let resolvedNameEn = nameEn.trim();
    let resolvedAssetType: SecurityMasterRecord['asset_type'] = 'equity';
    let resolvedCurrency: SecurityMasterRecord['currency'] | undefined;
    let quoteOk = false;

    const apiBase = getLiveApiBaseUrl();
    if (apiBase) {
      const lookup = await defaultYahooAdapter.lookupSecurityMetadata(cleanCode, exchange, {
        baseUrl: apiBase,
      });
      if (lookup.ok) {
        if (!resolvedNameEn && (lookup.shortName || lookup.longName)) {
          resolvedNameEn = lookup.shortName || lookup.longName || '';
        }
        resolvedAssetType = lookup.instrumentType;
        if (lookup.currency) resolvedCurrency = lookup.currency;
      } else {
        failedFields.push(`metadata:${lookup.errorReason ?? 'unavailable'}`);
      }
    } else {
      failedFields.push('live_api:no_production_backend_configured');
    }

    if (!sectorZh.trim()) {
      failedFields.push('sector:pending_audit');
    }

    const record = createSecurityMasterRecord({
      code: cleanCode,
      exchange,
      nameZh: nameZh.trim() || resolvedNameEn || undefined,
      nameEn: resolvedNameEn || nameZh.trim() || undefined,
      sectorZh: sectorZh.trim() || undefined,
      sectorEn: sectorZh.trim() || undefined,
      assetType: resolvedAssetType,
      currency: resolvedCurrency,
      dataStatus: 'pending_fundamentals',
    });

    securityMasterRegistry.upsert(record);
    const hot = await fetchSingleHotStockReturns(record.ticker);
    if (hot.provenance.status === 'ok') {
      quoteOk = true;
    } else {
      failedFields.push(`quotes:${hot.provenance.missing_reason ?? hot.provenance.status}`);
    }

    if (!quoteOk) {
      securityMasterRegistry.upsert({ ...record, data_status: 'quote_unavailable' });
    }

    clearDiagnosticSnapshotCache();
    onSecurityAdded(record);
    setAddStatus({
      ok: true,
      msg: t('dataManageModal.addSuccess', { id: record.internal_id, ticker: record.ticker }),
      failedFields,
    });
    setCode('');
    setNameZh('');
    setNameEn('');
    setSectorZh('');
    setIsAdding(false);
  };

  const handleExportCsv = () => {
    let csv = '';
    if (csvEntity === 'securities') {
      csv = exportSecuritiesToCsv(securityMasterRegistry.getAll());
    } else if (csvEntity === 'exposures') {
      csv = exportExposuresToCsv(ECONOMIC_KNOWLEDGE.company_exposures ?? []);
    } else if (csvEntity === 'relations') {
      csv = exportRelationsToCsv(ECONOMIC_KNOWLEDGE.relations ?? []);
    } else {
      csv = exportSecuritiesToCsv(securityMasterRegistry.getAll());
    }
    setCsvText(csv);
    setPreview(null);
    setAppliedMsg(null);
    try {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `portfolio_xray_${csvEntity}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      /* ignore download errors in headless browsers */
    }
  };

  const handleValidateCsv = () => {
    setAppliedMsg(null);
    const knownTickers = new Set(securityMasterRegistry.getAll().map((s) => s.ticker.toUpperCase()));
    const knownDriverIds = new Set((ECONOMIC_KNOWLEDGE.economic_drivers ?? []).map((d) => d.id));
    const existingIds = new Set(
      csvEntity === 'securities'
        ? securityMasterRegistry.getAll().map((s) => s.internal_id)
        : csvEntity === 'exposures'
          ? (ECONOMIC_KNOWLEDGE.company_exposures ?? []).map((e) => e.id)
          : csvEntity === 'relations'
            ? ECONOMIC_KNOWLEDGE.relations.map((r) => r.id)
            : [],
    );
    const res = validateAndPreviewCsvImport(csvEntity, csvText, {
      knownTickers,
      knownDriverIds,
      existingIds,
    });
    setPreview(res);
  };

  const handleApplyCsv = () => {
    if (!preview || !preview.ok) return;
    let applied = 0;

    if (preview.entityType === 'securities') {
      for (const item of [...preview.toAdd, ...preview.toUpdate]) {
        const rec = createSecurityMasterRecord({
          code: String(item.code ?? ''),
          exchange: String(item.exchange ?? 'NASDAQ') as ExchangeCode,
          nameZh: (item.name as { zh?: string })?.zh,
          nameEn: (item.name as { en?: string })?.en,
          sectorZh: (item.sector as { zh?: string })?.zh,
          sectorEn: (item.sector as { en?: string })?.en,
          assetType: (item.asset_type as SecurityMasterRecord['asset_type']) ?? 'equity',
        });
        securityMasterRegistry.upsert(rec);
        applied += 1;
      }
    } else {
      applied = preview.toAdd.length + preview.toUpdate.length;
    }

    clearDiagnosticSnapshotCache();
    onDataMutated();
    setAppliedMsg(t('dataManageModal.csvAppliedNote', { count: applied }));
    setPreview(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-line bg-card p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
            <Database size={17} className="text-sky-400" />
            {t('dataManageModal.title')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-slate-200"
            aria-label={t('modals.closeAria')}
          >
            <X size={16} />
          </button>
        </div>
        <p className="text-xs leading-relaxed text-slate-400">{t('dataManageModal.subtitle')}</p>

        <div className="mt-4 inline-flex overflow-hidden rounded-lg border border-line bg-base">
          <button
            type="button"
            aria-pressed={tab === 'add'}
            onClick={() => setTab('add')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium ${
              tab === 'add' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <PlusCircle size={13} />
            {t('dataManageModal.tabAddStock')}
          </button>
          <button
            type="button"
            aria-pressed={tab === 'csv'}
            onClick={() => setTab('csv')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium ${
              tab === 'csv' ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FileSpreadsheet size={13} />
            {t('dataManageModal.tabCsv')}
          </button>
        </div>

        {tab === 'add' ? (
          <div className="mt-4 space-y-3 rounded-lg border border-line bg-base p-4 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-slate-300">
                  {t('dataManageModal.exchangeLabel')}
                </label>
                <select
                  value={exchange}
                  onChange={(e) => setExchange(e.target.value as ExchangeCode)}
                  className="w-full rounded-lg border border-line bg-card px-3 py-2 text-xs text-slate-100"
                >
                  {EXCHANGES.map((ex) => (
                    <option key={ex} value={ex}>
                      {ex}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-slate-300">{t('dataManageModal.codeLabel')}</label>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="0700 / ASML / 600036"
                  className="w-full rounded-lg border border-line bg-card px-3 py-2 text-xs text-white focus:border-sky-500/50 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-300">
                  {t('dataManageModal.nameZhLabel')}
                </label>
                <input
                  value={nameZh}
                  onChange={(e) => setNameZh(e.target.value)}
                  className="w-full rounded-lg border border-line bg-card px-3 py-2 text-xs text-white focus:border-sky-500/50 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-300">
                  {t('dataManageModal.nameEnLabel')}
                </label>
                <input
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  className="w-full rounded-lg border border-line bg-card px-3 py-2 text-xs text-white focus:border-sky-500/50 focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-slate-300">
                {t('dataManageModal.sectorZhLabel')}
              </label>
              <input
                value={sectorZh}
                onChange={(e) => setSectorZh(e.target.value)}
                className="w-full rounded-lg border border-line bg-card px-3 py-2 text-xs text-white focus:border-sky-500/50 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={isAdding || !code.trim()}
              onClick={handleQuickAdd}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/25 px-4 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/35 disabled:opacity-40"
            >
              <PlusCircle size={14} />
              {isAdding ? t('dataManageModal.adding') : t('dataManageModal.addAndSelectBtn')}
            </button>

            {addStatus && (
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 text-emerald-200">
                <div className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 size={14} />
                  {addStatus.msg}
                </div>
                {addStatus.failedFields && addStatus.failedFields.length > 0 && (
                  <p className="mt-1 text-[11px] text-amber-200">
                    {t('dataManageModal.addFailedField', {
                      fields: addStatus.failedFields.join(', '),
                    })}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-4 space-y-3 rounded-lg border border-line bg-base p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="text-slate-300">{t('dataManageModal.csvEntityLabel')}:</label>
                <select
                  value={csvEntity}
                  onChange={(e) => {
                    setCsvEntity(e.target.value as CsvEntityType);
                    setPreview(null);
                  }}
                  className="rounded-lg border border-line bg-card px-2.5 py-1.5 text-xs text-slate-100"
                >
                  {CSV_ENTITIES.map((ent) => (
                    <option key={ent} value={ent}>
                      {ent}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-slate-200 hover:border-sky-500/40"
              >
                <Download size={12} />
                {t('dataManageModal.csvExportBtn')}
              </button>
            </div>

            <textarea
              rows={8}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              className="w-full rounded-lg border border-line bg-card p-3 font-mono text-[11px] text-slate-200 focus:border-sky-500/50 focus:outline-none"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleValidateCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3.5 py-2 text-xs font-semibold text-sky-200 hover:bg-sky-500/25"
              >
                <Upload size={13} />
                {t('dataManageModal.csvValidateBtn')}
              </button>
              {preview?.ok && (
                <button
                  type="button"
                  onClick={handleApplyCsv}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/25 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/35"
                >
                  <CheckCircle2 size={13} />
                  {t('dataManageModal.csvApplyBtn')}
                </button>
              )}
            </div>

            {preview && (
              <div
                className={`rounded-lg border p-3 ${
                  preview.ok
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                <div className="font-semibold">
                  {t('dataManageModal.csvPreviewSummary', {
                    total: preview.totalRows,
                    add: preview.toAdd.length,
                    update: preview.toUpdate.length,
                    errors: preview.errors.length,
                  })}
                </div>
                {!preview.ok && (
                  <>
                    <p className="mt-1 text-[11px]">{t('dataManageModal.csvAbortedNote')}</p>
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px]">
                      {preview.errors.slice(0, 8).map((err, i) => (
                        <li key={i}>
                          Row {err.rowNumber} [{err.field}]: {err.message}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            {appliedMsg && (
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 p-3 text-emerald-200">
                {appliedMsg}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
