/**
 * FinSync - Firestore Security Rules Gate Validator & Isolated Emulator Test Variant Helper
 *
 * An isolated locked ruleset uses:
 *   function cloudDeletionEnabled() { return false; }
 *   function cloudCleanupEnabled() { return false; }
 *
 * This helper validates the lifecycle gates and checks that obsolete consensus
 * voting/freeze/ack rules and the consensus-specific 10-member limit remain removed.
 */

export interface RulesGateStatus {
  cloudDeletionEnabled: boolean;
  cloudCleanupEnabled: boolean;
  hasTerminalClosureGate: boolean;
  hasLeaveGroupGate: boolean;
  hasMemberLeaveSlotGate: boolean;
  hasMemberRemovalGate: boolean;
  hasMemberRemovalGroupGate: boolean;
  hasDepartureReceiptGate: boolean;
  hasOrdinaryDepartureGate: boolean;
  hasReinviteSlotGate: boolean;
  hasGoogleAccountGroupGate: boolean;
  hasLeaseGate: boolean;
  hasCompactionGate: boolean;
  hasCanRunTerminalCleanupGate: boolean;
  hasConsensusRuleLegacyArtifacts: boolean;
}

const DELETION_FN_RE = /function\s+cloudDeletionEnabled\s*\(\s*\)\s*\{\s*return\s+(true|false)\s*;\s*\}/;
const CLEANUP_FN_RE = /function\s+cloudCleanupEnabled\s*\(\s*\)\s*\{\s*return\s+(true|false)\s*;\s*\}/;

