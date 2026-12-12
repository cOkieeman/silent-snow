import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getDemoFaultController,
  getRuntimeAdapter,
  getSavedEnginePreference,
  probeLocalEngineHost,
  setActiveEngineKind,
  type EngineBackendKind
} from '../api/adapter';
import { loadPublicAssetManifest, type PublicAssetManifest } from '../contracts/assetManifest';
import type {
  BranchSummary,
  BuiltinModelStatus,
  CampaignSummary,
  CgExposureReceipt,
  CommandType,
  CreateCampaignRequest,
  GameRuntimePort,
  GenerationStage,
  ListModelsInput,
  PlayerCommand,
  PlayerSnapshot,
  PresentationCue,
  PublicModelConfig,
  RuntimeErrorPayload,
  SaveModelConfigInput,
  SpecialtyKey,
  StoryBlock
} from '../contracts/public';
import {
  resolveEffectiveReducedMotion,
  useSystemReducedMotion,
  type MotionPreference
} from '../design/motion';
import { getPlatformInfo, subscribeAppLifecycle } from '../platform/bridge';
import {
  buildFullDiagnosticReport,
  fetchHostSqliteDiagnostics,
  formatDiagnosticMarkdown,
  recordDiagnosticEvent
} from '../platform/diagnosticLog';
import { resolveSceneBgmAsset } from '../presentation/AudioBar';
import { audioEngine } from '../presentation/audioEngine';
import { submissionType } from '../play/composerRules';
import { usePresentationDirector } from '../presentation/director';

export type NavSection = 'title' | 'play' | 'archive' | 'settings';
export type ThemeMode = 'paper' | 'ink';
export type ReaderFontStyle = 'serif' | 'kai' | 'sans';
export type UiScalePreset = 'compact' | 'standard' | 'large' | 'xlarge';

export const UI_SCALE_FACTORS: Record<UiScalePreset, number> = {
  compact: 0.92,
  standard: 1,
  large: 1.12,
  xlarge: 1.24
};

export interface PendingUserInput {
  mode: 'action' | 'ooc';
  text: string;
  startedAt: number;
}

export interface UiPreferences {
  theme: ThemeMode;
  readerFont: ReaderFontStyle;
  uiScale: UiScalePreset;
  fontSizePx: number;
  lineHeight: number;
  reducedMotion: boolean;
  motionPreference: MotionPreference;
  sceneTransition: boolean;
  typewriterReveal: boolean;
  audioMuted: boolean;
  audioVolume: number;
  audioBgmVolume: number;
  audioAmbienceVolume: number;
  audioSfxVolume: number;
  stageVisibleDesktop: boolean;
  desktopStageWidthPx: number;
  developerMode: boolean;
}

const PREFS_KEY = 'xueluo_ui_prefs_v1';
const DRAFT_KEY_PREFIX = 'xueluo_draft_v1_';
const PENDING_EXPOSURE_KEY = 'xueluo_pending_cg_exposures_v1';

const DEFAULT_PREFS: UiPreferences = {
  theme: 'paper',
  readerFont: 'serif',
  uiScale: 'standard',
  fontSizePx: 17.5,
  lineHeight: 1.88,
  reducedMotion: false,
  motionPreference: 'system',
  sceneTransition: true,
  typewriterReveal: false,
  audioMuted: false,
  audioVolume: 0.55,
  audioBgmVolume: 1,
  audioAmbienceVolume: 0.8,
  audioSfxVolume: 0.9,
  stageVisibleDesktop: true,
  desktopStageWidthPx: 0,
  developerMode: false
};

function loadPrefs(): UiPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    const merged: UiPreferences = { ...DEFAULT_PREFS, ...parsed };
    if (!parsed.motionPreference && parsed.reducedMotion === true) {
      merged.motionPreference = 'reduced';
    }
    return merged;
  } catch {
    return DEFAULT_PREFS;
  }
}

