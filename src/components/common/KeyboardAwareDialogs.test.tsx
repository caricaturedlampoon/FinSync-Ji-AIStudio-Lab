import assert from 'node:assert/strict';
import { after, mock, test, type TestContext } from 'node:test';
import React, { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { Account, AccountAdjustment, Category, ExpenseGroup, GroupExpense } from '../../types';
import type { GroupMember, SharedGroup } from '../../types/groupExpense';

// Exercise component state and handlers using the lightweight hook harness used by transaction tests.
type Effect = () => void | (() => void);
let active: HookFrame;

class HookFrame {
  private slots: unknown[] = [];
  private cursor = 0;
  private dirty = false;
  private effects: Array<() => void> = [];
  private cleanups = new Map<number, () => void>();

  state<T>(initial: T | (() => T)): [T, (next: T | ((current: T) => T)) => void] {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [this.slots[index] as T, next => {
      const value = typeof next === 'function' ? (next as (current: T) => T)(this.slots[index] as T) : next;
      if (!Object.is(this.slots[index], value)) {
        this.slots[index] = value;
        this.dirty = true;
      }
    }];
  }

  memo<T>(compute: () => T, deps: readonly unknown[]): T {
    const index = this.cursor++;
    const previous = this.slots[index] as { deps: readonly unknown[]; value: T } | undefined;
    if (previous?.deps.length === deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]))) {
      return previous.value;
    }
    const value = compute();
    this.slots[index] = { deps, value };
    return value;
  }

  effect(effect: Effect, deps: readonly unknown[]) {
    const index = this.cursor;
    this.memo(() => this.effects.push(() => {
      this.cleanups.get(index)?.();
      const cleanup = effect();
      if (cleanup) this.cleanups.set(index, cleanup);
      else this.cleanups.delete(index);
    }), deps);
  }

  render(draw: () => ReactNode) {
    for (let update = 0; update < 10; update++) {
      this.cursor = 0;
      this.dirty = false;
      active = this;
      const tree = draw();
      this.effects.splice(0).forEach(effect => effect());
      if (!this.dirty) return tree;
    }
    return assert.fail('Component did not settle');
  }

  unmount() {
    this.cleanups.forEach(cleanup => cleanup());
  }
}

const useEffect = (effect: Effect, deps: readonly unknown[]) => active.effect(effect, deps);
mock.module('react', {
  defaultExport: { ...React, useEffect },
  namedExports: {
    ...React,
    useEffect,
    useState: (initial: unknown) => active.state(initial),
    useMemo: (compute: () => unknown, deps: readonly unknown[]) => active.memo(compute, deps),
    useCallback: (callback: unknown, deps: readonly unknown[]) => active.memo(() => callback, deps),
    useRef: (initial: unknown) => active.state(() => ({ current: initial }))[0],
    useId: () => active.state('fixture-id')[0],
  },
});

const portalTarget = {};
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
Object.defineProperty(globalThis, 'document', { configurable: true, value: { body: portalTarget } });
after(() => {
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});
mock.module('react-dom', { namedExports: {
  createPortal: (children: ReactNode, target: unknown) => React.createElement('test-portal', { target }, children),
} });

const overlays = new Map<string, () => void>();
let dismissKeyboardCalls = 0;
mock.module('../../navigation/NavigationContext', { namedExports: {
  useRegisterOverlay: (isOpen: boolean, id: string, _title: string, dismiss: () => void) => {
    if (isOpen) overlays.set(id, dismiss);
    else overlays.delete(id);
  },
} });
mock.module('../../services/keyboardManager', { namedExports: {
  keyboardManager: { dismissKeyboard: () => { dismissKeyboardCalls++; } },
} });

