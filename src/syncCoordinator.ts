/**
 * Lightweight shared execution-lock coordinator between full market sync (TWSE + MOPS)
 * and full market scan to prevent circular imports and concurrent external API contention.
 */
let mopsBatchRunning = false;
let scannerWorkflowRunning = false;

export function isMopsBatchRunning(): boolean {
  return mopsBatchRunning;
}

export function setMopsBatchRunning(running: boolean): void {
  mopsBatchRunning = running;
}

export function isScannerWorkflowRunning(): boolean {
  return scannerWorkflowRunning;
}

export function setScannerWorkflowRunning(running: boolean): void {
  scannerWorkflowRunning = running;
}
