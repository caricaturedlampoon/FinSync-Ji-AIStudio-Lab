import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatDayOrdinal, advanceRecurringDate, toInputDate } from './formatters';
import {
  APP_CORE_PEPPER,
  decryptBackupData,
  encryptBackupData,
} from './cryptoBackup';
import { getHoldingInvestedCost, getHoldingValuation } from './bondsSgbPfEngine';
import { injectIframePrintBridge, sanitizeReportRupeeSymbols } from './pdfExportHelper';
import type { InvestmentHolding } from '../types';

describe('formatters date and ordinal regressions', () => {
  it('formats ordinal day numbers correctly including 11th, 12th, 13th and 21st-31st', () => {
    assert.equal(formatDayOrdinal(1), '1st');
    assert.equal(formatDayOrdinal(2), '2nd');
    assert.equal(formatDayOrdinal(3), '3rd');
    assert.equal(formatDayOrdinal(4), '4th');
    assert.equal(formatDayOrdinal(11), '11th');
    assert.equal(formatDayOrdinal(12), '12th');
    assert.equal(formatDayOrdinal(13), '13th');
    assert.equal(formatDayOrdinal(21), '21st');
    assert.equal(formatDayOrdinal(22), '22nd');
    assert.equal(formatDayOrdinal(23), '23rd');
    assert.equal(formatDayOrdinal(31), '31st');
  });

  it('advances monthly recurring dates while anchoring to original day without drift', () => {
    const anchor = '2025-01-31';
    const feb2025 = advanceRecurringDate('2025-01-31', 'monthly', anchor);
    assert.equal(feb2025, '2025-02-28');
    const mar2025 = advanceRecurringDate(feb2025, 'monthly', anchor);
    assert.equal(mar2025, '2025-03-31');

    // Leap year February check
    const feb2024 = advanceRecurringDate('2024-01-31', 'monthly', '2024-01-31');
    assert.equal(feb2024, '2024-02-29');
    const mar2024 = advanceRecurringDate(feb2024, 'monthly', '2024-01-31');
    assert.equal(mar2024, '2024-03-31');
  });

  it('advances daily, weekly, and leap-day yearly recurring dates accurately', () => {
    assert.equal(advanceRecurringDate('2026-02-28', 'daily'), '2026-03-01');
    assert.equal(advanceRecurringDate('2026-02-25', 'weekly'), '2026-03-04');
    assert.equal(advanceRecurringDate('2024-02-29', 'yearly', '2024-02-29'), '2025-02-28');
  });

  it('formats local dates cleanly without UTC timezone shift', () => {
    assert.equal(toInputDate('2026-04-05'), '2026-04-05');
    assert.equal(toInputDate('05/04/2026'), '2026-04-05');
    assert.equal(toInputDate(new Date(2026, 3, 5, 0, 15, 0)), '2026-04-05');
  });
});

