import { STORY_VERSION } from '@xueluo/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getDemoFaultController } from '../api/adapter';
import type { ConnectionTestResult, ModelOption, ModelProviderKind } from '../contracts/public';
import { PUBLIC_CG_CATALOG } from '../history/cgCatalog';
import { ConfirmDialog } from '../design/ConfirmDialog';
import {
  IconArchive,
  IconBookOpen,
  IconClose,
  IconDownload,
  IconEdit,
  IconFolder,
  IconKey,
  IconMoon,
  IconMusic,
  IconMute,
  IconRefresh,
  IconSun,
  IconUpload,
  IconVolume
} from '../design/icons';
import type { AppUpdaterController } from '../platform/appUpdater';
import { getDesktopBridge } from '../platform/desktopWindow';
import {
  canShareTextNatively,
  exportTextFile,
  shareTextNatively
} from '../platform/fileExport';
import { usePreserveScroll } from '../platform/usePreserveScroll';
import { resolveSceneBgmAsset } from '../presentation/AudioBar';
import { audioEngine } from '../presentation/audioEngine';
import type { GameSessionController, UiScalePreset } from '../session/useGameSession';
import { WriterWorkbenchPanel } from './WriterWorkbenchPanel';
import '../play/play.css';

type SettingsTabKey = 'model' | 'appearance' | 'audio' | 'saves' | 'writer';

const UI_SCALE_OPTIONS: Array<{ key: UiScalePreset; label: string; pct: string }> = [
  { key: 'compact', label: '紧凑', pct: '92%' },
  { key: 'standard', label: '标准', pct: '100%' },
  { key: 'large', label: '偏大', pct: '112%' },
  { key: 'xlarge', label: '大号', pct: '124%' }
];

interface SettingsViewProps {
  session: GameSessionController;
  active?: boolean;
  updater?: AppUpdaterController;
}

interface ProviderPreset {
  id: string;
  label: string;
  provider: ModelProviderKind;
  baseUrl: string;
  model: string;
}

/** Non-secret saved model profile metadata (API keys NEVER touch localStorage). */
interface SavedModelProfile {
  id: string;
  label: string;
  provider: ModelProviderKind;
  base_url: string;
  model_id: string;
  timeout_seconds: number;
}

const SAVED_PROFILES_KEY = 'xueluo_saved_model_profiles_v1';

