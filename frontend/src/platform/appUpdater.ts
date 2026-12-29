import { Capacitor } from '@capacitor/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NavSection } from '../session/useGameSession';
import {
  getDesktopBridge,
  type AppUpdateState
} from './desktopWindow';
import { recordDiagnosticEvent } from './diagnosticLog';

interface AndroidNativeUpdaterBridge {
  getUpdateState?(): string;
  checkForUpdate?(): void;
  startUpdateDownload?(): void;
  cancelUpdateDownload?(): void;
  installDownloadedUpdate?(): void;
  openInstallPermissionSettings?(): void;
  openOfficialRelease?(): void;
}

declare global {
  interface Window {
    __xueluoOnAndroidUpdateState?: (state: AppUpdateState) => void;
  }
}

export interface AppUpdaterController {
  state: AppUpdateState;
  dialogOpen: boolean;
  checkingManually: boolean;
  hasPendingBanner: boolean;
  openDialog: () => void;
  dismissDialog: () => void;
  checkManually: () => Promise<void>;
  startOrApplyUpdate: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  openOfficialRelease: () => Promise<void>;
  openAndroidInstallSettings: () => void;
}

function getAndroidUpdaterBridge(): AndroidNativeUpdaterBridge | null {
  if (typeof window === 'undefined') return null;
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return null;
  const raw = window.XueluoAndroidNative as AndroidNativeUpdaterBridge | undefined;
  if (!raw || typeof raw.checkForUpdate !== 'function' || typeof raw.getUpdateState !== 'function') {
    return null;
  }
  return raw;
}

function getFallbackVersion(): string {
  const raw = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.9.9';
  return raw.replace('+', '.');
}

function makeInitialState(): AppUpdateState {
  const desktop = getDesktopBridge();
  const android = getAndroidUpdaterBridge();
  const currentVersion = getFallbackVersion();

  if (desktop?.updater) {
    const platform =
      desktop.platform === 'win32' ? 'win' : desktop.platform === 'darwin' ? 'mac' : 'other';
    return {
      supported: platform === 'win' || platform === 'mac',
      platform,
      currentVersion,
      canSelfUpdate: false,
      disabledReason: platform === 'win' || platform === 'mac' ? null : 'unsupported_platform',
      betaPresetMode: 'none',
      status: platform === 'win' || platform === 'mac' ? 'idle' : 'disabled',
      available: null,
      progress: null,
      error: null,
      notice: null,
      checkedAt: null
    };
  }

  if (android) {
    try {
      const parsed = JSON.parse(android.getUpdateState!()) as AppUpdateState;
      if (parsed && typeof parsed === 'object') {
        return {
          ...parsed,
          currentVersion:
            parsed.currentVersion && parsed.currentVersion !== '0.0.0'
              ? parsed.currentVersion
              : currentVersion
        };
      }
    } catch {
      // fall through
    }
    return {
      supported: true,
      platform: 'android',
      currentVersion,
      canSelfUpdate: true,
      disabledReason: null,
      betaPresetMode: 'none',
      status: 'idle',
      available: null,
      progress: null,
      error: null,
      notice: null,
      checkedAt: null
    };
  }

  return {
    supported: false,
    platform: 'other',
    currentVersion,
    canSelfUpdate: false,
    disabledReason: 'unsupported_platform',
    betaPresetMode: 'none',
    status: 'disabled',
    available: null,
    progress: null,
    error: null,
    notice: null,
    checkedAt: null
  };
}

