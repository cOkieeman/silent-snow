export interface StoryManifest {
  version: string;
  entry: string;
  encoding: string;
  guide: string;
  resident: string[];
  stages: Record<string, string[]>;
  endings: Record<string, string[]>;
  on_demand: string[];
  checks: Record<string, string>;
}
export const OFFICIAL_BOOKS: readonly string[];
export function isEditableBook(name: string): boolean;
export function isImportableFile(name: string): boolean;
export function isLegacyManual(text: string): boolean;
export function parseStoryManifest(text: string): StoryManifest;
export function manifestBookPaths(manifest: StoryManifest): string[];
export function normalizeImportFiles(files: Record<string, string>): Record<string, string>;
