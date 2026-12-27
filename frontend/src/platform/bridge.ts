import { Capacitor, registerPlugin } from '@capacitor/core';

interface CapacitorAppPluginLike {
  addListener(
    ev: 'backButton',
    cb: (info: { canGoBack: boolean }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    ev: 'appStateChange',
    cb: (info: { isActive: boolean }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  exitApp(): Promise<void>;
}

interface CapacitorKeyboardPluginLike {
  addListener(
    ev: 'keyboardWillShow' | 'keyboardDidShow',
    cb: (info: { keyboardHeight: number }) => void
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    ev: 'keyboardWillHide' | 'keyboardDidHide',
    cb: () => void
  ): Promise<{ remove: () => Promise<void> }>;
  hide?: () => Promise<void>;
}

interface CapacitorHapticsPluginLike {
  impact(opts: { style: 'HEAVY' | 'MEDIUM' | 'LIGHT' }): Promise<void>;
  notification(opts: { type: 'SUCCESS' | 'WARNING' | 'ERROR' }): Promise<void>;
  selectionChanged(): Promise<void>;
}

let cachedAppPlugin: CapacitorAppPluginLike | null = null;
let cachedKeyboardPlugin: CapacitorKeyboardPluginLike | null = null;
let cachedHapticsPlugin: CapacitorHapticsPluginLike | null = null;

function getHapticsPlugin(): CapacitorHapticsPluginLike | null {
  if (!Capacitor.isPluginAvailable('Haptics')) return null;
  if (!cachedHapticsPlugin) {
    cachedHapticsPlugin = registerPlugin<CapacitorHapticsPluginLike>('Haptics');
  }
  return cachedHapticsPlugin;
}

export type HapticKind = 'light' | 'medium' | 'success' | 'warning';

/**
 * Triggers crisp native haptic feedback on Android/iOS (and silent no-op on Desktop/Web).
 */
export function triggerHaptic(kind: HapticKind = 'light'): void {
  if (!Capacitor.isNativePlatform()) return;
  const plugin = getHapticsPlugin();
  if (!plugin) return;
  if (kind === 'light') {
    void plugin.impact({ style: 'LIGHT' }).catch(() => undefined);
  } else if (kind === 'medium') {
    void plugin.impact({ style: 'MEDIUM' }).catch(() => undefined);
  } else if (kind === 'success') {
    void plugin.notification({ type: 'SUCCESS' }).catch(() => undefined);
  } else {
    void plugin.notification({ type: 'WARNING' }).catch(() => undefined);
  }
}

function getAppPlugin(): CapacitorAppPluginLike | null {
  if (!Capacitor.isPluginAvailable('App')) return null;
  if (!cachedAppPlugin) {
    cachedAppPlugin = registerPlugin<CapacitorAppPluginLike>('App');
  }
  return cachedAppPlugin;
}

function getKeyboardPlugin(): CapacitorKeyboardPluginLike | null {
  if (!Capacitor.isPluginAvailable('Keyboard')) return null;
  if (!cachedKeyboardPlugin) {
    cachedKeyboardPlugin = registerPlugin<CapacitorKeyboardPluginLike>('Keyboard');
  }
  return cachedKeyboardPlugin;
}

export type ShellMode = 'desktop' | 'mobile';

export interface PlatformInfo {
  isNativeAndroid: boolean;
  isNativeIos: boolean;
  isNativeMobile: boolean;
  isNativePlatform: boolean;
  platformName: string;
  deviceId: string;
}

const DEVICE_ID_KEY = 'xueluo_device_id_v1';

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const prefix = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web';
    const next = `dev_${prefix}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, next);
    return next;
  } catch {
    return 'dev_ephemeral';
  }
}

export function getPlatformInfo(): PlatformInfo {
  const isNative = Capacitor.isNativePlatform();
  const platformName = Capacitor.getPlatform();
  const isNativeAndroid = isNative && platformName === 'android';
  const isNativeIos = isNative && platformName === 'ios';
  return {
    isNativeAndroid,
    isNativeIos,
    isNativeMobile: isNativeAndroid || isNativeIos,
    isNativePlatform: isNative,
    platformName,
    deviceId: getOrCreateDeviceId()
  };
}

export interface KeyboardState {
  open: boolean;
  /** Extra CSS bottom offset ONLY when the layout viewport did not shrink natively (0 under Android adjustResize). */
  overlayInsetPx: number;
  /** Estimated soft-keyboard height in CSS px. */
  estimatedHeightPx: number;
}

export function isEditableElementFocused(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
}

export function dismissKeyboard(): void {
  const active = document.activeElement as HTMLElement | null;
  if (
    active &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
  ) {
    active.blur();
  }
  const kbPlugin = getKeyboardPlugin();
  if (kbPlugin?.hide) {
    void kbPlugin.hide().catch(() => undefined);
  }
}

/**
 * Unified mobile soft-keyboard & stable-viewport controller:
 * 1. Maintains `--mobile-stable-vh` (full non-keyboard viewport height) so the full-bleed
 *    character stage NEVER squashes or shrinks when Android `adjustResize` shrinks the WebView.
 * 2. Prevents double-lift: when Android natively resizes `window.innerHeight`, `--keyboard-height`
 *    stays `0px`; only falls back to positive `--keyboard-height` on browsers/OEMs where layout
 *    viewport did NOT shrink.
 * 3. Sets `data-keyboard-open="true"|"false"` on `<html>` so Play/Settings/Archive adapt smoothly.
 * 4. Auto-centers focused inputs inside scrollable forms/reader after the keyboard settles.
 */
export function subscribeKeyboardState(onChange: (state: KeyboardState) => void): () => void {
  let lastWidth = window.innerWidth;
  let stableHeight = window.innerHeight;
  let nativeKbOpen = false;
  let nativeKbDidShow = false;
  let nativeKbHeight = 0;
  let nonKbShrinkTimer: number | null = null;
  let scrollFocusTimer: number | null = null;
  const followUpTimers: number[] = [];

  const setStableVh = (heightPx: number) => {
    stableHeight = Math.max(320, Math.round(heightPx));
    document.documentElement.style.setProperty('--mobile-stable-vh', `${stableHeight}px`);
  };
  setStableVh(window.innerHeight);

  const clearNonKbTimer = () => {
    if (nonKbShrinkTimer !== null) {
      window.clearTimeout(nonKbShrinkTimer);
      nonKbShrinkTimer = null;
    }
  };

  let lastSig = '';
  const recompute = () => {
    if (Math.abs(window.innerWidth - lastWidth) > 24) {
      lastWidth = window.innerWidth;
      clearNonKbTimer();
      setStableVh(window.innerHeight);
    } else if (window.innerHeight > stableHeight) {
      clearNonKbTimer();
      setStableVh(window.innerHeight);
    }

    const layoutShrink = Math.max(0, stableHeight - window.innerHeight);
    const vv = window.visualViewport;
    const visualOverlap = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    const editableActive = isEditableElementFocused();

    const open = nativeKbOpen || visualOverlap > 110 || (layoutShrink > 110 && editableActive);

    if (!open && layoutShrink > 110) {
      if (nonKbShrinkTimer === null) {
        nonKbShrinkTimer = window.setTimeout(() => {
          nonKbShrinkTimer = null;
          if (!nativeKbOpen && !isEditableElementFocused()) {
            setStableVh(window.innerHeight);
            recompute();
          }
        }, 360);
      }
    } else {
      clearNonKbTimer();
    }

    // Zero double-lift: if Android adjustResize already shrunk window.innerHeight, overlay inset stays 0.
    // On iOS (Keyboard resize: 'none'), window.innerHeight stays full height, so lift immediately on keyboardWillShow.
    const isIosNative = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
    let overlayInsetPx = 0;
    if (open) {
      if (layoutShrink >= 90) {
        overlayInsetPx = 0;
      } else if (visualOverlap > 100) {
        overlayInsetPx = Math.round(visualOverlap);
      } else if (nativeKbOpen && (isIosNative || nativeKbDidShow) && nativeKbHeight > 100) {
        overlayInsetPx = Math.round(nativeKbHeight);
      }
    }

    const estimatedHeightPx = open
      ? Math.round(Math.max(layoutShrink, visualOverlap, nativeKbHeight))
      : 0;

    document.documentElement.style.setProperty('--keyboard-height', `${overlayInsetPx}px`);
    document.documentElement.setAttribute('data-keyboard-open', open ? 'true' : 'false');

    const sig = `${open ? 1 : 0}:${overlayInsetPx}:${estimatedHeightPx}`;
    if (sig !== lastSig) {
      lastSig = sig;
      onChange({ open, overlayInsetPx, estimatedHeightPx });
    }
  };

  const scheduleFollowUpRecompute = () => {
    followUpTimers.push(window.setTimeout(recompute, 90));
    followUpTimers.push(window.setTimeout(recompute, 260));
  };

  const onFocusIn = (e: FocusEvent) => {
    recompute();
    scheduleFollowUpRecompute();

    const target = e.target as HTMLElement | null;
    if (!target) return;
    const tag = target.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !target.isContentEditable) return;
    // Bottom Play composer bar is already anchored right above the keyboard
    if (target.classList.contains('mobile-bar-input')) return;

    if (scrollFocusTimer !== null) {
      window.clearTimeout(scrollFocusTimer);
    }
    scrollFocusTimer = window.setTimeout(() => {
      scrollFocusTimer = null;
      if (
        document.activeElement === target &&
        target.closest('.page-scroll-shell, .title-screen, .reader-viewport')
      ) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 260);
  };

  const onFocusOut = () => {
    followUpTimers.push(window.setTimeout(recompute, 140));
  };

  const vv = window.visualViewport;
  window.addEventListener('resize', recompute);
  if (vv) {
    vv.addEventListener('resize', recompute);
    vv.addEventListener('scroll', recompute);
  }
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('focusout', onFocusOut);

  let disposed = false;
  const nativeHandles: Array<() => Promise<void>> = [];
  const kbPlugin = getKeyboardPlugin();
  if (kbPlugin) {
    void kbPlugin
      .addListener('keyboardWillShow', (info) => {
        nativeKbOpen = true;
        nativeKbDidShow = false;
        nativeKbHeight = Math.max(0, Math.round(info?.keyboardHeight ?? 0));
        recompute();
      })
      .then((h) => {
        if (disposed) void h.remove();
        else nativeHandles.push(h.remove);
      })
      .catch(() => undefined);

    void kbPlugin
      .addListener('keyboardDidShow', (info) => {
        nativeKbOpen = true;
        nativeKbDidShow = true;
        nativeKbHeight = Math.max(nativeKbHeight, Math.round(info?.keyboardHeight ?? 0));
        recompute();
      })
      .then((h) => {
        if (disposed) void h.remove();
        else nativeHandles.push(h.remove);
      })
      .catch(() => undefined);

    void kbPlugin
      .addListener('keyboardWillHide', () => {
        nativeKbOpen = false;
        nativeKbDidShow = false;
        nativeKbHeight = 0;
        recompute();
      })
      .then((h) => {
        if (disposed) void h.remove();
        else nativeHandles.push(h.remove);
      })
      .catch(() => undefined);

    void kbPlugin
      .addListener('keyboardDidHide', () => {
        nativeKbOpen = false;
        nativeKbDidShow = false;
        nativeKbHeight = 0;
        recompute();
      })
      .then((h) => {
        if (disposed) void h.remove();
        else nativeHandles.push(h.remove);
      })
      .catch(() => undefined);
  }

  recompute();

  return () => {
    disposed = true;
    clearNonKbTimer();
    if (scrollFocusTimer !== null) {
      window.clearTimeout(scrollFocusTimer);
    }
    for (const id of followUpTimers) {
      window.clearTimeout(id);
    }
    window.removeEventListener('resize', recompute);
    if (vv) {
      vv.removeEventListener('resize', recompute);
      vv.removeEventListener('scroll', recompute);
    }
    document.removeEventListener('focusin', onFocusIn);
    document.removeEventListener('focusout', onFocusOut);
    for (const rem of nativeHandles) {
      void rem().catch(() => undefined);
    }
    document.documentElement.style.setProperty('--keyboard-height', '0px');
    document.documentElement.setAttribute('data-keyboard-open', 'false');
    document.documentElement.style.removeProperty('--mobile-stable-vh');
  };
}

/**
 * Subscribe to page visibility / app resume so client recovers authoritative state
 * without advancing story time on lock-screen or background sleep.
 */
export function subscribeAppLifecycle(handlers: {
  onResume: () => void;
  onBackground: () => void;
}): () => void {
  let disposed = false;
  let lastResumeAt = 0;
  let lastBgAt = 0;
  let nativeRemove: (() => Promise<void>) | null = null;

  const fireResume = () => {
    const now = Date.now();
    if (now - lastResumeAt < 250) return;
    lastResumeAt = now;
    handlers.onResume();
  };

  const fireBackground = () => {
    const now = Date.now();
    if (now - lastBgAt < 250) return;
    lastBgAt = now;
    handlers.onBackground();
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      fireResume();
    } else {
      fireBackground();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', fireResume);

  const appPlugin = Capacitor.isNativePlatform() ? getAppPlugin() : null;
  if (appPlugin) {
    void appPlugin
      .addListener('appStateChange', (info) => {
        if (disposed) return;
        if (info?.isActive) {
          fireResume();
        } else {
          fireBackground();
        }
      })
      .then((handle) => {
        if (disposed) {
          void handle.remove();
        } else {
          nativeRemove = handle.remove;
        }
      })
      .catch(() => undefined);
  }

  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', fireResume);
    if (nativeRemove) {
      void nativeRemove().catch(() => undefined);
    }
  };
}

/**
 * Subscribe to Android hardware back button via Capacitor App plugin (when present in APK).
 * Handler returns `true` if it consumed the back press (e.g. closed drawer or stepped back to Title).
 */
export function subscribeAndroidBackButton(onBack: () => boolean): () => void {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
    return () => undefined;
  }
  const appPlugin = getAppPlugin();
  if (!appPlugin) return () => undefined;

  let disposed = false;
  let removeHandle: (() => Promise<void>) | null = null;

  void appPlugin
    .addListener('backButton', () => {
      const consumed = onBack();
      if (!consumed) {
        void appPlugin.exitApp();
      }
    })
    .then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        removeHandle = handle.remove;
      }
    })
    .catch(() => undefined);

  return () => {
    disposed = true;
    if (removeHandle) {
      void removeHandle();
    }
  };
}
