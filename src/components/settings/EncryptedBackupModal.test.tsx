import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import React, { Children, isValidElement, type ReactElement, type ReactNode } from 'react';

type Effect = () => void | (() => void);
let active: HookFrame;

class HookFrame {
  private slots: any[] = [];
  private cursor = 0;
  private dirty = false;

  state<T>(initial: T | (() => T)): [T, (next: T | ((value: T) => T)) => void] {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [this.slots[index], next => {
      const value = typeof next === 'function' ? (next as (current: T) => T)(this.slots[index]) : next;
      if (!Object.is(this.slots[index], value)) {
        this.slots[index] = value;
        this.dirty = true;
      }
    }];
  }

  ref<T>(initial: T) {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = { current: initial };
    return this.slots[index] as { current: T };
  }

  render(draw: () => ReactNode): ReactNode {
    for (let updates = 0; updates < 10; updates++) {
      this.cursor = 0;
      this.dirty = false;
      active = this;
      const tree = draw();
      if (!this.dirty) return tree;
    }
    return assert.fail('Component did not settle');
  }
}

const useState = <T,>(initial: T | (() => T)) => active.state(initial);
const useRef = <T,>(initial: T) => active.ref(initial);
const useEffect = (_effect: Effect, _deps: readonly unknown[]) => {};
const useCallback = <T extends (...args: any[]) => any>(callback: T, _deps: readonly unknown[]) => callback;

mock.module('react', {
  defaultExport: { ...React, useState, useRef, useEffect, useCallback },
  namedExports: { ...React, useState, useRef, useEffect, useCallback },
});
mock.module('@capacitor/core', { namedExports: { Capacitor: { isNativePlatform: () => false } } });
mock.module('../../navigation/NavigationContext', {
  namedExports: {
    useRegisterOverlay: (isOpen: boolean, id: string, _title: string, onDismiss: () => void) => {
      if (isOpen && id === 'backup_restore_confirm') latestDismiss = onDismiss;
    },
  },
});
mock.module('../../services/autoBackupEngine', {
  namedExports: {
    listLocalSnapshots: async () => [],
    deleteLocalSnapshot: async () => {},
    downloadSnapshotFile: async () => {},
  },
});
mock.module('../../services/fileService', { namedExports: { fileService: { pickAndReadTextFile: async () => null } } });
mock.module('../../services/googleDriveService', { namedExports: {} });

let context: Record<string, any>;
let latestDismiss: () => void = () => {};
let mutationCalls = 0;
let restoreCalls = 0;
let toastMessages: string[] = [];

mock.module('../../context/AppContext', { namedExports: { useApp: () => context } });

const { EncryptedBackupModal } = await import('./EncryptedBackupModal');

type Element = ReactElement<any>;

function find(tree: ReactNode, match: (element: Element) => boolean): Element | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<any>(child)) continue;
    if (match(child)) return child;
    const nested = find(child.props.children, match);
    if (nested) return nested;
  }
  return undefined;
}

function textContent(node: ReactNode): string {
  return Children.toArray(node).map(child =>
    isValidElement<any>(child) ? textContent(child.props.children) : String(child ?? '')
  ).join('');
}

function button(tree: ReactNode, label: string): Element {
  const element = find(tree, candidate => candidate.type === 'button' && textContent(candidate.props.children).includes(label));
  assert.ok(element, `Expected button: ${label}`);
  return element;
}

