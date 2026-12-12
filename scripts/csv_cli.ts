/**
 * CSV Import & Export CLI (`npm run data:csv`)
 *
 * Examples:
 *   npm run data:csv -- --export=securities --out=/tmp/securities.csv
 *   npm run data:csv -- --export=exposures --out=/tmp/exposures.csv
 *   npm run data:csv -- --import=relations --file=./my_relations.csv --dry-run
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exportExposuresToCsv,
  exportRelationsToCsv,
  exportSecuritiesToCsv,
  validateAndPreviewCsvImport,
  type CsvEntityType,
} from '../src/lib/csv_io.ts';
import type { SecurityMasterFile } from '../src/services/market_data/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const MASTER_PATH = path.join(ROOT, 'config', 'security_master.json');
const KNOWLEDGE_PATH = path.join(ROOT, 'config', 'economic_knowledge.json');

function getFlag(argv: string[], key: string): string | null {
  const prefix = `--${key}=`;
  const found = argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : null;
}

function main() {
  const argv = process.argv.slice(2);
  const exportKind = getFlag(argv, 'export') as CsvEntityType | null;
  const importKind = getFlag(argv, 'import') as CsvEntityType | null;
  const outPath = getFlag(argv, 'out');
  const filePath = getFlag(argv, 'file');

  const master = JSON.parse(fs.readFileSync(MASTER_PATH, 'utf8')) as SecurityMasterFile;
  const knowledge = JSON.parse(fs.readFileSync(KNOWLEDGE_PATH, 'utf8'));

  if (exportKind) {
    let csv = '';
    if (exportKind === 'securities') {
      csv = exportSecuritiesToCsv(master.securities);
    } else if (exportKind === 'exposures') {
      csv = exportExposuresToCsv(knowledge.company_exposures ?? []);
    } else if (exportKind === 'relations') {
      csv = exportRelationsToCsv(knowledge.relations ?? []);
    } else {
      console.error(`Unsupported export type "${exportKind}". Use securities, exposures, or relations.`);
      process.exit(1);
    }

    if (outPath) {
      fs.writeFileSync(outPath, csv, 'utf8');
      console.log(`[data:csv] Exported ${exportKind} -> ${outPath}`);
    } else {
      process.stdout.write(csv);
    }
    return;
  }

  if (importKind && filePath) {
    const rawCsv = fs.readFileSync(filePath, 'utf8');
    const knownTickers = new Set(master.securities.map((s) => s.ticker.toUpperCase()));
    const knownDriverIds = new Set<string>(
      (knowledge.economic_drivers ?? []).map((d: { id: string }) => d.id),
    );
    const existingIds = new Set<string>(
      importKind === 'securities'
        ? master.securities.map((s) => s.internal_id)
        : importKind === 'exposures'
          ? (knowledge.company_exposures ?? []).map((e: { id: string }) => e.id)
          : importKind === 'relations'
            ? (knowledge.relations ?? []).map((r: { id: string }) => r.id)
            : [],
    );

    const preview = validateAndPreviewCsvImport(importKind, rawCsv, {
      knownTickers,
      knownDriverIds,
      existingIds,
    });

    console.log(
      `[data:csv] Preview (${importKind}): total=${preview.totalRows}, toAdd=${preview.toAdd.length}, toUpdate=${preview.toUpdate.length}, errors=${preview.errors.length}`,
    );
    if (!preview.ok) {
      for (const err of preview.errors) {
        console.error(`  Row ${err.rowNumber} [${err.field}]: ${err.message}`);
      }
      console.error('[data:csv] Import aborted — existing data remains untouched.');
      process.exit(1);
    }
    console.log('[data:csv] Validation passed cleanly.');
    return;
  }

  console.error(
    'Usage:\n  npm run data:csv -- --export=<securities|exposures|relations> [--out=file.csv]\n  npm run data:csv -- --import=<securities|segments|drivers|exposures|relations> --file=file.csv [--dry-run]',
  );
  process.exit(1);
}

main();
