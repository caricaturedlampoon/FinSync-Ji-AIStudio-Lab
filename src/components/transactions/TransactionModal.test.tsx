import assert from 'node:assert/strict';
import { after, mock, test } from 'node:test';
import React, { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { Account, Category, Transaction, TransactionType } from '../../types';
import { toInputDate } from '../../utils/formatters';

// Drive the components' event handlers and effect dependencies without a WebView or extra DOM dependency.
// Each mounted component gets separate hook state. A new key or a close discards that state in renderEntry.
type Effect = () => void | (() => void);
let active: HookFrame;
class HookFrame {
  private slots: any[] = [];
  private cursor = 0;
  private pending: Effect[] = [];
  private dirty = false;
  private cleanups = new Map<number, () => void>();

  state<T>(initial: T | (() => T)): [T, (next: T | ((value: T) => T)) => void] {
    const index = this.cursor++;
    if (!(index in this.slots)) this.slots[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
    return [this.slots[index], next => {
      const value = typeof next === 'function' ? (next as (value: T) => T)(this.slots[index]) : next;
      if (!Object.is(this.slots[index], value)) {
        this.slots[index] = value;
        this.dirty = true;
      }
    }];
  }

  effect(effect: Effect, deps: readonly unknown[]) {
    const index = this.cursor++;
    const before = this.slots[index] as readonly unknown[] | undefined;
    if (before?.length === deps.length && deps.every((value, i) => Object.is(value, before[i]))) return;
    this.slots[index] = deps;
    this.pending.push(() => {
      this.cleanups.get(index)?.();
      const cleanup = effect();
      if (cleanup) this.cleanups.set(index, cleanup);
    });
  }

  render(draw: () => ReactNode): ReactNode {
    for (let updates = 0; updates < 10; updates++) {
      this.cursor = 0;
      this.dirty = false;
      active = this;
      const tree = draw();
      this.pending.splice(0).forEach(effect => effect());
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
    useEffect, useState: (initial: unknown) => active.state(initial),
    useMemo: (compute: () => unknown) => compute(),
    useRef: (initial: unknown) => active.state(() => ({ current: initial }))[0],
  },
});
mock.module('react-dom', { namedExports: { createPortal: (children: ReactNode) => children } });
mock.module('../../navigation/NavigationContext', { namedExports: { useRegisterOverlay: () => {} } });
mock.module('../../services/hapticsService', { namedExports: { hapticsService: { notificationSuccess: () => {} } } });
let keyboardDismissals = 0;
mock.module('../../services/keyboardManager', { namedExports: {
  keyboardManager: { dismissKeyboard: () => { keyboardDismissals++; } },
} });
let ctx: ReturnType<typeof fixture>;
mock.module('../../context/AppContext', { namedExports: { useApp: () => ctx, useAppUI: () => ctx } });

const fakeStorage = new Map([['finsync_draft_transaction', JSON.stringify({ amount: '500', note: 'old draft', tagsInput: 'old' })]]);
let draftReads = 0;
const originals = new Map(['document', 'window', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
Object.defineProperties(globalThis, {
  document: { configurable: true, value: { body: {} } },
  window: { configurable: true, value: { addEventListener() {}, removeEventListener() {} } },
  localStorage: { configurable: true, value: { getItem(key: string) { draftReads++; return fakeStorage.get(key) ?? null; } } },
});
after(() => {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

const { TransactionModal } = await import('./TransactionModal');
const { MaterialDatePickerDialog } = await import('../common/MaterialDatePickerDialog');
const { MaterialTimePickerDialog } = await import('../common/MaterialTimePickerDialog');
const { AccountSelectFullScreenModal } = await import('../common/AccountSelectFullScreenModal');

const cash: Account = {
  id: 'cash', name: 'Cash', type: 'cash', balance: 100, initialBalance: 100,
  color: '', icon: 'Wallet', includeInNetLiquid: true, createdAt: '2026-01-01',
};
const bank: Account = { ...cash, id: 'bank', name: 'Bank', type: 'bank' };
const categories: Category[] = [
  { id: 'food', name: 'Food', type: 'expense', icon: 'Tag', color: '' },
  { id: 'salary', name: 'Salary', type: 'income', icon: 'Tag', color: '' },
];
const historical: Transaction = {
  id: 'past', date: '2024-02-29', time: '00:15', amount: 120.25, type: 'income',
  fromAccountId: bank.id, fromAccountName: bank.name, categoryId: 'salary',
  note: 'Historical entry', tags: ['Salary'], createdAt: '2024-03-01T04:00:00Z',
};

function fixture() {
  const created: Array<Omit<Transaction, 'id' | 'createdAt'>> = [];
  const edits: Array<{ id: string; fields: Partial<Transaction> }> = [];
  const context = {
    transactionOpening: null as { id: number; type: TransactionType; accountId: string | null; autofocusAmount: boolean } | null,
    accounts: [cash, bank], categories, settings: { defaultAccountId: cash.id, defaultExpenseCategoryId: 'food' },
    debts: [], transactions: [historical], holdings: [], groupExpenses: [], groupSettlementLinks: {},
    rejectNextCreate: false, submitAttempts: 0, created, edits,
    closeTransactionModal: () => { context.transactionOpening = null; },
    addTransaction: (record: typeof created[number], reject: (reason: string) => void) => {
      context.submitAttempts++;
      if (context.rejectNextCreate) {
        context.rejectNextCreate = false;
        reject('Choose an eligible account.');
        return false;
      }
      created.push(record);
      return true;
    },
    updateTransaction: (id: string, fields: Partial<Transaction>) => { edits.push({ id, fields }); return true; },
  };
  return context;
}

type Element = ReactElement<any>;
function find(tree: ReactNode, match: (el: Element) => boolean): Element | undefined {
  for (const child of Children.toArray(tree)) {
    if (isValidElement<any>(child)) {
      if (match(child)) return child;
      const nested = find(child.props.children, match);
      if (nested) return nested;
    }
  }
}
function findAll(tree: ReactNode, match: (el: Element) => boolean): Element[] {
  const matches: Element[] = [];
  for (const child of Children.toArray(tree)) {
    if (isValidElement<any>(child)) {
      if (match(child)) matches.push(child);
      matches.push(...findAll(child.props.children, match));
    }
  }
  return matches;
}
function get(tree: ReactNode, match: (el: Element) => boolean): Element {
  const element = find(tree, match);
  assert.ok(element, 'Expected rendered control');
  return element;
}
const textContent = (node: ReactNode): string => Children.toArray(node).map(child =>
  isValidElement<any>(child) ? textContent(child.props.children) : String(child ?? '')
).join('');
const card = (tree: ReactNode, label: string) => get(tree, el => el.props.label === label && 'value' in el.props);
const button = (tree: ReactNode, label: string) => get(tree, el => el.type === 'button' &&
  Children.toArray(el.props.children).filter(child => typeof child === 'string' || typeof child === 'number').join('') === label);
const form = (tree: ReactNode) => get(tree, el => el.props.id === 'transaction-form');
const input = (tree: ReactNode, placeholder: string) => get(tree, el => el.type === 'input' && el.props.placeholder.startsWith(placeholder));
const change = (element: Element, value: string) => element.props.onChange({ target: { value } });
const submit = (tree: ReactNode) => form(tree).props.onSubmit({ preventDefault() {} });

function start() {
  ctx = fixture();
  let nextId = 0;
  let mounted: { key: string | null; frame: HookFrame } | undefined;
  const renderEntry = (props: Parameters<typeof TransactionModal>[0] = {}) => {
    const element = TransactionModal(props) as Element | null;
    if (!element) {
      mounted?.frame.unmount();
      mounted = undefined;
      return null;
    }
    if (!mounted || element.key !== mounted.key) {
      mounted?.frame.unmount();
      mounted = { key: element.key, frame: new HookFrame() };
    }
    return mounted.frame.render(() => (element.type as (props: any) => ReactNode)(element.props));
  };
  const open = (type: TransactionType = 'expense', accountId: string | null = null) => {
    ctx.transactionOpening = { id: ++nextId, type, accountId, autofocusAmount: false };
    return renderEntry();
  };
  return { open, renderEntry };
}

test('cancel and successful save discard inputs, and ordinary reopen ignores obsolete draft and contextual values', () => {
  const { open, renderEntry } = start();
  let tree = open('income', bank.id);
  change(input(tree, '0.00'), '132.10');
  change(input(tree, 'e.g.'), 'Discard this');
  tree = renderEntry();
  get(tree, el => el.props['aria-label'] === 'Close transaction').props.onClick();
  // Close and reopen may be batched into the same React commit.
  tree = open();
  assert.equal(input(tree, '0.00').props.value, '');
  assert.equal(input(tree, 'e.g.').props.value, '');
  assert.equal(input(tree, 'Search or write a tag').props.value, '');
  assert.equal(draftReads, 0);
  const date = get(tree, el => el.type === MaterialDatePickerDialog).props.initialDate;
  assert.equal(date, toInputDate(new Date()));
  assert.match(get(tree, el => el.type === MaterialTimePickerDialog).props.initialTime, /^\d{2}:\d{2} (AM|PM)$/);
  change(input(tree, '0.00'), '1234');
  change(input(renderEntry(), '0.00'), '1,2345.25');
  tree = renderEntry();
  assert.equal(input(tree, '0.00').props.value, '12,345.25');
  submit(tree);
  submit(tree);
  assert.equal(ctx.submitAttempts, 1);
  assert.equal(ctx.created[0].type, 'expense');
  assert.equal(ctx.created[0].categoryId, 'food');
  assert.equal(ctx.created[0].fromAccountId, cash.id);
  assert.equal(ctx.created[0].amount, 12345.25);
  assert.equal(renderEntry(), null);
  tree = open();
  assert.equal(input(tree, '0.00').props.value, '');
  assert.deepEqual(ctx.created[0].tags, []);
});

test('contextual transfer retains the specified From, and rejected attempts preserve form state and allow retry', () => {
  const { open, renderEntry } = start();
  let tree = open('transfer', bank.id);
  change(input(tree, '0.00'), '12.345');
  change(input(tree, 'e.g.'), 'Transfer note');
  change(input(tree, 'Search or write a tag'), 'Bill');
  tree = renderEntry();
  submit(tree);
  assert.equal(ctx.submitAttempts, 0);
  tree = renderEntry();
  assert.match(textContent(get(tree, el => el.props.role === 'alert').props.children), /two decimal/);
  assert.equal(input(tree, '0.00').props.value, '12.345');
  assert.equal(input(tree, 'e.g.').props.value, 'Transfer note');
  change(input(tree, '0.00'), '12.34');
  tree = renderEntry();
  const accountPicker = (tree: ReactNode) => get(tree, el => el.type === AccountSelectFullScreenModal);
  card(tree, 'From account').props.onClick();
  tree = renderEntry();
  assert.equal(accountPicker(tree).props.selectedAccountId, bank.id);
  accountPicker(tree).props.onSelect(cash);
  submit(renderEntry());
  tree = renderEntry();
  assert.equal(ctx.submitAttempts, 0);
  assert.match(get(tree, el => el.props.role === 'alert').props.children, /different From and To/);
  assert.equal(input(tree, '0.00').props.value, '12.34');
  assert.equal(input(tree, 'e.g.').props.value, 'Transfer note');
  card(tree, 'From account').props.onClick();
  tree = renderEntry();
  accountPicker(tree).props.onSelect(bank);
  tree = renderEntry();
  ctx.rejectNextCreate = true;
  submit(tree);
  tree = renderEntry();
  assert.equal(get(tree, el => el.props.role === 'alert').props.children, 'Choose an eligible account.');
  assert.equal(input(tree, 'Search or write a tag').props.value, 'Bill');
  submit(tree);
  assert.equal(ctx.submitAttempts, 2);
  assert.equal(ctx.created.length, 1);
  assert.equal(ctx.created[0].fromAccountId, bank.id);
  assert.equal(ctx.created[0].toAccountId, cash.id);
  assert.equal(ctx.created[0].isInvestmentTransfer, true);
  assert.equal(ctx.created[0].note, 'Transfer note');
});

test('editing uses only the selected transaction and keeps an unchanged historical time and identity', () => {
  const { renderEntry } = start();
  const close = () => {};
  let tree = renderEntry({ initialTransaction: historical, onClose: close });
  assert.equal(input(tree, '0.00').props.value, '120.25');
  assert.equal(input(tree, 'Search or write a tag').props.value, '');
  assert.ok(get(tree, el => el.props['aria-label'] === 'Remove tag Salary'));
  assert.equal(get(tree, el => el.type === MaterialDatePickerDialog).props.initialDate, '2024-02-29');
  assert.equal(get(tree, el => el.type === MaterialTimePickerDialog).props.initialTime, '00:15');
  change(input(tree, 'e.g.'), 'Unsaved edit');
  tree = renderEntry({ initialTransaction: { ...historical, id: 'next', note: 'Different entry', tags: [] }, onClose: close });
  assert.equal(input(tree, 'e.g.').props.value, 'Different entry');
  assert.equal(input(tree, 'Search or write a tag').props.value, '');
  tree = renderEntry({ initialTransaction: historical, onClose: close });
  submit(tree);
  assert.equal(ctx.edits[0].id, historical.id);
  assert.equal(ctx.edits[0].fields.time, historical.time);
  assert.equal(ctx.edits[0].fields.date, historical.date);
});

test('manual calendar selection survives parent rerenders and invalid days stay in the picker', () => {
  const { open, renderEntry } = start();
  let tree = open();
  const datePicker = (tree: ReactNode) => get(tree, el => el.type === MaterialDatePickerDialog);
  get(tree, el => el.props['aria-label']?.startsWith('Choose transaction date')).props.onClick();
  const dateFrame = new HookFrame();
  const renderDate = () => {
    const props = datePicker(renderEntry()).props;
    return dateFrame.render(() => MaterialDatePickerDialog(props));
  };
  let dialog = renderDate();
  assert.ok(button(dialog, 'Yesterday'));
  get(dialog, el => el.props.title === 'Manual text input').props.onClick();
  dialog = renderDate();
  change(input(dialog, 'e.g.'), '2026-02-31');
  dialog = renderDate();
  button(dialog, 'OK').props.onClick();
  dialog = renderDate();
  assert.equal(input(dialog, 'e.g.').props.value, '2026-02-31');
  assert.ok(get(dialog, el => el.props.role === 'alert'));
  change(input(dialog, 'e.g.'), '2024-02-29');
  // Simulate unrelated context updates while the picker remains mounted.
  ctx.categories = [...categories];
  dialog = renderDate();
  assert.equal(input(dialog, 'e.g.').props.value, '2024-02-29');
  button(dialog, 'OK').props.onClick();
  tree = renderEntry();
  assert.equal(datePicker(tree).props.initialDate, '2024-02-29');
  get(tree, el => el.props['aria-label']?.startsWith('Choose transaction time')).props.onClick();
  const timePicker = (tree: ReactNode) => get(tree, el => el.type === MaterialTimePickerDialog);
  const timeFrame = new HookFrame();
  const renderTime = () => {
    const props = timePicker(renderEntry()).props;
    return timeFrame.render(() => MaterialTimePickerDialog(props));
  };
  assert.ok(button(renderTime(), '−15m'));
  button(renderTime(), '9:00 AM').props.onClick();
  get(renderTime(), el => el.props.title === 'Switch to Keyboard Input').props.onClick();
  const manualTime = renderTime();
  assert.equal(findAll(manualTime, el => el.type === 'input' && (el.props['aria-label'] === 'Hour' || el.props['aria-label'] === 'Minute')).length, 2);
  assert.equal(find(manualTime, el => el.props.children === 'Type values or switch back to the dial using the clock icon below.'), undefined);
  const dismissalsBeforeClock = keyboardDismissals;
  get(manualTime, el => el.props.title === 'Switch to Clock Dial').props.onClick();
  assert.ok(keyboardDismissals > dismissalsBeforeClock, 'switching back to the clock dismisses the keyboard');
  ctx.accounts = [...ctx.accounts];
  button(renderTime(), 'OK').props.onClick();
  tree = renderEntry();
  change(input(tree, '0.00'), '12.05');
  submit(renderEntry());
  assert.equal(ctx.created[0].date, '2024-02-29');
  assert.equal(ctx.created[0].time, '09:00 AM');
});

test('compact transaction controls open without autofocus and keep Save outside the scrolling fields', () => {
  const { open, renderEntry } = start();
  let tree = open();
  const baseDismissals = keyboardDismissals;
  assert.equal(input(tree, '0.00').props.inputMode, 'decimal');
  assert.equal(find(tree, el => !!el.props.autoFocus), undefined);
  for (const label of ['Pay from', 'Category']) assert.ok(card(tree, label));
  const shortcuts = ['+100', '+200', '+500', '+1k', '+2k', '+5k'];
  for (const shortcut of shortcuts) assert.ok(button(tree, shortcut));
  assert.equal(typeof button(tree, '+100').props.onPointerDown, 'function');
  button(tree, '+100').props.onClick();
  tree = renderEntry();
  assert.equal(input(tree, '0.00').props.value, '100');
  const pair = get(tree, el => el.props['aria-label'] === 'Transaction date and time');
  assert.match(pair.props.className, /transaction-paired-fields/);
  assert.match(get(pair, el => el.props['aria-label']?.startsWith('Choose transaction date')).props['aria-label'], /\d{2}\/\d{2}\/\d{4}/);
  assert.equal(find(tree, el => el.type === 'button' && el.props.children === 'Yesterday'), undefined);
  const body = get(form(tree), el => el.props.className?.includes('keyboard-aware-scroll'));
  assert.equal(find(body, el => el.props['data-tour'] === 'tx-save-button'), undefined);
  assert.match(get(form(tree), el => el.props['data-tour'] === 'tx-save-button').props.className, /flex-1/);
  assert.ok(button(tree, 'Cancel'));
  ctx.transactions = [
    { ...historical, id: 'tag-card-1', tags: ['Card'] },
    { ...historical, id: 'tag-card-2', tags: ['Card', 'UPI'] },
    { ...historical, id: 'tag-card-3', tags: ['Card', 'UPI', 'Cash'] },
  ];
  tree = renderEntry();
  ctx.transactions.unshift(
    { ...historical, id: 'tag-groceries-1', tags: ['Groceries'] },
    { ...historical, id: 'tag-groceries-2', tags: ['Groceries'] },
    { ...historical, id: 'tag-groceries-3', tags: ['Groceries'] },
    { ...historical, id: 'tag-groceries-4', tags: ['Groceries'] },
  );
  tree = renderEntry();
  const suggestedTags = ['+Groceries', '+Card', '+UPI', '+Cash', '+Food'];
  assert.deepEqual(
    findAll(tree, el => el.type === 'button' && suggestedTags.includes(textContent(el.props.children)))
      .map(el => textContent(el.props.children)),
    suggestedTags,
  );
  change(input(tree, 'Search or write a tag'), 'ca');
  tree = renderEntry();
  assert.deepEqual(
    findAll(tree, el => el.type === 'button' && ['+Card', '+Cash'].includes(textContent(el.props.children)))
      .map(el => textContent(el.props.children)),
    ['+Card', '+Cash'],
  );
  change(input(tree, 'Search or write a tag'), '');
  tree = renderEntry();
  button(tree, '+UPI').props.onClick();
  assert.equal(keyboardDismissals, baseDismissals, 'choosing an amount or tag does not request keyboard changes');
  tree = renderEntry();
  assert.equal(input(tree, 'Search or write a tag').props.value, '');
  assert.ok(get(tree, el => el.props['aria-label'] === 'Remove tag UPI'));
  card(tree, 'Category').props.onClick();
  tree = renderEntry();
  assert.equal(input(tree, 'Search category name').props.autoFocus, undefined);
  assert.ok(get(tree, el => el.props['aria-hidden'] === true && el.props.className?.includes('keyboard-aware-screen')));
  get(tree, el => el.props['aria-label'] === 'Back to Entry').props.onClick();
  tree = renderEntry();
  card(tree, 'Pay from').props.onClick();
  const picker = get(renderEntry(), el => el.type === AccountSelectFullScreenModal);
  const accountFrame = new HookFrame();
  const renderAccount = () => accountFrame.render(() => AccountSelectFullScreenModal(picker.props));
  const accountDialog = renderAccount();
  const search = input(accountDialog, 'Search by bank');
  assert.equal(search.props.autoFocus, undefined);
  change(search, 'Bank');
  assert.equal(input(renderAccount(), 'Search by bank').props.value, 'Bank');
  tree = open('income');
  assert.ok(card(tree, 'Receive into'));
  tree = open('transfer', 'cash');
  assert.equal(find(tree, el => el.props.label === 'Category'), undefined);
  assert.ok(card(tree, 'From account'));
  assert.ok(card(tree, 'To account'));
});