export function useAppUpdater(opts: {
  startupReady: boolean;
  section: NavSection;
  onToast: (message: string) => void;
}): AppUpdaterController {
  const { startupReady, section, onToast } = opts;
  const [state, setState] = useState<AppUpdateState>(() => makeInitialState());
  const [dialogOpen, setDialogOpen] = useState(false);
  const [checkingManually, setCheckingManually] = useState(false);

  const sectionRef = useRef<NavSection>(section);
  sectionRef.current = section;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const autoCheckedRef = useRef(false);
  const dismissedVersionRef = useRef<string | null>(null);
  const pendingManualCheckRef = useRef(false);
  const autoApplyAfterDownloadRef = useRef(false);

  const handleIncomingState = useCallback(
    (next: AppUpdateState) => {
      setState(next);

      // Handle manual check completion feedback
      if (pendingManualCheckRef.current && next.status !== 'checking') {
        pendingManualCheckRef.current = false;
        setCheckingManually(false);

        if (next.status === 'up_to_date') {
          onToastRef.current(`当前已是最新版本 v${next.currentVersion}`);
        } else if (next.status === 'available' || next.status === 'ready_to_apply') {
          setDialogOpen(true);
        } else if (next.status === 'error') {
          onToastRef.current(next.error || '检查更新失败，请稍后重试');
        }
        return;
      }

      // Automatic background check on Title screen: NEVER interrupt active gameplay
      if (next.status === 'available' && next.available) {
        const version = next.available.version;
        if (sectionRef.current === 'title' && dismissedVersionRef.current !== version) {
          setDialogOpen(true);
        }
        return;
      }

      if (next.status === 'error' && !dialogOpen) {
        recordDiagnosticEvent(
          'lifecycle',
          '后台检查更新未完成',
          { event: 'update_check_silent_error', error: next.error ?? 'unknown' },
          'info',
          null
        );
      }

      // On Windows portable, proceed straight to apply+restart once download+verify finishes
      if (
        next.status === 'ready_to_apply' &&
        next.platform === 'win' &&
        autoApplyAfterDownloadRef.current
      ) {
        autoApplyAfterDownloadRef.current = false;
        const desktop = getDesktopBridge();
        if (desktop?.updater) {
          void desktop.updater.apply().then((res) => {
            if (!res.ok && res.error) {
              setState((prev) => ({
                ...prev,
                status: 'error',
                error: res.error ?? '启动更新器失败'
              }));
            }
          });
        }
      }
    },
    [dialogOpen]
  );

  // Sync initial status and subscribe to native host update events
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (desktop?.updater) {
      let active = true;
      void desktop.updater
        .getStatus()
        .then((initial) => {
          if (active && initial) setState(initial);
        })
        .catch(() => undefined);
      const unsub = desktop.updater.onStateChange((next) => {
        if (active) handleIncomingState(next);
      });
      return () => {
        active = false;
        unsub();
      };
    }

    const android = getAndroidUpdaterBridge();
    if (android) {
      setState(makeInitialState());
      const prevHandler = window.__xueluoOnAndroidUpdateState;
      window.__xueluoOnAndroidUpdateState = (next) => {
        handleIncomingState(next);
      };
      return () => {
        window.__xueluoOnAndroidUpdateState = prevHandler;
      };
    }

    setState(makeInitialState());
    return undefined;
  }, [handleIncomingState]);

  // Close auto-opened modal if player switches into Play (unless actively applying/downloading/patching)
  useEffect(() => {
    if (
      section === 'play' &&
      dialogOpen &&
      state.status !== 'downloading' &&
      state.status !== 'patching' &&
      state.status !== 'verifying' &&
      state.status !== 'applying'
    ) {
      setDialogOpen(false);
    }
  }, [section, dialogOpen, state.status]);

  // Asynchronous, non-blocking check once on startup Title screen
  useEffect(() => {
    if (!startupReady || section !== 'title' || autoCheckedRef.current) {
      return;
    }
    if (!state.supported || state.disabledReason !== null) {
      return;
    }
    autoCheckedRef.current = true;

    const timer = window.setTimeout(() => {
      if (sectionRef.current !== 'title') return;
      const desktop = getDesktopBridge();
      if (desktop?.updater) {
        void desktop.updater.check().catch(() => undefined);
        return;
      }
      const android = getAndroidUpdaterBridge();
      if (android?.checkForUpdate) {
        try {
          android.checkForUpdate();
        } catch {
          // silent on auto-check
        }
      }
    }, 900);

    return () => window.clearTimeout(timer);
  }, [startupReady, section, state.supported, state.disabledReason]);

  const checkManually = useCallback(async () => {
    if (!state.supported) {
      onToastRef.current('当前运行环境暂不支持应用内检查更新');
      return;
    }

    const desktop = getDesktopBridge();
    if (desktop?.updater) {
      pendingManualCheckRef.current = true;
      setCheckingManually(true);
      try {
        const res = await desktop.updater.check();
        handleIncomingState(res);
      } catch {
        pendingManualCheckRef.current = false;
        setCheckingManually(false);
        onToastRef.current('检查更新失败，请检查网络后重试');
      }
      return;
    }

    const android = getAndroidUpdaterBridge();
    if (android?.checkForUpdate) {
      pendingManualCheckRef.current = true;
      setCheckingManually(true);
      try {
        android.checkForUpdate();
      } catch {
        pendingManualCheckRef.current = false;
        setCheckingManually(false);
        onToastRef.current('检查更新失败，请稍后重试');
      }
    }
  }, [state.supported, handleIncomingState]);

  const openOfficialRelease = useCallback(async () => {
    const desktop = getDesktopBridge();
    if (desktop?.updater) {
      await desktop.updater.openRelease();
      return;
    }
    const android = getAndroidUpdaterBridge();
    if (android?.openOfficialRelease) {
      android.openOfficialRelease();
    }
  }, []);

  const startOrApplyUpdate = useCallback(async () => {
    const available = state.available;
    if (!available) return;

    if (available.mode === 'open_release') {
      await openOfficialRelease();
      return;
    }

    const desktop = getDesktopBridge();
    if (desktop?.updater) {
      if (state.status === 'ready_to_apply') {
        const res = await desktop.updater.apply();
        if (!res.ok && res.error) {
          setState((prev) => ({
            ...prev,
            status: 'error',
            error: res.error ?? '启动更新器失败'
          }));
        }
        return;
      }
      autoApplyAfterDownloadRef.current = true;
      const dlState = await desktop.updater.download();
      handleIncomingState(dlState);
      return;
    }

    const android = getAndroidUpdaterBridge();
    if (android) {
      if (state.status === 'ready_to_apply' && android.installDownloadedUpdate) {
        android.installDownloadedUpdate();
      } else if (state.status === 'permission_required' && android.openInstallPermissionSettings) {
        android.openInstallPermissionSettings();
      } else if (android.startUpdateDownload) {
        android.startUpdateDownload();
      }
    }
  }, [state.available, state.status, openOfficialRelease, handleIncomingState]);

  const cancelDownload = useCallback(async () => {
    autoApplyAfterDownloadRef.current = false;
    const desktop = getDesktopBridge();
    if (desktop?.updater) {
      const next = await desktop.updater.cancel();
      setState(next);
      return;
    }
    const android = getAndroidUpdaterBridge();
    if (android?.cancelUpdateDownload) {
      android.cancelUpdateDownload();
    }
  }, []);

  const openAndroidInstallSettings = useCallback(() => {
    const android = getAndroidUpdaterBridge();
    android?.openInstallPermissionSettings?.();
  }, []);

  const openDialog = useCallback(() => {
    if (state.available) {
      setDialogOpen(true);
    }
  }, [state.available]);

  const dismissDialog = useCallback(() => {
    if (
      state.status === 'downloading' ||
      state.status === 'patching' ||
      state.status === 'verifying' ||
      state.status === 'applying'
    ) {
      return;
    }
    if (state.available?.version) {
      dismissedVersionRef.current = state.available.version;
    }
    setDialogOpen(false);
  }, [state.status, state.available?.version]);

  const hasPendingBanner = useMemo(
    () =>
      state.disabledReason === null &&
      Boolean(state.available) &&
      (state.status === 'available' ||
        state.status === 'ready_to_apply' ||
        state.status === 'permission_required' ||
        state.status === 'error'),
    [state.disabledReason, state.available, state.status]
  );

  return {
    state,
    dialogOpen,
    checkingManually,
    hasPendingBanner,
    openDialog,
    dismissDialog,
    checkManually,
    startOrApplyUpdate,
    cancelDownload,
    openOfficialRelease,
    openAndroidInstallSettings
  };
}