const cash: Account = {
  id: 'cash', name: 'Cash', type: 'cash', balance: 120, initialBalance: 100,
  color: '', icon: 'Wallet', includeInNetLiquid: true, createdAt: '2026-01-01',
};
const categories: Category[] = [
  { id: 'cat_dining', name: 'Dining', type: 'expense', color: '#000', icon: 'Tag' },
  { id: 'travel', name: 'Travel', type: 'expense', color: '#000', icon: 'Tag' },
];
const adjustment: AccountAdjustment = {
  id: 'adj', accountId: cash.id, oldBalance: 100, newBalance: 120, difference: 20,
  note: 'Existing adjustment', timestamp: '2026-01-01T12:00:00.000Z',
};
const group: ExpenseGroup = { id: 'trip', name: 'Trip', memberIds: ['user_me', 'friend'], createdAt: '2026-01-01' };
const members: GroupMember[] = group.memberIds.map(memberId => ({
  memberId, uid: memberId, displayName: memberId, status: 'active', role: 'member', joinedAt: 0,
}));
const existingExpense: GroupExpense = {
  id: 'expense', groupId: group.id, title: 'Cab', totalAmount: 100, paidBy: 'user_me', date: '2026-01-01',
  splitType: 'EQUAL', splits: group.memberIds.map(memberId => ({ memberId, amount: 50 })),
  note: 'Existing note', createdAt: '2026-01-01',
};

const reconcileAccountBalance = mock.fn();
const updateAccountAdjustment = mock.fn();
const app = {
  accounts: [cash], categories, debts: [], transactions: [],
  userProfile: { name: 'Tester' }, googleUser: { uid: 'test-account', email: 'tester@example.test' },
  showToast: () => {}, getAccountPassbook: () => [], getAccountAdjustments: () => [adjustment],
  reconcileAccountBalance, updateAccountAdjustment,
};
const deleteGroupWithMode = mock.fn();
const executeResumableAccountDeletion = mock.fn();
const addExpense = mock.fn(async (_expense: unknown) => {});
const editExpense = mock.fn(async (_groupId: string, _expenseId: string, _patch: unknown, _options: unknown) => {});
const createSettlement = mock.fn(async (_record: unknown) => 'settlement');
const preview = {
  fingerprint: 'preview', affectedTransactionCount: 0, affectedPersonalExpenseCount: 0,
  affectedHistoricalPaymentCount: 0, affectedDebtTransferCount: 0, removedDebtContactsCount: 0,
  recalculatedDebtContactsCount: 0, accountImpacts: [], hasCreditCardPaymentsWarning: false,
};
const groups = {
  activeMembers: members, groupUser: null,
  addExpense, editExpense, createSettlement, deleteGroupWithMode,
  evaluateDeletionEligibility: async () => ({ eligible: true, publicationState: 'local_only' }),
  computeModeBImpactPreview: async () => preview,
  reviewSettlement: async () => ({ valid: true, maxAllowedPaise: 10_000, suggestedPaise: 0, possibleDuplicate: false, duplicateCandidates: [] }),
};
const evaluateAccountDeletionEligibility = mock.fn(async () => {
  throw new Error('Eligibility could not be refreshed');
});
mock.module('../../context/AppContext', { namedExports: { useApp: () => app, useAppData: () => app, useAppActions: () => app } });
mock.module('../../context/GroupExpenseContext', { namedExports: { useGroupExpenseContext: () => groups } });
mock.module('../../groupExpenseRepository/indexedDbRepository', { namedExports: { getGlobalGroupRepository: () => ({}) } });
mock.module('../../services/firebase/accountLifecycle', { namedExports: {
  ACCOUNT_DELETION_LIVE_ACTIVATION_ENABLED: true, ACCOUNT_DELETION_REQUEST_URL: '', AccountDeletionError: Error,
  buildExternalAccountDeletionRequest: () => ({}), evaluateAccountDeletionEligibility,
  executeResumableAccountDeletion, loadAccountDeletionJournal: () => null,
} });
mock.module('../../services/firebase/cloudGroupDeletion', { namedExports: { CLOUD_GROUP_DELETION_ENABLED: true } });
mock.module('../../services/fileService', { namedExports: { fileService: {} } });
mock.module('../transactions/TransactionModal', { namedExports: { TransactionModal: () => null } });
mock.module('../accounts/CreditCardBillsView', { namedExports: { CreditCardBillsView: () => null } });
mock.module('../accounts/CreditCardPayModal', { namedExports: { CreditCardPayModal: () => null } });

const requestAndroidAppReset = mock.fn(async () => {});
const authenticateDeviceBiometrics = mock.fn<() => Promise<{ success: boolean; cancelled?: boolean }>>();
mock.module('../../services/androidAppReset', { namedExports: { requestAndroidAppReset } });
mock.module('../../services/biometricAuthService', { namedExports: { authenticateDeviceBiometrics } });