function makeOpId(): string {
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function useGameSession() {
  const platform = useRef(getPlatformInfo()).current;

  const [engineKind, setEngineKind] = useState<EngineBackendKind>('demo_fixture');
  const [realEngineAvailable, setRealEngineAvailable] = useState(false);
  const [sqliteFileHint, setSqliteFileHint] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<GameRuntimePort>(() =>
    getRuntimeAdapter('demo_fixture')
  );

  const [section, setSection] = useState<NavSection>('title');
  const [manifest, setManifest] = useState<PublicAssetManifest | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [snapshot, setSnapshot] = useState<PlayerSnapshot | null>(null);
  const [blocks, setBlocks] = useState<StoryBlock[]>([]);
  const [cues, setCues] = useState<PresentationCue[]>([]);
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const [modelConfig, setModelConfig] = useState<PublicModelConfig | null>(null);
  const [builtinModel, setBuiltinModel] = useState<BuiltinModelStatus>({
    available: false,
    label: '',
    provider: null,
    model: null,
    active: false,
    active_id: null,
    profiles: []
  });

  const [prefs, setPrefs] = useState<UiPreferences>(loadPrefs);
  const systemPrefersReduced = useSystemReducedMotion();
  const effectiveReducedMotion = resolveEffectiveReducedMotion(
    prefs.motionPreference,
    prefs.reducedMotion,
    systemPrefersReduced
  );
  const [drafts, setDrafts] = useState({ action: '', ooc: '' });
  const [modelSettingsRequest, setModelSettingsRequest] = useState(0);
  const openModelSettings = useCallback(() => {
    setModelSettingsRequest(n => n + 1);
    setSection('settings');
  }, []);
  const [selectedMode, setComposerMode] = useState<'action' | 'ooc'>('action');
  const isIntro = Boolean(snapshot?.intro_pending || snapshot?.allowed_commands.includes('confirm_intro'));
  const composerMode = isIntro ? 'ooc' : selectedMode;
  const draft = drafts[composerMode];
  const draftKey = snapshot ? DRAFT_KEY_PREFIX + snapshot.campaign_id + '_' + snapshot.branch_id : '';
  const [busy, setBusy] = useState(false);
  const [generatingTurnId, setGeneratingTurnId] = useState<string | null>(null);
  const [generationStage, setGenerationStage] = useState<GenerationStage | null>(null);
  const [pendingUserInput, setPendingUserInput] = useState<PendingUserInput | null>(null);
  const [errorBanner, setErrorBanner] = useState<RuntimeErrorPayload | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [galleryCgAssetId, setGalleryCgAssetId] = useState<string | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [composerFocusSeq, setComposerFocusSeq] = useState(0);

  const lastRetryableCmdRef = useRef<PlayerCommand | null>(null);
  const lastSubmittedInputRef = useRef<{
    campaignId: string;
    branchId: string;
    mode: 'action' | 'ooc';
    text: string;
  } | null>(null);
  const submittedDraftRef = useRef<{
    key: string;
    turn: string;
    mode: 'action' | 'ooc';
    text: string;
  } | null>(null);
  const pendingBranchSeedRef = useRef<string | null>(null);
  const refreshSeqRef = useRef(0);
  const recordCgExposureRef = useRef<(cue: PresentationCue) => Promise<void>>(async () => undefined);

  const activeRouteKey = snapshot ? `${snapshot.campaign_id}:${snapshot.branch_id}` : '';
  const director = usePresentationDirector({
    routeKey: activeRouteKey,
    manifest,
    blocks,
    onRecordCgExposure: (cue) => recordCgExposureRef.current(cue)
  });
  const {
    activeCgCue,
    setActiveCgCue,
    seedHistoricalCues,
    enqueueApprovedCues,
    handleReadingSignal,
    markCgDisplayed,
    dismissActiveCg,
    resetAll: resetDirector
  } = director;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 3600);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  // Apply theme, typography, UI scale & unified reduced-motion CSS vars cleanly
  useEffect(() => {
    const root = document.documentElement;
    const scaleFactor = UI_SCALE_FACTORS[prefs.uiScale] ?? 1;
    root.setAttribute('data-theme', prefs.theme);
    root.setAttribute('data-reader-font', prefs.readerFont);
    root.setAttribute('data-ui-scale', prefs.uiScale);
    root.setAttribute('data-reduced-motion', String(effectiveReducedMotion));
    root.style.setProperty('--ui-scale', String(scaleFactor));
    // Compensate html zoom so novel prose fontSizePx stays completely independent of UI scale
    root.style.setProperty('--reader-font-size', `${(prefs.fontSizePx / scaleFactor).toFixed(2)}px`);
    root.style.setProperty('--reader-line-height', String(prefs.lineHeight));
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', prefs.theme === 'paper' ? '#F5F1E8' : '#121C16');
    }
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore
    }
  }, [prefs, effectiveReducedMotion]);

  const updatePrefs = useCallback((patch: Partial<UiPreferences>) => {
    setPrefs((prev) => {
      const next: UiPreferences = { ...prev, ...patch };
      if (patch.motionPreference !== undefined) {
        next.reducedMotion = patch.motionPreference === 'reduced';
      } else if (patch.reducedMotion !== undefined) {
        next.motionPreference = patch.reducedMotion ? 'reduced' : 'full';
      }
      return next;
    });
  }, []);

  // Load saved draft for active campaign/branch (honor pending backtrack seed before falling back to saved draft)
  useEffect(() => {
    if (
      lastRetryableCmdRef.current &&
      (!snapshot ||
        lastRetryableCmdRef.current.campaign_id !== snapshot.campaign_id ||
        lastRetryableCmdRef.current.branch_id !== snapshot.branch_id)
    ) {
      lastRetryableCmdRef.current = null;
    }
    setComposerMode('action');
    const seed = pendingBranchSeedRef.current;
    pendingBranchSeedRef.current = null;
    let action = seed ?? '';
    let ooc = '';
    if (draftKey) {
      try {
        action = seed ?? localStorage.getItem(draftKey) ?? '';
        const oldOoc = localStorage.getItem(draftKey + '_ooc');
        // An older build kept prelude questions in its only draft slot.
        if (seed === null && snapshot?.intro_pending && oldOoc === null && action) {
          ooc = action;
          localStorage.setItem(draftKey + '_ooc', ooc);
          localStorage.removeItem(draftKey);
          action = '';
        } else {
          ooc = oldOoc ?? '';
          if (seed !== null) localStorage.setItem(draftKey, seed);
        }
      } catch {
        // The in-memory drafts remain usable without Web Storage.
      }
    }
    setDrafts({ action, ooc });
  }, [draftKey]);

  const updateDraft = useCallback(
    (next: string, mode: 'action' | 'ooc' = composerMode) => {
      setDrafts(prev => ({ ...prev, [mode]: next }));
      if (!draftKey) return;
      try {
        localStorage.setItem(draftKey + (mode === 'ooc' ? '_ooc' : ''), next);
      } catch {
        // Editing must still work when persistence is unavailable.
      }
    },
    [draftKey, composerMode]
  );

  // Acceptance only queues a job. Keep its draft until an answer actually arrives.
  useEffect(() => {
    const sent = submittedDraftRef.current;
    if (!sent || busy || !snapshot || generatingTurnId) return;
    if (sent.key !== draftKey) {
      submittedDraftRef.current = null;
      return;
    }
    if (sent.turn !== snapshot.current_turn_id ||
        snapshot.turn_phase === 'accepted' || snapshot.turn_phase === 'generating' ||
        snapshot.turn_phase === 'decision_locked_pending_narration') return;
    if (snapshot.turn_phase === 'failed' || snapshot.turn_phase === 'stopped') {
      // A retry keeps its turn id. Never replace newer edits when it finishes.
      return;
    }
    submittedDraftRef.current = null;
    if (drafts[sent.mode].trim() === sent.text) updateDraft('', sent.mode);
    if (sent.mode === 'ooc') setComposerMode('action');
  }, [snapshot, busy, generatingTurnId, draftKey, drafts, updateDraft]);

  const flushPendingExposures = useCallback(
    async (rt: GameRuntimePort, campaignId: string) => {
      try {
        const raw = localStorage.getItem(PENDING_EXPOSURE_KEY);
        if (!raw) return;
        const queue = JSON.parse(raw) as Array<{ campaignId: string; receipt: CgExposureReceipt }>;
        const remaining: typeof queue = [];
        for (const item of queue) {
          if (item.campaignId !== campaignId) {
            remaining.push(item);
            continue;
          }
          try {
            await rt.recordCgExposure(item.campaignId, item.receipt);
          } catch {
            remaining.push(item);
          }
        }
        localStorage.setItem(PENDING_EXPOSURE_KEY, JSON.stringify(remaining));
      } catch {
        // ignore
      }
    },
    []
  );

  const inspectAndRevealCg = useCallback(
    (forRouteKey: string, nextCues: PresentationCue[]) => {
      enqueueApprovedCues(forRouteKey, nextCues);
    },
    [enqueueApprovedCues]
  );

  const refreshActiveCampaign = useCallback(
    async (
      rt: GameRuntimePort,
      campaignId: string,
      surfaceTurnError = false,
      seedExistingCues = false
    ) => {
      const seq = ++refreshSeqRef.current;
      const [snap, brList, list] = await Promise.all([
        rt.getPlayerState(campaignId, platform.deviceId),
        rt.listBranches(campaignId),
        rt.listCampaigns()
      ]);
      const hist = await rt.getHistory(campaignId, snap.branch_id);
      // Drop stale out-of-order responses so SSE / fallback poll never clobbers newer state
      if (seq !== refreshSeqRef.current) return snap;
      setSnapshot(snap);
      setBlocks(hist.blocks);
      const effectiveCues = snap.approved_cues ?? hist.cues;
      setCues(effectiveCues);
      setBranches(brList);
      setCampaigns(list);

      const stillRunning =
        snap.turn_phase === 'accepted' ||
        snap.turn_phase === 'generating' ||
        snap.turn_phase === 'decision_locked_pending_narration';
      setGeneratingTurnId(stillRunning ? snap.current_turn_id : null);
      if (!stillRunning) {
        setPendingUserInput(null);
        setGenerationStage(null);
      }

      const nextRouteKey = `${snap.campaign_id}:${snap.branch_id}`;
      if (seedExistingCues) {
        seedHistoricalCues(nextRouteKey, effectiveCues);
      } else if (snap.turn_phase === 'committed') {
        const seenSet = new Set(snap.seen_cg_asset_ids);
        const unseenCues = effectiveCues.filter(
          (c) => c.channel !== 'cg' || !seenSet.has(c.asset_id)
        );
        inspectAndRevealCg(nextRouteKey, unseenCues);
      }

      if (surfaceTurnError && (snap.turn_phase === 'failed' || snap.turn_phase === 'stopped')) {
        try {
          const detail = await rt.getTurn(campaignId, snap.current_turn_id);
          if (detail.error) {
            setErrorBanner(detail.error);
          }
        } catch {
          // ignore
        }
      }
      return snap;
    },
    [platform.deviceId, inspectAndRevealCg, seedHistoricalCues]
  );

  const initializeWithRuntime = useCallback(
    async (rt: GameRuntimePort, kind: EngineBackendKind) => {
      setSnapshot(null);
      setBlocks([]);
      setCues([]);
      setBranches([]);
      setRuntime(rt);
      setEngineKind(kind);
      setErrorBanner(null);
      resetDirector();
      setGeneratingTurnId(null);
      setPendingUserInput(null);

      const [list, cfg, builtin] = await Promise.all([
        rt.listCampaigns(),
        rt.getModelConfig(),
        rt.getBuiltinModelStatus()
      ]);
      setCampaigns(list);
      setModelConfig(cfg);
      setBuiltinModel(builtin);

      if (list.length > 0) {
        const snap = await rt.getPlayerState(list[0].campaign_id, platform.deviceId);
        const [hist, brs] = await Promise.all([
          rt.getHistory(list[0].campaign_id, snap.branch_id),
          rt.listBranches(list[0].campaign_id)
        ]);
        const effectiveCues = snap.approved_cues ?? hist.cues;
        setSnapshot(snap);
        setBlocks(hist.blocks);
        setCues(effectiveCues);
        setBranches(brs);
        seedHistoricalCues(`${snap.campaign_id}:${snap.branch_id}`, effectiveCues);
      } else {
        setSnapshot(null);
        setBlocks([]);
        setCues([]);
        setBranches([]);
      }
    },
    [platform.deviceId]
  );

  // Bootstrap asset manifest + probe real Codex local SQLite engine
  useEffect(() => {
    void (async () => {
      const [mf, probe] = await Promise.all([
        loadPublicAssetManifest().catch(() => null),
        probeLocalEngineHost()
      ]);
      setManifest((prev) => prev ?? mf);
      setRealEngineAvailable(probe.available);
      setSqliteFileHint(probe.sqliteFile ?? null);

      const savedPref = getSavedEnginePreference();
      const targetKind: EngineBackendKind =
        probe.available && savedPref === 'real_local_engine'
          ? 'real_local_engine'
          : 'demo_fixture';
      const rt = setActiveEngineKind(targetKind, false);
      await initializeWithRuntime(rt, targetKind);
    })();
  }, [initializeWithRuntime]);

  // Retry loading public asset manifest on view navigation if initial load failed (e.g. transient 503)
  useEffect(() => {
    if (manifest) return;
    let cancelled = false;
    void loadPublicAssetManifest()
      .then((mf) => {
        if (!cancelled) setManifest(mf);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [manifest, section]);

  // Live SSE event subscription for Codex's real async JobRunner (turn_status / turn_committed / cg_exposed)
  useEffect(() => {
    if (!snapshot || !runtime.isRealEngine || snapshot.campaign_id.startsWith('cmp_')) return;
    const cursor = snapshot.event_cursor ?? 0;
    const unsub = runtime.subscribeEvents(snapshot.campaign_id, cursor, (ev) => {
      if (ev.stage) {
        setGenerationStage(ev.stage);
        recordDiagnosticEvent('stage', `引擎进入阶段：${ev.stage}`, {
          turn_id: ev.turn_id,
          stage: ev.stage
        });
        return;
      }
      if (ev.event_type === 'turn_committed' || ev.phase === 'failed' || ev.phase === 'stopped') {
        setGenerationStage(null);
        recordDiagnosticEvent(
          'stage',
          `回合结束：${ev.phase ?? ev.event_type}`,
          {
            turn_id: ev.turn_id,
            event_type: ev.event_type,
            phase: ev.phase
          },
          ev.phase === 'failed' ? 'warn' : 'info'
        );
      }
      void refreshActiveCampaign(runtime, snapshot.campaign_id, true);
    });
    return () => unsub();
  }, [runtime, snapshot?.campaign_id, runtime.isRealEngine, refreshActiveCampaign]);

  // Safety fallback poll while an async generation job is active (in case SSE wakes late)
  useEffect(() => {
    const activeCampaignId = snapshot?.campaign_id;
    if (!generatingTurnId || !activeCampaignId || !runtime.isRealEngine) return;
    const timer = window.setInterval(() => {
      void refreshActiveCampaign(runtime, activeCampaignId, true);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [generatingTurnId, snapshot?.campaign_id, runtime, refreshActiveCampaign]);

  // Default BGM ON: auto-start soundtrack on boot (immediately in Electron; on first tap/key in WebView/browser)
  // while strictly honoring explicit user mute preference (`prefs.audioMuted`).
  useEffect(() => {
    if (!manifest || prefs.audioMuted || prefs.audioVolume <= 0.01 || audioPlaying) return;
    let cancelled = false;
    const resolved = resolveSceneBgmAsset(
      manifest,
      snapshot?.active_stage.bgm_asset_id,
      snapshot?.scene.location_label,
      snapshot?.ending?.phase ?? null,
      blocks
    );
    const tryStart = async () => {
      if (cancelled || prefs.audioMuted || prefs.audioVolume <= 0.01) return;
      audioEngine.setVolumeAndMute(prefs.audioVolume, false);
      const started = await audioEngine.unlockAndEnable(resolved.id, resolved.url);
      if (!cancelled && started) {
        setAudioPlaying(true);
      }
    };

    const onGesture = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.audio-pill')) return;
      void tryStart();
    };

    // A touch pointerdown precedes browser user activation. The subsequent click
    // is trusted on both touch and desktop, and Enter also covers keyboard play.
    const listen = () => {
      if (cancelled || audioEngine.isActuallyPlaying()) return;
      window.addEventListener('click', onGesture, { once: true, passive: true });
      window.addEventListener('keydown', onGesture, { once: true, passive: true });
    };
    if (window.xueluoDesktop?.isElectron || navigator.userActivation?.hasBeenActive) {
      void tryStart().then(listen);
    } else {
      listen();
    }

    return () => {
      cancelled = true;
      window.removeEventListener('click', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }, [
    manifest,
    prefs.audioMuted,
    prefs.audioVolume,
    audioPlaying,
    snapshot?.scene.location_label,
    snapshot?.ending?.phase,
    snapshot?.active_stage.bgm_asset_id,
    snapshot?.scene.lunar_date
  ]);

  // Re-sync authoritative state & audio lifecycle on app resume / background (never advances story time!)
  useEffect(() => {
    return subscribeAppLifecycle({
      onResume: () => {
        void audioEngine.resumeFromBackground();
        if (snapshot) {
          void flushPendingExposures(runtime, snapshot.campaign_id);
          if (runtime.isRealEngine) {
            void refreshActiveCampaign(runtime, snapshot.campaign_id, true);
          }
        }
      },
      onBackground: () => {
        audioEngine.suspendForBackground();
      }
    });
  }, [snapshot, runtime, flushPendingExposures, refreshActiveCampaign]);

  const switchEngineKind = useCallback(
    async (kind: EngineBackendKind) => {
      if (kind === 'real_local_engine' && !realEngineAvailable) {
        showToast('未检测到本地 SQLite 引擎宿主，当前使用公开夹具模式。');
        return;
      }
      setBusy(true);
      try {
        const rt = setActiveEngineKind(kind);
        await initializeWithRuntime(rt, kind);
        showToast(
          kind === 'real_local_engine' ? '已切至本地存档引擎' : '已切至离线演示模式'
        );
      } finally {
        setBusy(false);
      }
    },
    [realEngineAvailable, initializeWithRuntime, showToast]
  );

  const loadCampaign = useCallback(
    async (campaignId: string, navigateToPlay = true) => {
      setBusy(true);
      setErrorBanner(null);
      try {
        await refreshActiveCampaign(runtime, campaignId, true, true);
        await flushPendingExposures(runtime, campaignId);
        if (navigateToPlay) setSection('play');
      } finally {
        setBusy(false);
      }
    },
    [runtime, refreshActiveCampaign, flushPendingExposures]
  );

  const startNewCampaign = useCallback(
    async (req: CreateCampaignRequest) => {
      setBusy(true);
      setErrorBanner(null);
      try {
        const snap = await runtime.createCampaign(req);
        const [hist, brList, list] = await Promise.all([
          runtime.getHistory(snap.campaign_id, snap.branch_id),
          runtime.listBranches(snap.campaign_id),
          runtime.listCampaigns()
        ]);
        setSnapshot(snap);
        setBlocks(hist.blocks);
        const effectiveCues = snap.approved_cues ?? hist.cues;
        setCues(effectiveCues);
        setBranches(brList);
        setCampaigns(list);
        setGeneratingTurnId(null);
        setPendingUserInput(null);
        seedHistoricalCues(`${snap.campaign_id}:${snap.branch_id}`, effectiveCues);
        setSection('play');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '开启新局失败');
      } finally {
        setBusy(false);
      }
    },
    [runtime, showToast]
  );

  const dispatchCommand = useCallback(
    async (
      commandType: CommandType,
      payload: Record<string, unknown> = {},
      reuseOperationId?: string
    ) => {
      if (!snapshot) return false;
      // Allow stop_generation even while async turn is generating!
      if (busy && commandType !== 'stop_generation') return false;

      setBusy(true);
      setErrorBanner(null);

      // Attach required target IDs automatically per Codex v0.2 strict schemas
      const enrichedPayload: Record<string, unknown> = { ...payload };
      if (
        (commandType === 'confirm_decision_gm_roll' ||
          commandType === 'choose_player_self_roll' ||
          commandType === 'submit_player_roll' ||
          commandType === 'cancel_decision') &&
        !enrichedPayload.decision_id
      ) {
        const activeDecisionId =
          snapshot.pending_decision?.decision_id ?? snapshot.pending_fate?.decision_id;
        if (activeDecisionId) {
          enrichedPayload.decision_id = activeDecisionId;
        }
      }
      if (
        (commandType === 'stop_generation' || commandType === 'regenerate_latest') &&
        !enrichedPayload.turn_id
      ) {
        enrichedPayload.turn_id = generatingTurnId ?? snapshot.current_turn_id;
      }

      const cmd: PlayerCommand = {
        operation_id: reuseOperationId ?? makeOpId(),
        command_type: commandType,
        campaign_id: snapshot.campaign_id,
        branch_id: snapshot.branch_id,
        turn_id: snapshot.current_turn_id,
        expected_state_version: snapshot.state_version,
        expected_session_revision: snapshot.session_revision,
        payload: enrichedPayload
      };

      const cmdStartedAt = Date.now();
      recordDiagnosticEvent('command', `提交指令：${commandType}`, {
        command_type: commandType,
        state_version: snapshot.state_version,
        session_revision: snapshot.session_revision,
        ...(typeof enrichedPayload.text === 'string'
          ? { text_preview: enrichedPayload.text.slice(0, 80) }
          : {}),
        ...(typeof enrichedPayload.until === 'string' ? { until: enrichedPayload.until } : {})
      });

      try {
        const res = await runtime.submitCommand(snapshot.campaign_id, cmd);
        const durationMs = Date.now() - cmdStartedAt;
        if (!res.ok) {
          recordDiagnosticEvent(
            'command',
            `指令被拒：${commandType} (${res.error?.error_code ?? 'UNKNOWN'})`,
            {
              command_type: commandType,
              duration_ms: durationMs,
              error_code: res.error?.error_code,
              message: res.error?.message
            },
            'warn'
          );
          if (res.error?.retryable) {
            lastRetryableCmdRef.current = cmd;
          }
          setPendingUserInput(null);
          setErrorBanner(res.error ?? null);
          return false;
        }
        recordDiagnosticEvent('command', `指令已受理：${commandType}`, {
          command_type: commandType,
          duration_ms: durationMs,
          async_accepted: Boolean(res.async_accepted),
          turn_id: res.turn_id ?? null
        });

        lastRetryableCmdRef.current = null;
        if ((commandType === 'ooc_question' || commandType === 'player_action') && typeof payload.text === 'string') {
          const turn = res.turn_id ?? res.snapshot?.current_turn_id;
          if (turn) submittedDraftRef.current = {
            key: draftKey, turn, mode: commandType === 'ooc_question' ? 'ooc' : 'action', text: payload.text
          };
        }
        if (res.async_accepted && res.turn_id) {
          setGeneratingTurnId(res.turn_id);
        } else {
          setPendingUserInput(null);
        }

        if (res.snapshot) {
          await refreshActiveCampaign(runtime, res.snapshot.campaign_id, true);
          if (res.approved_cues && res.approved_cues.length > 0) {
            inspectAndRevealCg(
              `${res.snapshot.campaign_id}:${res.snapshot.branch_id}`,
              res.approved_cues
            );
          }
          if (res.idempotent_replay) {
            showToast('已按原操作编号幂等恢复结果，未重复推进。');
          }
        }
        return true;
      } catch (err) {
        setPendingUserInput(null);
        const msg = err instanceof Error ? err.message : '指令提交失败，请重试';
        const runtimeErr =
          err && typeof err === 'object' && 'runtimeError' in err
            ? (err as { runtimeError?: RuntimeErrorPayload }).runtimeError
            : undefined;
        recordDiagnosticEvent(
          'command',
          `指令异常：${commandType}`,
          { command_type: commandType, message: msg },
          'error'
        );
        setErrorBanner(
          runtimeErr ?? {
            error_code: 'GENERATION_FAILED',
            message: msg,
            retryable: true,
            recovery_action: 'sync_player_state'
          }
        );
        return false;
      } finally {
        setBusy(false);
      }
    },
    [snapshot, busy, generatingTurnId, runtime, refreshActiveCampaign, inspectAndRevealCg, showToast, draftKey]
  );

  const confirmIntro = useCallback(async () => {
    if (!isIntro || busy || generatingTurnId) return;
    if (await dispatchCommand('confirm_intro')) {
      if (draft.trim() === '开始') updateDraft('', 'ooc');
      setComposerMode('action');
    }
  }, [isIntro, busy, generatingTurnId, dispatchCommand, draft, updateDraft]);

  const sendInput = useCallback(async () => {
    const clean = draft.trim();
    if (!clean || busy || generatingTurnId || section !== 'play') return;
    const mode = composerMode;
    const type = submissionType(isIntro, mode, clean);
    if (type === 'confirm_intro') return confirmIntro();
    if (snapshot) {
      lastSubmittedInputRef.current = {
        campaignId: snapshot.campaign_id,
        branchId: snapshot.branch_id,
        mode,
        text: clean
      };
      try {
        sessionStorage.setItem(
          `xueluo_last_input_${snapshot.campaign_id}_${snapshot.branch_id}`,
          JSON.stringify({ mode, text: clean })
        );
      } catch {
        // ignore
      }
    }
    setPendingUserInput({ mode, text: clean, startedAt: Date.now() });
    const ok = await dispatchCommand(type, { text: clean });
    if (!ok) setPendingUserInput(null);
  }, [draft, busy, generatingTurnId, section, isIntro, confirmIntro, composerMode, snapshot, dispatchCommand]);

  const sendQuickAction = useCallback((text: string) => {
    if (section !== 'play' || busy || generatingTurnId || composerMode !== 'action' || !text.trim()) return;
    updateDraft(draft ? draft + '\n' + text : text);
  }, [section, busy, generatingTurnId, composerMode, draft, updateDraft]);

  const toggleAudioPlayback = useCallback(
    async (trackId: string | null, bgmUrl: string | null) => {
      if (!audioPlaying || prefs.audioMuted) {
        const nextVol = prefs.audioVolume <= 0.01 ? 0.55 : prefs.audioVolume;
        updatePrefs({ audioMuted: false, audioVolume: nextVol });
        await audioEngine.unlockAndEnable(trackId, bgmUrl);
        audioEngine.setVolumeAndMute(nextVol, false);
        setAudioPlaying(true);
      } else {
        setAudioPlaying(false);
        audioEngine.pauseAll();
        updatePrefs({ audioMuted: true });
      }
    },
    [audioPlaying, prefs.audioMuted, prefs.audioVolume, updatePrefs]
  );

  const setAudioVolumeFromSettings = useCallback(
    async (val: number) => {
      const clamped = Math.max(0, Math.min(1, val));
      const muted = clamped <= 0.01;
      updatePrefs({ audioVolume: clamped, audioMuted: muted });
      if (muted) {
        setAudioPlaying(false);
        audioEngine.pauseAll();
      } else {
        const resolved = resolveSceneBgmAsset(
          manifest,
          snapshot?.active_stage.bgm_asset_id,
          snapshot?.scene.location_label,
          snapshot?.ending?.phase ?? null,
          blocks
        );
        if (!audioPlaying) {
          await audioEngine.unlockAndEnable(resolved.id, resolved.url);
          setAudioPlaying(true);
        } else {
          await audioEngine.syncBgm(resolved.id, resolved.url);
        }
        audioEngine.setVolumeAndMute(clamped, false);
      }
    },
    [
      audioPlaying,
      manifest,
      snapshot?.active_stage.bgm_asset_id,
      snapshot?.scene.location_label,
      snapshot?.ending?.phase,
      blocks,
      updatePrefs
    ]
  );

  const restoreLastInputToDraft = useCallback(() => {
    const inMemoryMatch =
      snapshot &&
      lastSubmittedInputRef.current &&
      lastSubmittedInputRef.current.campaignId === snapshot.campaign_id &&
      lastSubmittedInputRef.current.branchId === snapshot.branch_id
        ? {
            mode: lastSubmittedInputRef.current.mode,
            text: lastSubmittedInputRef.current.text
          }
        : null;
    let persisted: { mode: 'action' | 'ooc'; text: string } | null = null;
    if (!inMemoryMatch && snapshot) {
      try {
        const raw = sessionStorage.getItem(
          `xueluo_last_input_${snapshot.campaign_id}_${snapshot.branch_id}`
        );
        if (raw) {
          const parsed = JSON.parse(raw) as { mode?: string; text?: string };
          if (typeof parsed.text === 'string' && parsed.text.trim()) {
            persisted = {
              mode: parsed.mode === 'ooc' ? 'ooc' : 'action',
              text: parsed.text
            };
          }
        }
      } catch {
        // ignore
      }
    }
    const lastFromBlocks = [...blocks]
      .reverse()
      .find((b) => b.kind === 'player_action' || b.kind === 'ooc_question');
    const restored =
      inMemoryMatch ??
      persisted ??
      (lastFromBlocks
        ? {
            mode: (lastFromBlocks.kind === 'ooc_question' ? 'ooc' : 'action') as 'action' | 'ooc',
            text: lastFromBlocks.text
          }
        : null);
    if (!restored?.text.trim()) {
      showToast('未找到可恢复的上轮输入');
      return;
    }
    setComposerMode(restored.mode);
    updateDraft(restored.text, restored.mode);
    setErrorBanner(null);
    setComposerFocusSeq((n) => n + 1);
    showToast('已将上轮内容填回输入框，可修改后重新发送');
  }, [blocks, snapshot, updateDraft, showToast]);

  const selectSpecialty = useCallback(
    async (specialty: SpecialtyKey) => {
      await dispatchCommand('select_specialty', { specialty_key: specialty, specialty });
    },
    [dispatchCommand]
  );

  const fastForward = useCallback(
    async (minutes: number, until?: string) => {
      const cleanUntil = until?.trim() ?? '';
      if (cleanUntil) {
        setPendingUserInput({
          mode: 'action',
          text: `快进至：${cleanUntil}`,
          startedAt: Date.now()
        });
      }
      const ok = await dispatchCommand('fast_forward', {
        minutes,
        duration_minutes: minutes,
        ...(cleanUntil ? { until: cleanUntil } : {})
      });
      if (ok) {
        showToast(
          cleanUntil
            ? `正在快进至「${cleanUntil}」`
            : minutes >= 720
              ? '已快进至次日'
              : `已推进 ${minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`}`
        );
      } else if (cleanUntil) {
        setPendingUserInput(null);
      }
      return ok;
    },
    [dispatchCommand, showToast]
  );

  // Unified Rewind + Edit: branches cleanly back to `turnId` and reliably seeds the original action into the NEW branch composer
  const backtrackFromTurn = useCallback(
    async (turnId: string, seedActionText?: string) => {
      const cleanSeed = seedActionText?.trim() ?? '';
      if (cleanSeed) {
        pendingBranchSeedRef.current = cleanSeed;
      }
      const ok = await dispatchCommand('backtrack_to_turn', { turn_id: turnId });
      if (ok) {
        if (cleanSeed) {
          setComposerMode('action');
          setComposerFocusSeq((n) => n + 1);
          showToast('已另开支线回溯至此，原行动已填回输入框，可直接修改或重写');
        } else {
          showToast('已另开支线回溯至此，原路线仍保留在「回顾」中');
        }
        setSection('play');
      } else {
        pendingBranchSeedRef.current = null;
      }
      return ok;
    },
    [dispatchCommand, showToast]
  );

  const editFact = useCallback(
    async (turnId: string, editedText: string) => {
      const clean = editedText.trim();
      if (!clean) return false;
      const ok = await dispatchCommand('edit_fact', {
        turn_id: turnId,
        edited_text: clean,
        text: clean
      });
      if (ok) {
        showToast('已改写事实并另起支线');
        setSection('play');
      }
      return ok;
    },
    [dispatchCommand, showToast]
  );

  const reviseExpression = useCallback(
    async (turnId: string, revisedText: string) => {
      const clean = revisedText.trim();
      if (!clean) return false;
      const ok = await dispatchCommand('revise_expression', {
        turn_id: turnId,
        revised_text: clean,
        text: clean
      });
      if (ok) {
        showToast('已修订该段措辞');
        setSection('play');
      }
      return ok;
    },
    [dispatchCommand, showToast]
  );

  const renameCampaign = useCallback(
    async (campaignId: string, nextTitle: string) => {
      const clean = nextTitle.trim();
      if (!clean) return false;
      try {
        await runtime.renameCampaign(campaignId, clean);
        const list = await runtime.listCampaigns();
        setCampaigns(list);
        showToast('存档已重命名');
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not supported|unknown|not a function|not allowed/i.test(msg)) {
          showToast('当前引擎版本暂未开启重命名，待核心同步后即可使用');
        } else {
          showToast(msg || '重命名失败');
        }
        return false;
      }
    },
    [runtime, showToast]
  );

  const deleteCampaign = useCallback(
    async (campaignId: string) => {
      try {
        await runtime.deleteCampaign(campaignId);
        const list = await runtime.listCampaigns();
        setCampaigns(list);
        if (snapshot?.campaign_id === campaignId) {
          if (list.length > 0) {
            await refreshActiveCampaign(runtime, list[0].campaign_id, false);
          } else {
            setSnapshot(null);
            setBlocks([]);
            setCues([]);
            setBranches([]);
            setGeneratingTurnId(null);
            setPendingUserInput(null);
          }
        }
        showToast('存档已删除');
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/not supported|unknown|not a function|not allowed/i.test(msg)) {
          showToast('当前引擎版本暂未开启删除，待核心同步后即可使用');
        } else {
          showToast(msg || '删除失败');
        }
        return false;
      }
    },
    [runtime, snapshot?.campaign_id, refreshActiveCampaign, showToast]
  );

  const retryFailedCommand = useCallback(async () => {
    const pending = lastRetryableCmdRef.current;
    if (
      pending &&
      snapshot &&
      pending.campaign_id === snapshot.campaign_id &&
      pending.branch_id === snapshot.branch_id
    ) {
      await dispatchCommand(pending.command_type, pending.payload, pending.operation_id);
      return;
    }
    if (
      snapshot &&
      (snapshot.turn_phase === 'failed' || snapshot.turn_phase === 'stopped') &&
      snapshot.allowed_commands.includes('regenerate_latest')
    ) {
      await dispatchCommand('regenerate_latest');
      return;
    }
    if (snapshot) await loadCampaign(snapshot.campaign_id, false);
  }, [dispatchCommand, loadCampaign, snapshot]);

  const syncAfterConflict = useCallback(async () => {
    if (!snapshot) return;
    await loadCampaign(snapshot.campaign_id, false);
    showToast('已同步至最新局面，未发送草稿仍保留在输入框中。');
  }, [snapshot, loadCampaign, showToast]);

  const recordCgDisplayed = useCallback(
    async (cue: PresentationCue) => {
      if (!snapshot) return;
      const receipt: CgExposureReceipt = {
        cue_id: cue.cue_id,
        asset_id: cue.asset_id,
        displayed_at: new Date().toISOString()
      };
      try {
        await runtime.recordCgExposure(snapshot.campaign_id, receipt);
        await refreshActiveCampaign(runtime, snapshot.campaign_id, false);
      } catch {
        try {
          const raw = localStorage.getItem(PENDING_EXPOSURE_KEY);
          const queue = raw
            ? (JSON.parse(raw) as Array<{ campaignId: string; receipt: CgExposureReceipt }>)
            : [];
          queue.push({ campaignId: snapshot.campaign_id, receipt });
          localStorage.setItem(PENDING_EXPOSURE_KEY, JSON.stringify(queue));
        } catch {
          // ignore
        }
      }
    },
    [snapshot, runtime, refreshActiveCampaign]
  );

  recordCgExposureRef.current = recordCgDisplayed;

  const saveReadingPosition = useCallback(
    (blockId: string, blockOffset = 0) => {
      if (!snapshot) return;
      void runtime.saveReadingCursor(snapshot.campaign_id, platform.deviceId, {
        branch_id: snapshot.branch_id,
        block_id: blockId,
        offset_ratio: 0,
        block_offset: blockOffset,
        updated_at: new Date().toISOString()
      }).catch(() => {
        // A rewind can invalidate an outstanding cursor write. Reading still works.
        recordDiagnosticEvent('command', '阅读位置未保存', { block_id: blockId }, 'warn');
      });
    },
    [snapshot, runtime, platform.deviceId]
  );

  const saveModelSettings = useCallback(
    async (input: SaveModelConfigInput) => {
      try {
        const saved = await runtime.saveModelConfig(input);
        setModelConfig(saved);
        const builtin = await runtime.getBuiltinModelStatus();
        setBuiltinModel(builtin);
        if (saved.has_api_key) setErrorBanner(error => error?.recovery_action === 'configure_model' ? null : error);
        showToast('模型设置已保存');
        return saved;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '保存模型配置失败');
        return null;
      }
    },
    [runtime, showToast]
  );

  const useBuiltinModel = useCallback(
    async (profileId?: string) => {
      try {
        const saved = await runtime.activateBuiltinModel(profileId);
        setModelConfig(saved);
        const builtin = await runtime.getBuiltinModelStatus();
        setBuiltinModel(builtin);
        setErrorBanner(error => error?.recovery_action === 'configure_model' ? null : error);
        showToast(`已切换至${builtin.label || '内置体验模型'}`);
        return saved;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '启用内置模型失败');
        return null;
      }
    },
    [runtime, showToast]
  );

  const testModelSettings = useCallback(
    async (override?: SaveModelConfigInput) => {
      return runtime.testModelConnection(override);
    },
    [runtime]
  );

  const listAvailableModels = useCallback(
    async (input: ListModelsInput) => {
      return runtime.listAvailableModels(input);
    },
    [runtime]
  );

  const triggerExternalConflictDemo = useCallback(() => {
    if (!snapshot || runtime.isRealEngine) return;
    const ctrl = getDemoFaultController();
    const res = ctrl.simulateExternalBranchSwitch(snapshot.campaign_id);
    if (res) {
      showToast(
        `已模拟另一端切至新支线（session_revision → ${res.sessionRevision}）。此刻提交草稿将触发双版本冲突保护。`
      );
    }
  }, [snapshot, runtime.isRealEngine, showToast]);

  const exportArchiveJson = useCallback(
    async (passphrase?: string) => {
      if (!snapshot) return null;
      const bundle = await runtime.exportSaveArchive(
        snapshot.campaign_id,
        passphrase?.trim() ? { passphrase: passphrase.trim() } : undefined
      );
      return JSON.stringify(bundle, null, 2);
    },
    [snapshot, runtime]
  );

  const exportNovelMd = useCallback(async () => {
    if (!snapshot) return null;
    return runtime.exportNovelMarkdown(snapshot.campaign_id, snapshot.branch_id);
  }, [snapshot, runtime]);

  const exportDiagnosticLog = useCallback(
    async (format: 'md' | 'json' = 'md') => {
      const sqliteDiagnostics =
        snapshot && runtime.isRealEngine
          ? await fetchHostSqliteDiagnostics(snapshot.campaign_id)
          : null;
      const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.9.2';
      const platformLabel = platform.isNativeAndroid
        ? 'Android APK'
        : platform.isNativeIos
          ? 'iOS App'
          : typeof window !== 'undefined' && window.xueluoDesktop?.isElectron
            ? `${
                window.xueluoDesktop.platform === 'darwin'
                  ? 'macOS'
                  : window.xueluoDesktop.platform === 'win32'
                    ? 'Windows'
                    : window.xueluoDesktop.platform
              } Electron`
            : 'Web Browser';
      const campaignTitle =
        sqliteDiagnostics?.campaign.title ||
        campaigns.find((c) => c.campaign_id === snapshot?.campaign_id)?.title ||
        '雪落无声';
      const report = buildFullDiagnosticReport({
        appVersion,
        platformLabel,
        engineKind,
        modelConfig,
        usingBuiltin: Boolean(builtinModel.available && builtinModel.active),
        campaignTitle,
        snapshot,
        blocks,
        sqliteDiagnostics
      });
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
      const safeTitle = campaignTitle
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .slice(0, 24);
      if (format === 'json') {
        return {
          filename: `雪落无声_诊断数据_${safeTitle}_${stamp}.json`,
          mimeType: 'application/json',
          content: JSON.stringify(report, null, 2)
        };
      }
      return {
        filename: `雪落无声_诊断日志_${safeTitle}_${stamp}.md`,
        mimeType: 'text/markdown',
        content: formatDiagnosticMarkdown(report)
      };
    },
    [
      snapshot,
      campaigns,
      runtime.isRealEngine,
      platform.isNativeAndroid,
      platform.isNativeIos,
      engineKind,
      modelConfig,
      builtinModel,
      blocks
    ]
  );

  const importArchiveJson = useCallback(
    async (rawJson: string, passphrase?: string) => {
      try {
        const parsed = JSON.parse(rawJson);
        const rep = await runtime.importSaveArchive(
          parsed,
          passphrase?.trim() ? { passphrase: passphrase.trim() } : undefined
        );
        if (rep.ok && rep.imported_campaign_id) {
          await loadCampaign(rep.imported_campaign_id, true);
        }
        showToast(rep.message);
        return rep;
      } catch {
        const err = { ok: false, message: 'JSON 无法解析，原存档未受影响。', warnings: [] };
        showToast(err.message);
        return err;
      }
    },
    [runtime, loadCampaign, showToast]
  );

  return {
    platform,
    runtime,
    engineKind,
    realEngineAvailable,
    sqliteFileHint,
    switchEngineKind,
    section,
    setSection,
    openModelSettings,
    modelSettingsRequest,
    confirmIntro,
    manifest,
    campaigns,
    snapshot,
    blocks,
    cues,
    branches,
    modelConfig,
    builtinModel,
    prefs,
    effectiveReducedMotion,
    updatePrefs,
    draft: pendingUserInput && pendingUserInput.mode === composerMode ? '' : draft,
    updateDraft,
    composerMode,
    setComposerMode,
    busy: busy || Boolean(generatingTurnId),
    isGenerating: Boolean(generatingTurnId),
    generationStage,
    pendingUserInput,
    errorBanner,
    setErrorBanner,
    toastMessage,
    showToast,
    activeCgCue,
    setActiveCgCue,
    markCgDisplayed,
    dismissActiveCg,
    handleReadingSignal,
    galleryCgAssetId,
    setGalleryCgAssetId,
    audioPlaying,
    toggleAudioPlayback,
    setAudioVolumeFromSettings,
    composerFocusSeq,
    restoreLastInputToDraft,
    loadCampaign,
    startNewCampaign,
    renameCampaign,
    deleteCampaign,
    dispatchCommand,
    sendInput,
    sendQuickAction,
    selectSpecialty,
    fastForward,
    backtrackFromTurn,
    editFact,
    reviseExpression,
    retryFailedCommand,
    syncAfterConflict,
    recordCgDisplayed,
    saveReadingPosition,
    saveModelSettings,
    useBuiltinModel,
    testModelSettings,
    listAvailableModels,
    triggerExternalConflictDemo,
    exportArchiveJson,
    exportNovelMd,
    exportDiagnosticLog,
    importArchiveJson
  };
}

export type GameSessionController = ReturnType<typeof useGameSession>;