function createContext(options: { drive?: boolean; backup?: () => Promise<boolean>; legacy?: boolean } = {}) {
  mutationCalls = 0;
  restoreCalls = 0;
  toastMessages = [];
  latestDismiss = () => {};
  context = {
    isBackupModalOpen: true,
    setIsBackupModalOpen: (open: boolean) => { context.isBackupModalOpen = open; },
    exportEncryptedBackup: async () => true,
    restoreEncryptedBackup: async (_content: string, _passphrase?: string, confirmRestore?: (kind: string) => Promise<boolean | 'retain' | 'reset'> | boolean | 'retain' | 'reset') => {
      restoreCalls++;
      const accepted = confirmRestore ? await confirmRestore(options.legacy ? 'legacy-personal' : 'coordinated') : true;
      if (accepted === false) return { success: false, message: 'Backup restoration was cancelled.' };
      mutationCalls++;
      return { success: true, message: 'Restored' };
    },
    createLocalSnapshotNow: async () => true,
    googleUser: options.drive ? { uid: 'drive-user' } : null,
    isGoogleDriveConnected: options.drive ?? false,
    connectGoogleDrive: async () => {},
    backupToGoogleDrive: options.backup ?? (async () => true),
    listGoogleDriveBackups: async () => [],
    deleteGoogleDriveBackup: async () => {},
    downloadDriveBackupFile: async () => {},
    restoreFromGoogleDrive: async () => ({ success: false }),
    settings: { lastAutoBackupTimestamp: 0, autoBackupSchedule: 'daily', autoBackupTarget: 'both' },
    updateSettings: () => {},
    showToast: (message: string) => { toastMessages.push(message); },
  };
}

function mount(options?: { drive?: boolean; backup?: () => Promise<boolean>; legacy?: boolean }) {
  createContext(options);
  const frame = new HookFrame();
  const render = () => frame.render(() => EncryptedBackupModal({}));
  return { render };
}

async function openConfirmation(render: () => ReactNode) {
  const tree = render();
  const input = find(tree, element => element.type === 'input' && element.props.type === 'file');
  assert.ok(input, 'Expected backup file input');
  const pending = input.props.onChange({
    target: {
      value: '',
      files: [{ name: 'FinSync_Backup.finsync.enc', size: 128, text: () => 'encrypted-backup' }],
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  const confirmation = render();
  assert.ok(find(confirmation, element => element.props['aria-labelledby'] === 'backup-restore-confirm-title'));
  return { confirmation, pending };
}

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { setTimeout: () => 0, location: { reload: () => {} } },
});
test('mounted restore confirmation cancels without mutation and dismisses safely', async () => {
  const { render } = mount();
  const { confirmation, pending } = await openConfirmation(render);
  button(confirmation, 'Cancel').props.onClick();
  await pending;
  assert.equal(restoreCalls, 1);
  assert.equal(mutationCalls, 0);
  assert.equal(find(render(), element => element.props['aria-labelledby'] === 'backup-restore-confirm-title'), undefined);

  const second = mount();
  const opened = await openConfirmation(second.render);
  latestDismiss();
  await opened.pending;
  assert.equal(mutationCalls, 0);
  assert.equal(find(second.render(), element => element.props['aria-labelledby'] === 'backup-restore-confirm-title'), undefined);
});

test('mounted restore confirmation accepts exactly once even when repeated', async () => {
  const { render } = mount();
  const { confirmation, pending } = await openConfirmation(render);
  const confirm = button(confirmation, 'Restore backup');
  confirm.props.onClick();
  confirm.props.onClick();
  await pending;
  assert.equal(restoreCalls, 1);
  assert.equal(mutationCalls, 1);
});

test('mounted legacy restore offers retain and reset choices without changing the default safety path', async () => {
  const { render } = mount({ legacy: true });
  const { confirmation, pending } = await openConfirmation(render);
  assert.match(textContent(confirmation), /Older backup detected/);
  assert.match(textContent(confirmation), /This backup contains personal finance data but does not include Group Expenses data/);
  button(confirmation, 'Retain existing Group Expenses').props.onClick();
  await pending;
  assert.equal(mutationCalls, 1);
});

test('Google Drive backup shows progress and prevents repeated execution', async () => {
  let calls = 0;
  let resolveBackup!: (value: boolean) => void;
  const { render } = mount({
    drive: true,
    backup: () => {
      calls++;
      return new Promise<boolean>(resolve => { resolveBackup = resolve; });
    },
  });
  let tree = render();
  const pending = button(tree, 'Backup to Drive Now').props.onClick();
  tree = render();
  const busy = button(tree, 'Backing up…');
  assert.equal(busy.props.disabled, true);
  await busy.props.onClick();
  assert.equal(calls, 1);
  resolveBackup(true);
  await pending;
  tree = render();
  assert.ok(button(tree, 'Backup to Drive Now'));
  assert.deepEqual(toastMessages, ['Backup saved to Google Drive!']);
});
