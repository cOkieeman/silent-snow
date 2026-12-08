import { Capacitor, registerPlugin } from '@capacitor/core';
import { getDesktopBridge } from './desktopWindow';

interface AndroidNativeExportBridge {
  isAvailable(): boolean;
  saveTextFile(requestId: string, fileName: string, mimeType: string, textContent: string): void;
  saveBase64File(requestId: string, fileName: string, mimeType: string, base64Content: string): void;
  shareText?(title: string, textContent: string): boolean;
}

interface IosNativeExportPlugin {
  saveTextFile(opts: {
    fileName: string;
    mimeType: string;
    textContent: string;
  }): Promise<{ saved: boolean; canceled: boolean; message: string }>;
  saveBase64File(opts: {
    fileName: string;
    mimeType: string;
    base64Content: string;
  }): Promise<{ saved: boolean; canceled: boolean; message: string }>;
  shareText(opts: { title: string; textContent: string }): Promise<{ shared: boolean }>;
}

let cachedIosExportPlugin: IosNativeExportPlugin | null = null;

function getIosBridge(): IosNativeExportPlugin | null {
  if (typeof window === 'undefined') return null;
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'ios') return null;
  if (!Capacitor.isPluginAvailable('XueluoIosNative')) return null;
  if (!cachedIosExportPlugin) {
    cachedIosExportPlugin = registerPlugin<IosNativeExportPlugin>('XueluoIosNative');
  }
  return cachedIosExportPlugin;
}

type PendingResolver = (res: { saved: boolean; canceled: boolean; message: string }) => void;

declare global {
  interface Window {
    XueluoAndroidNative?: AndroidNativeExportBridge;
    __xueluoResolveAndroidExport?: (
      requestId: string,
      saved: boolean,
      canceled: boolean,
      message: string
    ) => void;
  }
}

const pendingAndroidExports = new Map<string, PendingResolver>();
let exportSeq = 0;

function ensureAndroidCallbackHook(): void {
  if (typeof window === 'undefined') return;
  if (!window.__xueluoResolveAndroidExport) {
    window.__xueluoResolveAndroidExport = (requestId, saved, canceled, message) => {
      const resolve = pendingAndroidExports.get(requestId);
      if (resolve) {
        pendingAndroidExports.delete(requestId);
        resolve({ saved, canceled, message });
      }
    };
  }
}

function getAndroidBridge(): AndroidNativeExportBridge | null {
  if (typeof window === 'undefined') return null;
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return null;
  const bridge = window.XueluoAndroidNative;
  return bridge && typeof bridge.isAvailable === 'function' && bridge.isAvailable() ? bridge : null;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function canShareTextNatively(): boolean {
  const androidBridge = getAndroidBridge();
  const iosBridge = getIosBridge();
  return (
    Boolean(androidBridge?.shareText) ||
    Boolean(iosBridge) ||
    (typeof navigator !== 'undefined' && typeof navigator.share === 'function')
  );
}

export async function shareTextNatively(title: string, text: string): Promise<boolean> {
  const androidBridge = getAndroidBridge();
  if (androidBridge?.shareText) {
    return Boolean(androidBridge.shareText(title, text));
  }
  const iosBridge = getIosBridge();
  if (iosBridge) {
    try {
      const res = await iosBridge.shareText({ title, textContent: text });
      return Boolean(res?.shared);
    } catch {
      return false;
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export interface ExportResult {
  saved: boolean;
  canceled?: boolean;
  method: 'desktop' | 'android' | 'ios' | 'web' | 'clipboard';
  message?: string;
}

export async function exportTextFile(opts: {
  title: string;
  defaultName: string;
  mimeType: string;
  content: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<ExportResult> {
  const desktop = getDesktopBridge();
  if (desktop?.files) {
    const res = await desktop.files.saveText({
      title: opts.title,
      defaultName: opts.defaultName,
      content: opts.content,
      filters: opts.filters
    });
    return { saved: !res.canceled, canceled: res.canceled, method: 'desktop' };
  }

  const android = getAndroidBridge();
  if (android) {
    ensureAndroidCallbackHook();
    const reqId = `exp_${Date.now()}_${++exportSeq}`;
    const res = await new Promise<{ saved: boolean; canceled: boolean; message: string }>((resolve) => {
      pendingAndroidExports.set(reqId, resolve);
      android.saveTextFile(reqId, opts.defaultName, opts.mimeType, opts.content);
    });
    return { saved: res.saved, canceled: res.canceled, method: 'android', message: res.message };
  }

  const ios = getIosBridge();
  if (ios) {
    const res = await ios.saveTextFile({
      fileName: opts.defaultName,
      mimeType: opts.mimeType,
      textContent: opts.content
    });
    return { saved: res.saved, canceled: res.canceled, method: 'ios', message: res.message };
  }

  if (Capacitor.isNativePlatform()) {
    // Fallback if running in an older native shell before MainActivity bridge update
    const copied = await copyTextToClipboard(opts.content);
    return {
      saved: copied,
      method: 'clipboard',
      message: copied ? '已复制到剪贴板，可粘贴保存' : '当前原生壳不支持直接导出'
    };
  }

  const blob = new Blob([opts.content], { type: `${opts.mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.defaultName;
  a.click();
  URL.revokeObjectURL(url);
  return { saved: true, method: 'web' };
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(''));
}

export async function exportImageAsset(opts: {
  title: string;
  defaultName: string;
  imageUrl: string;
  mimeType?: string;
}): Promise<ExportResult> {
  const mimeType = opts.mimeType || 'image/webp';
  const resp = await fetch(opts.imageUrl);
  if (!resp.ok) {
    return { saved: false, method: 'web', message: '无法读取画卷图片' };
  }
  const bytes = new Uint8Array(await resp.arrayBuffer());

  const desktop = getDesktopBridge();
  if (desktop?.files?.saveBinary) {
    const ext = opts.defaultName.split('.').pop() || 'webp';
    const res = await desktop.files.saveBinary({
      title: opts.title,
      defaultName: opts.defaultName,
      base64: bytesToBase64(bytes),
      filters: [{ name: '画卷图片', extensions: [ext, 'webp', 'png'] }]
    });
    return { saved: !res.canceled, canceled: res.canceled, method: 'desktop' };
  }

  const android = getAndroidBridge();
  if (android) {
    ensureAndroidCallbackHook();
    const reqId = `img_${Date.now()}_${++exportSeq}`;
    const res = await new Promise<{ saved: boolean; canceled: boolean; message: string }>((resolve) => {
      pendingAndroidExports.set(reqId, resolve);
      android.saveBase64File(reqId, opts.defaultName, mimeType, bytesToBase64(bytes));
    });
    return { saved: res.saved, canceled: res.canceled, method: 'android', message: res.message };
  }

  const ios = getIosBridge();
  if (ios) {
    const res = await ios.saveBase64File({
      fileName: opts.defaultName,
      mimeType,
      base64Content: bytesToBase64(bytes)
    });
    return { saved: res.saved, canceled: res.canceled, method: 'ios', message: res.message };
  }

  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = opts.defaultName;
  a.click();
  URL.revokeObjectURL(url);
  return { saved: true, method: 'web' };
}
