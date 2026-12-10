export interface PublicAssetEntry {
  asset_id: string;
  kind: 'character_sprite' | 'background' | 'cg' | 'map' | 'bgm' | 'ambience' | 'sfx';
  url: string;
  title?: string;
  width?: number;
  height?: number;
  orientation?: 'landscape' | 'portrait';
  focal_x?: number;
  focal_y?: number;
  expression_label?: string;
  s02_whitelisted?: boolean;
  label_hidden?: boolean;
  is_temporary_demo: boolean;
  version: string;
}

export interface PublicAssetManifest {
  manifest_version: string;
  story_version: string;
  note: string;
  assets: Record<string, PublicAssetEntry>;
}

let cachedManifest: PublicAssetManifest | null = null;
let loadPromise: Promise<PublicAssetManifest> | null = null;

export async function loadPublicAssetManifest(): Promise<PublicAssetManifest> {
  if (cachedManifest) return cachedManifest;
  if (!loadPromise) {
    loadPromise = fetch('./media/v0.1/manifest.demo.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Asset manifest load failed: ${res.status}`);
        return res.json() as Promise<PublicAssetManifest>;
      })
      .then((data) => {
        cachedManifest = data;
        return data;
      })
      .catch((err) => {
        loadPromise = null;
        throw err;
      });
  }
  return loadPromise;
}

export function getCachedAsset(
  manifest: PublicAssetManifest | null,
  assetId: string | null | undefined
): PublicAssetEntry | null {
  if (!manifest || !assetId) return null;
  return manifest.assets[assetId] ?? null;
}

export function getWhitelistedPianpianSprites(
  manifest: PublicAssetManifest | null
): PublicAssetEntry[] {
  if (!manifest) return [];
  return Object.values(manifest.assets).filter(
    (entry) => entry.kind === 'character_sprite' && entry.s02_whitelisted
  );
}
