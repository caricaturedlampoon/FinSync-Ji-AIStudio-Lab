import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

let download: { success: boolean; fileUri?: string };
let documentSize: number;
let pickedBackup: { cancelled?: boolean; filename?: string; content?: string } = { cancelled: true };
mock.module('@capacitor/core', {
  namedExports: {
    Capacitor: { isNativePlatform: () => true },
    registerPlugin: () => ({ saveToDownloads: async () => download, pickBackupFile: async () => pickedBackup }),
  },
});
mock.module('@capacitor/filesystem', {
  namedExports: {
    Directory: { Documents: 'DOCUMENTS' },
    Encoding: { UTF8: 'utf8' },
    Filesystem: {
      writeFile: async () => ({ uri: 'file:///documents/export' }),
      stat: async () => ({ type: 'file', size: documentSize }),
    },
  },
});
mock.module('@capacitor/share', { namedExports: { Share: {} } });
mock.module('./offlineNotificationEngine', {
  namedExports: { dispatchLocalNotification: async () => {} },
});

const { fileService } = await import('./fileService');

test('native export succeeds only with a Downloads URI or a confirmed Documents file', async t => {
  t.mock.method(fileService, 'blobToBase64', async () => 'YWJj');
  const browser = t.mock.method(fileService, 'downloadBlob', () => {});
  const params = { filename: 'report.txt', content: 'abc', mimeType: 'text/plain' };

  download = { success: true };
  documentSize = 1;
  assert.deepEqual(await fileService.exportAndShare(params), { success: false, shared: false });
  assert.equal(browser.mock.callCount(), 0);

  documentSize = 3;
  assert.equal((await fileService.exportAndShare(params)).uri, 'file:///documents/export');

  download = { success: true, fileUri: 'content://downloads/report' };
  assert.equal((await fileService.exportAndShare(params)).uri, download.fileUri);
});

test('native backup picker returns compatible document content and preserves cancellation', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {} });
  try {
    pickedBackup = { cancelled: true };
    assert.equal(await fileService.pickAndReadTextFile({ accept: '.finsync.enc' }), null);
    pickedBackup = { filename: 'FinSync_Backup.finsync.enc', content: '{"version":1}' };
    assert.deepEqual(await fileService.pickAndReadTextFile({ accept: '.finsync.enc' }), pickedBackup);
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