describe('cryptoBackup security and backward compatibility regressions', () => {
  const samplePayload = {
    accounts: [
      {
        id: 'acc_1',
        name: 'Primary HDFC',
        type: 'bank',
        initialBalance: 50000,
        balance: 50000,
        includeInNetLiquid: true,
        order: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    transactions: [],
    categories: [],
    holdings: [],
    debts: [],
  };

  it('uses 210k PBKDF2 iterations and omits bypass wraps for custom-password V2 backups', async () => {
    const encryptedStr = await encryptBackupData(samplePayload, {
      user: { uid: 'user_123', email: 'owner@example.com' },
      customPassword: 'StrongPassword!2026',
    });

    const envelope = JSON.parse(encryptedStr);
    assert.equal(envelope.magic, 'EXPMGR_APP_LOCK_V2');
    assert.equal(envelope.wrappedKeys.custom.iterations, 210000);
    assert.equal(envelope.wrappedKeys.universal, undefined);
    assert.equal(envelope.wrappedKeys.device, undefined);
    assert.equal(envelope.wrappedKeys.account, undefined);
    assert.equal(envelope.metadata.isAccountProtected, false);

    // Must fail without password or with wrong password
    const noPassRes = await decryptBackupData(encryptedStr, {
      user: { uid: 'user_123', email: 'owner@example.com' },
    });
    assert.equal(noPassRes.success, false);
    assert.equal(noPassRes.requiresPassword, true);

    const wrongPassRes = await decryptBackupData(encryptedStr, {
      password: 'WrongPassword',
    });
    assert.equal(wrongPassRes.success, false);

    // Must succeed with correct custom password
    const okRes = await decryptBackupData(encryptedStr, {
      password: 'StrongPassword!2026',
    });
    assert.equal(okRes.success, true);
    assert.equal(okRes.unlockedVia, 'password');
    assert.equal(okRes.data.accounts[0].name, 'Primary HDFC');
  });

  it('auto-decrypts passwordless V2 backups via account/universal wraps', async () => {
    const encryptedStr = await encryptBackupData(samplePayload, {
      user: { uid: 'user_123', email: 'owner@example.com' },
    });

    const okRes = await decryptBackupData(encryptedStr, {
      user: { uid: 'user_123', email: 'owner@example.com' },
    });
    assert.equal(okRes.success, true);
    assert.equal(okRes.data.accounts[0].name, 'Primary HDFC');
  });

  it('remains backward-compatible with legacy V1 single-key envelopes', async () => {
    const enc = new TextEncoder();
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const secret = `${APP_CORE_PEPPER}::CUSTOM::legacy-pass`;

    const baseKey = await globalThis.crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const aesKey = await globalThis.crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const cipherBuf = await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      enc.encode(JSON.stringify(samplePayload))
    );

    const toB64 = (buf: ArrayBuffer | Uint8Array) =>
      Buffer.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toString('base64');

    const v1Envelope = JSON.stringify({
      magic: 'EXPMGR_APP_LOCK_V1',
      version: '1.0.0',
      salt: toB64(salt),
      iv: toB64(iv),
      ciphertext: toB64(cipherBuf),
    });

    const restored = await decryptBackupData(v1Envelope, { password: 'legacy-pass' });
    assert.equal(restored.success, true);
    assert.equal(restored.unlockedVia, 'password');
    assert.equal(restored.data.accounts[0].name, 'Primary HDFC');
  });
});

describe('bondsSgbPfEngine valuation and invested cost consistency', () => {
  it('computes consistent invested cost and valuation for stocks, SGBs, PF, and bonds', () => {
    const stock: InvestmentHolding = {
      id: 'h_stock',
      symbol: 'TCS',
      name: 'TCS Ltd',
      assetType: 'stock',
      dematAccountId: 'demat_1',
      quantity: 10,
      averageBuyPrice: 3500,
      currentPrice: 4000,
      previousClosePrice: 3950,
      lastPriceUpdate: '2026-04-01',
      transactions: [],
    };
    assert.equal(getHoldingInvestedCost(stock), 35000);
    assert.equal(getHoldingValuation(stock, 4100), 41000);

    const sgb: InvestmentHolding = {
      id: 'h_sgb',
      symbol: 'SGB2024',
      name: 'SGB 2024',
      assetType: 'sgb',
      dematAccountId: 'demat_1',
      quantity: 5,
      averageBuyPrice: 6000,
      currentPrice: 9000,
      goldReferencePrice: 9000,
      previousClosePrice: 8900,
      lastPriceUpdate: '2026-04-01',
      transactions: [],
    };
    assert.equal(getHoldingInvestedCost(sgb), 30000);
    assert.equal(getHoldingValuation(sgb, 9200), 46000);

    const pf: InvestmentHolding = {
      id: 'h_pf',
      symbol: 'PPF',
      name: 'Public Provident Fund',
      assetType: 'pf',
      dematAccountId: 'pf_ledger',
      pfType: 'PPF',
      quantity: 120000,
      openingBalance: 50000,
      averageBuyPrice: 1,
      currentPrice: 1,
      previousClosePrice: 1,
      lastPriceUpdate: '2026-04-01',
      transactions: [
        {
          id: 'pf_1',
          holdingId: 'h_pf',
          type: 'buy',
          quantity: 100000,
          price: 1,
          totalAmount: 100000,
          date: '2025-05-01',
          employeeAmount: 100000,
        },
        {
          id: 'pf_2',
          holdingId: 'h_pf',
          type: 'interest',
          quantity: 20000,
          price: 1,
          totalAmount: 20000,
          date: '2026-03-31',
        },
      ],
    };
    assert.equal(getHoldingInvestedCost(pf), 100000);
    assert.equal(getHoldingValuation(pf, 1), 120000);

    const bond: InvestmentHolding = {
      id: 'h_bond',
      symbol: 'GS2033',
      name: '7.18% GS 2033',
      assetType: 'bond',
      dematAccountId: 'demat_1',
      bondType: 'g_sec',
      quantity: 10,
      faceValue: 1000,
      averageBuyPrice: 1000,
      currentPrice: 1020,
      previousClosePrice: 1015,
      lastPriceUpdate: '2026-04-01',
      couponRate: 7.18,
      transactions: [
        {
          id: 'b_1',
          holdingId: 'h_bond',
          type: 'buy',
          quantity: 10,
          price: 1000,
          totalAmount: 10000,
          date: '2025-01-01',
        },
      ],
    };
    assert.equal(getHoldingInvestedCost(bond), 10000);
    assert.equal(getHoldingValuation(bond, 1020), 10200);
  });
});

import * as XLSX from 'xlsx';
import { DebouncedStorageWriter } from './storageEngine';
import {
  importMutualFundsCSV,
  importStocksCSV,
  parseSpreadsheetBufferToMatrix,
} from './investmentCsvEngine';

describe('pdfExportHelper HTML sanitization and print bridge idempotency', () => {
  it('removes duplicate Rupee symbols in HTML strings', () => {
    assert.equal(sanitizeReportRupeeSymbols('Total: ₹₹1,250'), 'Total: ₹1,250');
    assert.equal(sanitizeReportRupeeSymbols('+₹ ₹500.00'), '+₹500.00');
    assert.equal(sanitizeReportRupeeSymbols('₹&#8377;2,000'), '₹2,000');
  });

  it('injects iframe print bridge script once (idempotent)', () => {
    const html = '<html><body><h1>Report ₹₹100</h1></body></html>';
    const first = injectIframePrintBridge(html);
    assert.ok(first.includes('FINSYNC_PRINT_BRIDGE'));
    assert.ok(!first.includes('₹₹'));
    const second = injectIframePrintBridge(first);
    assert.equal(second, first);
  });
});

describe('instant hard-storage persistence writer', () => {
  it('writes synchronously to localStorage mirror on scheduleSave and chains rapid updates without loss', async () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as any).window;
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: () => {},
    };

    try {
      const writer = new DebouncedStorageWriter<{ step: number; note: string }>('finsync_test_store', 0);
      writer.scheduleSave({ step: 1, note: 'first' });
      // Must already exist synchronously on the spot without waiting for any timer
      assert.equal(JSON.parse(store.get('finsync_test_store')!).step, 1);

      // Rapid mutation immediately after
      writer.scheduleSave({ step: 2, note: 'latest' });
      assert.equal(JSON.parse(store.get('finsync_test_store')!).step, 2);

      await writer.flush();
      assert.equal(JSON.parse(store.get('finsync_test_store')!).note, 'latest');
    } finally {
      (globalThis as any).window = prevWindow;
    }
  });
});

