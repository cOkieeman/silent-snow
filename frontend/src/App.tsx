import { Capacitor } from '@capacitor/core';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { useEffect, useMemo, useState } from 'react';
import { pillPopVariants } from './design/motion';
import { PUBLIC_CG_CATALOG, buildCgReplayMoment } from './history/cgCatalog';
import { CgCurtain } from './presentation/CgCurtain';
import { SceneTransitionCurtain } from './presentation/SceneTransitionCurtain';
import { useAppUpdater } from './platform/appUpdater';
import { useGameSession } from './session/useGameSession';
import { DesktopShell } from './shell/DesktopShell';
import { MobileShell } from './shell/MobileShell';
import { UpdateDialog } from './update/UpdateDialog';

const MOBILE_BREAKPOINT = 900;

function useIsMobileViewport(): boolean {
  const isNativeMobile =
    Capacitor.isNativePlatform() &&
    (Capacitor.getPlatform() === 'android' || Capacitor.getPlatform() === 'ios');
  const [isMobile, setIsMobile] = useState(
    () => isNativeMobile || window.innerWidth < MOBILE_BREAKPOINT
  );
  useEffect(() => {
    if (isNativeMobile) {
      setIsMobile(true);
      return;
    }
    const onResize = () => setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [isNativeMobile]);
  return isMobile;
}

export function App() {
  const session = useGameSession();
  const isMobile = useIsMobileViewport();
  const updater = useAppUpdater({
    startupReady: session.startup === 'ready',
    section: session.section,
    onToast: session.showToast
  });

  useEffect(() => {
    if (session.startup === 'ready' && session.engineKind === 'real_local_engine') {
      window.xueluoDesktop?.startupReady?.();
    }
  }, [session.startup, session.engineKind]);

  const seenCgAssetIds = session.snapshot?.seen_cg_asset_ids ?? [];
  const unlockedMapAssetIds = session.snapshot?.unlocked_map_asset_ids ?? [];
  const viewingMap = Boolean(session.galleryCgAssetId?.startsWith('map_'));
  const galleryNavIds = useMemo(() => {
    if (viewingMap) {
      if (session.prefs.developerMode) {
        return ['map_mansion_courtyard', 'map_mansion_perimeter'];
      }
      return unlockedMapAssetIds;
    }
    if (session.prefs.developerMode) {
      return PUBLIC_CG_CATALOG.map((item) => item.assetId);
    }
    return seenCgAssetIds;
  }, [viewingMap, session.prefs.developerMode, unlockedMapAssetIds, seenCgAssetIds]);

  const replayMoment = useMemo(
    () =>
      viewingMap
        ? null
        : buildCgReplayMoment({
            assetId: session.galleryCgAssetId,
            seenCgAssetIds,
            developerMode: session.prefs.developerMode,
            cues: session.cues,
            blocks: session.blocks,
            fallbackDate: session.snapshot?.scene.lunar_date,
            fallbackLocation: session.snapshot?.scene.location_label
          }),
    [
      viewingMap,
      session.galleryCgAssetId,
      seenCgAssetIds,
      session.prefs.developerMode,
      session.cues,
      session.blocks,
      session.snapshot?.scene.lunar_date,
      session.snapshot?.scene.location_label
    ]
  );

  const handleJumpToCgTurn = async (turnId: string) => {
    const ok = await session.dispatchCommand('backtrack_to_turn', { turn_id: turnId });
    if (ok) {
      session.showToast('已回到此画卷展开之幕');
      session.setSection('play');
    }
  };

  if (session.startup !== 'ready') {
    const failed = session.startup === 'failed';
    return (
      <div className="snow-start" role={failed ? 'alert' : 'status'}>
        <strong>雪落无声</strong>
        <span>{failed ? '本地游戏未能启动。请重试，无需删除存档。'
          : session.startup === 'save' ? '正在读取本地进度…' : '正在启动本地引擎…'}</span>
        {failed ? (
          <div>
            <button type="button" onClick={() => window.location.reload()}>重新启动</button>
            {window.xueluoDesktop && (
              <button type="button" onClick={() => void window.xueluoDesktop?.windowControl.close()}>退出</button>
            )}
          </div>
        ) : <i aria-hidden="true" />}
      </div>
    );
  }

  return (
    <MotionConfig
      reducedMotion={session.effectiveReducedMotion ? 'always' : 'never'}
      transition={session.effectiveReducedMotion ? { duration: 0.01 } : undefined}
    >
      {isMobile ? (
        <MobileShell session={session} updater={updater} />
      ) : (
        <DesktopShell session={session} updater={updater} />
      )}

      <UpdateDialog updater={updater} />

      {/* Cinematic dual-theme Scene Shift Curtain (宣纸浅雾 / 松烟墨幕) */}
      <SceneTransitionCurtain
        campaignId={session.snapshot?.campaign_id ?? null}
        scene={session.snapshot?.scene ?? null}
        active={session.section === 'play'}
        enabled={session.prefs.sceneTransition}
        reducedMotion={session.effectiveReducedMotion}
      />

      {/* Global mounted dual-ratio CG Exhibition & Moment Replay Curtain */}
      <CgCurtain
        manifest={session.manifest}
        cue={session.activeCgCue}
        galleryAssetId={session.galleryCgAssetId}
        galleryAssetIds={galleryNavIds}
        replayMoment={replayMoment}
        onSelectGalleryAsset={session.setGalleryCgAssetId}
        onJumpToTurn={(turnId) => void handleJumpToCgTurn(turnId)}
        onDisplayed={(cue) => void session.markCgDisplayed(cue)}
        onNotify={session.showToast}
        onClose={() => {
          session.dismissActiveCg();
          session.setGalleryCgAssetId(null);
        }}
      />

      <AnimatePresence>
        {session.toastMessage && (
          <motion.div
            key={session.toastMessage}
            className="mac-toast"
            variants={pillPopVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="status"
            aria-live="polite"
          >
            {session.toastMessage}
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
