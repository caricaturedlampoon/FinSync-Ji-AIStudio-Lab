import * as XLSX from 'xlsx';
import { InvestmentHolding, InvestmentTransaction, Transaction } from '../types';
import { formatDate, parseInvestmentTradeDate, getLatestTransactionPrice } from './formatters';
import { computeHoldingFifo } from './fifoCalculator';
import { fileService } from '../services/fileService';

export interface InvestmentCSVResult {
  success: boolean;
  importedHoldingsCount: number;
  importedTransactionsCount: number;
  errorMessage?: string;
  updatedHoldings: InvestmentHolding[];
  generatedTransactions: Transaction[];
  summaryMessage?: string;
  duplicateEntries?: Array<{ incoming: InvestmentTransaction; matchedExistingNote?: string }>;
}

export interface InvestmentCSVImportOptions {
  includeCharges?: boolean;
  linkToBankAccount?: boolean;
  bulkActionId?: string;
}

export interface InvestmentCSVExportOptions {
  includeCharges?: boolean;
}

export interface ParsedInvestmentSpreadsheetResult {
  success: boolean;
  rows: string[][];
  normalizedCsv: string;
  sheetName?: string;
  headerRowIndex: number;
  dataRowCount: number;
  detectedColumnsSummary: string[];
  errorMessage?: string;
}

const EXCEL_EXTENSION_RE = /\.(xlsx|xls|xlsm|xlsb|ods)$/i;

/**
 * Auto-detect delimiter (comma, semicolon, or tab) across top non-empty lines outside quotes
 */
function detectDelimiter(text: string): string {
  const candidates = [',', ';', '\t'];
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 25);

  if (sampleLines.length === 0) return ',';

  let bestDelimiter = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    let multiColLines = 0;
    let totalCols = 0;
    for (const line of sampleLines) {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === delim && !inQuotes) {
          count++;
        }
      }
      if (count >= 2) {
        multiColLines++;
        totalCols += count + 1;
      }
    }
    const score = multiColLines * 100 + totalCols;
    if (score > bestScore && multiColLines > 0) {
      bestScore = score;
      bestDelimiter = delim;
    }
  }

  return bestDelimiter;
}

/**
 * Full RFC-4180 aware delimited text parser supporting multi-line quoted fields, BOM stripping,
 * and auto-detected delimiters (comma, semicolon, tab).
 */
