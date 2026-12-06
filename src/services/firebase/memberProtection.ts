import {
  collection,
  doc,
  documentId,
  getDocFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  setDoc,
  startAfter,
  writeBatch,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase/firestore';
import type { Member, Settlement } from '../../groupExpenseRepository/domain';
import type { ExpenseDetails } from '../../groupExpenseRepository/repository';
import { hashSettlementSnapshot } from '../../groupExpenseRepository/indexedDbRepository';
import { decodeExpenseDocument } from './expenseWire';
import { verifyServerGroupFinancialZero } from './cloudGroupDeletion';

type Fields = Record<string, unknown>;

export interface MemberProtectionEntry {
  kind: 'expense' | 'settlement';
  id: string;
  groupId: string;
  memberId: string;
  membershipGeneration: number;
  revision: number;
  operationId: string;
  payloadHash: string;
  payload: ExpenseDetails | Settlement;
  relevantPayerPaise?: number;
  relevantSplitPaise?: number;
}

export interface MemberProtectionManifest {
  schemaVersion: 1;
  protectionId: string;
  groupId: string;
  memberId: string;
  membershipGeneration: number;
  removedUid: string;
  state: 'staging' | 'committed' | 'blocked' | 'cancelled';
  removalOperationId: string;
  removalBoundaryFinancialRevision: number;
  captureFinancialRevision: number;
  protectedEntityCount: number;
  chunkCount: number;
  protectedDigest: string;
  causalDigest: string;
  zeroBalanceDigest: string;
  departureKind: 'involuntary';
  departureProvenance: { removedUid: string; operationId: string };
  createdAt: unknown;
  committedAt?: unknown;
}

export interface MemberProtectionCapture {
  manifest: MemberProtectionManifest;
  chunks: Array<{ chunkId: string; sequence: number; totalChunks: number; entityCount: number; payloadDigest: string; entries: MemberProtectionEntry[] }>;
  protectionRef: ReturnType<typeof doc>;
}

const PAGE_SIZE = 200;
const MAX_CHUNK_BYTES = 700_000;
const MAX_BATCH_WRITES = 400;
const MAX_BATCH_BYTES = 8_000_000;
const BATCH_WRITE_OVERHEAD_BYTES = 2_048;

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stable(record[key])}`).join(',')}}`;
}

async function digest(value: unknown): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Secure protection hashing is unavailable.');
  const result = await subtle.digest('SHA-256', new TextEncoder().encode(stable(value)));
  return Array.from(new Uint8Array(result), byte => byte.toString(16).padStart(2, '0')).join('');
}

function asSafeInt(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error(`Invalid ${label}.`);
  return Number(value);
}

function protectionPath(db: Firestore, groupId: string, protectionId: string) {
  return doc(db, 'groups', groupId, 'memberProtections', protectionId);
}

async function pageCollection(
  db: Firestore,
  groupId: string,
  kind: 'expenses' | 'settlements',
  visit: (snapshot: DocumentSnapshot, data: Fields) => Promise<void>,
): Promise<void> {
  const source = collection(db, 'groups', groupId, kind);
  let cursor: DocumentSnapshot | undefined;
  const seen = new Set<string>();
  for (;;) {
    const constraints = [orderBy(documentId()), limit(PAGE_SIZE)] as const;
    const page = cursor
      ? await getDocsFromServer(query(source, ...constraints, startAfter(cursor)))
      : await getDocsFromServer(query(source, ...constraints));
    if (page.empty) return;
    for (const row of page.docs) {
      if (seen.has(row.id)) throw new Error(`Duplicate ${kind} head ${row.id} during capture.`);
      seen.add(row.id);
      await visit(row, row.data() as Fields);
    }
    if (page.size < PAGE_SIZE) return;
    cursor = page.docs[page.docs.length - 1];
  }
}

