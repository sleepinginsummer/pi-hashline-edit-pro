import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface TransferGuardInfo {
  sourcePath: string;
  destinationPath: string;
  sourceLines: readonly string[];
}

export type TransferGuard = (ctx: unknown, info: TransferGuardInfo) => string | undefined | void;

const TRANSFER_GUARD_CHANNEL = "pi-secret-vault:transfer-guard:v1";

export function getTransferGuard(pi: ExtensionAPI | undefined): TransferGuard | undefined {
  const bus = pi?.events;
  if (!bus || typeof bus.emit !== "function") return undefined;
  let guard: TransferGuard | undefined;
  try {
    bus.emit(TRANSFER_GUARD_CHANNEL, (provide: unknown) => {
      if (typeof provide === "function") guard = provide as TransferGuard;
    });
  } catch {
    return undefined;
  }
  return guard;
}