const { KeyboardAwareDialog } = await import('./KeyboardAwareDialog');
const { ResetConfirmationDialog } = await import('../settings/ResetConfirmationDialog');
const { DeleteAccountModal } = await import('../profile/DeleteAccountModal');
const { DeleteGroupModal } = await import('../debts/DeleteGroupModal');
const { AddGroupExpenseModal } = await import('../debts/AddGroupExpenseModal');
const { CanonicalGroupSettlementModal } = await import('../debts/CanonicalGroupSettlementModal');
const { PassbookView } = await import('../accounts/PassbookView');

type Element = ReactElement<any>;
const elements = (tree: ReactNode): Element[] => Children.toArray(tree).flatMap(child =>
  isValidElement<any>(child) ? [child, ...elements(child.props.children)] : []);
const textContent = (tree: ReactNode): string => Children.toArray(tree).map(child =>
  isValidElement<any>(child) ? textContent(child.props.children) : String(child)).join('');
const hasClass = (element: Element, name: string) => element.props.className?.split(/\s+/).includes(name);
function get(tree: ReactNode, predicate: (element: Element) => boolean, name: string): Element {
  const match = elements(tree).find(predicate);
  assert.ok(match, `Expected ${name}`);
  return match;
}
const button = (tree: ReactNode, name: string) => get(tree, el => el.type === 'button' && textContent(el.props.children).trim() === name, name);
const input = (tree: ReactNode, placeholder: string) => get(tree, el => el.type === 'input' && el.props.placeholder?.startsWith(placeholder), placeholder);
const change = (element: Element, value: string) => element.props.onChange({ target: { value } });
const submit = (form: Element) => form.props.onSubmit({ preventDefault() {} });
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function dialogBody(tree: ReactNode) {
  const shell = get(tree, element => element.type === KeyboardAwareDialog, 'keyboard-aware dialog');
  const layout = KeyboardAwareDialog(shell.props);
  const viewport = get(layout, element => hasClass(element, 'keyboard-aware-screen') && hasClass(element, 'keyboard-aware-overlay'), 'independent keyboard viewport');
  const panel = get(viewport, element => element.props.role === 'dialog', 'dialog panel');
  assert.ok(hasClass(panel, 'overflow-hidden') && hasClass(panel, 'flex-col'));
  assert.match(panel.props.className, /max-h-(?:full|\[min\(100%,)/);
  assert.equal(elements(panel).filter(element => hasClass(element, 'keyboard-aware-scroll')).length, 1);
  return get(panel, element => hasClass(element, 'keyboard-aware-scroll') && hasClass(element, 'overflow-y-auto'), 'bounded dialog scroll body');
}

function resetDialog(t: TestContext, settings: Parameters<typeof ResetConfirmationDialog>[0]['settings'] = {}) {
  const frame = new HookFrame();
  t.after(() => frame.unmount());
  requestAndroidAppReset.mock.resetCalls();
  authenticateDeviceBiometrics.mock.resetCalls();
  const onCancel = mock.fn();
  return { render: () => frame.render(() => ResetConfirmationDialog({ settings, onCancel })), onCancel };
}

test('Reset warning covers local loss and cancellation before continuing', t => {
  const { render, onCancel } = resetDialog(t);
  const tree = render();
  assert.match(textContent(dialogBody(tree)), /Reset to Zero\?.*unsynchronized changes.*Shared online groups.*Google Drive.*exported backup/s);
  assert.equal(elements(tree).some(el => el.type === 'input'), false);
  button(tree, 'Cancel').props.onClick();
  assert.equal(onCancel.mock.callCount(), 1);
  assert.equal(requestAndroidAppReset.mock.callCount(), 0);
});

test('Permanent reset confirmation requires exact RESET and can be cancelled', t => {
  const { render, onCancel } = resetDialog(t);
  button(render(), 'Continue').props.onClick();
  const tree = render();
  assert.match(textContent(dialogBody(tree)), /Confirm permanent reset.*compatible backup.*Open it again/s);
  assert.equal(input(tree, 'RESET').props.autoFocus, true);
  change(input(tree, 'RESET'), 'reset');
  const disabled = button(render(), 'Reset to Zero');
  assert.equal(disabled.props.disabled, true);
  disabled.props.onClick();
  change(input(render(), 'RESET'), 'RESET');
  assert.equal(button(render(), 'Reset to Zero').props.disabled, false);
  overlays.get('android_reset_confirmation')?.();
  assert.equal(onCancel.mock.callCount(), 1);
  assert.equal(requestAndroidAppReset.mock.callCount(), 0);
});

test('Confirmed reset without App Lock submits once and waits for Android to close', async t => {
  const { render, onCancel } = resetDialog(t);
  button(render(), 'Continue').props.onClick();
  change(input(render(), 'RESET'), 'RESET');
  const reset = button(render(), 'Reset to Zero');
  reset.props.onClick();
  reset.props.onClick();
  await tick();
  assert.equal(requestAndroidAppReset.mock.callCount(), 1);
  assert.equal(authenticateDeviceBiometrics.mock.callCount(), 0);
  assert.match(textContent(render()), /Waiting for Android to close/);
  assert.equal(button(render(), 'Cancel').props.disabled, true);
  overlays.get('android_reset_confirmation')?.();
  assert.equal(onCancel.mock.callCount(), 0);
});

test('App Lock rejects an incorrect PIN and requires valid verification', t => {
  const { render } = resetDialog(t, { isAppLockEnabled: true, appLockPin: '8921', useBiometricsIfAvailable: false });
  button(render(), 'Continue').props.onClick();
  change(input(render(), 'RESET'), 'RESET');
  button(render(), 'Reset to Zero').props.onClick();
  assert.equal(requestAndroidAppReset.mock.callCount(), 0);
  assert.doesNotMatch(textContent(render()), /Use biometrics/);
  change(input(render(), '4-digit PIN'), '1234');
  button(render(), 'Verify PIN').props.onClick();
  assert.match(textContent(render()), /Incorrect FinSync PIN/);
  assert.equal(requestAndroidAppReset.mock.callCount(), 0);
  change(input(render(), '4-digit PIN'), '8921');
  button(render(), 'Verify PIN').props.onClick();
  assert.equal(requestAndroidAppReset.mock.callCount(), 1);
});

test('App Lock allows biometric retry after cancellation and only resets after success', async t => {
  const { render } = resetDialog(t, { isAppLockEnabled: true, appLockPin: '8921' });
  authenticateDeviceBiometrics.mock.mockImplementationOnce(async () => ({ success: false, cancelled: true }));
  authenticateDeviceBiometrics.mock.mockImplementationOnce(async () => ({ success: true }), 1);
  button(render(), 'Continue').props.onClick();
  change(input(render(), 'RESET'), 'RESET');
  button(render(), 'Reset to Zero').props.onClick();
  button(render(), 'Use biometrics or device lock').props.onClick();
  await tick();
  assert.match(textContent(render()), /Verification did not succeed/);
  assert.equal(requestAndroidAppReset.mock.callCount(), 0);
  button(render(), 'Use biometrics or device lock').props.onClick();
  await tick();
  assert.equal(requestAndroidAppReset.mock.callCount(), 1);
});

test('Cancelling App Lock ignores an outstanding biometric result', async t => {
  const { render, onCancel } = resetDialog(t, { isAppLockEnabled: true, appLockPin: '8921' });
  const biometric = Promise.withResolvers<{ success: boolean }>();
  authenticateDeviceBiometrics.mock.mockImplementationOnce(() => biometric.promise);
  button(render(), 'Continue').props.onClick();
  change(input(render(), 'RESET'), 'RESET');
  button(render(), 'Reset to Zero').props.onClick();
  button(render(), 'Use biometrics or device lock').props.onClick();
  button(render(), 'Cancel').props.onClick();
  biometric.resolve({ success: true });
  await tick();
  assert.equal(onCancel.mock.callCount(), 1);
  assert.equal(requestAndroidAppReset.mock.callCount(), 0);
});

test('Delete My Account keeps warnings and errors accessible and cancels without deletion', async t => {
  const frame = new HookFrame();
  t.after(() => frame.unmount());
  const onClose = mock.fn();
  const render = () => frame.render(() => DeleteAccountModal({ isOpen: true, onClose }));
  render();
  await tick();
  const tree = render();
  const body = dialogBody(tree);
  assert.match(textContent(body), /What account deletion does/);
  assert.match(textContent(get(body, el => el.props.role === 'alert', 'eligibility error')), /Eligibility could not be refreshed/);
  assert.equal(button(tree, 'Delete My Account').props.disabled, true);
  change(input(body, 'Type DELETE'), ' delete ');
  assert.equal(button(render(), 'Delete My Account').props.disabled, false);
  assert.equal(elements(body).some(el => el.type === 'button' && textContent(el.props.children).trim() === 'Delete My Account'), false);
  button(render(), 'Cancel').props.onClick();
  assert.equal(onClose.mock.callCount(), 1);
  assert.equal(executeResumableAccountDeletion.mock.callCount(), 0);
});

test('Delete Group keeps the impact preview and the checkbox plus DELETE gate before cancelling', async t => {
  const frame = new HookFrame();
  t.after(() => frame.unmount());
  const onClose = mock.fn();
  const localGroup = { id: group.id, name: group.name, publicationState: 'local_only' } as SharedGroup;
  const render = () => frame.render(() => DeleteGroupModal({ isOpen: true, group: localGroup, onClose, onDeleted: () => {} }));
  render();
  await tick();
  get(render(), el => el.type === 'button' && textContent(el.props.children).includes('Remove the group and its group-linked entries'), 'complete deletion option').props.onClick();
  await button(render(), 'Review Final Confirmation').props.onClick();
  const tree = render();
  const body = dialogBody(tree);
  assert.match(textContent(body), /I understand this permanently deletes/);
  change(input(body, 'DELETE'), 'DELETE');
  assert.equal(button(render(), 'Complete Deletion').props.disabled, true);
  get(render(), el => el.type === 'input' && el.props.type === 'checkbox', 'deletion acknowledgement').props.onChange({ target: { checked: true } });
  assert.equal(button(render(), 'Complete Deletion').props.disabled, false);
  button(render(), 'Back').props.onClick();
  button(render(), 'Cancel').props.onClick();
  assert.equal(onClose.mock.callCount(), 1);
  assert.equal(deleteGroupWithMode.mock.callCount(), 0);
});

for (const mode of ['add', 'edit'] as const) {
  test(`Group Expense ${mode} keeps lower fields and the category picker accessible and submits the draft`, async t => {
    const frame = new HookFrame();
    t.after(() => frame.unmount());
    const onClose = mock.fn();
    const render = () => frame.render(() => AddGroupExpenseModal({
      isOpen: true, onClose, group, existingExpense: mode === 'edit' ? existingExpense : null,
    }));
    let tree = render();
    const fields = () => get(tree, el => el.type === 'main' && hasClass(el, 'keyboard-aware-scroll'), 'group expense field scroller');
    if (mode === 'add') {
      change(input(fields(), 'e.g. Beach Shack'), 'New expense');
      change(input(fields(), '0.00'), '100');
      tree = render();
    }
    for (const [name, placeholder] of [['₹ Exact', '0.00'], ['%', '0'], ['Shares', undefined]] as const) {
      button(fields(), name).props.onClick();
      tree = render();
      assert.ok(elements(fields()).filter(el => el.type === 'input' && el.props.type === 'number' && el.props.placeholder === placeholder).length >= 2,
        `Expected per-member ${name} inputs inside the field scroller`);
    }
    button(fields(), 'Equal').props.onClick();
    change(input(fields(), 'Notes or bill info'), 'Draft note');
    tree = render();

    const openCategories = (name: string) => button(fields(), `${name}Change`).props.onClick();
    openCategories('Dining');
    tree = render();
    const isCategoryDialog = (el: Element) => el.props.role === 'dialog' && el.props['aria-label'] === 'Select Expense Category';
    const dialog = get(tree, isCategoryDialog, 'category dialog');
    const inactiveForm = get(tree, el => hasClass(el, 'keyboard-aware-screen') && el.props['aria-hidden'] === true, 'inactive parent form');
    assert.equal(elements(inactiveForm).some(isCategoryDialog), false);
    const pickerViewport = get(dialog, el => hasClass(el, 'keyboard-aware-overlay'), 'category picker viewport');
    const pickerBody = get(pickerViewport, el => hasClass(el, 'keyboard-aware-scroll'), 'category results scroller');
    change(input(pickerBody, 'Search category'), 'Trav');
    tree = render();
    assert.ok(overlays.has('group_expense_category_picker'));
    const previousDismissals = dismissKeyboardCalls;
    overlays.get('group_expense_category_picker')!();
    tree = render();
    assert.equal(dismissKeyboardCalls, previousDismissals + 1);
    assert.equal(elements(tree).some(isCategoryDialog), false);
    assert.equal(input(fields(), 'Notes or bill info').props.value, 'Draft note');

    openCategories('Dining');
    tree = render();
    button(get(tree, isCategoryDialog, 'category dialog'), 'Travelexpense').props.onClick();
    tree = render();
    const save = button(tree, mode === 'add' ? 'Save Expense' : 'Save Changes');
    const form = get(fields(), el => el.type === 'form' && el.props.id === save.props.form, 'form associated with the docked Save');
    assert.equal(elements(fields()).includes(save), false);
    assert.equal(save.props.type, 'submit');
    assert.equal(save.props.disabled, false);
    await submit(form);
    assert.equal(onClose.mock.callCount(), 1);
    const payload = mode === 'add' ? addExpense.mock.calls.at(-1)?.arguments[0] : editExpense.mock.calls.at(-1)?.arguments[2];
    assert.ok(payload && typeof payload === 'object');
    assert.match(JSON.stringify(payload), /"description":"Draft note"/);
    assert.match(JSON.stringify(payload), /"categoryId":"travel"/);
  });
}

test('Passbook create and edit retain amount and note submission in bounded scroll forms', t => {
  const frame = new HookFrame();
  t.after(() => frame.unmount());
  const render = () => frame.render(() => PassbookView({ account: cash, onBack: () => {}, onEditAccount: () => {} }));
  get(render(), el => el.props.title === 'Adjust live balance', 'adjust live balance').props.onClick();
  let form = dialogBody(render());
  assert.equal(form.type, 'form');
  const amount = get(form, el => el.type === 'input' && el.props.inputMode === 'decimal', 'adjustment amount');
  assert.equal(amount.props.onFocus, undefined);
  change(amount, '140');
  change(input(form, 'e.g. Bank statement'), 'New adjustment');
  submit(dialogBody(render()));
  assert.deepEqual(reconcileAccountBalance.mock.calls.at(-1)?.arguments, [cash.id, 140, 'New adjustment']);

  get(render(), el => el.props.title === 'View opening balance & account info', 'account info').props.onClick();
  get(render(), el => el.type === 'button' && textContent(el.props.children).includes('See Adjustment Ledger'), 'adjustment ledger').props.onClick();
  get(render(), el => el.type === 'div' && el.props.onClick && textContent(el.props.children).includes(adjustment.note!), 'adjustment row').props.onClick();
  button(render(), 'Edit Record').props.onClick();
  form = dialogBody(render());
  assert.equal(input(form, '0.00').props.onFocus, undefined);
  change(input(form, '0.00'), '130');
  change(input(form, 'e.g. Month-end'), 'Updated adjustment');
  submit(dialogBody(render()));
  const [id, fields] = updateAccountAdjustment.mock.calls.at(-1)?.arguments ?? [];
  assert.equal(id, adjustment.id);
  assert.equal(fields.newBalance, 130);
  assert.equal(fields.note, 'Updated adjustment');
});

test('Canonical settlement uses the same bounded form for amount, note, and posting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frame = new HookFrame();
  t.after(() => frame.unmount());
  const onClose = mock.fn();
  const render = () => frame.render(() => CanonicalGroupSettlementModal({
    isOpen: true, onClose, groupId: group.id, groupName: group.name, members,
    selfMemberId: 'user_me', payerMemberId: 'user_me', receiverMemberId: 'friend', initialAmountRupees: '25',
  }));
  const form = dialogBody(render());
  const amount = get(form, el => el.type === 'input' && el.props.inputMode === 'decimal', 'settlement amount');
  assert.equal(amount.props.onFocus, undefined);
  change(input(form, 'e.g. UPI / Cash'), 'Dinner payment');
  t.mock.timers.tick(200);
  await tick();
  const reviewedForm = dialogBody(render());
  assert.equal(button(reviewedForm, 'Record Settlement').props.disabled, false);
  await submit(reviewedForm);
  assert.equal(onClose.mock.callCount(), 1);
  assert.match(JSON.stringify(createSettlement.mock.calls.at(-1)?.arguments[0]), /"note":"Dinner payment"/);
});