async function readReceipt(db: Firestore, groupId: string, operationId: string, entityId: string, entityType: string): Promise<Fields> {
  const receipt = await getDocFromServer(doc(db, 'groups', groupId, 'operationReceipts', operationId));
  if (!receipt.exists()) throw new Error(`Missing receipt for protected ${entityType} ${entityId}.`);
  const data = receipt.data() as Fields;
  if (data.groupId !== groupId || data.entityId !== entityId || data.entityType !== entityType ||
      data.operationId !== operationId || typeof data.payloadHash !== 'string') {
    throw new Error(`Inconsistent receipt for protected ${entityType} ${entityId}.`);
  }
  return data;
}

function settlementFromWire(groupId: string, id: string, data: Fields): Settlement {
  const value = { ...data, id, groupId } as unknown as Settlement;
  if (!value.payerMemberId || !value.receiverMemberId ||
      !Number.isSafeInteger(value.amountPaise) || value.amountPaise <= 0 ||
      !Number.isSafeInteger(value.revision) || typeof value.payloadHash !== 'string' ||
      (data.lastOperationId === undefined)) {
    throw new Error(`Malformed settlement head ${id}.`);
  }
  return value;
}

export async function captureMemberProtection(
  db: Firestore,
  params: {
    groupId: string;
    memberId: string;
    removedUid: string;
    operationId: string;
    removalBoundaryFinancialRevision?: number;
  },
): Promise<MemberProtectionCapture> {
  const groupSnap = await getDocFromServer(doc(db, 'groups', params.groupId));
  const memberSnap = await getDocFromServer(doc(db, 'groups', params.groupId, 'members', params.memberId));
  if (!groupSnap.exists() || !memberSnap.exists()) throw new Error('Group or member disappeared during protection capture.');
  const group = groupSnap.data() as Fields;
  const member = memberSnap.data() as Fields;
  if (member.uid !== params.removedUid || member.status !== 'active' || group.isTerminal === true ||
      !Array.isArray(group.memberUIDs) || !group.memberUIDs.includes(params.removedUid)) {
    throw new Error('Protection capture target is no longer an active authenticated member.');
  }
  const captureRevision = asSafeInt(group.financialRevision ?? 0, 'capture financial revision');
  const generation = asSafeInt(member.membershipGeneration ?? 1, 'membership generation');
  const protectionId = typeof member.protectionId === 'string' && member.protectionId
    ? member.protectionId
    : `${params.memberId}:g${generation}`;
  const protectionRef = protectionPath(db, params.groupId, protectionId);
  const existing = await getDocFromServer(protectionRef);
  if (existing.exists() && existing.data()?.state === 'committed') {
    const committed = existing.data() as MemberProtectionManifest;
    if (committed.removalOperationId !== params.operationId || committed.removedUid !== params.removedUid) {
      throw new Error('A different committed protection already owns this member generation.');
    }
    return { manifest: committed, chunks: [], protectionRef };
  }

  const entries: MemberProtectionEntry[] = [];
  await pageCollection(db, params.groupId, 'expenses', async (row, data) => {
    const decoded = await decodeExpenseDocument(params.groupId, row.id, data);
    const details = decoded.value;
    const operationId = decoded.operationId ?? String(data.lastOperationId);
    await readReceipt(db, params.groupId, operationId, row.id, 'expense');
    const relevantPayerPaise = details.payers.filter(p => p.memberId === params.memberId).reduce((sum, p) => sum + p.amountPaise, 0);
    const relevantSplitPaise = details.splits.filter(s => s.memberId === params.memberId).reduce((sum, s) => sum + s.amountPaise, 0);
    if (relevantPayerPaise === 0 && relevantSplitPaise === 0) return;
    entries.push({
      kind: 'expense', id: row.id, groupId: params.groupId, memberId: params.memberId,
      membershipGeneration: generation, revision: details.expense.revision,
      operationId: decoded.operationId ?? String(data.lastOperationId), payloadHash: String(details.expense.payloadHash),
      payload: details, relevantPayerPaise, relevantSplitPaise,
    });
  });
  await pageCollection(db, params.groupId, 'settlements', async (row, data) => {
    const settlement = settlementFromWire(params.groupId, row.id, data);
    const operationId = String(data.lastOperationId);
    await readReceipt(db, params.groupId, operationId, row.id, 'settlement');
    if (await hashSettlementSnapshot(settlement) !== settlement.payloadHash) throw new Error(`Settlement digest mismatch for ${row.id}.`);
    if (settlement.payerMemberId !== params.memberId && settlement.receiverMemberId !== params.memberId) return;
    entries.push({
      kind: 'settlement', id: row.id, groupId: params.groupId, memberId: params.memberId,
      membershipGeneration: generation, revision: settlement.revision,
      operationId, payloadHash: String(settlement.payloadHash), payload: settlement,
    });
  });
  entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const financial = await verifyServerGroupFinancialZero(db, params.groupId, { targetMemberId: params.memberId });
  if (!financial.ok) throw new Error(financial.reason ?? 'The protected member balance is not zero.');
  const protectedDigest = await digest(entries);
  const causalDigest = await digest(entries.map(entry => [entry.kind, entry.id, entry.revision, entry.operationId, entry.payloadHash]));
  const zeroBalanceDigest = await digest({
    memberId: params.memberId,
    membershipGeneration: generation,
    captureRevision,
    canonicalVerification: 'server-zero',
  });
  const chunks: MemberProtectionCapture['chunks'] = [];
  let current: MemberProtectionCapture['chunks'][number] | undefined;
  for (const entry of entries) {
    const projected = [...(current?.entries ?? []), entry];
    const bytes = new TextEncoder().encode(stable(projected)).byteLength;
    if (bytes > MAX_CHUNK_BYTES && current?.entries.length) {
      chunks.push(current);
      current = undefined;
    }
    const next = current ?? {
      chunkId: `${protectionId}:c${String(chunks.length).padStart(6, '0')}`,
      sequence: chunks.length, totalChunks: 0, entityCount: 0, payloadDigest: '', entries: [],
    };
    next.entries.push(entry);
    next.entityCount = next.entries.length;
    next.payloadDigest = await digest(next.entries);
    current = next;
  }
  if (current) chunks.push(current);
  for (const chunk of chunks) chunk.totalChunks = chunks.length;
  const manifest: MemberProtectionManifest = {
    schemaVersion: 1, protectionId, groupId: params.groupId, memberId: params.memberId,
    membershipGeneration: generation, removedUid: params.removedUid, state: 'staging',
    removalOperationId: params.operationId,
    removalBoundaryFinancialRevision: params.removalBoundaryFinancialRevision ?? captureRevision,
    captureFinancialRevision: captureRevision, protectedEntityCount: entries.length, chunkCount: chunks.length,
    protectedDigest, causalDigest, zeroBalanceDigest, departureKind: 'involuntary',
    departureProvenance: { removedUid: params.removedUid, operationId: params.operationId },
    createdAt: new Date(),
  };
  await setDoc(protectionRef, manifest);
  let offset = 0;
  while (offset < chunks.length) {
    const batch = writeBatch(db);
    let batchBytes = 0;
    let batchWrites = 0;
    while (offset < chunks.length && batchWrites < MAX_BATCH_WRITES) {
      const chunk = chunks[offset];
      const estimatedBytes = new TextEncoder().encode(JSON.stringify(chunk)).byteLength + BATCH_WRITE_OVERHEAD_BYTES;
      if (estimatedBytes > MAX_BATCH_BYTES) throw new Error('Protection chunk exceeds the Firestore batch byte budget.');
      if (batchWrites > 0 && batchBytes + estimatedBytes > MAX_BATCH_BYTES) break;
      batch.set(doc(protectionRef, 'chunks', chunk.chunkId), chunk);
      batchBytes += estimatedBytes;
      batchWrites += 1;
      offset += 1;
    }
    await batch.commit();
  }
  return { manifest, chunks, protectionRef };
}

export function protectionManifestForCommit(
  capture: MemberProtectionCapture,
  committedAt: unknown,
): Fields {
  return { ...capture.manifest, state: 'committed', committedAt };
}