export function splitDelimitedTextToRows(rawText: string): string[][] {
  const text = (rawText || '').replace(/^\uFEFF/, '');
  if (!text.trim()) return [];

  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        currentCell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && text[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

function escapeCSVCell(val: string): string {
  const s = val ?? '';
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function serializeRowsToCSV(rows: string[][]): string {
  return rows.map((row) => row.map((cell) => escapeCSVCell(String(cell ?? ''))).join(',')).join('\n');
}

function isExcelDateNumberFormat(fmt: string): boolean {
  if (!fmt) return false;
  // Strip quoted literals and [color/locale] brackets before checking Excel date tokens
  const stripped = fmt.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '');
  if (!stripped || /^general$/i.test(stripped.trim())) return false;
  return /[dy]/i.test(stripped) || /\bm+\b/i.test(stripped);
}

function excelSerialToIsoDate(serial: number): string {
  const utcMs = (Math.floor(serial) - 25569) * 86400 * 1000;
  const dt = new Date(utcMs);
  if (isNaN(dt.getTime())) return '';
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  if (y < 1950 || y > 2100) return '';
  return `${y}-${m}-${d}`;
}

function formatWorksheetCell(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return '';

  if (cell.t === 'd' && cell.v instanceof Date && !isNaN(cell.v.getTime())) {
    const y = cell.v.getFullYear();
    const m = String(cell.v.getMonth() + 1).padStart(2, '0');
    const d = String(cell.v.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  if (cell.t === 'n' && typeof cell.v === 'number') {
    const fmt = typeof cell.z === 'string' ? cell.z : '';
    const isExcelDateFmt = isExcelDateNumberFormat(fmt);
    const looksLikeDateRendered =
      typeof cell.w === 'string' &&
      (/[\/\-]/.test(cell.w) || /[a-zA-Z]{3}/.test(cell.w)) &&
      cell.v > 20000 &&
      cell.v < 70000;

    if ((isExcelDateFmt || looksLikeDateRendered) && cell.v > 1) {
      const iso = excelSerialToIsoDate(cell.v);
      if (iso) return iso;
    }
    return String(cell.v);
  }

  if (cell.t === 'b') {
    return cell.v ? 'TRUE' : 'FALSE';
  }

  const rawText = cell.w !== undefined && cell.w !== null ? String(cell.w) : String(cell.v);
  return rawText.trim();
}

function extractSheetRows(sheet: XLSX.WorkSheet): string[][] {
  const ref = sheet['!ref'];
  if (!ref) return [];
  const range = XLSX.utils.decode_range(ref);
  const rows: string[][] = [];

  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: string[] = [];
    let hasContent = false;
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const val = formatWorksheetCell(sheet[addr]);
      if (val.length > 0) hasContent = true;
      row.push(val);
    }
    if (hasContent) {
      rows.push(row);
    }
  }
  return rows;
}

function normalizeHeaderToken(header: string): string {
  return (header || '')
    .toLowerCase()
    .replace(/[\u20B9$%()\[\]{}:.,'"/\\_-]+/g, '')
    .replace(/\s+/g, '');
}

const EXCLUDED_GENERIC_NAME_HEADERS = new Set([
  'clientname',
  'username',
  'investorname',
  'holdername',
  'accountname',
  'bankname',
  'brokername',
  'filename',
  'membername',
  'branchname',
  'dpname',
  'exchange',
  'segment',
]);

const EXCLUDED_QTY_HEADERS = new Set(['pendingqty', 'disclosedqty', 'remainingqty', 'openqty', 'freeqty', 'lockedqty']);

const FOOTER_ROW_PREFIX_RE = /^(total|grand\s*total|sub\s*total|subtotal|closing\s*balance|opening\s*balance|disclaimer|note\s*:|generated\s*(on|by)|summary|\*{2,})/i;
const TRADE_TYPE_TOKEN_RE = /^(b|s|buy|sell|bought|sold|purchase|redeem|redemption|sip|switch\s*in|switch\s*out|allotment|bonus|split|demerger|spinoff|dividend|div)$/i;
const ISIN_RE = /^IN[A-Z0-9]{10}$/i;

function looksLikeDateCell(raw: string): boolean {
  const s = (raw || '').trim().replace(/^["']|["']$/g, '');
  if (!s) return false;
  if (/^\d{4}[\/\-\.]\d{1,2}[\/\-\.]\d{1,2}(\s|T|$)/.test(s)) return true;
  if (/^\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}(\s|T|$)/.test(s)) return true;
  if (/^\d{1,2}[\s\-/.][a-zA-Z]{3,9}[\s\-/.]\d{2,4}(\s|T|$)/.test(s)) return true;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    return n > 25000 && n < 70000;
  }
  return false;
}

function parseNumericCell(raw: string): number {
  const cleaned = (raw || '')
    .replace(/,/g, '')
    .replace(/[₹$]/g, '')
    .replace(/\(([\d.]+)\)/, '-$1')
    .replace(/[^0-9.-]/g, '');
  const val = parseFloat(cleaned);
  return isNaN(val) ? NaN : val;
}

function looksLikeNumberCell(raw: string): boolean {
  const s = (raw || '').trim();
  if (!s) return false;
  if (looksLikeDateCell(s) && /^\d{4}[\/\-]/.test(s)) return false;
  const cleaned = s.replace(/[,₹$\s()]/g, '').replace(/(cr|dr)$/i, '');
  if (!cleaned) return false;
  return !isNaN(Number(cleaned));
}

function computeAliasMatchScore(rawHeader: string, aliases: string[], exactOnlyAliases?: string[]): number {
  const norm = normalizeHeaderToken(rawHeader);
  if (!norm) return 0;
  if (EXCLUDED_GENERIC_NAME_HEADERS.has(norm)) return 0;

  let best = 0;
  for (let i = 0; i < aliases.length; i++) {
    const alias = aliases[i];
    const rankWeight = Math.max(10, 30 - i * 2);
    if (norm === alias) {
      best = Math.max(best, 100 + rankWeight);
    } else if (!exactOnlyAliases?.includes(alias)) {
      if (norm.startsWith(alias) || norm.endsWith(alias)) {
        best = Math.max(best, 78 + rankWeight);
      } else if (alias.length >= 3 && norm.includes(alias)) {
        best = Math.max(best, 60 + rankWeight);
      }
    }
  }
  return best;
}

interface DetectedTableResult {
  assetMode: 'stocks' | 'mutual_funds';
  headerRowIndex: number;
  columns: Record<string, number>;
  score: number;
  hasRequiredColumns: boolean;
  dataRowCount: number;
  detectedLabels: string[];
}

const STOCK_FIELD_ALIASES: Record<string, { aliases: string[]; exactOnly?: string[]; label: string }> = {
  symbol: {
    aliases: ['tradingsymbol', 'symbol', 'stocksymbol', 'scripcode', 'ticker', 'nsecode', 'bsecode', 'symbolcode', 'instrumentcode', 'code'],
    exactOnly: ['code'],
    label: 'Symbol',
  },
  name: {
    aliases: ['stockname', 'scripname', 'companyname', 'securityname', 'instrumentname', 'equityname', 'stock', 'company', 'scrip', 'particulars', 'description', 'security', 'name'],
    exactOnly: ['name', 'stock', 'company', 'scrip', 'security'],
    label: 'Stock Name',
  },
  isin: {
    aliases: ['isin', 'isincode', 'isinnumber', 'isinno'],
    label: 'ISIN',
  },
  type: {
    aliases: ['tradetype', 'transactiontype', 'txtype', 'trantype', 'ordertype', 'buysell', 'action', 'side', 'bs', 'type'],
    exactOnly: ['bs', 'side', 'type'],
    label: 'Type',
  },
  qty: {
    aliases: ['executedqty', 'tradeqty', 'filledqty', 'qty', 'quantity', 'noofshares', 'shares', 'shareqty', 'buyqty', 'units'],
    label: 'Qty',
  },
  price: {
    aliases: ['tradeprice', 'executionprice', 'avgprice', 'averageprice', 'buyprice', 'shareprice', 'unitprice', 'netrate', 'grossrate', 'mktprice', 'rate', 'price'],
    label: 'Price',
  },
  value: {
    aliases: ['tradevalue', 'grossvalue', 'grossamount', 'ordervalue', 'totalvalue', 'totalamount', 'consideration', 'turnover', 'value', 'amount', 'netvalue', 'netamount', 'total'],
    exactOnly: ['total'],
    label: 'Value',
  },
  charges: {
    aliases: ['totalcharges', 'statutorycharges', 'brokerageandtaxes', 'charges', 'brokerage', 'stampduty', 'taxes', 'stt', 'fees', 'levies', 'totalfees'],
    label: 'Charges',
  },
  date: {
    aliases: ['tradedate', 'executiondate', 'txdate', 'transactiondate', 'orderdate', 'purchasedate', 'settlementdate', 'date', 'orderexecutiontime', 'tradetime'],
    label: 'Date',
  },
  accounting: {
    aliases: ['accounting', 'accountingtype'],
    exactOnly: ['accounting', 'accountingtype'],
    label: 'Accounting',
  },
  costAlloc: {
    aliases: ['costalloc', 'costallocation', 'costallocationpercentage'],
    exactOnly: ['costalloc'],
    label: 'Cost Alloc %',
  },
  cmp: {
    aliases: ['cmp'],
    exactOnly: ['cmp'],
    label: 'CMP',
  },
  corpMeta: {
    aliases: ['corpdetails', 'corpmeta'],
    exactOnly: ['corpdetails', 'corpmeta'],
    label: 'Corp Details',
  },
};

const MF_FIELD_ALIASES: Record<string, { aliases: string[]; exactOnly?: string[]; label: string }> = {
  scheme: {
    aliases: ['schemename', 'fundname', 'mutualfundname', 'mutualfund', 'scheme', 'fund', 'securityname', 'particulars', 'description', 'name'],
    exactOnly: ['name', 'fund'],
    label: 'Scheme Name',
  },
  type: {
    aliases: ['transactiontype', 'trantype', 'txtype', 'ordertype', 'natureoftransaction', 'buysell', 'action', 'type', 'remark'],
    exactOnly: ['type', 'remark'],
    label: 'Type',
  },
  units: {
    aliases: ['allottedunits', 'units', 'noofunits', 'unit', 'qty', 'quantity'],
    label: 'Units',
  },
  nav: {
    aliases: ['purchasenav', 'allottednav', 'nav', 'unitnav', 'navprice', 'price', 'rate'],
    label: 'NAV',
  },
  amount: {
    aliases: ['grossamount', 'investedamount', 'totalamount', 'amount', 'value', 'totalvalue', 'consideration', 'netamount', 'total'],
    exactOnly: ['total'],
    label: 'Amount',
  },
  charges: {
    aliases: ['stampdutyandcharges', 'stampduty', 'totalcharges', 'charges', 'fees', 'taxes', 'stt', 'exitload'],
    label: 'Charges',
  },
  date: {
    aliases: ['tradedate', 'txdate', 'transactiondate', 'navdate', 'purchasedate', 'allotmentdate', 'orderdate', 'date'],
    label: 'Date',
  },
};

/**
 * Dynamically detects the true header row (skipping top user/client metadata rows)
 * and resolves column indices regardless of leading blank columns or shifted column positions.
 */
export function detectInvestmentTable(
  rows: string[][],
  assetMode: 'stocks' | 'mutual_funds'
): DetectedTableResult {
  const fieldDefs = assetMode === 'stocks' ? STOCK_FIELD_ALIASES : MF_FIELD_ALIASES;
  const fieldKeys = Object.keys(fieldDefs);

  const buildEmptyResult = (): DetectedTableResult => ({
    assetMode,
    headerRowIndex: 0,
    columns: Object.fromEntries(fieldKeys.map((k) => [k, -1])),
    score: 0,
    hasRequiredColumns: false,
    dataRowCount: 0,
    detectedLabels: [],
  });

  if (rows.length < 2) return buildEmptyResult();

  const maxHeaderScan = Math.min(rows.length - 1, 100);
  let bestResult: DetectedTableResult | null = null;

  for (let r = 0; r < maxHeaderScan; r++) {
    const row = rows[r];
    const nonEmptyCells = row.filter((c) => (c || '').trim().length > 0);
    if (nonEmptyCells.length < 3) continue;

    // Skip rows that look like pure data rows (mostly numbers/dates) rather than header labels
    const numericOrDateCount = nonEmptyCells.filter((c) => looksLikeDateCell(c) || looksLikeNumberCell(c)).length;
    if (numericOrDateCount / nonEmptyCells.length > 0.6) continue;

    // Collect sample rows beneath this candidate header
    const sampleRows: string[][] = [];
    for (let s = r + 1; s < rows.length && sampleRows.length < 12; s++) {
      const candidateSample = rows[s];
      const firstNonEmpty = candidateSample.find((c) => c.trim().length > 0) || '';
      if (!firstNonEmpty || FOOTER_ROW_PREFIX_RE.test(firstNonEmpty)) continue;
      if (candidateSample.filter((c) => c.trim().length > 0).length >= 3) {
        sampleRows.push(candidateSample);
      }
    }
    if (sampleRows.length === 0) continue;

    // Compute candidate (field, colIdx, score) pairs
    const candidates: Array<{ field: string; colIdx: number; score: number }> = [];

    for (let c = 0; c < row.length; c++) {
      const headerCell = (row[c] || '').trim();
      if (!headerCell) continue;
      const norm = normalizeHeaderToken(headerCell);

      for (const field of fieldKeys) {
        if (field === 'qty' && EXCLUDED_QTY_HEADERS.has(norm)) continue;

        const def = fieldDefs[field];
        let baseScore = computeAliasMatchScore(headerCell, def.aliases, def.exactOnly);
        if (baseScore <= 0) continue;

        // Data-driven validation bonus using sample rows directly below this column
        const colSamples = sampleRows.map((sr) => (sr[c] || '').trim()).filter(Boolean);
        if (colSamples.length > 0) {
          if (field === 'date') {
            const dateHits = colSamples.filter((v) => looksLikeDateCell(v)).length;
            baseScore += dateHits / colSamples.length >= 0.5 ? 45 : -55;
          } else if (field === 'isin') {
            const isinHits = colSamples.filter((v) => ISIN_RE.test(v)).length;
            baseScore += isinHits / colSamples.length >= 0.5 ? 45 : -40;
          } else if (field === 'type') {
            const typeHits = colSamples.filter((v) => TRADE_TYPE_TOKEN_RE.test(v)).length;
            baseScore += typeHits / colSamples.length >= 0.4 ? 40 : -35;
          } else if (field === 'qty' || field === 'units') {
            const qtyHits = colSamples.filter((v) => looksLikeNumberCell(v) || /^\d+\s*:\s*\d+$/.test(v)).length;
            baseScore += qtyHits / colSamples.length >= 0.5 ? 30 : -45;
          } else if (field === 'price' || field === 'value' || field === 'charges' || field === 'nav' || field === 'amount') {
            const numHits = colSamples.filter((v) => looksLikeNumberCell(v)).length;
            baseScore += numHits / colSamples.length >= 0.5 ? 28 : -45;
          } else if (field === 'symbol') {
            const isinMistake = colSamples.filter((v) => ISIN_RE.test(v)).length;
            if (isinMistake / colSamples.length > 0.6) baseScore -= 30;
          }
        }

        if (baseScore > 0) {
          candidates.push({ field, colIdx: c, score: baseScore });
        }
      }
    }

    // Greedily assign highest-scoring unique (field, colIdx) pairs
    candidates.sort((a, b) => b.score - a.score);
    const columns: Record<string, number> = Object.fromEntries(fieldKeys.map((k) => [k, -1]));
    const usedCols = new Set<number>();
    let totalScore = 0;

    for (const cand of candidates) {
      if (columns[cand.field] !== -1 || usedCols.has(cand.colIdx)) continue;
      columns[cand.field] = cand.colIdx;
      usedCols.add(cand.colIdx);
      totalScore += cand.score;
    }

    // Dynamic fallback inference for unmapped critical columns (e.g. generic/shifted report headers)
    const unassignedCols: number[] = [];
    for (let c = 0; c < row.length; c++) {
      if (!usedCols.has(c) && sampleRows.some((sr) => (sr[c] || '').trim().length > 0)) {
        unassignedCols.push(c);
      }
    }

    if (columns.date === -1) {
      for (const c of unassignedCols) {
        const vals = sampleRows.map((sr) => (sr[c] || '').trim()).filter(Boolean);
        if (vals.length > 0 && vals.filter((v) => looksLikeDateCell(v)).length / vals.length >= 0.7) {
          columns.date = c;
          usedCols.add(c);
          totalScore += 55;
          break;
        }
      }
    }

    if (columns.type === -1) {
      for (const c of unassignedCols) {
        if (usedCols.has(c)) continue;
        const vals = sampleRows.map((sr) => (sr[c] || '').trim()).filter(Boolean);
        if (vals.length > 0 && vals.filter((v) => TRADE_TYPE_TOKEN_RE.test(v)).length / vals.length >= 0.6) {
          columns.type = c;
          usedCols.add(c);
          totalScore += 45;
          break;
        }
      }
    }

    if (assetMode === 'stocks' && columns.isin === -1) {
      for (const c of unassignedCols) {
        if (usedCols.has(c)) continue;
        const vals = sampleRows.map((sr) => (sr[c] || '').trim()).filter(Boolean);
        if (vals.length > 0 && vals.filter((v) => ISIN_RE.test(v)).length / vals.length >= 0.6) {
          columns.isin = c;
          usedCols.add(c);
          totalScore += 45;
          break;
        }
      }
    }

    const hasRequired =
      assetMode === 'stocks'
        ? (columns.symbol !== -1 || columns.name !== -1 || columns.isin !== -1) &&
          columns.qty !== -1 &&
          (columns.value !== -1 || columns.price !== -1) &&
          columns.date !== -1
        : columns.scheme !== -1 &&
          columns.units !== -1 &&
          (columns.nav !== -1 || columns.amount !== -1) &&
          columns.date !== -1;

    // Bonus for having all required columns and earlier clean header match
    const finalScore = totalScore + (hasRequired ? 400 : 0) - r * 0.5;
    const dataRowCount = rows.slice(r + 1).filter((dataRow) => {
      const firstCell = dataRow.find((c) => c.trim().length > 0) || '';
      return Boolean(firstCell) && !FOOTER_ROW_PREFIX_RE.test(firstCell) && dataRow.filter((c) => c.trim().length > 0).length >= 3;
    }).length;

    const detectedLabels = fieldKeys
      .filter((k) => columns[k] !== -1)
      .map((k) => `${fieldDefs[k].label} (Col ${columns[k] + 1})`);

    if (!bestResult || finalScore > bestResult.score) {
      bestResult = {
        assetMode,
        headerRowIndex: r,
        columns,
        score: finalScore,
        hasRequiredColumns: hasRequired,
        dataRowCount,
        detectedLabels,
      };
    }
  }

  return bestResult || buildEmptyResult();
}

/**
 * Parse raw file ArrayBuffer (supports .xlsx/.xls/.xlsm/.xlsb/.ods AND .csv/.tsv/.txt)
 * Selects the best matching worksheet automatically and produces normalized rows + CSV.
 */
export function parseSpreadsheetBufferToMatrix(
  buffer: ArrayBuffer,
  fileName: string,
  targetType: 'stocks' | 'mutual_funds'
): ParsedInvestmentSpreadsheetResult {
  if (EXCEL_EXTENSION_RE.test(fileName)) {
    try {
      const workbook = XLSX.read(buffer, { type: 'array', cellDates: false, cellNF: true, cellText: true });
      if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
        return {
          success: false,
          rows: [],
          normalizedCsv: '',
          headerRowIndex: 0,
          dataRowCount: 0,
          detectedColumnsSummary: [],
          errorMessage: 'The Excel workbook contains no readable worksheets.',
        };
      }

      let bestSheet: {
        sheetName: string;
        rows: string[][];
        detection: DetectedTableResult;
      } | null = null;

      for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const rows = extractSheetRows(sheet);
        if (rows.length < 2) continue;

        const detection = detectInvestmentTable(rows, targetType);
        const rank = (detection.hasRequiredColumns ? 10000 : 0) + detection.score + Math.min(detection.dataRowCount, 500);
        const bestRank = bestSheet
          ? (bestSheet.detection.hasRequiredColumns ? 10000 : 0) + bestSheet.detection.score + Math.min(bestSheet.detection.dataRowCount, 500)
          : -Infinity;

        if (rank > bestRank) {
          bestSheet = { sheetName, rows, detection };
        }
      }

      if (!bestSheet) {
        return {
          success: false,
          rows: [],
          normalizedCsv: '',
          headerRowIndex: 0,
          dataRowCount: 0,
          detectedColumnsSummary: [],
          errorMessage: 'No non-empty worksheet with investment rows was found in this Excel file.',
        };
      }

      return {
        success: true,
        rows: bestSheet.rows,
        normalizedCsv: serializeRowsToCSV(bestSheet.rows),
        sheetName: bestSheet.sheetName,
        headerRowIndex: bestSheet.detection.headerRowIndex,
        dataRowCount: bestSheet.detection.dataRowCount,
        detectedColumnsSummary: bestSheet.detection.detectedLabels,
      };
    } catch (err: any) {
      return {
        success: false,
        rows: [],
        normalizedCsv: '',
        headerRowIndex: 0,
        dataRowCount: 0,
        detectedColumnsSummary: [],
        errorMessage: `Failed to parse Excel workbook: ${err?.message || 'Invalid or corrupted spreadsheet'}`,
      };
    }
  }

  // Delimited text (.csv / .tsv / .txt)
  try {
    const decoder = new TextDecoder('utf-8');
    const text = decoder.decode(buffer);
    const rows = splitDelimitedTextToRows(text);
    if (rows.length < 2) {
      return {
        success: false,
        rows: [],
        normalizedCsv: text,
        headerRowIndex: 0,
        dataRowCount: 0,
        detectedColumnsSummary: [],
        errorMessage: 'File is empty or does not contain enough rows.',
      };
    }
    const detection = detectInvestmentTable(rows, targetType);
    return {
      success: true,
      rows,
      normalizedCsv: serializeRowsToCSV(rows),
      headerRowIndex: detection.headerRowIndex,
      dataRowCount: detection.dataRowCount,
      detectedColumnsSummary: detection.detectedLabels,
    };
  } catch (err: any) {
    return {
      success: false,
      rows: [],
      normalizedCsv: '',
      headerRowIndex: 0,
      dataRowCount: 0,
      detectedColumnsSummary: [],
      errorMessage: `Failed to read CSV content: ${err?.message || 'Unknown error'}`,
    };
  }
}

/**
 * Browser File helper for Excel (.xlsx/.xls/.xlsm/.ods) and CSV (.csv/.tsv) uploads
 */
export async function parseInvestmentSpreadsheetFile(
  file: File,
  targetType: 'stocks' | 'mutual_funds'
): Promise<ParsedInvestmentSpreadsheetResult> {
  const buffer = await file.arrayBuffer();
  return parseSpreadsheetBufferToMatrix(buffer, file.name, targetType);
}

/**
 * Standard Sample template for Stocks CSV (Clean without charges)
 */
export const STOCKS_CSV_SAMPLE = `Stock Name,Symbol,ISIN,Type,Qty,Price,Value,Date
Reliance Industries Ltd,RELIANCE,INE002A01018,Buy,10,2950.00,29500.00,10/01/2026
Tata Consultancy Services,TCS,INE467B01029,Buy,5,3850.00,19250.00,12/01/2026
Infosys Limited,INFY,INE009A01021,Buy,25,1500.00,37500.00,14/01/2026
Infosys Limited,INFY,INE009A01021,Bonus,25,0.00,0.00,15/02/2026
Tata Consultancy Services,TCS,INE467B01029,Split,5,0.00,0.00,20/02/2026
Reliance Industries Ltd,RELIANCE,INE002A01018,Sell,2,3050.00,6100.00,16/03/2026`;

/**
 * Detailed Sample template for Stocks CSV (With statutory charges and brokerage)
 */
export const STOCKS_CSV_DETAILED_SAMPLE = `Stock Name,Symbol,ISIN,Type,Qty,Price,Trade Value,Charges,Net Value,Date
Reliance Industries Ltd,RELIANCE,INE002A01018,Buy,10,2950.00,29500.00,38.50,29538.50,10/01/2026
Tata Consultancy Services,TCS,INE467B01029,Buy,5,3850.00,19250.00,26.40,19276.40,12/01/2026
Infosys Limited,INFY,INE009A01021,Buy,25,1500.00,37500.00,45.80,37545.80,14/01/2026
Reliance Industries Ltd,RELIANCE,INE002A01018,Sell,2,3050.00,6100.00,42.15,6057.85,16/03/2026`;

/**
 * Standard Sample template for Mutual Funds CSV (Clean without charges)
 */
export const MUTUAL_FUNDS_CSV_SAMPLE = `Scheme Name,Transaction Type,Units,NAV,Amount,Date
Parag Parikh Flexi Cap Direct Growth,Purchase,150.50,72.40,10896.20,05/01/2026
Mirae Asset Large Cap Direct Growth,Purchase,80.00,115.20,9216.00,08/01/2026
HDFC Mid-Cap Opportunities Direct,Purchase,65.25,160.80,10492.20,10/01/2026
Parag Parikh Flexi Cap Direct Growth,Redeem,20.00,74.50,1490.00,15/02/2026`;

/**
 * Detailed Sample template for Mutual Funds CSV (With Stamp Duty & Charges)
 */
export const MUTUAL_FUNDS_CSV_DETAILED_SAMPLE = `Scheme Name,Transaction Type,Units,NAV,Gross Amount,Stamp Duty & Charges,Net Amount,Date
Parag Parikh Flexi Cap Direct Growth,Purchase,150.50,72.40,10896.20,0.54,10895.66,05/01/2026
Mirae Asset Large Cap Direct Growth,Purchase,80.00,115.20,9216.00,0.46,9215.54,08/01/2026
HDFC Mid-Cap Opportunities Direct,Purchase,65.25,160.80,10492.20,0.52,10491.68,10/01/2026
Parag Parikh Flexi Cap Direct Growth,Redeem,20.00,74.50,1490.00,0.00,1490.00,15/02/2026`;

function deriveSymbolFromNameOrIsin(stockName: string, isin?: string): string {
  const cleanedWords = (stockName || '')
    .toUpperCase()
    .replace(/\b(LTD|LIMITED|PVT|PRIVATE|INDIA|IND|INC|CORP|PLC)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (cleanedWords.length === 1) {
    return cleanedWords[0].slice(0, 14);
  }
  if (cleanedWords.length > 1) {
    const first = cleanedWords[0];
    if (first.length >= 4) return first.slice(0, 14);
    return cleanedWords.join('').slice(0, 12);
  }
  if (isin && ISIN_RE.test(isin)) {
    return isin.toUpperCase();
  }
  return 'STOCK';
}

/**
 * Import Stocks CSV / Spreadsheet
 * Smartly skips top user/client metadata rows, detects columns dynamically across any offset/order,
 * and handles both files with and without statutory charges.
 */
export function importStocksCSV(
  csvContent: string | string[][],
  dematAccountId: string,
  currentHoldings: InvestmentHolding[],
  fundingAccount?: { id: string; name: string },
  options?: InvestmentCSVImportOptions
): InvestmentCSVResult {
  const rows = typeof csvContent === 'string' ? splitDelimitedTextToRows(csvContent) : csvContent;

  if (rows.length < 2) {
    return {
      success: false,
      importedHoldingsCount: 0,
      importedTransactionsCount: 0,
      errorMessage: 'Spreadsheet is empty or does not contain data rows.',
      updatedHoldings: currentHoldings,
      generatedTransactions: [],
    };
  }

  const detected = detectInvestmentTable(rows, 'stocks');
  const { headerRowIndex, columns } = detected;

  const nameIdx = columns.name;
  const symbolIdx = columns.symbol;
  const isinIdx = columns.isin;
  const typeIdx = columns.type;
  const qtyIdx = columns.qty;
  const priceIdx = columns.price;
  const valueIdx = columns.value;
  const chargesIdx = columns.charges;
  const dateIdx = columns.date;
  const accountingIdx = columns.accounting ?? -1;
  const costAllocIdx = columns.costAlloc ?? -1;
  const cmpIdx = columns.cmp ?? -1;
  const corpMetaIdx = columns.corpMeta ?? -1;

  if (!detected.hasRequiredColumns) {
    return {
      success: false,
      importedHoldingsCount: 0,
      importedTransactionsCount: 0,
      errorMessage:
        'Missing required columns. Stocks report must include: Symbol (or Stock Name/ISIN), Qty, Value (or Price), Date.',
      updatedHoldings: currentHoldings,
      generatedTransactions: [],
    };
  }

  const makeTxSignature = (
    sym: string,
    date: string,
    type: string,
    qty: number,
    totalAmount: number,
    ratio?: string
  ) => {
    const cleanRatio = ratio && ratio.includes(':') ? ratio.replace(/\s+/g, '') : '';
    const qtyOrRatio = cleanRatio || String(qty);
    return `${sym}_${date}_${type}_${qtyOrRatio}_${Number(totalAmount || 0)}`;
  };

  const existingSignatures = new Set<string>();
  currentHoldings.forEach((h) => {
    const sym = h.symbol.toUpperCase();
    (h.transactions || []).forEach((t) => {
      const ratio = t.splitRatio || t.bonusRatio || t.demergerRatio;
      existingSignatures.add(makeTxSignature(sym, t.date, t.type, t.quantity, t.totalAmount, ratio));
      existingSignatures.add(makeTxSignature(sym, t.date, t.type, t.quantity, t.totalAmount));
    });
  });

  const holdingsMap = new Map<string, InvestmentHolding>();
  currentHoldings.forEach((h) => {
    const sym = h.symbol.toUpperCase();
    holdingsMap.set(sym, {
      ...h,
      transactions: [...(h.transactions || [])],
    });
  });

  const generatedTransactions: Transaction[] = [];
  const duplicateEntries: { incoming: InvestmentTransaction; matchedExistingNote?: string }[] = [];
  const touchedSymbols = new Set<string>();
  const csvCmpMap = new Map<string, { cmp: number; lastPriceUpdate?: string }>();
  let importedTxs = 0;
  let skippedDuplicates = 0;
  const shouldIncludeCharges = options?.includeCharges !== false;
  const shouldLinkBank = Boolean(fundingAccount && fundingAccount.id !== 'none' && options?.linkToBankAccount !== false);

  for (let i = headerRowIndex + 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.filter((c) => c.trim().length > 0).length < 3) continue;

    const rawName = nameIdx !== -1 ? (cols[nameIdx] || '').trim() : '';
    const explicitSymbol = symbolIdx !== -1 ? (cols[symbolIdx] || '').trim().toUpperCase() : '';
    const isin = isinIdx !== -1 ? (cols[isinIdx] || '').trim().toUpperCase() || undefined : undefined;

    const firstTextCell = explicitSymbol || rawName || cols.find((c) => c.trim().length > 0) || '';
    if (!firstTextCell || FOOTER_ROW_PREFIX_RE.test(firstTextCell) || FOOTER_ROW_PREFIX_RE.test(rawName)) {
      continue;
    }

    const rawSymbol = explicitSymbol || deriveSymbolFromNameOrIsin(rawName, isin);
    if (!rawSymbol || FOOTER_ROW_PREFIX_RE.test(rawSymbol)) continue;

    const dateStr = (cols[dateIdx] || '').trim();
    if (!looksLikeDateCell(dateStr)) continue;
    const validDate = parseInvestmentTradeDate(dateStr);

    let corpMeta: Record<string, any> | undefined;
    if (corpMetaIdx !== -1 && cols[corpMetaIdx]) {
      const rawMeta = cols[corpMetaIdx].trim();
      if (rawMeta.startsWith('{')) {
        try {
          corpMeta = JSON.parse(rawMeta);
        } catch {
          corpMeta = undefined;
        }
      }
    }

    const rawAccounting = accountingIdx !== -1 ? (cols[accountingIdx] || '').trim().toLowerCase() : '';
    const validAccountingSet = new Set([
      'transfer',
      'expense',
      'income',
      'corporate_action',
      'compound_balance',
      'payout_bank',
    ]);
    const parsedAccounting = validAccountingSet.has(rawAccounting)
      ? (rawAccounting as InvestmentTransaction['accountingType'])
      : undefined;

    const stockName = rawName || rawSymbol;
    const rawQtyCheck = parseNumericCell(cols[qtyIdx] || '');
    const inferredSellFromNegQty = typeIdx === -1 && !isNaN(rawQtyCheck) && rawQtyCheck < 0;
    const typeRaw = (typeIdx !== -1 ? cols[typeIdx] || 'buy' : inferredSellFromNegQty ? 'sell' : 'buy').trim().toLowerCase();

    const isSplit = typeRaw.includes('split');
    const isBonus = typeRaw.includes('bonus');
    const isDemerger = typeRaw.includes('demerger') || typeRaw.includes('demerged') || typeRaw.includes('spinoff');
    const isSell = typeRaw === 's' || typeRaw.includes('sell') || typeRaw.includes('redeem') || typeRaw.includes('sold');
    const isDividend = typeRaw.includes('div');

    let txType: 'buy' | 'sell' | 'split' | 'bonus' | 'demerger' | 'dividend' = 'buy';
    if (isSplit) txType = 'split';
    else if (isBonus) txType = 'bonus';
    else if (isDemerger) txType = 'demerger';
    else if (isSell) txType = 'sell';
    else if (isDividend) txType = 'dividend';

    const qtyRawStr = (cols[qtyIdx] || '').trim();
    let qty = 0;
    let splitRatio: string | undefined = undefined;
    let bonusRatio: string | undefined = undefined;
    let demergerRatio: string | undefined = undefined;

    if (isSplit) {
      if (qtyRawStr.includes(':')) {
        splitRatio = qtyRawStr.replace(/\s+/g, '');
        qty = typeof corpMeta?.qty === 'number' && !isNaN(corpMeta.qty) ? corpMeta.qty : 0;
      } else {
        qty = Math.abs(parseNumericCell(qtyRawStr) || 0);
        splitRatio = undefined;
      }
    } else if (isBonus) {
      if (qtyRawStr.includes(':')) {
        bonusRatio = qtyRawStr.replace(/\s+/g, '');
        qty = typeof corpMeta?.qty === 'number' && !isNaN(corpMeta.qty) ? corpMeta.qty : 0;
      } else {
        qty = Math.abs(parseNumericCell(qtyRawStr) || 0);
        bonusRatio = undefined;
      }
    } else if (isDemerger) {
      if (qtyRawStr.includes(':')) {
        demergerRatio = qtyRawStr.replace(/\s+/g, '');
        qty = typeof corpMeta?.qty === 'number' && !isNaN(corpMeta.qty) ? corpMeta.qty : 0;
      } else {
        qty = Math.abs(parseNumericCell(qtyRawStr) || 0);
      }
    } else {
      qty = Math.abs(parseNumericCell(qtyRawStr));
    }

    const rawCostAlloc = costAllocIdx !== -1 ? parseNumericCell(cols[costAllocIdx] || '') : NaN;
    const costAllocationPercentage = isDemerger
      ? !isNaN(rawCostAlloc)
        ? rawCostAlloc
        : typeof corpMeta?.costAllocationPercentage === 'number'
        ? corpMeta.costAllocationPercentage
        : 20
      : undefined;

    if (!isBonus && !isSplit && !isDemerger && (isNaN(qty) || qty <= 0)) continue;
    if ((isBonus || isSplit) && qty <= 0 && !splitRatio && !bonusRatio) continue;
    if (isDemerger && !demergerRatio && isNaN(qty) && costAllocationPercentage === undefined && !corpMeta) continue;

    let price = priceIdx !== -1 ? Math.abs(parseNumericCell(cols[priceIdx] || '')) : NaN;
    let value = valueIdx !== -1 ? Math.abs(parseNumericCell(cols[valueIdx] || '')) : NaN;

    if (isDividend) {
      if (isNaN(value) && !isNaN(price) && price > 0) {
        value = Number((qty * price).toFixed(2));
      }
      if (isNaN(value)) value = 0;
      price = 0;
    } else {
      if (isNaN(value) && !isNaN(price)) {
        value = Number((qty * price).toFixed(2));
      } else if (isNaN(price) && !isNaN(value)) {
        price = qty > 0 ? Number((value / qty).toFixed(2)) : 0;
      } else if (isNaN(value) && isNaN(price)) {
        value = 0;
        price = 0;
      }
    }

    const isCorporate = txType === 'split' || txType === 'bonus' || txType === 'demerger';
    const effectiveAccountingType: InvestmentTransaction['accountingType'] =
      parsedAccounting || (isCorporate ? 'corporate_action' : isDividend ? 'income' : 'transfer');

    // For regular Buy/Sell, value must be positive (except 0-cost demerger allotment buys). For Dividend, value must be positive.
    if (isDividend && value <= 0) continue;
    if ((txType === 'buy' || txType === 'sell') && value <= 0 && effectiveAccountingType !== 'corporate_action') {
      continue;
    }

    let charges = 0;
    if (shouldIncludeCharges && chargesIdx !== -1 && cols[chargesIdx]) {
      charges = Math.abs(parseNumericCell(cols[chargesIdx]) || 0);
      if (isNaN(charges) || charges < 0) charges = 0;
    }

    if (cmpIdx !== -1 && cols[cmpIdx]) {
      const parsedCmp = Math.abs(parseNumericCell(cols[cmpIdx]) || 0);
      if (!isNaN(parsedCmp) && parsedCmp > 0) {
        csvCmpMap.set(rawSymbol, {
          cmp: parsedCmp,
          lastPriceUpdate: typeof corpMeta?.lastPriceUpdate === 'string' ? corpMeta.lastPriceUpdate : undefined,
        });
      }
    }

    const storedPrice = isDividend ? 0 : price > 0 ? price : qty > 0 ? Number((value / qty).toFixed(2)) : 0;
    const storedQty = isBonus && bonusRatio ? (typeof corpMeta?.qty === 'number' ? corpMeta.qty : 0) : isSplit && splitRatio ? (typeof corpMeta?.qty === 'number' ? corpMeta.qty : 0) : qty;
    const ratioToken = splitRatio || bonusRatio || demergerRatio;

    const tempTx: InvestmentTransaction = {
      id: `inv_tx_${Date.now()}_${i}`,
      holdingId: rawSymbol,
      date: validDate,
      type: txType,
      quantity: storedQty,
      price: storedPrice,
      totalAmount: value,
      notes: typeof corpMeta?.notes === 'string' ? corpMeta.notes : 'Imported via Stocks Sheet',
    };

    const sig = makeTxSignature(rawSymbol, validDate, txType, storedQty, value, ratioToken);
    if (existingSignatures.has(sig)) {
      skippedDuplicates++;
      duplicateEntries.push({
        incoming: tempTx,
        matchedExistingNote: `Existing duplicate stock transaction for ${rawSymbol} on ${validDate}`,
      });
      continue;
    }
    existingSignatures.add(sig);

    let holding = holdingsMap.get(rawSymbol);
    if (!holding) {
      holding = {
        id: `inv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        symbol: rawSymbol,
        name: stockName || rawSymbol,
        assetType: 'stock',
        dematAccountId: dematAccountId || 'acc_zerodha',
        quantity: 0,
        averageBuyPrice: price > 0 ? price : 0,
        currentPrice: price > 0 ? price : 0,
        lastPriceUpdate: validDate,
        isin,
        notes: isin ? `ISIN: ${isin}` : undefined,
        bulkActionId: options?.bulkActionId,
        transactions: [],
      };
      holdingsMap.set(rawSymbol, holding);
    } else {
      if (isin && !holding.isin) holding.isin = isin;
      if (stockName && holding.name === holding.symbol) holding.name = stockName;
    }

    const shouldSyncBankForRow =
      !isCorporate &&
      !isDividend &&
      effectiveAccountingType !== 'corporate_action' &&
      shouldLinkBank &&
      fundingAccount &&
      value > 0;
    const linkedTxId = `tx_inv_transfer_${Date.now()}_${i}`;

    const defaultNotes = isSplit
      ? `Stock Split (${splitRatio || `+${storedQty} shares`})`
      : isBonus
      ? `Bonus Issue (${bonusRatio ? `Ratio ${bonusRatio}` : `+${storedQty} free shares`})`
      : isDemerger
      ? `Demerger / Spinoff (${demergerRatio || '1:1'}, ${costAllocationPercentage ?? 20}% cost)`
      : isDividend
      ? `Dividend Received (₹${value.toFixed(2)})`
      : `Imported via Stocks Sheet (@ ₹${storedPrice.toFixed(2)}${charges > 0 ? ` with ₹${charges.toFixed(2)} charges` : ''})`;

    const newLedgerTx: InvestmentTransaction = {
      id: `inv_tx_${Date.now()}_${i}`,
      holdingId: holding.id,
      date: validDate,
      type: txType,
      quantity: storedQty,
      price: storedPrice,
      totalAmount: value,
      linkedTransactionId: shouldSyncBankForRow ? linkedTxId : undefined,
      accountingType: effectiveAccountingType,
      notes: typeof corpMeta?.notes === 'string' && corpMeta.notes.trim() ? corpMeta.notes : defaultNotes,
      splitRatio,
      bonusRatio,
      demergerRatio: isDemerger ? demergerRatio || (qty > 0 ? `${qty}:1` : '1:1') : undefined,
      demergerOutcome:
        isDemerger && (corpMeta?.demergerOutcome === 'keep_original' || corpMeta?.demergerOutcome === 'extinguish_original')
          ? corpMeta.demergerOutcome
          : isDemerger
          ? 'keep_original'
          : undefined,
      costAllocationPercentage,
      demergedSymbol: isDemerger && typeof corpMeta?.demergedSymbol === 'string' ? corpMeta.demergedSymbol : undefined,
      demergedName: isDemerger && typeof corpMeta?.demergedName === 'string' ? corpMeta.demergedName : undefined,
      demergedEntities: isDemerger && Array.isArray(corpMeta?.demergedEntities) ? corpMeta.demergedEntities : undefined,
      oldQuantity: typeof corpMeta?.oldQuantity === 'number' ? corpMeta.oldQuantity : undefined,
      newQuantity: typeof corpMeta?.newQuantity === 'number' ? corpMeta.newQuantity : undefined,
      charges: charges > 0 ? charges : undefined,
      bulkActionId: options?.bulkActionId,
    };

    holding.transactions = holding.transactions || [];
    holding.transactions.push(newLedgerTx);
    touchedSymbols.add(rawSymbol);
    importedTxs++;

    if (shouldSyncBankForRow && fundingAccount) {
      const fromAccId = txType === 'buy' ? fundingAccount.id : dematAccountId || 'acc_zerodha';
      const fromAccName = txType === 'buy' ? fundingAccount.name : 'Demat Portfolio';
      const toAccId = txType === 'buy' ? dematAccountId || 'acc_zerodha' : fundingAccount.id;
      const toAccName = txType === 'buy' ? 'Demat Portfolio' : fundingAccount.name;

      const transferTx: Transaction = {
        id: linkedTxId,
        date: validDate,
        amount: value,
        type: 'transfer',
        fromAccountId: fromAccId,
        fromAccountName: fromAccName,
        toAccountId: toAccId,
        toAccountName: toAccName,
        note: `${txType === 'buy' ? 'Stock Purchase' : 'Stock Sale'}: ${qty} shares of ${rawSymbol} @ ₹${storedPrice.toFixed(2)}`,
        tags: ['Investment', 'Stock', rawSymbol],
        investmentId: holding.id,
        isInvestmentTransfer: true,
        bulkActionId: options?.bulkActionId,
        createdAt: new Date().toISOString(),
      };
      generatedTransactions.push(transferTx);

      if (charges > 0) {
        const feeTx: Transaction = {
          id: `tx_fee_import_${Date.now()}_${i}`,
          date: validDate,
          amount: Number(charges.toFixed(2)),
          type: 'expense',
          categoryId: 'cat_investment_taxes',
          categoryName: 'Investment Charges & Taxes',
          fromAccountId: fundingAccount.id,
          fromAccountName: fundingAccount.name,
          note: `Brokerage & Taxes: ${txType.toUpperCase()} ${qty}x ${rawSymbol}`,
          tags: ['Charges', 'Taxes', 'Investment', rawSymbol],
          investmentId: holding.id,
          bulkActionId: options?.bulkActionId,
          createdAt: new Date().toISOString(),
        };
        generatedTransactions.push(feeTx);
      }
    }
  }

  // Chronological normalization & FIFO recomputation for touched holdings
  touchedSymbols.forEach((sym) => {
    const holding = holdingsMap.get(sym);
    if (!holding) return;

    const sortedTxs = [...(holding.transactions || [])].sort((a, b) => {
      const tA = new Date(a.date).getTime() || 0;
      const tB = new Date(b.date).getTime() || 0;
      return tA - tB;
    });

    // Populate oldQuantity / newQuantity / delta quantity on ratio corporate actions when missing
    let runningShares = 0;
    for (const t of sortedTxs) {
      if (t.type === 'buy') {
        runningShares += t.quantity;
      } else if (t.type === 'sell') {
        runningShares = Math.max(0, runningShares - t.quantity);
      } else if (t.type === 'split') {
        const oldQ = runningShares;
        let mult = 1;
        if (t.splitRatio && t.splitRatio.includes(':')) {
          const [oldR, newR] = t.splitRatio.split(':').map(Number);
          if (oldR > 0 && newR > 0) mult = newR / oldR;
        } else if (t.newQuantity && t.newQuantity > 0 && oldQ > 0) {
          mult = t.newQuantity / oldQ;
        } else if (t.quantity > 0 && oldQ > 0) {
          mult = (oldQ + t.quantity) / oldQ;
        }
        const newQ = mult !== 1 ? Number((oldQ * mult).toFixed(4)) : (t.newQuantity || oldQ);
        if (t.oldQuantity === undefined && oldQ > 0) t.oldQuantity = oldQ;
        if (t.newQuantity === undefined && newQ > 0) t.newQuantity = newQ;
        if (t.quantity === 0 && newQ > oldQ) t.quantity = Number((newQ - oldQ).toFixed(4));
        runningShares = newQ;
      } else if (t.type === 'bonus') {
        const oldQ = runningShares;
        let bonusQty = t.quantity;
        if (bonusQty <= 0 && t.bonusRatio && t.bonusRatio.includes(':')) {
          const [bA, bB] = t.bonusRatio.split(':').map(Number);
          if (bA > 0 && bB > 0) bonusQty = Math.floor(oldQ * (bA / bB));
        }
        const newQ = oldQ + Math.max(0, bonusQty);
        if (t.oldQuantity === undefined && oldQ > 0) t.oldQuantity = oldQ;
        if (t.newQuantity === undefined && newQ > 0) t.newQuantity = newQ;
        if (t.quantity === 0 && bonusQty > 0) t.quantity = bonusQty;
        runningShares = newQ;
      } else if (t.type === 'demerger') {
        if (t.demergerOutcome === 'extinguish_original') {
          runningShares = 0;
        } else {
          if (t.oldQuantity === undefined && runningShares > 0) t.oldQuantity = runningShares;
          if (t.newQuantity === undefined && runningShares > 0) t.newQuantity = runningShares;
        }
      }
    }

    holding.transactions = sortedTxs;

    const fifoResult = computeHoldingFifo(holding.transactions, holding.averageBuyPrice);
    holding.quantity = fifoResult.remainingQuantity;
    holding.averageBuyPrice = fifoResult.averageBuyPrice;

    const latestPriceInfo = getLatestTransactionPrice(
      holding.transactions,
      holding.currentPrice,
      holding.lastPriceUpdate,
      holding.assetType
    );
    holding.currentPrice = latestPriceInfo.currentPrice;
    holding.lastPriceUpdate = latestPriceInfo.lastPriceUpdate;

    const csvCmp = csvCmpMap.get(sym);
    if (csvCmp && csvCmp.cmp > 0) {
      holding.currentPrice = csvCmp.cmp;
      if (csvCmp.lastPriceUpdate) {
        holding.lastPriceUpdate = csvCmp.lastPriceUpdate;
      }
    }
  });

  if (importedTxs === 0) {
    return {
      success: false,
      importedHoldingsCount: 0,
      importedTransactionsCount: 0,
      errorMessage:
        skippedDuplicates > 0
          ? `All ${skippedDuplicates} row(s) were skipped because they already exist in your portfolio.`
          : 'No valid stock transactions could be parsed from the uploaded file.',
      updatedHoldings: currentHoldings,
      generatedTransactions: [],
      duplicateEntries,
    };
  }

  const updatedHoldingsList = Array.from(holdingsMap.values());

  return {
    success: true,
    importedHoldingsCount: updatedHoldingsList.length,
    importedTransactionsCount: importedTxs,
    updatedHoldings: updatedHoldingsList,
    generatedTransactions,
    summaryMessage: `Successfully imported ${importedTxs} stock transaction(s) across ${updatedHoldingsList.length} holding(s)${skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate(s) skipped)` : ''}${shouldLinkBank ? ' with bank passbook sync' : ''}.`,
    duplicateEntries,
  };
}

/**
 * Import Mutual Funds CSV / Spreadsheet
 * Smartly skips top user/client metadata rows, detects columns dynamically across any offset/order,
 * and handles both files with and without charges.
 */
export function importMutualFundsCSV(
  csvContent: string | string[][],
  dematAccountId: string,
  currentHoldings: InvestmentHolding[],
  fundingAccount?: { id: string; name: string },
  options?: InvestmentCSVImportOptions
): InvestmentCSVResult {
  const rows = typeof csvContent === 'string' ? splitDelimitedTextToRows(csvContent) : csvContent;

  if (rows.length < 2) {
    return {
      success: false,
      importedHoldingsCount: 0,
      importedTransactionsCount: 0,
      errorMessage: 'Spreadsheet is empty or does not contain data rows.',
      updatedHoldings: currentHoldings,
      generatedTransactions: [],
    };
  }

  const detected = detectInvestmentTable(rows, 'mutual_funds');
  const { headerRowIndex, columns } = detected;

  const schemeIdx = columns.scheme;
  const typeIdx = columns.type;
  const unitsIdx = columns.units;
  const navIdx = columns.nav;
  const amountIdx = columns.amount;
  const chargesIdx = columns.charges;
  const dateIdx = columns.date;

  if (!detected.hasRequiredColumns) {
    return {
      success: false,
      importedHoldingsCount: 0,
      importedTransactionsCount: 0,
      errorMessage:
        'Missing required columns. Mutual Funds report must include: Scheme Name, Units, NAV (or Amount), Date.',
      updatedHoldings: currentHoldings,
      generatedTransactions: [],
    };
  }

  const existingSignatures = new Set<string>();
  currentHoldings.forEach((h) => {
    const key = h.name.toLowerCase().trim();
    (h.transactions || []).forEach((t) => {
      const sig = `${key}_${t.date}_${t.type}_${t.quantity}_${t.totalAmount}`;
      existingSignatures.add(sig);
    });
  });

  const holdingsMap = new Map<string, InvestmentHolding>();
  currentHoldings.forEach((h) => {
    const key = h.name.toLowerCase().trim();
    holdingsMap.set(key, {
      ...h,
      transactions: [...(h.transactions || [])],
    });
  });

  const generatedTransactions: Transaction[] = [];
  const duplicateEntries: { incoming: InvestmentTransaction; matchedExistingNote?: string }[] = [];
  let importedTxs = 0;
  let skippedDuplicates = 0;
  const shouldIncludeCharges = options?.includeCharges !== false;
  const shouldLinkBank = Boolean(fundingAccount && fundingAccount.id !== 'none' && options?.linkToBankAccount !== false);

  for (let i = headerRowIndex + 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.filter((c) => c.trim().length > 0).length < 3) continue;

    const schemeName = (cols[schemeIdx] || '').trim();
    if (!schemeName || FOOTER_ROW_PREFIX_RE.test(schemeName)) continue;

    const dateStr = (cols[dateIdx] || '').trim();
    if (!looksLikeDateCell(dateStr)) continue;
    const validDate = parseInvestmentTradeDate(dateStr);

    const rawUnitsVal = parseNumericCell(cols[unitsIdx] || '');
    const inferredRedeemFromNeg = typeIdx === -1 && !isNaN(rawUnitsVal) && rawUnitsVal < 0;
    const typeRaw = (typeIdx !== -1 ? cols[typeIdx] || 'purchase' : inferredRedeemFromNeg ? 'redeem' : 'purchase').trim().toLowerCase();
    const isRedeem = typeRaw === 's' || typeRaw.includes('redeem') || typeRaw.includes('sell') || typeRaw.includes('switch out');
    const txType: 'buy' | 'sell' = isRedeem ? 'sell' : 'buy';

    const units = Math.abs(rawUnitsVal);
    let nav = navIdx !== -1 ? Math.abs(parseNumericCell(cols[navIdx] || '')) : NaN;
    let amount = amountIdx !== -1 ? Math.abs(parseNumericCell(cols[amountIdx] || '')) : NaN;

    if ((isNaN(amount) || amount <= 0) && !isNaN(units) && units > 0 && !isNaN(nav) && nav > 0) {
      amount = Number((units * nav).toFixed(2));
    } else if ((isNaN(nav) || nav <= 0) && !isNaN(units) && units > 0 && !isNaN(amount) && amount > 0) {
      nav = Number((amount / units).toFixed(4));
    }

    if (isNaN(units) || units <= 0 || isNaN(nav) || nav <= 0) {
      continue;
    }

    let charges = 0;
    if (shouldIncludeCharges && chargesIdx !== -1 && cols[chargesIdx]) {
      charges = Math.abs(parseNumericCell(cols[chargesIdx]) || 0);
      if (isNaN(charges) || charges < 0) charges = 0;
    }

    const tempTx: InvestmentTransaction = {
      id: `inv_tx_${Date.now()}_${i}`,
      holdingId: schemeName,
      date: validDate,
      type: txType,
      quantity: units,
      price: nav,
      totalAmount: amount,
      notes: 'Imported via Mutual Funds Sheet',
    };

    const schemeKey = schemeName.toLowerCase().trim();
    const sig = `${schemeKey}_${validDate}_${txType}_${units}_${amount}`;
    if (existingSignatures.has(sig)) {
      skippedDuplicates++;
      duplicateEntries.push({
        incoming: tempTx,
        matchedExistingNote: `Existing duplicate mutual fund transaction for ${schemeName} on ${validDate}`,
      });
      continue;
    }
    existingSignatures.add(sig);

    const derivedSymbol =
      schemeName
        .replace(/Direct|Growth|Plan|Fund|Cap|Regular|-/gi, '')
        .split(' ')
        .filter(Boolean)
        .map((w) => w[0]?.toUpperCase())
        .join('')
        .substring(0, 6) || 'MF';

    let holding = holdingsMap.get(schemeName.toLowerCase());
    if (!holding) {
      holding = {
        id: `inv_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        symbol: `${derivedSymbol}_MF`,
        name: schemeName,
        assetType: 'mutual_fund',
        dematAccountId: dematAccountId || 'acc_zerodha',
        quantity: 0,
        averageBuyPrice: nav,
        currentPrice: nav,
        lastPriceUpdate: validDate,
        notes: 'Imported via Mutual Funds Sheet',
        bulkActionId: options?.bulkActionId,
        transactions: [],
      };
      holdingsMap.set(schemeName.toLowerCase(), holding);
    }

    const linkedTxId = `tx_mf_transfer_${Date.now()}_${i}`;

    const newLedgerTx: InvestmentTransaction = {
      id: `inv_tx_${Date.now()}_${i}`,
      holdingId: holding.id,
      date: validDate,
      type: txType,
      quantity: units,
      price: nav,
      totalAmount: amount,
      linkedTransactionId: shouldLinkBank ? linkedTxId : undefined,
      accountingType: 'transfer',
      notes: `Imported via Mutual Funds Sheet (NAV: ₹${nav.toFixed(2)}${charges > 0 ? ` with ₹${charges.toFixed(2)} stamp duty` : ''})`,
      charges: charges > 0 ? charges : undefined,
      bulkActionId: options?.bulkActionId,
    };

    holding.transactions = holding.transactions || [];
    holding.transactions.push(newLedgerTx);
    importedTxs++;

    if (shouldLinkBank && fundingAccount) {
      const fromAccId = txType === 'buy' ? fundingAccount.id : dematAccountId || 'acc_zerodha';
      const fromAccName = txType === 'buy' ? fundingAccount.name : 'Mutual Funds Portfolio';
      const toAccId = txType === 'buy' ? dematAccountId || 'acc_zerodha' : fundingAccount.id;
      const toAccName = txType === 'buy' ? 'Mutual Funds Portfolio' : fundingAccount.name;

      const transferTx: Transaction = {
        id: linkedTxId,
        date: validDate,
        amount,
        type: 'transfer',
        fromAccountId: fromAccId,
        fromAccountName: fromAccName,
        toAccountId: toAccId,
        toAccountName: toAccName,
        note: `${txType === 'buy' ? 'Mutual Fund Purchase' : 'Mutual Fund Redemption'}: ${units.toFixed(4)} units of ${schemeName} @ ₹${nav.toFixed(2)}`,
        tags: ['Investment', 'Mutual Fund', holding.symbol],
        investmentId: holding.id,
        isInvestmentTransfer: true,
        bulkActionId: options?.bulkActionId,
        createdAt: new Date().toISOString(),
      };
      generatedTransactions.push(transferTx);

      if (charges > 0) {
        const feeTx: Transaction = {
          id: `tx_mf_duty_import_${Date.now()}_${i}`,
          date: validDate,
          amount: Number(charges.toFixed(2)),
          type: 'expense',
          categoryId: 'cat_investment_taxes',
          categoryName: 'Investment Charges & Taxes',
          fromAccountId: fundingAccount.id,
          fromAccountName: fundingAccount.name,
          note: `Mutual Fund Stamp Duty (0.005%): ${schemeName}`,
          tags: ['Charges', 'Stamp Duty', 'Investment', holding.symbol],
          investmentId: holding.id,
          bulkActionId: options?.bulkActionId,
          createdAt: new Date().toISOString(),
        };
        generatedTransactions.push(feeTx);
      }
    }

    const fifoResult = computeHoldingFifo(holding.transactions || [], holding.averageBuyPrice);
    holding.quantity = fifoResult.remainingQuantity;
    holding.averageBuyPrice = fifoResult.averageBuyPrice;

    const latestPriceInfo = getLatestTransactionPrice(
      holding.transactions,
      holding.currentPrice,
      holding.lastPriceUpdate
    );
    holding.currentPrice = latestPriceInfo.currentPrice;
    holding.lastPriceUpdate = latestPriceInfo.lastPriceUpdate;
  }

  if (importedTxs === 0) {
    return {
      success: false,
      importedHoldingsCount: 0,
      importedTransactionsCount: 0,
      errorMessage: 'No valid mutual fund transactions could be parsed from the uploaded file.',
      updatedHoldings: currentHoldings,
      generatedTransactions: [],
    };
  }

  const updatedHoldingsList = Array.from(holdingsMap.values());

  return {
    success: true,
    importedHoldingsCount: updatedHoldingsList.length,
    importedTransactionsCount: importedTxs,
    updatedHoldings: updatedHoldingsList,
    generatedTransactions,
    summaryMessage: `Successfully imported ${importedTxs} mutual fund transaction(s) across ${updatedHoldingsList.length} fund(s)${skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate(s) skipped)` : ''}${shouldLinkBank ? ' with bank passbook sync' : ''}.`,
    duplicateEntries,
  };
}

/**
 * Export Stocks CSV
 * Supports both clean format (without charges) and detailed format (with charges & taxes).
 */
export function exportStocksCSV(
  holdings: InvestmentHolding[],
  options?: InvestmentCSVExportOptions
): string {
  const stockHoldings = holdings.filter((h) => h.assetType === 'stock');
  const hasAnyCharges = stockHoldings.some((h) => (h.transactions || []).some((t) => (t.charges || 0) > 0));
  const includeCharges = options?.includeCharges !== undefined ? Boolean(options.includeCharges) : hasAnyCharges;

  const baseHeaders = includeCharges
    ? ['Stock Name', 'Symbol', 'ISIN', 'Type', 'Qty', 'Price', 'Trade Value', 'Charges', 'Net Value', 'Date']
    : ['Stock Name', 'Symbol', 'ISIN', 'Type', 'Qty', 'Price', 'Value', 'Date'];
  const headers = [...baseHeaders, 'Accounting', 'Cost Alloc %', 'CMP', 'Corp Details'];
  const rows: string[] = [];

  stockHoldings.forEach((h) => {
    const cmpVal = h.currentPrice > 0 ? String(h.currentPrice) : '';

    if (h.transactions && h.transactions.length > 0) {
      h.transactions.forEach((t) => {
        let actionLabel = 'Buy';
        if (t.type === 'sell') actionLabel = 'Sell';
        else if (t.type === 'split') actionLabel = 'Split';
        else if (t.type === 'bonus') actionLabel = 'Bonus';
        else if (t.type === 'demerger') actionLabel = 'Demerger';
        else if (t.type === 'dividend') actionLabel = 'Dividend';

        const qtyCell =
          t.type === 'split'
            ? t.splitRatio && t.splitRatio.includes(':')
              ? t.splitRatio
              : t.oldQuantity && t.newQuantity
              ? `${t.oldQuantity}:${t.newQuantity}`
              : String(t.quantity)
            : t.type === 'bonus'
            ? t.bonusRatio && t.bonusRatio.includes(':')
              ? t.bonusRatio
              : String(t.quantity)
            : t.type === 'demerger'
            ? t.demergerRatio && t.demergerRatio.includes(':')
              ? t.demergerRatio
              : String(t.quantity)
            : String(t.quantity);

        const chargesVal = t.charges || 0;
        const netValue = t.type === 'buy' ? t.totalAmount + chargesVal : t.totalAmount - chargesVal;
        const accountingCell = t.accountingType || '';
        const costAllocCell =
          t.type === 'demerger' && t.costAllocationPercentage !== undefined
            ? String(t.costAllocationPercentage)
            : '';

        const corpMeta: Record<string, unknown> = {};
        if (t.type === 'demerger') {
          if (t.demergerOutcome) corpMeta.demergerOutcome = t.demergerOutcome;
          if (t.demergedSymbol) corpMeta.demergedSymbol = t.demergedSymbol;
          if (t.demergedName) corpMeta.demergedName = t.demergedName;
          if (t.demergedEntities && t.demergedEntities.length > 0) corpMeta.demergedEntities = t.demergedEntities;
          if (t.costAllocationPercentage !== undefined) corpMeta.costAllocationPercentage = t.costAllocationPercentage;
        }
        if (t.type === 'split' || t.type === 'bonus' || t.type === 'demerger') {
          if (t.oldQuantity !== undefined) corpMeta.oldQuantity = t.oldQuantity;
          if (t.newQuantity !== undefined) corpMeta.newQuantity = t.newQuantity;
          if (t.quantity) corpMeta.qty = t.quantity;
        }
        if (t.notes) corpMeta.notes = t.notes;
        if (h.lastPriceUpdate) corpMeta.lastPriceUpdate = h.lastPriceUpdate;
        const corpMetaCell = Object.keys(corpMeta).length > 0 ? JSON.stringify(corpMeta) : '';

        const coreCells = includeCharges
          ? [
              h.name || h.symbol,
              h.symbol || '',
              h.isin || '',
              actionLabel,
              qtyCell,
              t.price.toFixed(2),
              t.totalAmount.toFixed(2),
              chargesVal.toFixed(2),
              netValue.toFixed(2),
              formatDate(t.date),
            ]
          : [
              h.name || h.symbol,
              h.symbol || '',
              h.isin || '',
              actionLabel,
              qtyCell,
              t.price.toFixed(2),
              t.totalAmount.toFixed(2),
              formatDate(t.date),
            ];

        const allCells = [...coreCells, accountingCell, costAllocCell, cmpVal, corpMetaCell];
        rows.push(allCells.map((cell) => escapeCSVCell(String(cell))).join(','));
      });
    } else if (h.quantity > 0) {
      const tradeVal = h.quantity * h.averageBuyPrice;
      const fallbackMeta = h.lastPriceUpdate ? JSON.stringify({ lastPriceUpdate: h.lastPriceUpdate }) : '';
      const coreCells = includeCharges
        ? [
            h.name || h.symbol,
            h.symbol || '',
            h.isin || '',
            'Buy',
            String(h.quantity),
            h.averageBuyPrice.toFixed(2),
            tradeVal.toFixed(2),
            '0.00',
            tradeVal.toFixed(2),
            formatDate(h.lastPriceUpdate || new Date()),
          ]
        : [
            h.name || h.symbol,
            h.symbol || '',
            h.isin || '',
            'Buy',
            String(h.quantity),
            h.averageBuyPrice.toFixed(2),
            tradeVal.toFixed(2),
            formatDate(h.lastPriceUpdate || new Date()),
          ];
      const allCells = [...coreCells, 'transfer', '', cmpVal, fallbackMeta];
      rows.push(allCells.map((cell) => escapeCSVCell(String(cell))).join(','));
    }
  });

  return [headers.map((h) => `"${h}"`).join(','), ...rows].join('\n');
}

/**
 * Export Mutual Funds CSV
 * Supports both clean format (without charges) and detailed format (with charges & taxes).
 */
export function exportMutualFundsCSV(
  holdings: InvestmentHolding[],
  options?: InvestmentCSVExportOptions
): string {
  const mfHoldings = holdings.filter((h) => h.assetType === 'mutual_fund');
  const hasAnyCharges = mfHoldings.some((h) => (h.transactions || []).some((t) => (t.charges || 0) > 0));
  const includeCharges = options?.includeCharges !== undefined ? Boolean(options.includeCharges) : hasAnyCharges;

  const headers = includeCharges
    ? ['Scheme Name', 'Transaction Type', 'Units', 'NAV', 'Gross Amount', 'Stamp Duty & Charges', 'Net Amount', 'Date']
    : ['Scheme Name', 'Transaction Type', 'Units', 'NAV', 'Amount', 'Date'];
  const rows: string[] = [];

  mfHoldings.forEach((h) => {
    if (h.transactions && h.transactions.length > 0) {
      h.transactions.forEach((t) => {
        const actionLabel = t.type === 'buy' ? 'Purchase' : 'Redeem';
        const chargesVal = t.charges || 0;
        const netAmt = t.type === 'buy' ? t.totalAmount + chargesVal : t.totalAmount - chargesVal;

        if (includeCharges) {
          rows.push([
            `"${(h.name || h.symbol).replace(/"/g, '""')}"`,
            `"${actionLabel}"`,
            `"${t.quantity}"`,
            `"${t.price.toFixed(2)}"`,
            `"${t.totalAmount.toFixed(2)}"`,
            `"${chargesVal.toFixed(2)}"`,
            `"${netAmt.toFixed(2)}"`,
            `"${formatDate(t.date)}"`,
          ].join(','));
        } else {
          rows.push([
            `"${(h.name || h.symbol).replace(/"/g, '""')}"`,
            `"${actionLabel}"`,
            `"${t.quantity}"`,
            `"${t.price.toFixed(2)}"`,
            `"${t.totalAmount.toFixed(2)}"`,
            `"${formatDate(t.date)}"`,
          ].join(','));
        }
      });
    } else if (h.quantity > 0) {
      const gross = h.quantity * h.averageBuyPrice;
      if (includeCharges) {
        rows.push([
          `"${(h.name || h.symbol).replace(/"/g, '""')}"`,
          '"Purchase"',
          `"${h.quantity}"`,
          `"${h.averageBuyPrice.toFixed(2)}"`,
          `"${gross.toFixed(2)}"`,
          '"0.00"',
          `"${gross.toFixed(2)}"`,
          `"${formatDate(h.lastPriceUpdate || new Date())}"`,
        ].join(','));
      } else {
        rows.push([
          `"${(h.name || h.symbol).replace(/"/g, '""')}"`,
          '"Purchase"',
          `"${h.quantity}"`,
          `"${h.averageBuyPrice.toFixed(2)}"`,
          `"${gross.toFixed(2)}"`,
          `"${formatDate(h.lastPriceUpdate || new Date())}"`,
        ].join(','));
      }
    }
  });

  return [headers.map((h) => `"${h}"`).join(','), ...rows].join('\n');
}

/**
 * Save / share CSV file across Android local storage and browser
 */
export function downloadCSVFile(filename: string, content: string) {
  return fileService.exportAndShare({
    filename,
    content,
    mimeType: 'text/csv;charset=utf-8;',
    title: filename,
    dialogTitle: 'Save or Share CSV',
  });
}

/**
 * Trigger browser download for a sample CSV template
 */
export function downloadCSVTemplate(filename: string, content: string): void {
  downloadCSVFile(filename, content);
}
