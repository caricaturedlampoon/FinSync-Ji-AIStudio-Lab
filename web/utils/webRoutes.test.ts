import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isSplitRoute, parseWebRoute } from './webRoutes';

describe('SPA Web Route Parser', () => {
  it('routes homepage, privacy, and terms cleanly', () => {
    assert.deepEqual(parseWebRoute('/'), { route: 'home' });
    assert.deepEqual(parseWebRoute('/privacy'), { route: 'privacy' });
    assert.deepEqual(parseWebRoute('/privacy-policy'), { route: 'privacy' });
    assert.deepEqual(parseWebRoute('/privacy/'), { route: 'privacy' });
    assert.deepEqual(parseWebRoute('/terms'), { route: 'terms' });
    assert.deepEqual(parseWebRoute('/terms-of-service'), { route: 'terms' });
    assert.deepEqual(parseWebRoute('/help'), { route: 'help' });
    assert.deepEqual(parseWebRoute('/delete-account/'), { route: 'delete_account' });
    assert.equal(isSplitRoute(parseWebRoute('/help')), false);
    assert.equal(isSplitRoute(parseWebRoute('/delete-account')), false);
    assert.deepEqual(parseWebRoute('/unknown-page'), { route: 'home' });
  });

  it('routes /split and /split/groups variants cleanly', () => {
    assert.deepEqual(parseWebRoute('/split'), { route: 'split' });
    assert.deepEqual(parseWebRoute('/split/'), { route: 'split' });
    assert.deepEqual(parseWebRoute('/split/groups'), { route: 'split_groups' });
    assert.deepEqual(parseWebRoute('/split/groups/'), { route: 'split_groups' });
    assert.deepEqual(parseWebRoute('/split/groups/grp_trip_123'), {
      route: 'split_group_detail',
      groupId: 'grp_trip_123',
    });
    assert.deepEqual(parseWebRoute('/split/groups/grp%20encoded'), {
      route: 'split_group_detail',
      groupId: 'grp encoded',
    });
  });

  it('extracts invite token and joining code from /split/join and /join links', () => {
    assert.deepEqual(parseWebRoute('/split/join', '?token=SecretInviteToken1234567890'), {
      route: 'split_join',
      joinCredential: 'SecretInviteToken1234567890',
    });
    assert.deepEqual(parseWebRoute('/split/join', '?code=ABCD2345'), {
      route: 'split_join',
      joinCredential: 'ABCD2345',
    });
    assert.deepEqual(parseWebRoute('/join', '?token=AndroidInviteToken9876543210'), {
      route: 'split_join',
      joinCredential: 'AndroidInviteToken9876543210',
    });
    assert.deepEqual(parseWebRoute('/split/join', ''), {
      route: 'split_join',
      joinCredential: undefined,
    });
  });

  it('correctly classifies split vs informational routes', () => {
    assert.equal(isSplitRoute(parseWebRoute('/')), false);
    assert.equal(isSplitRoute(parseWebRoute('/privacy')), false);
    assert.equal(isSplitRoute(parseWebRoute('/terms')), false);
    assert.equal(isSplitRoute(parseWebRoute('/split')), true);
    assert.equal(isSplitRoute(parseWebRoute('/split/groups')), true);
    assert.equal(isSplitRoute(parseWebRoute('/split/groups/g1')), true);
    assert.equal(isSplitRoute(parseWebRoute('/split/join', '?token=abc')), true);
  });
});