describe('smart Excel & dynamic-column investment importer', () => {
  it('picks correct Excel worksheet, skips user metadata top rows, reads shifted columns (col 7+), and skips total/footer rows', () => {
    const wb = XLSX.utils.book_new();

    // Sheet 1: Cover / Client info only
    const summarySheet = XLSX.utils.aoa_to_sheet([
      ['Brokerage Portfolio Summary'],
      ['Client Name', 'Rahul Sharma'],
      ['PAN', 'ABCDE1234F'],
    ]);
    XLSX.utils.book_append_sheet(wb, summarySheet, 'Client Info');

    // Sheet 2: Actual trade data shifted to column 7 (index 6) after 5 rows of user details
    const tradesAoa: unknown[][] = [
      ['XYZ Securities Pvt Ltd - Equity Trade Statement'],
      ['Investor Name:', 'Rahul Sharma', '', 'Client Code:', 'RS9981'],
      ['DP ID:', 'IN300000', '', 'Statement Period:', '01/01/2026 - 31/03/2026'],
      [],
      ['', '', '', '', '', '', 'Trade Date', 'Trading Symbol', 'ISIN Code', 'Action', 'Executed Qty', 'Execution Price', 'Brokerage'],
      ['', '', '', '', '', '', 46032, 'RELIANCE', 'INE002A01018', 'Buy', 10, 2950, 35.5],
      ['', '', '', '', '', '', '15-Jan-2026', 'TCS', 'INE467B01029', 'Buy', 5, 3800, 22.0],
      ['', '', '', '', '', '', '20/02/2026', 'RELIANCE', 'INE002A01018', 'Sell', 4, 3100, 18.0],
      ['', '', '', '', '', '', 'Grand Total', '', '', '', 19, '', 75.5],
      ['', '', '', '', '', '', 'Disclaimer: System generated report'],
    ];
    const tradesSheet = XLSX.utils.aoa_to_sheet(tradesAoa);
    XLSX.utils.book_append_sheet(wb, tradesSheet, 'Equity Trades');

    const uint8 = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const parsed = parseSpreadsheetBufferToMatrix(uint8, 'broker_report.xlsx', 'stocks');

    assert.equal(parsed.success, true);
    assert.equal(parsed.sheetName, 'Equity Trades');
    assert.ok(parsed.headerRowIndex >= 3);

    const res = importStocksCSV(parsed.normalizedCsv, 'demat_1', [], { id: 'bank_1', name: 'HDFC' });
    assert.equal(res.success, true);
    assert.equal(res.importedTransactionsCount, 3);
    const reliance = res.updatedHoldings.find((h) => h.symbol === 'RELIANCE');
    const tcs = res.updatedHoldings.find((h) => h.symbol === 'TCS');
    assert.ok(reliance);
    assert.ok(tcs);
    assert.equal(reliance.quantity, 6);
    assert.equal(tcs.quantity, 5);
    assert.equal(reliance.transactions?.[0].date, '2026-01-10');
  });

  it('supports semicolon CSVs shifted to column 4 without a Symbol column (derives from Stock Name)', () => {
    const csv = [
      'Account Statement',
      'Holder;Ananya Verma',
      ';;;Particulars;ISIN;Tx Type;Shares;Rate;Tx Date',
      ';;;Infosys Limited;INE009A01021;Buy;20;₹1,500.00;10/01/2026',
      ';;;Total;;;20;;',
    ].join('\n');

    const res = importStocksCSV(csv, 'demat_1', []);
    assert.equal(res.success, true);
    assert.equal(res.importedTransactionsCount, 1);
    assert.equal(res.updatedHoldings[0].symbol, 'INFOSYS');
    assert.equal(res.updatedHoldings[0].quantity, 20);
    assert.equal(res.updatedHoldings[0].averageBuyPrice, 1500);
  });

  it('supports Mutual Funds Excel files with top metadata, shifted columns, and dynamic NAV calculation when only Units + Amount exist', () => {
    const wb = XLSX.utils.book_new();
    const mfSheet = XLSX.utils.aoa_to_sheet([
      ['CAMS Consolidated Account Statement'],
      ['Folio Holder:', 'Vikram Patel', 'Email:', 'vikram@example.com'],
      ['', '', '', 'Transaction Date', 'Scheme Name', 'Nature of Transaction', 'Allotted Units', 'Gross Amount', 'Stamp Duty'],
      ['', '', '', '2026-01-05', 'Parag Parikh Flexi Cap Direct Growth', 'Purchase', 100, 8000, 0.4],
      ['', '', '', '2026-02-10', 'Parag Parikh Flexi Cap Direct Growth', 'Redeem', 25, 2100, 0],
      ['', '', '', 'Closing Balance'],
    ]);
    XLSX.utils.book_append_sheet(wb, mfSheet, 'MF Ledger');

    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const parsed = parseSpreadsheetBufferToMatrix(buf, 'cams_statement.xlsx', 'mutual_funds');
    assert.equal(parsed.success, true);

    const res = importMutualFundsCSV(parsed.normalizedCsv, 'demat_mf', []);
    assert.equal(res.success, true);
    assert.equal(res.importedTransactionsCount, 2);
    assert.equal(res.updatedHoldings[0].quantity, 75);
    assert.equal(res.updatedHoldings[0].averageBuyPrice, 80);
  });
});

