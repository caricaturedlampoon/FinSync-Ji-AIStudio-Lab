export interface CoordinatedRestoreHooks<TCheckpoint> {
  preparedCheckpoint: TCheckpoint;
  completedCheckpoint: TCheckpoint;
  writeCheckpoint(checkpoint: TCheckpoint): Promise<boolean>;
  clearCheckpoint(): Promise<void>;
  restoreGroupData(): Promise<void>;
  persistPersonalData(): Promise<boolean>;
  markGroupApplied?: () => Promise<boolean>;
  markPersonalApplied?: () => Promise<boolean>;
}

/** Give older prepared checkpoints a stable operation identity before any group write. */
export async function ensurePreparedRestoreIdentity<T extends { restoreId?: string }>(
  checkpoint: T,
  persist: (value: T) => Promise<boolean>,
): Promise<T> {
  if (checkpoint.restoreId) return checkpoint;
  const prepared = { ...checkpoint, restoreId: crypto.randomUUID() };
  if (!await persist(prepared)) throw new Error('Could not save the identity of the prepared restore.');
  return prepared;
}

export async function resumeCoordinatedBackupRestore<TCheckpoint>(
  hooks: CoordinatedRestoreHooks<TCheckpoint>,
): Promise<void> {
  await hooks.restoreGroupData();
  if (hooks.markGroupApplied && !await hooks.markGroupApplied()) {
    throw new Error('The restore group phase could not be checkpointed; the restore remains recoverable.');
  }
  if (!await hooks.persistPersonalData()) {
    throw new Error('Personal finance data was not durably persisted; the restore remains recoverable.');
  }
  if (hooks.markPersonalApplied && !await hooks.markPersonalApplied()) {
    throw new Error('The restore personal phase could not be checkpointed; the restore remains recoverable.');
  }
  if (!await hooks.writeCheckpoint(hooks.completedCheckpoint)) {
    throw new Error('The restore checkpoint could not be finalized; the restore remains recoverable.');
  }
  await hooks.clearCheckpoint();
}

export async function commitCoordinatedBackupRestore<TCheckpoint>(
  hooks: CoordinatedRestoreHooks<TCheckpoint>,
): Promise<void> {
  if (!await hooks.writeCheckpoint(hooks.preparedCheckpoint)) {
    throw new Error('Could not durably prepare the coordinated restore checkpoint. No backup data was replaced.');
  }
  await resumeCoordinatedBackupRestore(hooks);
}
