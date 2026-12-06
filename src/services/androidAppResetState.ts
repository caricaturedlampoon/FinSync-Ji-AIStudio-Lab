let resetRequested = false;

export function isAndroidAppResetRequested(): boolean {
  return resetRequested;
}

export function setAndroidAppResetRequested(requested: boolean): void {
  resetRequested = requested;
}