function loadSavedProfiles(): SavedModelProfile[] {
  try {
    const raw = localStorage.getItem(SAVED_PROFILES_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function persistSavedProfiles(list: SavedModelProfile[]): void {
  try {
    localStorage.setItem(SAVED_PROFILES_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'zhipu-coding',
    label: '智谱 Coding',
    provider: 'openai_compatible',
    baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4',
    model: 'glm-4.7'
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    provider: 'anthropic',
    baseUrl: 'https://api.minimaxi.com/anthropic/v1',
    model: 'MiniMax-M4'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    provider: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat'
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    provider: 'openai_compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3'
  },
  {
    id: 'gemini',
    label: 'Gemini',
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-pro'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    provider: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini'
  },
  {
    id: 'claude',
    label: 'Claude',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514'
  }
];

/**
 * 小笺 — Crisp macOS-style consumer Preferences.
 * Short human labels, one-click API presets, real file backup/restore,
 * and developer options tucked cleanly behind progressive disclosure.
 */
export function SettingsView({ session, active = true, updater }: SettingsViewProps) {
  const { prefs, updatePrefs, modelConfig, builtinModel } = session;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { recordScroll } = usePreserveScroll(scrollRef, active);
  const [activeTab, setActiveTab] = useState<SettingsTabKey>('appearance');
  const [writerTabUnlocked, setWriterTabUnlocked] = useState(false);
  const versionTapRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });
  const showWriterTab = writerTabUnlocked || prefs.developerMode;
  const showDevDebugSection = import.meta.env.DEV || session.engineKind !== 'real_local_engine';

  useEffect(() => {
    if (activeTab === 'writer' && !showWriterTab) {
      setActiveTab('appearance');
    }
  }, [activeTab, showWriterTab]);

  const handleVersionTap = () => {
    if (showWriterTab) return;
    const now = Date.now();
    const withinWindow = now - versionTapRef.current.lastAt < 2000;
    const nextCount = withinWindow ? versionTapRef.current.count + 1 : 1;
    versionTapRef.current = { count: nextCount, lastAt: now };
    if (nextCount >= 5) {
      versionTapRef.current = { count: 0, lastAt: 0 };
      setWriterTabUnlocked(true);
      setActiveTab('writer');
      session.showToast('已显示编剧模式');
    }
  };
  const handledRequest = useRef(0);
  useEffect(() => {
    if (!active || handledRequest.current === session.modelSettingsRequest) return;
    handledRequest.current = session.modelSettingsRequest;
    setActiveTab('model');
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [active, session.modelSettingsRequest]);
  const [modelMode, setModelMode] = useState<'builtin' | 'custom'>(
    builtinModel.available && builtinModel.active ? 'builtin' : 'custom'
  );

  const [provider, setProvider] = useState<ModelProviderKind>(
    modelConfig?.provider ?? 'openai_compatible'
  );
  const [baseUrl, setBaseUrl] = useState(modelConfig?.base_url ?? 'https://api.deepseek.com/v1');
  const [modelId, setModelId] = useState(modelConfig?.model_id ?? 'deepseek-chat');
  const [extractorModelId, setExtractorModelId] = useState(modelConfig?.extractor_model_id ?? '');
  const [extractorProvider, setExtractorProvider] = useState<ModelProviderKind>(
    modelConfig?.extractor_provider ?? 'openai_compatible'
  );
  const [extractorBaseUrl, setExtractorBaseUrl] = useState(modelConfig?.extractor_base_url ?? '');
  const [extractorApiKeyInput, setExtractorApiKeyInput] = useState('');
  const [timeoutSeconds, setTimeoutSeconds] = useState(modelConfig?.timeout_seconds ?? 90);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savedProfiles, setSavedProfiles] = useState<SavedModelProfile[]>(loadSavedProfiles);
  const [profileHostHint, setProfileHostHint] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [switchingBuiltinId, setSwitchingBuiltinId] = useState<string | null>(null);
  const [clearPreservedOpen, setClearPreservedOpen] = useState(false);
  const [exportingLog, setExportingLog] = useState(false);

  const desktop = getDesktopBridge();
  const isMacShortcut =
    desktop?.platform === 'darwin' ||
    (typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || ''));

  const [fetchedModels, setFetchedModels] = useState<ModelOption[]>([]);
  const [modelsOpen, setModelsOpen] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelFilter, setModelFilter] = useState('');
  const [modelsNotice, setModelsNotice] = useState<string | null>(null);

  const [archivePassphrase, setArchivePassphrase] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const faultCtrl = getDemoFaultController();
  const [faultState, setFaultState] = useState(faultCtrl.getFaultState());

  useEffect(() => {
    if (builtinModel.available && builtinModel.active) {
      setModelMode('builtin');
    } else if (!builtinModel.available) {
      setModelMode('custom');
    }
  }, [builtinModel.available, builtinModel.active]);

  useEffect(() => {
    if (!modelConfig) return;
    setProvider(modelConfig.provider);
    setBaseUrl(modelConfig.base_url);
    setModelId(modelConfig.model_id);
    setExtractorModelId(modelConfig.extractor_model_id ?? '');
    setExtractorProvider(modelConfig.extractor_provider ?? modelConfig.provider);
    setExtractorBaseUrl(modelConfig.extractor_base_url ?? '');
    setTimeoutSeconds(modelConfig.timeout_seconds ?? 90);
  }, [modelConfig]);

  const applyPreset = (preset: ProviderPreset) => {
    setProvider(preset.provider);
    setBaseUrl(preset.baseUrl);
    setModelId(preset.model);
    setTestResult(null);
    setFetchedModels([]);
    setModelsOpen(false);
    setModelsNotice(null);
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelsNotice(null);
    try {
      const res = await session.listAvailableModels({
        provider,
        base_url: baseUrl,
        api_key: apiKeyInput.trim() || undefined
      });
      setModelsNotice(res.message);
      if (res.ok && res.models.length > 0) {
        setFetchedModels(res.models);
        setModelsOpen(true);
        setModelFilter('');
      }
    } finally {
      setFetchingModels(false);
    }
  };

  const filteredModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.label && m.label.toLowerCase().includes(q))
    );
  }, [fetchedModels, modelFilter]);

  const handleSaveApi = async () => {
    const saved = await session.saveModelSettings({
      provider,
      base_url: baseUrl,
      model_id: modelId,
      extractor_model_id: extractorModelId.trim() || null,
      extractor_provider: extractorBaseUrl.trim() ? extractorProvider : null,
      extractor_base_url: extractorBaseUrl.trim() || null,
      extractor_api_key: extractorApiKeyInput.trim() || undefined,
      api_key: apiKeyInput.trim() || undefined,
      timeout_seconds: timeoutSeconds,
      runtime_mode: session.engineKind === 'real_local_engine' ? 'local_direct_api' : 'demo_fixture'
    });
    if (saved) {
      const profileId = `${provider}|${baseUrl.trim()}|${modelId.trim()}`;
      const shortModel = modelId.trim().split('/').pop() || modelId.trim();
      const next: SavedModelProfile[] = [
        {
          id: profileId,
          label: shortModel,
          provider,
          base_url: baseUrl.trim(),
          model_id: modelId.trim(),
          timeout_seconds: timeoutSeconds
        },
        ...savedProfiles.filter((p) => p.id !== profileId)
      ].slice(0, 8);
      setSavedProfiles(next);
      persistSavedProfiles(next);
    }
    setApiKeyInput('');
    setExtractorApiKeyInput('');
  };

  const applySavedProfile = async (profile: SavedModelProfile) => {
    const prevHost = (() => {
      try {
        return new URL(baseUrl).host;
      } catch {
        return baseUrl;
      }
    })();
    const nextHost = (() => {
      try {
        return new URL(profile.base_url).host;
      } catch {
        return profile.base_url;
      }
    })();
    setProvider(profile.provider);
    setBaseUrl(profile.base_url);
    setModelId(profile.model_id);
    setTimeoutSeconds(profile.timeout_seconds);
    setApiKeyInput('');
    setTestResult(null);
    setProfileHostHint(
      prevHost !== nextHost
        ? '已换了服务商，本机只存一份 API Key，如果测试不通请填对应密钥。'
        : null
    );
    await session.saveModelSettings({
      provider: profile.provider,
      base_url: profile.base_url,
      model_id: profile.model_id,
      timeout_seconds: profile.timeout_seconds,
      runtime_mode: session.engineKind === 'real_local_engine' ? 'local_direct_api' : 'demo_fixture'
    });
  };

  const removeSavedProfile = (profileId: string) => {
    const next = savedProfiles.filter((p) => p.id !== profileId);
    setSavedProfiles(next);
    persistSavedProfiles(next);
  };

  const handleClearKey = async () => {
    await session.saveModelSettings({
      provider,
      base_url: baseUrl,
      model_id: modelId,
      clear_api_key: true,
      timeout_seconds: timeoutSeconds,
      runtime_mode: session.engineKind === 'real_local_engine' ? 'local_direct_api' : 'demo_fixture'
    });
    setApiKeyInput('');
    setTestResult(null);
  };

  const handleSelectBuiltin = async (profileId?: string) => {
    const key = profileId || '__default__';
    setSwitchingBuiltinId(key);
    setTestResult(null);
    try {
      await session.useBuiltinModel(profileId);
    } finally {
      setSwitchingBuiltinId(null);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    try {
      const res =
        modelMode === 'builtin' && builtinModel.active
          ? await session.testModelSettings()
          : await session.testModelSettings({
              provider,
              base_url: baseUrl,
              model_id: modelId,
              extractor_model_id: extractorModelId.trim() || null,
              extractor_provider: extractorBaseUrl.trim() ? extractorProvider : null,
              extractor_base_url: extractorBaseUrl.trim() || null,
              extractor_api_key: extractorApiKeyInput.trim() || undefined,
              api_key: apiKeyInput.trim() || undefined,
              timeout_seconds: timeoutSeconds,
              runtime_mode:
                session.engineKind === 'real_local_engine' ? 'local_direct_api' : 'demo_fixture'
            });
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  const handleDownloadArchive = async () => {
    const json = await session.exportArchiveJson(archivePassphrase);
    if (!json) return;
    const defaultName = `雪落无声_存档_${new Date().toISOString().slice(0, 10)}.json`;
    const res = await exportTextFile({
      title: '导出存档文件',
      defaultName,
      mimeType: 'application/json',
      content: json,
      filters: [{ name: '雪落无声存档 (JSON)', extensions: ['json'] }]
    });
    if (res.saved) {
      session.showToast(res.message || '存档文件已导出');
    } else if (!res.canceled && res.message) {
      session.showToast(res.message);
    }
  };

  const handleExportDiagnosticLog = async (format: 'md' | 'json') => {
    setExportingLog(true);
    try {
      const payload = await session.exportDiagnosticLog(format);
      const res = await exportTextFile({
        title: format === 'md' ? '导出反馈日志' : '导出日志数据 (JSON)',
        defaultName: payload.filename,
        mimeType: payload.mimeType,
        content: payload.content,
        filters:
          format === 'md'
            ? [{ name: 'Markdown 日志', extensions: ['md', 'txt'] }]
            : [{ name: 'JSON 日志', extensions: ['json'] }]
      });
      if (res.saved) {
        session.showToast(res.message || '反馈日志已导出（不含 API Key）');
      } else if (!res.canceled && res.message) {
        session.showToast(res.message);
      }
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '导出日志失败');
    } finally {
      setExportingLog(false);
    }
  };

  const handleShareDiagnosticLog = async () => {
    setExportingLog(true);
    try {
      const payload = await session.exportDiagnosticLog('md');
      const ok = await shareTextNatively(payload.filename, payload.content);
      if (!ok) {
        session.showToast('当前环境不支持直接分享，请改用「导出日志 (.md)」');
      }
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '分享日志失败');
    } finally {
      setExportingLog(false);
    }
  };

  const handleImportClick = async () => {
    if (desktop?.files) {
      const res = await desktop.files.openText({
        title: '选择要导入的存档文件',
        filters: [{ name: '雪落无声存档 (JSON)', extensions: ['json'] }]
      });
      if (!res.canceled && typeof res.content === 'string') {
        await session.importArchiveJson(res.content, archivePassphrase);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleArchiveFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await session.importArchiveJson(text, archivePassphrase);
    } finally {
      e.target.value = '';
    }
  };

  const isRealEngine = session.engineKind === 'real_local_engine';
  const currentBgm = useMemo(
    () =>
      resolveSceneBgmAsset(
        session.manifest,
        session.snapshot?.active_stage.bgm_asset_id,
        session.snapshot?.scene.location_label,
        session.snapshot?.ending?.phase ?? null,
        session.blocks
      ),
    [
      session.manifest,
      session.snapshot?.active_stage.bgm_asset_id,
      session.snapshot?.scene.location_label,
      session.snapshot?.ending?.phase,
      session.blocks
    ]
  );
  const audioActive = session.audioPlaying && !prefs.audioMuted;

  const handleToggleAuditionBgm = async () => {
    await session.toggleAudioPlayback(currentBgm.id, currentBgm.url);
  };

  const handleAuditionSfx = async () => {
    if (!audioActive) {
      const nextVol = prefs.audioVolume <= 0.01 ? 0.65 : prefs.audioVolume;
      await session.setAudioVolumeFromSettings(nextVol);
    }
    audioEngine.playUiSfx('pass');
  };

  return (
    <div ref={scrollRef} className="page-scroll-shell mac-scroll" onScroll={recordScroll}>
      <div className="page-container">
        <div className="page-head settings-page-head">
          <div className="hide-on-mobile">
            <h1 className="page-title">设置</h1>
          </div>
          <nav className="settings-tabs-bar is-underline" role="tablist" aria-label="设置分组">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'appearance'}
              className={`settings-tab-btn ${activeTab === 'appearance' ? 'is-active' : ''}`}
              onClick={() => {
                audioEngine.playUiSfx('paper');
                setActiveTab('appearance');
              }}
            >
              <IconBookOpen size={14} />
              <span className="tab-label-full">画面与阅读</span>
              <span className="tab-label-short">阅读</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'audio'}
              className={`settings-tab-btn ${activeTab === 'audio' ? 'is-active' : ''}`}
              onClick={() => {
                audioEngine.playUiSfx('paper');
                setActiveTab('audio');
              }}
            >
              <IconVolume size={14} />
              <span className="tab-label-full">声音</span>
              <span className="tab-label-short">声音</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'saves'}
              className={`settings-tab-btn ${activeTab === 'saves' ? 'is-active' : ''}`}
              onClick={() => {
                audioEngine.playUiSfx('paper');
                setActiveTab('saves');
              }}
            >
              <IconArchive size={14} />
              <span className="tab-label-full">存档</span>
              <span className="tab-label-short">存档</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'model'}
              className={`settings-tab-btn ${activeTab === 'model' ? 'is-active' : ''}`}
              onClick={() => {
                audioEngine.playUiSfx('paper');
                setActiveTab('model');
              }}
            >
              <IconKey size={14} />
              <span className="tab-label-full">AI 线路</span>
              <span className="tab-label-short">线路</span>
            </button>
            {showWriterTab && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'writer'}
                className={`settings-tab-btn ${activeTab === 'writer' ? 'is-active' : ''}`}
                onClick={() => {
                  audioEngine.playUiSfx('paper');
                  setActiveTab('writer');
                }}
              >
                <IconEdit size={14} />
                <span className="tab-label-full">编剧模式</span>
                <span className="tab-label-short">编剧</span>
                {prefs.developerMode && <span className="settings-tab-dot" aria-hidden="true" />}
              </button>
            )}
          </nav>
        </div>

        {/* 1. Model Connection */}
        {activeTab === 'model' && (
        <section className="mac-section">
          <h2 className="mac-section-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <IconKey size={16} />
              模型连接
            </span>
          </h2>
          <div className="mac-group">
            {builtinModel.available && (
              <div className="mac-row">
                <div className="mac-row-info">
                  <span className="mac-row-label">连接方式</span>
                  <span className="mac-row-desc">
                    {modelMode === 'builtin'
                      ? '使用内置线路，无需配置 API Key'
                      : '填写自己的大模型接口与 API Key'}
                  </span>
                </div>
                <div className="segmented-control">
                  <button
                    type="button"
                    className={`segmented-btn ${modelMode === 'builtin' ? 'is-active' : ''}`}
                    onClick={() => {
                      setModelMode('builtin');
                      setTestResult(null);
                      if (!builtinModel.active) {
                        void session.useBuiltinModel();
                      }
                    }}
                  >
                    内置线路
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${modelMode === 'custom' ? 'is-active' : ''}`}
                    onClick={() => {
                      setModelMode('custom');
                      setTestResult(null);
                    }}
                  >
                    自定义 API
                  </button>
                </div>
              </div>
            )}

            {builtinModel.available && modelMode === 'builtin' ? (
              <>
                {builtinModel.profiles.length > 1 && (
                  <div className="mac-row">
                    <div className="mac-row-info">
                      <span className="mac-row-label">选择内置模型</span>
                      <span className="mac-row-desc">点一下即可切换</span>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {builtinModel.profiles.map((prof) => {
                        const isSelected = prof.active;
                        const isBusy = switchingBuiltinId !== null;
                        return (
                          <button
                            key={prof.id}
                            type="button"
                            className={`quick-prompt-chip ${isSelected ? 'is-active' : ''}`}
                            disabled={isBusy}
                            style={
                              isSelected
                                ? {
                                    background: 'var(--pine-accent)',
                                    borderColor: 'var(--pine-accent)',
                                    color: 'var(--pine-accent-ink)'
                                  }
                                : undefined
                            }
                            onClick={() => {
                              if (!isSelected) {
                                void handleSelectBuiltin(prof.id);
                              }
                            }}
                          >
                            {switchingBuiltinId === prof.id ? '切换中…' : prof.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="mac-row">
                  <div className="mac-row-info">
                    <span className="mac-row-label">{builtinModel.label || '内置线路'}</span>
                    {testResult ? (
                      <span
                        className="mac-row-desc"
                        style={{ color: testResult.ok ? 'var(--ink-primary)' : 'var(--cinnabar)' }}
                      >
                        {testResult.message}
                      </span>
                    ) : (
                      <span className="mac-row-desc">
                        {builtinModel.active
                          ? `已就绪${builtinModel.model ? `（${builtinModel.model}）` : ''}，可直接游玩`
                          : '点击右侧按钮启用内置线路'}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {!builtinModel.active && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={switchingBuiltinId !== null}
                        onClick={() => void handleSelectBuiltin()}
                      >
                        {switchingBuiltinId ? '启用中…' : '启用内置模型'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={testing || switchingBuiltinId !== null || !builtinModel.active}
                      onClick={() => void handleTestConnection()}
                    >
                      {testing ? '测试中…' : '测试连接'}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <>
            <div className="mac-row">
              <span className="mac-row-label">常用预设</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`quick-prompt-chip ${
                      baseUrl.includes(new URL(preset.baseUrl).host) ? 'is-active' : ''
                    }`}
                    style={
                      baseUrl.includes(new URL(preset.baseUrl).host)
                        ? {
                            background: 'var(--pine-accent)',
                            borderColor: 'var(--pine-accent)',
                            color: 'var(--pine-accent-ink)'
                          }
                        : undefined
                    }
                    onClick={() => applyPreset(preset)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {savedProfiles.length > 0 && (
              <div className="mac-row">
                <span className="mac-row-label">已保存配置</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {savedProfiles.map((prof) => {
                    const isCurrent =
                      prof.provider === provider &&
                      prof.base_url === baseUrl.trim() &&
                      prof.model_id === modelId.trim();
                    return (
                      <span
                        key={prof.id}
                        className={`saved-profile-chip ${isCurrent ? 'is-current' : ''}`}
                      >
                        <button
                          type="button"
                          className="saved-profile-chip-btn"
                          onClick={() => void applySavedProfile(prof)}
                          title={`${prof.base_url} · ${prof.model_id}`}
                        >
                          {prof.label}
                        </button>
                        <button
                          type="button"
                          className="saved-profile-chip-del"
                          onClick={() => removeSavedProfile(prof.id)}
                          aria-label={`移除配置 ${prof.label}`}
                        >
                          <IconClose size={11} />
                        </button>
                      </span>
                    );
                  })}
                </div>
                {profileHostHint && (
                  <span className="mac-row-desc" style={{ width: '100%', color: 'var(--cinnabar)' }}>
                    {profileHostHint}
                  </span>
                )}
              </div>
            )}

            <div className="form-grid-2">
              <div className="form-field">
                <label className="form-label" htmlFor="api-provider">
                  协议
                </label>
                <select
                  id="api-provider"
                  className="mac-input"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ModelProviderKind)}
                >
                  <option value="openai_compatible">OpenAI 兼容</option>
                  <option value="gemini">Gemini</option>
                  <option value="anthropic">Claude</option>
                </select>
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="api-base-url">
                  接口地址
                </label>
                <input
                  id="api-base-url"
                  className="mac-input"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>

              <div className="form-field span-2">
                <label className="form-label" htmlFor="api-secret">
                  API Key（{modelConfig?.has_api_key ? '已保存' : '未填写'}）
                </label>
                <input
                  id="api-secret"
                  type="password"
                  className="mac-input"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={modelConfig?.has_api_key ? '留空保持不变' : 'sk-...'}
                  autoComplete="off"
                />
              </div>

              <div className="form-field span-2">
                <label className="form-label" htmlFor="api-model">
                  模型{modelsNotice ? ` · ${modelsNotice}` : ''}
                </label>
                <div className="model-input-row">
                  <input
                    id="api-model"
                    className="mac-input"
                    value={modelId}
                    onChange={(e) => setModelId(e.target.value)}
                    placeholder="拉取后选择，或手动输入模型名"
                  />
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ flexShrink: 0 }}
                    disabled={fetchingModels}
                    onClick={() => void handleFetchModels()}
                  >
                    <IconRefresh size={14} />
                    <span>{fetchingModels ? '拉取中…' : '拉取模型'}</span>
                  </button>
                  {fetchedModels.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-subtle"
                      style={{ flexShrink: 0 }}
                      onClick={() => setModelsOpen((o) => !o)}
                    >
                      {modelsOpen ? '收起' : '选择'}
                    </button>
                  )}
                </div>

                {modelsOpen && fetchedModels.length > 0 && (
                  <div className="model-picker-panel">
                    <div className="model-picker-head">
                      <input
                        type="text"
                        className="model-picker-search"
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                        placeholder="搜索模型名…"
                        aria-label="搜索模型"
                      />
                      <span className="model-picker-count tabular">
                        {filteredModels.length} / {fetchedModels.length}
                      </span>
                    </div>
                    <div className="model-picker-list mac-scroll" role="listbox" aria-label="可用模型列表">
                      {filteredModels.length === 0 ? (
                        <div style={{ padding: '14px 10px', fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                          未匹配到模型，可直接在上方手动输入。
                        </div>
                      ) : (
                        filteredModels.map((opt) => {
                          const selected = opt.id === modelId;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              className={`model-picker-item ${selected ? 'is-selected' : ''}`}
                              onClick={() => {
                                setModelId(opt.id);
                                setModelsOpen(false);
                              }}
                            >
                              <span>{opt.id}</span>
                              {opt.label && <span className="model-picker-item-sub">{opt.label}</span>}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <details style={{ borderTop: '1px solid var(--hairline)' }}>
              <summary
                className="settings-disclosure-summary"
                style={{ padding: '11px 18px', fontSize: 12.5 }}
              >
                <span>
                  高级选项 · 超时 {timeoutSeconds} 秒
                  {extractorModelId.trim() ? ' · 已配辅助模型' : ''}
                </span>
              </summary>
              <div style={{ padding: '4px 18px 8px' }}>
                <div className="form-field">
                  <label className="form-label" htmlFor="api-extractor-model">
                    辅助模型（选填）
                  </label>
                  <input
                    id="api-extractor-model"
                    type="text"
                    className="mac-input"
                    value={extractorModelId}
                    onChange={(e) => setExtractorModelId(e.target.value)}
                    placeholder="留空则全用主模型（如 glm-4.7-flash / gpt-4o-mini）"
                    autoComplete="off"
                  />
                  <span className="mac-row-desc" style={{ marginTop: 4 }}>
                    填一个更轻的模型负责后台状态整理，能加快回复速度、省些费用；下面留空则共用主接口，填写则走单独线路。
                  </span>
                </div>
                {extractorModelId.trim() && (
                  <div className="form-grid-2" style={{ marginTop: 8 }}>
                    <div className="form-field">
                      <label className="form-label" htmlFor="api-extractor-provider">
                        辅助接口协议
                      </label>
                      <select
                        id="api-extractor-provider"
                        className="mac-input"
                        value={extractorProvider}
                        onChange={(e) => setExtractorProvider(e.target.value as ModelProviderKind)}
                      >
                        <option value="openai_compatible">OpenAI 兼容</option>
                        <option value="anthropic">Claude</option>
                        <option value="gemini">Gemini</option>
                      </select>
                    </div>
                    <div className="form-field">
                      <label className="form-label" htmlFor="api-extractor-key">
                        辅助 API Key（{modelConfig?.has_extractor_api_key ? '已保存，留空不变' : '跨站必填'}）
                      </label>
                      <input
                        id="api-extractor-key"
                        type="password"
                        className="mac-input"
                        value={extractorApiKeyInput}
                        onChange={(e) => setExtractorApiKeyInput(e.target.value)}
                        placeholder={
                          modelConfig?.has_extractor_api_key
                            ? '留空保持不变'
                            : '换了接口站才需要填'
                        }
                        autoComplete="off"
                      />
                    </div>
                    <div className="form-field" style={{ gridColumn: '1 / -1' }}>
                      <label className="form-label" htmlFor="api-extractor-base-url">
                        辅助接口地址（留空则共用主接口）
                      </label>
                      <input
                        id="api-extractor-base-url"
                        type="text"
                        className="mac-input"
                        value={extractorBaseUrl}
                        onChange={(e) => setExtractorBaseUrl(e.target.value)}
                        placeholder="留空共用主接口，如 https://open.bigmodel.cn/api/paas/v4"
                        autoComplete="off"
                      />
                    </div>
                  </div>
                )}
              </div>
              <div className="form-grid-2" style={{ paddingTop: 4 }}>
                <div className="form-field">
                  <label className="form-label tabular" htmlFor="api-timeout">
                    超时（秒）
                  </label>
                  <input
                    id="api-timeout"
                    type="number"
                    min={15}
                    max={180}
                    className="mac-input"
                    value={timeoutSeconds}
                    onChange={(e) =>
                      setTimeoutSeconds(Math.max(15, Math.min(180, Number(e.target.value) || 45)))
                    }
                  />
                </div>
              </div>
            </details>

            <div className="mac-row">
              <div className="mac-row-info">
                {testResult ? (
                  <span
                    className="mac-row-desc"
                    style={{ color: testResult.ok ? 'var(--ink-primary)' : 'var(--cinnabar)' }}
                  >
                    {testResult.message}
                  </span>
                ) : (
                  <span className="mac-row-desc">API Key 只保存在本机，不会上传。</span>
                )}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {modelConfig?.has_api_key && (
                  <button type="button" className="btn btn-subtle" onClick={() => void handleClearKey()}>
                    清除
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={testing}
                  onClick={() => void handleTestConnection()}
                >
                  {testing ? '测试中…' : '测试连接'}
                </button>
                <button type="button" className="btn btn-primary" onClick={() => void handleSaveApi()}>
                  保存
                </button>
              </div>
            </div>
              </>
            )}

            {builtinModel.preserved && (
              <div className="mac-row">
                <div className="mac-row-info">
                  <span className="mac-row-label">本机保留的内测线路</span>
                  <span className="mac-row-desc">
                    {builtinModel.source === 'preserved'
                      ? '当前正通过系统安全存储加载本机保留的内测线路，后续更新仍会自动沿用。'
                      : '本机存有一份加密保留的内测线路缓存，可按需清除，不影响自定义 API 与存档。'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-subtle"
                  onClick={() => setClearPreservedOpen(true)}
                >
                  清除保留线路
                </button>
              </div>
            )}
          </div>
        </section>
        )}

        {/* 2. Reading & UI Scale */}
        {activeTab === 'appearance' && (
        <section className="mac-section">
          <h2 className="mac-section-title">画面与阅读</h2>
          <div className="mac-group">
            <div className="mac-row">
              <span className="mac-row-label">主题</span>
              <div className="segmented-control" role="radiogroup" aria-label="主题">
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.theme === 'paper'}
                  className={`segmented-btn ${prefs.theme === 'paper' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ theme: 'paper' })}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconSun size={13} />
                    宣纸
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.theme === 'ink'}
                  className={`segmented-btn ${prefs.theme === 'ink' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ theme: 'ink' })}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <IconMoon size={13} />
                    墨卷
                  </span>
                </button>
              </div>
            </div>

            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">界面大小</span>
                <span className="mac-row-desc">只调菜单和按钮大小，不影响正文</span>
              </div>
              <div className="segmented-control" role="tablist" aria-label="界面大小">
                {UI_SCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    role="tab"
                    aria-selected={prefs.uiScale === opt.key}
                    className={`segmented-btn ${prefs.uiScale === opt.key ? 'is-active' : ''}`}
                    onClick={() => updatePrefs({ uiScale: opt.key })}
                    title={`界面缩放 ${opt.pct}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mac-row">
              <span className="mac-row-label">正文字体</span>
              <div className="segmented-control" role="tablist" aria-label="正文字体">
                <button
                  type="button"
                  role="tab"
                  aria-selected={prefs.readerFont === 'serif'}
                  className={`segmented-btn ${prefs.readerFont === 'serif' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ readerFont: 'serif' })}
                >
                  宋体
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={prefs.readerFont === 'kai'}
                  className={`segmented-btn ${prefs.readerFont === 'kai' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ readerFont: 'kai' })}
                >
                  楷体
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={prefs.readerFont === 'sans'}
                  className={`segmented-btn ${prefs.readerFont === 'sans' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ readerFont: 'sans' })}
                >
                  黑体
                </button>
              </div>
            </div>

            <div className="mac-row">
              <span className="mac-row-label tabular">正文字号 · {prefs.fontSizePx}px</span>
              <input
                type="range"
                className="brass-slider"
                min={15}
                max={22}
                step={0.5}
                value={prefs.fontSizePx}
                style={{ '--slider-fill': `${((prefs.fontSizePx - 15) / 7) * 100}%` } as React.CSSProperties}
                onChange={(e) => updatePrefs({ fontSizePx: Number(e.target.value) })}
                aria-label="正文字号"
              />
            </div>

            <div className="mac-row">
              <span className="mac-row-label tabular">正文行距 · {prefs.lineHeight.toFixed(2)}</span>
              <input
                type="range"
                className="brass-slider"
                min={1.65}
                max={2.15}
                step={0.05}
                value={prefs.lineHeight}
                style={{ '--slider-fill': `${((prefs.lineHeight - 1.65) / 0.5) * 100}%` } as React.CSSProperties}
                onChange={(e) => updatePrefs({ lineHeight: Number(e.target.value) })}
                aria-label="正文行距"
              />
            </div>

            <div className="reader-preview-box" aria-label="界面与正文实时预览">
              <div className="settings-ui-preview-strip">
                <span className="settings-ui-preview-chip">偏院门边 · 顺治六年三月十二</span>
                <span className="settings-ui-preview-btn">行动</span>
                <span className="settings-ui-preview-btn is-muted">场外</span>
              </div>
              <p className="reader-preview-prose">
                永定门外暮色渐沉，残雪压在城砖缝里，风过处卷起一阵干冷的灰尘。
              </p>
              <p className="reader-preview-dialogue">「客官若要进城，还请往后头排队。」</p>
            </div>

            <div className="mac-row">
              <span className="mac-row-label">文字显示</span>
              <div className="segmented-control" role="radiogroup" aria-label="文字显示">
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.typewriterReveal}
                  className={`segmented-btn ${prefs.typewriterReveal ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ typewriterReveal: true })}
                >
                  逐段出现
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!prefs.typewriterReveal}
                  className={`segmented-btn ${!prefs.typewriterReveal ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ typewriterReveal: false })}
                >
                  直接显示
                </button>
              </div>
            </div>

            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">切场过场</span>
                <span className="mac-row-desc">换地点或过夜时显示转场，点一下可跳过</span>
              </div>
              <div className="segmented-control" role="radiogroup" aria-label="切场过场">
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.sceneTransition}
                  className={`segmented-btn ${prefs.sceneTransition ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ sceneTransition: true })}
                >
                  开启
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!prefs.sceneTransition}
                  className={`segmented-btn ${!prefs.sceneTransition ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ sceneTransition: false })}
                >
                  关闭
                </button>
              </div>
            </div>

            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">动画效果</span>
                <span className="mac-row-desc">
                  {session.effectiveReducedMotion
                    ? '已关闭飘雪与大部分过渡动画'
                    : '正常显示飘雪与过渡动画'}
                </span>
              </div>
              <div className="segmented-control" role="radiogroup" aria-label="动画效果">
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.motionPreference === 'system'}
                  className={`segmented-btn ${prefs.motionPreference === 'system' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ motionPreference: 'system' })}
                >
                  跟随系统
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.motionPreference === 'full'}
                  className={`segmented-btn ${prefs.motionPreference === 'full' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ motionPreference: 'full' })}
                >
                  正常
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.motionPreference === 'reduced'}
                  className={`segmented-btn ${prefs.motionPreference === 'reduced' ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ motionPreference: 'reduced' })}
                >
                  减弱
                </button>
              </div>
            </div>
          </div>
        </section>
        )}

        {/* 3. Audio & Soundscape */}
        {activeTab === 'audio' && (
        <section className="mac-section">
          <h2 className="mac-section-title">声音</h2>
          <div className="mac-group">
            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">
                  当前配乐 · {currentBgm.title || '早春静雪'}
                </span>
                <span className="mac-row-desc">
                  {audioActive ? '随场景自动切换配乐与环境音' : '当前已静音'}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className={`btn ${audioActive ? 'btn-ghost' : 'btn-primary'}`}
                  onClick={() => void handleToggleAuditionBgm()}
                >
                  {audioActive ? <IconMute size={14} /> : <IconMusic size={14} />}
                  <span>{audioActive ? '静音' : '试听配乐'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-subtle"
                  onClick={() => void handleAuditionSfx()}
                >
                  <span>试听音效</span>
                </button>
              </div>
            </div>

            <div className="mac-row">
              <span className="mac-row-label tabular">
                总音量 ·{' '}
                {prefs.audioMuted || !session.audioPlaying
                  ? '静音'
                  : `${Math.round(prefs.audioVolume * 100)}%`}
              </span>
              <input
                type="range"
                className="brass-slider"
                min={0}
                max={1}
                step={0.05}
                value={prefs.audioMuted || !session.audioPlaying ? 0 : prefs.audioVolume}
                style={
                  {
                    '--slider-fill': `${(prefs.audioMuted || !session.audioPlaying ? 0 : prefs.audioVolume) * 100}%`
                  } as React.CSSProperties
                }
                onChange={(e) => {
                  const val = Number(e.target.value);
                  void session.setAudioVolumeFromSettings(val);
                }}
                aria-label="音频总音量"
              />
            </div>

            <div className="mac-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
              <span className="mac-row-desc">分项音量</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  <span className="tabular">配乐 · {Math.round(prefs.audioBgmVolume * 100)}%</span>
                  <input
                    type="range"
                    className="brass-slider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={prefs.audioBgmVolume}
                    style={{ '--slider-fill': `${prefs.audioBgmVolume * 100}%` } as React.CSSProperties}
                    onChange={(e) => updatePrefs({ audioBgmVolume: Number(e.target.value) })}
                    aria-label="配乐音量"
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  <span className="tabular">环境 · {Math.round(prefs.audioAmbienceVolume * 100)}%</span>
                  <input
                    type="range"
                    className="brass-slider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={prefs.audioAmbienceVolume}
                    style={{ '--slider-fill': `${prefs.audioAmbienceVolume * 100}%` } as React.CSSProperties}
                    onChange={(e) => updatePrefs({ audioAmbienceVolume: Number(e.target.value) })}
                    aria-label="环境声音量"
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                  <span className="tabular">音效 · {Math.round(prefs.audioSfxVolume * 100)}%</span>
                  <input
                    type="range"
                    className="brass-slider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={prefs.audioSfxVolume}
                    style={{ '--slider-fill': `${prefs.audioSfxVolume * 100}%` } as React.CSSProperties}
                    onChange={(e) => updatePrefs({ audioSfxVolume: Number(e.target.value) })}
                    aria-label="界面与检定音效音量"
                  />
                </label>
              </div>
            </div>
          </div>
        </section>
        )}

        {/* 4. Save Backup & Feedback Logs */}
        {activeTab === 'saves' && (
        <>
        <section className="mac-section">
          <h2 className="mac-section-title">存档与备份</h2>
          <div className="mac-group">
            <div className="mac-row">
              <div className="mac-row-info">
                <label className="mac-row-label" htmlFor="archive-passphrase">
                  导出密码（选填）
                </label>
                <span className="mac-row-desc">跨设备传档时设置，两头填一样的即可</span>
              </div>
              <input
                id="archive-passphrase"
                type="password"
                className="mac-input"
                style={{ maxWidth: 220 }}
                value={archivePassphrase}
                onChange={(e) => setArchivePassphrase(e.target.value)}
                placeholder="不加密可留空"
                autoComplete="off"
              />
            </div>

            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">导入 / 导出</span>
                <span className="mac-row-desc">导入会新建一份存档，不会覆盖当前进度</span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {desktop?.files && (
                  <button
                    type="button"
                    className="btn btn-subtle"
                    onClick={() => void desktop.files?.openDataFolder()}
                  >
                    <IconFolder size={14} />
                    <span>打开目录</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={!session.snapshot}
                  onClick={() => void handleDownloadArchive()}
                >
                  <IconDownload size={14} />
                  <span>导出存档</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => void handleImportClick()}
                >
                  <IconUpload size={14} />
                  <span>导入存档</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleArchiveFileSelected(e)}
                />
              </div>
            </div>

            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">反馈日志</span>
                <span className="mac-row-desc">
                  遇到卡死或报错时导出发给作者排查（不含 API Key）
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={exportingLog}
                  onClick={() => void handleExportDiagnosticLog('md')}
                >
                  <IconDownload size={14} />
                  <span>{exportingLog ? '整理中…' : '导出日志 (.md)'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-subtle"
                  disabled={exportingLog}
                  onClick={() => void handleExportDiagnosticLog('json')}
                >
                  <span>导出 JSON</span>
                </button>
                {canShareTextNatively() && (
                  <button
                    type="button"
                    className="btn btn-subtle"
                    disabled={exportingLog}
                    onClick={() => void handleShareDiagnosticLog()}
                  >
                    <span>分享日志</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* 4. Keyboard Shortcuts Reference (Desktop-only convenience, hidden on mobile screens) */}
        <details className="mac-section hide-on-mobile">
          <summary className="settings-disclosure-summary">
            <span>桌面快捷键</span>
          </summary>

          <div className="mac-group" style={{ marginTop: 10 }}>
            <div className="shortcut-grid">
              <div className="shortcut-item">
                <span>打开 / 收起菜单</span>
                <kbd className="shortcut-kbd">Esc</kbd>
              </div>
              <div className="shortcut-item">
                <span>点选行动建议</span>
                <kbd className="shortcut-kbd">1 – 3</kbd>
              </div>
              <div className="shortcut-item">
                <span>收起 / 展开左侧立绘</span>
                <kbd className="shortcut-kbd">{isMacShortcut ? '⌘ + B' : 'Ctrl + B'}</kbd>
              </div>
              <div className="shortcut-item">
                <span>查看方知宥近况</span>
                <kbd className="shortcut-kbd">{isMacShortcut ? '⌘ + I' : 'Ctrl + I'}</kbd>
              </div>
              <div className="shortcut-item">
                <span>切换宣纸 / 墨卷主题</span>
                <kbd className="shortcut-kbd">{isMacShortcut ? '⌘ + T' : 'Ctrl + T'}</kbd>
              </div>
            </div>
          </div>
        </details>
        </>
        )}

        {/* 5. Writer Mode (unlocked via 5x version tap or active developerMode) */}
        {activeTab === 'writer' && showWriterTab && (
        <>
        <section className="mac-section">
          <h2 className="mac-section-title">编剧模式</h2>
          <div className="mac-group">
            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">启用编剧工具</span>
                <span className="mac-row-desc">
                  开启后，游戏顶部会显示编剧快捷条，画廊可预览全部 {PUBLIC_CG_CATALOG.length} 张画卷，支持边玩边改稿
                </span>
              </div>
              <div className="segmented-control" role="radiogroup" aria-label="启用编剧工具">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!prefs.developerMode}
                  className={`segmented-btn ${!prefs.developerMode ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ developerMode: false })}
                >
                  关闭
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={prefs.developerMode}
                  className={`segmented-btn ${prefs.developerMode ? 'is-active' : ''}`}
                  onClick={() => updatePrefs({ developerMode: true })}
                >
                  开启
                </button>
              </div>
            </div>
          </div>

          {prefs.developerMode && <WriterWorkbenchPanel session={session} />}
        </section>

        {/* 6. Dev-only debug options (hidden in packaged player/beta builds) */}
        {showDevDebugSection && (
        <details className="mac-section">
          <summary className="settings-disclosure-summary">
            <span>开发调试</span>
          </summary>

          <div className="mac-group" style={{ marginTop: 10 }}>
            <div className="mac-row">
              <div className="mac-row-info">
                <span className="mac-row-label">运行模式</span>
                <span className="mac-row-desc">
                  {isRealEngine
                    ? `本地存档引擎 · ${session.sqliteFileHint ?? 'SQLite'}`
                    : '离线演示模式（无需 API Key）'}
                </span>
              </div>
              <div className="segmented-control">
                <button
                  type="button"
                  className={`segmented-btn ${isRealEngine ? 'is-active' : ''}`}
                  disabled={!session.realEngineAvailable || session.busy}
                  onClick={() => void session.switchEngineKind('real_local_engine')}
                >
                  本地引擎
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${!isRealEngine ? 'is-active' : ''}`}
                  disabled={session.busy}
                  onClick={() => void session.switchEngineKind('demo_fixture')}
                >
                  离线演示
                </button>
              </div>
            </div>

            {import.meta.env.DEV && !isRealEngine && (
              <div className="mac-row">
                <span className="mac-row-label">故障测试</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={!session.snapshot}
                    onClick={() => {
                      session.triggerExternalConflictDemo();
                      session.setSection('play');
                    }}
                  >
                    模拟版本冲突
                  </button>
                  <button
                    type="button"
                    className={`btn ${faultState.disconnectNextCommand ? 'btn-cinnabar' : 'btn-ghost'}`}
                    onClick={() => {
                      setFaultState(
                        faultCtrl.setFaultState({
                          disconnectNextCommand: !faultState.disconnectNextCommand
                        })
                      );
                    }}
                  >
                    {faultState.disconnectNextCommand ? '已开启断线模拟' : '模拟断线'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </details>
        )}
        </>
        )}

        {updater && updater.state.supported && (
          <section className="mac-section">
            <h2 className="mac-section-title">版本更新</h2>
            <div className="mac-group">
              <div className="mac-row">
                <div className="mac-row-info">
                  <span className="mac-row-label tabular">
                    软件更新 · v{updater.state.currentVersion}
                  </span>
                  <span
                    className="mac-row-desc"
                    style={
                      updater.state.status === 'error'
                        ? { color: 'var(--cinnabar)' }
                        : undefined
                    }
                  >
                    {updater.state.status === 'checking' || updater.checkingManually
                      ? '正在检查官方正式版更新…'
                      : updater.state.available
                        ? `发现新版本 v${updater.state.available.version}，可点击右侧查看详情与更新。`
                        : updater.state.status === 'up_to_date'
                          ? '当前已是官方最新版本。'
                          : updater.state.status === 'error'
                            ? updater.state.error || '无法连接更新服务，请稍后重试。'
                            : '启动封面页会自动检查，也可随时手动检查官方正式版更新。'}
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {updater.state.available && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => updater.openDialog()}
                    >
                      <IconDownload size={14} />
                      <span className="tabular">查看 v{updater.state.available.version}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={
                      updater.checkingManually ||
                      updater.state.status === 'checking' ||
                      updater.state.status === 'downloading' ||
                      updater.state.status === 'patching' ||
                      updater.state.status === 'verifying' ||
                      updater.state.status === 'applying'
                    }
                    onClick={() => void updater.checkManually()}
                  >
                    <IconRefresh size={14} />
                    <span>
                      {updater.checkingManually || updater.state.status === 'checking'
                        ? '检查中…'
                        : '检查更新'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        <div
          className="tabular settings-version-footer"
          onClick={handleVersionTap}
        >
          哀鸿 · 雪落无声 v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.9.4'} · 剧本 {session.snapshot?.story_version || STORY_VERSION}
        </div>
      </div>

      <ConfirmDialog
        open={clearPreservedOpen}
        onOpenChange={setClearPreservedOpen}
        title="清除本机保留的内测线路？"
        description="清除后会删除本机加密保存的内测线路列表；仅会清除经本机核验确属该内测列表的对应密钥，你自行填写的自定义 API、密钥与本地存档均会保留。"
        confirmLabel="确认清除"
        tone="danger"
        onConfirm={async () => {
          const res = await session.clearPreservedBuiltinModel();
          if (res.ok && !res.builtinAvailable) {
            setModelMode('custom');
          }
          return res.ok;
        }}
      />
    </div>
  );
}
