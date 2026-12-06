import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Account, InvestmentHolding } from '../types';
import {
  DEFAULT_DEMAT_ACCOUNT,
  SYSTEM_DEMAT_ACCOUNT_ID,
  ensureCanonicalDematAccount,
} from '../constants/systemAccounts';

const account = (overrides: Partial<Account> = {}): Account => ({
  id: 'acc_bank',
  name: 'SBI Bank',
  type: 'bank',
  initialBalance: 0,
  balance: 0,
  icon: 'Landmark',
  color: '#0ea5e9',
  includeInNetLiquid: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('ensureCanonicalDematAccount', () => {
  it('provisions exactly the canonical zero-balance Demat when none exists', () => {
    const result = ensureCanonicalDematAccount([account()]);
    assert.equal(result.status, 'provisioned');
    assert.deepEqual(result.accounts.filter((row) => row.type === 'demat'), [DEFAULT_DEMAT_ACCOUNT]);
  });

  it('preserves a configured canonical Demat and remains idempotent', () => {
    const configured = account({
      id: SYSTEM_DEMAT_ACCOUNT_ID,
      name: 'My Trading Demat',
      type: 'demat',
      balance: 12345,
      initialBalance: 12345,
      customLogoUrl: 'data:image/png;base64,existing',
    });
    const result = ensureCanonicalDematAccount([configured]);
    assert.equal(result.status, 'present');
    assert.deepEqual(result.accounts, [configured]);
  });

  it('does not invent a second identity when a historical Demat id is present', () => {
    const historical = account({ id: 'acc_legacy_demat', name: 'Zerodha Demat', type: 'demat' });
    const result = ensureCanonicalDematAccount([historical]);
    assert.equal(result.status, 'ambiguous');
    assert.deepEqual(result.accounts, [historical]);
    if (result.status === 'ambiguous') assert.deepEqual(result.conflictingIds, ['acc_legacy_demat']);
  });

  it('does not alter investment-linked historical identity', () => {
    const historical = account({ id: 'acc_legacy_demat', name: 'Broker Demat', type: 'demat' });
    const holding: Pick<InvestmentHolding, 'dematAccountId'> = { dematAccountId: historical.id };
    const result = ensureCanonicalDematAccount([historical]);
    assert.equal(result.accounts[0].id, holding.dematAccountId);
  });
});
