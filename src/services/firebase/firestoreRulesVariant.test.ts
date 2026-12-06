import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  assertProductionFirestoreRulesLocked,
  buildEnabledCloudDeletionTestRules,
  buildLockedCloudDeletionTestRules,
  inspectFirestoreRulesGate,
} from './firestoreRulesVariant';
import flags from './cloudLifecycleFlags.json';

describe('Firestore Security Rules Production Gate & Test Variant', () => {
  it('checks that the production rules match the client and both gates can be locked for isolated tests', () => {
    const rulesPath = resolve(process.cwd(), 'firestore.rules');
    const source = readFileSync(rulesPath, 'utf8');
    const active = inspectFirestoreRulesGate(source);
    assert.equal(active.cloudDeletionEnabled, flags.cloudGroupDeletionEnabled);
    assert.equal(active.cloudCleanupEnabled, flags.cloudGroupCleanupEnabled);
    const status = assertProductionFirestoreRulesLocked(buildLockedCloudDeletionTestRules(source));

    assert.equal(status.cloudDeletionEnabled, false);
    assert.equal(status.cloudCleanupEnabled, false);
    assert.equal(status.hasTerminalClosureGate, true);
    assert.equal(status.hasLeaveGroupGate, true);
    assert.equal(status.hasMemberLeaveSlotGate, true);
    assert.equal(status.hasMemberRemovalGate, true);
    assert.equal(status.hasMemberRemovalGroupGate, true);
    assert.equal(status.hasDepartureReceiptGate, true);
    assert.equal(status.hasOrdinaryDepartureGate, true);
    assert.equal(status.hasReinviteSlotGate, true);
    assert.equal(status.hasGoogleAccountGroupGate, true);
    assert.equal(status.hasCompactionGate, true);
    assert.equal(status.hasCanRunTerminalCleanupGate, true);
    assert.equal(status.hasLeaseGate, true);
    assert.equal(status.hasConsensusRuleLegacyArtifacts, false);

    assert.match(source, /function\s+isNotFrozen\s*\(/);
    assert.match(source, /function\s+isActiveGroup\s*\(group\)\s*\{[\s\S]*isNotFrozen\(group\)/);
    // Batch 2 safeguards: any active member can publish/share invitations; claims complete without creator approval; strict 10-digit Indian mobile profile field.
    assert.match(source, /function\s+instantCompletedClaim\s*\(/);
    assert.match(source, /match \/groupInvitations\/\{token\}[\s\S]*isGroupMember\(request\.resource\.data\.groupId\)/);
    assert.match(source, /kind == 'invitation' && isGroupMember\(groupId\)/);
    assert.match(source, /data\.mobile\.matches\('\^\[6-9\]\[0-9\]\{9\}\$'\)/);
  });

  it('derives an isolated enabled test ruleset without mutating production rules', () => {
    const rulesPath = resolve(process.cwd(), 'firestore.rules');
    const source = readFileSync(rulesPath, 'utf8');
    const testVariant = buildEnabledCloudDeletionTestRules(source);

    const prodStatus = inspectFirestoreRulesGate(readFileSync(rulesPath, 'utf8'));
    const variantStatus = inspectFirestoreRulesGate(testVariant);

    assert.equal(prodStatus.cloudDeletionEnabled, flags.cloudGroupDeletionEnabled);
    assert.equal(prodStatus.cloudCleanupEnabled, flags.cloudGroupCleanupEnabled);
    assert.equal(variantStatus.cloudDeletionEnabled, true);
    assert.equal(variantStatus.cloudCleanupEnabled, true);
    assert.throws(() => assertProductionFirestoreRulesLocked(testVariant));
  });
});
