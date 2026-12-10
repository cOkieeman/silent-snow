import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getCachedAsset, type PublicAssetManifest } from '../contracts/assetManifest';
import type { PresentationCue } from '../contracts/public';
import {
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconDownload,
  IconEye,
  IconEyeOff,
  IconHistoryBack,
  IconMusic
} from '../design/icons';
import { backdropVariants, cgFrameVariants } from '../design/motion';
import type { CgReplayMoment } from '../history/cgCatalog';
import { exportImageAsset } from '../platform/fileExport';
import { audioEngine } from './audioEngine';
import './presentation.css';

interface CgCurtainProps {
  manifest: PublicAssetManifest | null;
  cue: PresentationCue | null;
  galleryAssetId?: string | null;
  galleryAssetIds?: string[];
  replayMoment?: CgReplayMoment | null;
  onSelectGalleryAsset?: (assetId: string) => void;
  onJumpToTurn?: (turnId: string) => void;
  onDisplayed?: (cue: PresentationCue) => void;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

/**
 * Dual-ratio (landscape & portrait) mounted CG Curtain.
 * Honors R17 & R18 + v0.7.0 exposure verification:
 * - Never displays internal CG index numbers, filenames, or hidden titles.
 * - Submits idempotent exposure receipt ONLY after image loads (naturalWidth > 0),
 *   frame animation settles to visible opacity, element intersects >= 50%, AND document is visible.
 * - Graceful image-failure fallback without ever faking exposure.
 * - Supports keyboard & swipe navigation across already-seen CGs in Gallery mode.
 */
export function CgCurtain({
  manifest,
  cue,
  galleryAssetId,
  galleryAssetIds = [],
  replayMoment = null,
  onSelectGalleryAsset,
  onJumpToTurn,
  onDisplayed,
  onNotify,
  onClose
}: CgCurtainProps) {
  const assetId = cue?.asset_id ?? galleryAssetId ?? null;
  const asset = getCachedAsset(manifest, assetId);
  const isMapAsset = asset?.kind === 'map';
  const kindLabel = isMapAsset ? '堪舆图' : '画卷';
  const mapTitle = isMapAsset ? (asset?.title ?? '王府堪舆图') : null;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const reportedRef = useRef<string | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [frameSettled, setFrameSettled] = useState(false);
  const [savingImage, setSavingImage] = useState(false);
  const [pureArtMode, setPureArtMode] = useState(false);
  const [moodPlaying, setMoodPlaying] = useState(false);

  const handlePlayMomentSoundtrack = async () => {
    if (!replayMoment) return;
    const bgmAsset = getCachedAsset(manifest, replayMoment.moodBgmId);
    if (!bgmAsset?.url) return;
    await audioEngine.unlockAndEnable(bgmAsset.asset_id, bgmAsset.url);
    setMoodPlaying(true);
    onNotify?.(`正在重温配乐「${bgmAsset.title || '画卷意境'}」`);
  };

  const handleSaveArtwork = async () => {
    if (!asset || savingImage) return;
    setSavingImage(true);
    try {
      const ext = asset.url.endsWith('.png') ? 'png' : 'webp';
      const res = await exportImageAsset({
        title: isMapAsset ? '保存地图' : '保存画卷',
        defaultName: `雪落无声_${kindLabel}_${Date.now().toString(36)}.${ext}`,
        imageUrl: asset.url,
        mimeType: ext === 'png' ? 'image/png' : 'image/webp'
      });
      if (res.saved) {
        onNotify?.(`${kindLabel}已保存`);
      } else if (!res.canceled && res.message) {
        onNotify?.(res.message);
      }
    } finally {
      setSavingImage(false);
    }
  };

  const isGalleryNav =
    !cue && Boolean(galleryAssetId) && galleryAssetIds.length > 1 && Boolean(onSelectGalleryAsset);
  const currentIndex =
    isGalleryNav && galleryAssetId ? galleryAssetIds.indexOf(galleryAssetId) : -1;

  const stepGallery = useCallback(
    (delta: number) => {
      if (!isGalleryNav || currentIndex < 0 || !onSelectGalleryAsset) return;
      const nextIdx = (currentIndex + delta + galleryAssetIds.length) % galleryAssetIds.length;
      onSelectGalleryAsset(galleryAssetIds[nextIdx]);
    },
    [isGalleryNav, currentIndex, galleryAssetIds, onSelectGalleryAsset]
  );

  useEffect(() => {
    const alreadyReady = Boolean(
      imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0
    );
    setLoaded(alreadyReady);
    setLoadError(false);
    setFrameSettled(false);
    setMoodPlaying(false);
    reportedRef.current = null;
    if ((cue || galleryAssetId) && asset) {
      audioEngine.playUiSfx('cg');
    }
  }, [assetId, cue?.cue_id, galleryAssetId, asset]);

  // Escape closes curtain; Left/Right navigate seen gallery CGs
  useEffect(() => {
    if (!assetId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (isGalleryNav && e.key === 'ArrowLeft') {
        e.preventDefault();
        stepGallery(-1);
      } else if (isGalleryNav && e.key === 'ArrowRight') {
        e.preventDefault();
        stepGallery(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assetId, onClose, isGalleryNav, stepGallery]);

  // Confirm actual display visibility before emitting exposure receipt (R18)
  useEffect(() => {
    if (!cue || !loaded || loadError || !frameSettled || !onDisplayed || !imgRef.current) return;
    if (reportedRef.current === cue.cue_id) return;

    const el = imgRef.current;
    const tryReport = () => {
      if (reportedRef.current === cue.cue_id) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (el.naturalWidth <= 0) return;
      const opacity = Number.parseFloat(window.getComputedStyle(el).opacity || '1');
      if (opacity < 0.6) return;
      reportedRef.current = cue.cue_id;
      onDisplayed(cue);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.5)) {
          tryReport();
          if (reportedRef.current === cue.cue_id) {
            observer.disconnect();
          }
        }
      },
      { threshold: 0.5 }
    );
    observer.observe(el);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tryReport();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [cue, loaded, loadError, frameSettled, onDisplayed]);

  const isOpen = Boolean(assetId && asset);

  return (
    <AnimatePresence>
      {isOpen && asset && (
        <motion.div
          key={`cg-backdrop-${asset.asset_id}`}
          className="cg-curtain-backdrop is-cinema"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          role="dialog"
          aria-modal="true"
          aria-label={isMapAsset ? (mapTitle ?? '王府堪舆图') : '场景画卷'}
          onClick={onClose}
          onTouchStart={(e) => {
            if (isGalleryNav) {
              touchStartXRef.current = e.touches[0]?.clientX ?? null;
            }
          }}
          onTouchEnd={(e) => {
            if (!isGalleryNav || touchStartXRef.current === null) return;
            const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
            const dx = endX - touchStartXRef.current;
            touchStartXRef.current = null;
            if (Math.abs(dx) >= 48) {
              stepGallery(dx < 0 ? 1 : -1);
            }
          }}
        >
          {/* 2.35:1 Cinema Letterbox Top Bar */}
          <motion.div
            className="cg-cinema-bar is-top"
            aria-hidden="true"
            initial={{ y: '-100%' }}
            animate={{ y: 0 }}
            exit={{ y: '-100%' }}
            transition={{ duration: 0.56, ease: [0.16, 1, 0.3, 1] }}
          >
            {isGalleryNav && !pureArtMode && (
              <span className="cg-cinema-top-counter tabular">
                {kindLabel} {currentIndex + 1} / {galleryAssetIds.length}
              </span>
            )}
          </motion.div>

          {/* Full-Bleed Cinema Viewport Stage */}
          <motion.div
            key={`cg-frame-${asset.asset_id}`}
            className="cg-cinema-stage"
            variants={cgFrameVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onAnimationComplete={() => setFrameSettled(true)}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Atmospheric blurred full-bleed fill so both portrait & landscape CGs fill the 2.35:1 cinema frame */}
            {!loadError && (
              <img
                src={asset.url}
                alt=""
                aria-hidden="true"
                className={`cg-cinema-ambient ${loaded ? 'is-loaded' : ''}`}
              />
            )}

            <div className={`cg-cinema-artwork-wrap ${loaded ? 'is-unfurled' : ''}`}>
              {!loaded && !loadError && <div className="cg-loading-hint">{isMapAsset ? '展图中…' : '展卷中…'}</div>}
              {loadError ? (
                <div className="cg-loading-hint" role="status">
                  {kindLabel}载入受阻，可先回到正文继续阅读
                </div>
              ) : (
                <img
                  ref={imgRef}
                  src={asset.url}
                  alt={isMapAsset ? (mapTitle ?? '王府堪舆图') : ''}
                  className={`cg-cinema-image ${loaded ? 'is-loaded' : ''}`}
                  onLoad={() => setLoaded(true)}
                  onError={() => {
                    setLoaded(false);
                    setLoadError(true);
                  }}
                />
              )}
            </div>

            {/* Subtle cinematic bottom vignette */}
            <div
              className={`cg-cinema-vignette ${pureArtMode ? 'is-pure' : ''}`}
              aria-hidden="true"
            />

            {/* Integrated Cinema Caption (replaces old rounded green card box) */}
            {!cue && replayMoment && !pureArtMode && (
              <motion.div
                key={`cg-caption-${replayMoment.assetId}`}
                className="cg-cinema-caption"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 6 }}
                transition={{ duration: 0.48, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
              >
                <div className="cg-cinema-title-row">
                  <strong className="cg-cinema-title">{replayMoment.poeticLabel}</strong>
                  <span className="cg-cinema-meta">{replayMoment.eraLocation}</span>
                  {replayMoment.isWriterPreview && (
                    <span className="cg-cinema-tag is-writer">编剧预览</span>
                  )}
                </div>
                <p className="cg-cinema-sub">{replayMoment.excerpt}</p>
              </motion.div>
            )}

            {!cue && isMapAsset && !pureArtMode && (
              <motion.div
                key={`map-caption-${asset.asset_id}`}
                className="cg-cinema-caption"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 6 }}
                transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
              >
                <div className="cg-cinema-title-row">
                  <strong className="cg-cinema-title">{mapTitle}</strong>
                </div>
              </motion.div>
            )}

            {cue && loaded && !loadError && (
              <motion.div
                className="cg-collected-badge"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.45, delay: 0.55 }}
              >
                已收画册
              </motion.div>
            )}
          </motion.div>

          {/* 2.35:1 Cinema Letterbox Bottom Bar + Whisper-Quiet Controls */}
          <motion.div
            className="cg-cinema-bar is-bottom"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ duration: 0.56, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cg-cinema-controls">
              {isGalleryNav && (
                <button
                  type="button"
                  className="cg-cinema-btn is-icon"
                  onClick={() => stepGallery(-1)}
                  aria-label={`上一幅${kindLabel}`}
                  title="上一幅（←）"
                >
                  <IconChevronLeft size={15} />
                </button>
              )}

              <button type="button" className="cg-cinema-btn is-primary" onClick={onClose}>
                <IconClose size={14} />
                <span>{cue ? '收起画卷 · 回到正文' : `收起${kindLabel}`}</span>
              </button>

              {!cue && replayMoment && (
                <>
                  <button
                    type="button"
                    className={`cg-cinema-btn ${moodPlaying ? 'is-active' : ''}`}
                    onClick={() => void handlePlayMomentSoundtrack()}
                    title="播放与此画卷意境相合的古风配乐"
                  >
                    <IconMusic size={13} />
                    <span>{moodPlaying ? '配乐重温中' : '配乐重温'}</span>
                  </button>

                  {replayMoment.unlockedByPlayer && replayMoment.turnId && onJumpToTurn && (
                    <button
                      type="button"
                      className="cg-cinema-btn"
                      onClick={() => {
                        const targetTurn = replayMoment.turnId!;
                        onClose();
                        onJumpToTurn(targetTurn);
                      }}
                    >
                      <IconHistoryBack size={13} />
                      <span>回到此幕重演</span>
                    </button>
                  )}
                </>
              )}

              {!cue && (replayMoment || isMapAsset) && (
                <button
                  type="button"
                  className={`cg-cinema-btn ${pureArtMode ? 'is-active' : ''}`}
                  onClick={() => setPureArtMode((v) => !v)}
                  aria-label={pureArtMode ? '显示标题' : `纯净查看${kindLabel}`}
                  title={pureArtMode ? '显示标题' : `隐藏标题 · 纯净查看${kindLabel}`}
                >
                  {pureArtMode ? <IconEye size={13} /> : <IconEyeOff size={13} />}
                  <span>{pureArtMode ? '显题' : isMapAsset ? '纯净看图' : '纯净赏画'}</span>
                </button>
              )}

              <button
                type="button"
                className="cg-cinema-btn"
                disabled={savingImage || !loaded || loadError}
                onClick={() => void handleSaveArtwork()}
                aria-label={`保存${kindLabel}`}
                title={`保存${kindLabel}到本地`}
              >
                <IconDownload size={13} />
                <span>{savingImage ? '保存中…' : '保存'}</span>
              </button>

              {isGalleryNav && (
                <button
                  type="button"
                  className="cg-cinema-btn is-icon"
                  onClick={() => stepGallery(1)}
                  aria-label="下一幅画卷"
                  title="下一幅（→）"
                >
                  <IconChevronRight size={15} />
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