export function inspectFirestoreRulesGate(rulesSource: string): RulesGateStatus {
  const deletionMatch = rulesSource.match(DELETION_FN_RE);
  const cleanupMatch = rulesSource.match(CLEANUP_FN_RE);
  const pairedDeparture = /function\s+memberDepartureGroupUpdate\s*\([^)]*\)\s*\{[\s\S]*?cloudDeletionEnabled\(\)[\s\S]*?receipt\.operationType in \['group\.leave', 'member\.delete'\]/.test(rulesSource);
  const terminalDispatch = /function\s+authorizedGroupUpdate\s*\(\)\s*\{[\s\S]*?cloudCleanupEnabled\(\) && isTerminalParticipantOf\(resource\.data\)[\s\S]*?terminalTombstoneCompaction\(\) : cleanupLeaseUpdate\(\)/.test(rulesSource);
  const hasConsensusRuleLegacyArtifacts =
    /function\s+(?:cloudDeletionFreezeUpdate|cloudDeletionCancelUpdate|cloudDeletionVoteUpdate|terminalCleanupAckUpdate|validPriorVoteAt)\s*\(/.test(rulesSource) ||
    /memberUIDs\.size\(\)\s*<=\s*10/.test(rulesSource) ||
    /request\.resource\.data\.cleanupAckUIDs|['"]cleanupAckUIDs['"]\s*:/.test(rulesSource);

  return {
    cloudDeletionEnabled: deletionMatch?.[1] === 'true',
    cloudCleanupEnabled: cleanupMatch?.[1] === 'true',
    hasTerminalClosureGate: /function\s+lastMemberTerminalClosureUpdate\s*\([\s\S]*?cloudDeletionEnabled\(\)/.test(rulesSource),
    hasLeaveGroupGate: pairedDeparture,
    hasMemberLeaveSlotGate: /function\s+memberLeaveSlotUpdate\s*\([\s\S]*?cloudDeletionEnabled\(\)/.test(rulesSource),
    hasMemberRemovalGate: /function\s+activeMemberSlotUpdate\s*\([\s\S]*?isRemoval[\s\S]*?cloudDeletionEnabled\(\)/.test(rulesSource),
    hasMemberRemovalGroupGate: pairedDeparture,
    hasDepartureReceiptGate:
      /operation\s*==\s*'member\.delete'\s*&&[\s\S]*?cloudDeletionEnabled\(\)/.test(rulesSource) &&
      /operation\s*==\s*'group\.leave'\s*&&[\s\S]*?cloudDeletionEnabled\(\)/.test(rulesSource),
    hasOrdinaryDepartureGate:
      /function\s+ordinaryGroupUpdate\s*\([\s\S]*?!changed\.hasAny\(\[[\s\S]*?'departedMemberUIDs',\s*'memberUIDs'/.test(rulesSource),
    hasReinviteSlotGate:
      /function\s+isReinvitedHistoricalSlot\s*\(/.test(rulesSource) &&
      /function\s+activeMemberReinviteSlotUpdate\s*\([\s\S]*?operationType\s*==\s*'member\.reinvite'/.test(rulesSource),
    hasGoogleAccountGroupGate:
      /function\s+isGroupMember\s*\([^)]*\)\s*\{\s*let\s+group\s*=[^;]+;\s*return\s+isGoogleAccount\(\)/.test(rulesSource) &&
      /function\s+isGroupParticipant\s*\([^)]*\)\s*\{\s*let\s+group\s*=[^;]+;\s*return\s+isGoogleAccount\(\)/.test(rulesSource) &&
      /function\s+isTerminalParticipantOf\s*\(group\)\s*\{\s*return\s+isGoogleAccount\(\)/.test(rulesSource),
    hasLeaseGate: terminalDispatch,
    hasCompactionGate: terminalDispatch,
    hasCanRunTerminalCleanupGate: /function\s+canRunTerminalCleanup\s*\([\s\S]*?cloudCleanupEnabled\(\)/.test(rulesSource),
    hasConsensusRuleLegacyArtifacts,
  };
}

export function assertProductionFirestoreRulesLocked(rulesSource: string): RulesGateStatus {
  const status = inspectFirestoreRulesGate(rulesSource);
  if (status.cloudDeletionEnabled || status.cloudCleanupEnabled) {
    throw new Error('The locked rules must keep cloudDeletionEnabled() and cloudCleanupEnabled() false.');
  }
  if (
    !status.hasTerminalClosureGate ||
    !status.hasLeaveGroupGate ||
    !status.hasMemberLeaveSlotGate ||
    !status.hasMemberRemovalGate ||
    !status.hasMemberRemovalGroupGate ||
    !status.hasDepartureReceiptGate ||
    !status.hasOrdinaryDepartureGate ||
    !status.hasReinviteSlotGate ||
    !status.hasGoogleAccountGroupGate ||
    !status.hasLeaseGate ||
    !status.hasCompactionGate ||
    !status.hasCanRunTerminalCleanupGate
  ) {
    throw new Error('Production firestore.rules is missing one or more required cloud closure/departure/cleanup/reinvite/Google-auth gate checks.');
  }
  if (status.hasConsensusRuleLegacyArtifacts) {
    throw new Error('Production firestore.rules still contains obsolete consensus voting/freeze/ack artifacts.');
  }
  return status;
}

export function buildLockedCloudDeletionTestRules(source: string): string {
  if (!DELETION_FN_RE.test(source) || !CLEANUP_FN_RE.test(source)) {
    throw new Error('Both Firestore lifecycle switches must be present.');
  }
  const locked = source
    .replace(DELETION_FN_RE, 'function cloudDeletionEnabled() {\n      return false;\n    }')
    .replace(CLEANUP_FN_RE, 'function cloudCleanupEnabled() {\n      return false;\n    }');
  assertProductionFirestoreRulesLocked(locked);
  return locked;
}

export function buildEnabledCloudDeletionTestRules(source: string): string {
  return buildLockedCloudDeletionTestRules(source)
    .replace(DELETION_FN_RE, 'function cloudDeletionEnabled() {\n      return true;\n    }')
    .replace(CLEANUP_FN_RE, 'function cloudCleanupEnabled() {\n      return true;\n    }');
}
