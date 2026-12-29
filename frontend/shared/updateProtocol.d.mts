export const UPDATE_REPO: string;
export const UPDATE_MANIFEST_URL: string;
export const UPDATE_RELEASES_BASE_URL: string;
export const UPDATE_PUBLIC_KEY_PEM: string;
export const MAX_MANIFEST_BYTES: number;
export const MAX_ASSET_BYTES: number;
export const MAX_NOTES_LENGTH: number;
export const MAX_REDIRECTS: number;

export interface UpdateWinDeltaAsset {
  file: string;
  size: number;
  sha256: string;
  baseSha256: string;
}

export interface UpdatePlatformAsset {
  file: string;
  size: number;
  sha256: string;
  delta?: UpdateWinDeltaAsset;
}

export interface VerifiedUpdateManifest {
  schema: 1;
  channel: 'stable';
  version: string;
  tag: string;
  notes: string;
  assets: {
    win?: UpdatePlatformAsset;
    android?: UpdatePlatformAsset;
  };
}

export interface PlatformUpdatePlan {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  tag: string;
  notes: string;
  mode: 'self_update' | 'open_release' | 'none';
  strategy: 'full' | 'delta';
  asset: UpdatePlatformAsset | null;
  delta: UpdateWinDeltaAsset | null;
  downloadSize: number | null;
  fullSize: number | null;
  downloadUrl: string | null;
  fullDownloadUrl: string | null;
  releaseUrl: string;
}

export function encodeStandardBase64(bytes: Uint8Array): string;
export function decodeStrictBase64(value: string): Uint8Array;
export function normalizeCurrentVersion(raw: string): string;
export function parseUpdateVersion(raw: string): [number, number, number, number];
export function compareUpdateVersions(a: string, b: string): -1 | 0 | 1;
export function isVersionNewer(remoteVersion: string, currentVersion: string): boolean;
export function isValidReleaseTag(tag: string): boolean;
export function isValidAssetFileName(
  platformKey: 'win' | 'win_delta' | 'android',
  file: string
): boolean;
export function buildAssetDownloadUrl(
  platformKey: 'win' | 'win_delta' | 'android',
  tag: string,
  file: string
): string;
export function buildReleasePageUrl(tag?: string | null): string;
export function validateUpdatePayload(raw: unknown): VerifiedUpdateManifest;
export function verifySignedManifestEnvelope(
  rawEnvelopeText: string,
  verifySignature: (payloadBytes: Uint8Array, signatureBytes: Uint8Array) => boolean | Promise<boolean>
): Promise<VerifiedUpdateManifest>;
export function resolvePlatformUpdatePlan(
  manifest: VerifiedUpdateManifest,
  currentVersion: string,
  options: {
    platform: 'win' | 'android' | 'mac' | 'other';
    canSelfUpdate: boolean;
    localExeSha256?: string | null;
  }
): PlatformUpdatePlan;
export function formatDownloadBytes(bytes: number): string;
