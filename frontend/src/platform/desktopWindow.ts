export interface DesktopWindowState {
  maximized: boolean;
  alwaysOnTop: boolean;
  fullScreen?: boolean;
}

export type AppUpdatePlatform = 'win' | 'mac' | 'android' | 'other';
export type AppUpdateDisabledReason = 'unsupported_platform' | null;
export type AppBetaPresetMode = 'none' | 'preserve_on_update' | 'already_preserved' | 'mac_unsupported';
export type AppUpdateStatus =
  | 'idle'
  | 'disabled'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'patching'
  | 'verifying'
  | 'ready_to_apply'
  | 'applying'
  | 'permission_required'
  | 'error';

export interface AppUpdateAvailable {
  version: string;
  tag: string;
  notes: string;
  mode: 'self_update' | 'open_release';
  strategy: 'full' | 'delta';
  downloadSize: number | null;
  fullSize?: number | null;
  fileName: string | null;
}

export interface AppUpdateProgress {
  bytesReceived: number;
  totalBytes: number;
  percent: number;
}

export interface AppUpdateState {
  supported: boolean;
  platform: AppUpdatePlatform;
  currentVersion: string;
  canSelfUpdate: boolean;
  disabledReason: AppUpdateDisabledReason;
  betaPresetMode?: AppBetaPresetMode;
  status: AppUpdateStatus;
  available: AppUpdateAvailable | null;
  progress: AppUpdateProgress | null;
  error: string | null;
  notice?: string | null;
  checkedAt: string | null;
}

export interface XueluoDesktopBridge {
  readonly isElectron: true;
  readonly platform: string;
  startupReady?(): void;
  health(): Promise<{ ok?: boolean; engine?: string; sqlite_file?: string; message?: string }>;
  rpc(method: string, args?: unknown[]): Promise<{ ok: boolean; data?: unknown; error?: unknown }>;
  listModels(input: {
    provider: string;
    base_url: string;
    api_key?: string;
  }): Promise<{ ok: boolean; models: Array<{ id: string; label?: string }>; message: string }>;
  getBuiltinModelStatus?(): Promise<{
    available: boolean;
    label: string;
    provider: 'openai_compatible' | 'gemini' | 'anthropic' | null;
    model: string | null;
    active: boolean;
    active_id: string | null;
    preserved?: boolean;
    source?: 'bundled' | 'preserved' | 'dev' | 'none';
    profiles: Array<{
      id: string;
      label: string;
      provider: 'openai_compatible' | 'gemini' | 'anthropic';
      model: string;
      active: boolean;
    }>;
  }>;
  activateBuiltinModel?(profileId?: string): Promise<{ ok: boolean; data?: unknown; error?: unknown }>;
  clearPreservedBuiltinModel?(): Promise<{ ok: boolean; data?: unknown; error?: unknown }>;
  exportDiagnostics?(campaignId: string): Promise<{ ok: boolean; data?: unknown; error?: string }>;
  subscribeEvents(
    campaignId: string,
    afterCursor: number,
    onEvent: (ev: unknown) => void
  ): () => void;
  windowControl: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<DesktopWindowState | undefined>;
    close(): Promise<void>;
    toggleAlwaysOnTop(): Promise<DesktopWindowState | undefined>;
    getWindowState(): Promise<DesktopWindowState>;
    onWindowStateChange(cb: (state: DesktopWindowState) => void): () => void;
  };
  files?: {
    saveText(opts: {
      title?: string;
      defaultName: string;
      content: string;
      filters?: Array<{ name: string; extensions: string[] }>;
    }): Promise<{ canceled: boolean; filePath?: string }>;
    saveBinary?(opts: {
      title?: string;
      defaultName: string;
      base64: string;
      filters?: Array<{ name: string; extensions: string[] }>;
    }): Promise<{ canceled: boolean; filePath?: string }>;
    openText(opts: {
      title?: string;
      filters?: Array<{ name: string; extensions: string[] }>;
    }): Promise<{ canceled: boolean; filePath?: string; content?: string }>;
    openDataFolder(): Promise<{ ok: boolean; path?: string }>;
  };
  updater?: {
    getStatus(): Promise<AppUpdateState>;
    check(): Promise<AppUpdateState>;
    download(): Promise<AppUpdateState>;
    cancel(): Promise<AppUpdateState>;
    apply(): Promise<{ ok: boolean; error?: string }>;
    openRelease(): Promise<{ ok: boolean; error?: string }>;
    onStateChange(cb: (state: AppUpdateState) => void): () => void;
  };
  storyOverride?: {
    getStatus(): Promise<StoryOverrideStatus>;
    pickFolder(): Promise<{ canceled: boolean; status?: StoryOverrideStatus }>;
    exportStarter?(): Promise<{ canceled: boolean; exported?: string[]; status?: StoryOverrideStatus }>;
    openFolder?(): Promise<{ ok: boolean; path?: string; message?: string }>;
    setFolder(folderPath: string): Promise<StoryOverrideStatus>;
    setFiles(filesMap: Record<string, string>): Promise<StoryOverrideStatus>;
    readSupplement?(): Promise<{ ok: boolean; text: string }>;
    saveSupplement?(text: string): Promise<StoryOverrideStatus>;
    readSection?(
      fileName: string,
      target: string
    ): Promise<{
      file: string;
      target: string;
      title: string;
      headingLine: string;
      body: string;
      directorNote: string;
    }>;
    listChapters?(
      fileName: string
    ): Promise<Array<{ file: string; target: string; title: string; depth: number; chars: number }>>;
    readWorldbook?(): Promise<{
      version: 1;
      entries: Array<{
        id: string;
        title: string;
        enabled: boolean;
        keywords: string[];
        source_ref?: string;
        content: string;
      }>;
    }>;
    saveWorldbook?(doc: {
      version: 1;
      entries: Array<{
        id: string;
        title: string;
        enabled: boolean;
        keywords: string[];
        source_ref?: string;
        content: string;
      }>;
    }): Promise<StoryOverrideStatus>;
    saveSection?(fileName: string, target: string, newBody: string): Promise<StoryOverrideStatus>;
    saveDirectorNote?(
      fileName: string,
      target: string,
      noteText: string
    ): Promise<StoryOverrideStatus>;
    reload(): Promise<StoryOverrideStatus>;
    clear(): Promise<StoryOverrideStatus>;
    onChanged?(
      cb: (payload: { reason: string; filename: string | null; status: StoryOverrideStatus }) => void
    ): () => void;
  };
}

export interface StoryOverrideStatus {
  active: boolean;
  mode: 'builtin' | 'folder' | 'files';
  folderPath: string | null;
  editableBooks?: string[];
  overriddenFiles: Array<{ name: string; bytes: number; mtime: string }>;
  hasSupplementRule: boolean;
  updatedAt: string | null;
  health: {
    ok: boolean;
    missingAnchors: Array<{ file: string; target: string }>;
    truncationWarnings: Array<{
      file: string;
      target: string;
      actualChars: number;
      budgetChars: number;
    }>;
  };
}

declare global {
  interface Window {
    xueluoDesktop?: XueluoDesktopBridge;
  }
}

export function getDesktopBridge(): XueluoDesktopBridge | null {
  return typeof window !== 'undefined' && window.xueluoDesktop?.isElectron
    ? window.xueluoDesktop
    : null;
}

export function isElectronDesktop(): boolean {
  return getDesktopBridge() !== null;
}
