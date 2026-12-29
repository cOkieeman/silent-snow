import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  getCachedAsset,
  getWhitelistedPianpianSprites,
  type PublicAssetEntry,
  type PublicAssetManifest
} from '../contracts/assetManifest';
import type { ActiveStageState, SceneMeta } from '../contracts/public';
import { IconAcoustic } from '../design/icons';
import {
  pillPopVariants,
  plaqueVariants,
  TRANSITION_SCENE,
  TRANSITION_SPRITE
} from '../design/motion';
import { audioEngine } from './audioEngine';
import { PianpianPortraitCanvas } from './PianpianPortraitCanvas';
import { SnowCanvas } from './SnowCanvas';
import './presentation.css';

interface CharacterStageProps {
  manifest: PublicAssetManifest | null;
  stage: ActiveStageState;
  scene: SceneMeta;
  routeKey?: string;
  mode: 'desktop' | 'mobile-immersive';
  reducedMotion?: boolean;
  demoPreviewSpriteId?: string | null;
  onDemoPreviewSprite?: (assetId: string) => void;
  showExpressionPreviewStrip?: boolean;
  onStageClick?: () => void;
}

const decodedUrlCache = new Set<string>();

function preloadAndDecode(url: string): Promise<void> {
  if (!url || decodedUrlCache.has(url)) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    const finish = () => {
      decodedUrlCache.add(url);
      resolve();
    };
    if (typeof img.decode === 'function') {
      img.decode().then(finish).catch(finish);
    } else {
      img.onload = finish;
      img.onerror = finish;
    }
  });
}

const lakeLabel = /什刹海|前海|湖岸|湖畔|湖心|湖面|冰面|冰水中/;
const PIANPIAN_EXPRESSION_RE = /^char_pianpian_exp_(0[1-9]|1[0-5])$/;

function parsePianpianExpression(spriteId: string | null): number | null {
  if (!spriteId) return null;
  const match = PIANPIAN_EXPRESSION_RE.exec(spriteId);
  return match ? Number(match[1]) : null;
}

// Frame the distant shore above the boats for the winter lake. The ferry
// scene keeps its original composition, including the foreground pier.
function backgroundStyle(asset: PublicAssetEntry, locationLabel: string) {
  const lake = asset.asset_id === 'bg_river_ferry' && lakeLabel.test(locationLabel);
  return {
    backgroundImage: `url(${asset.url})`,
    backgroundPosition: lake
      ? '8% 0%'
      : `${Math.round((asset.focal_x ?? 0.5) * 100)}% ${Math.round((asset.focal_y ?? 0.45) * 100)}%`,
    bottom: lake ? '-93%' : undefined
  };
}

export function resolveFallbackBgId(locationLabel: string): string {
  if (/渡口|水路|河岸|江南|船/.test(locationLabel)) {
    return 'bg_river_ferry';
  }
  if (/北京城外|城外|官道|雪路|郊外|路上/.test(locationLabel) && !/永定门/.test(locationLabel)) {
    return 'bg_outside_beijing';
  }
  if (/梳妆/.test(locationLabel)) {
    return 'bg_grooming_room';
  }
  if (/火德观/.test(locationLabel)) {
    return 'bg_huode_temple';
  }
  if (/后殿|观察院|东偏院|收容|客栈|木料行|歇脚|住处/.test(locationLabel)) {
    return 'bg_observation_ward';
  }
  if (/痘神庙|前殿|晾衣/.test(locationLabel)) {
    return 'bg_pox_temple';
  }
  if (/王府|主府|花朝|夜宴|岸上宴区/.test(locationLabel)) {
    return 'bg_prince_residence';
  }
  if (/街面|街巷|胡同|书坊|衣饰铺|戏院/.test(locationLabel)) {
    return 'bg_city_street';
  }
  if (/偏院门边|偏院/.test(locationLabel) && !/门外|外墙|墙/.test(locationLabel)) {
    return 'bg_courtyard_interior_quiet';
  }
  if (/门外|外墙|墙/.test(locationLabel) && !/永定门/.test(locationLabel)) {
    return 'bg_courtyard_outer_wall';
  }
  if (lakeLabel.test(locationLabel)) return 'bg_river_ferry';
  return 'bg_yongding_gate_dusk';
}

function getSnowIntensity(scene: SceneMeta): 'none' | 'light' | 'snowing' {
  const loc = scene.location_label || '';
  const isIndoor =
    /门边|前殿|后殿|东偏院|观察院|梳妆|衣饰铺|戏院|后场|主府|里屋|屋内|屋里|室内|卧房|书房|厢房|厅堂|客舍|茶楼|酒楼|阁楼|禅房/.test(loc) &&
    !/门外|窗外|墙外|外墙|路上|城外|场院|院外|屋顶/.test(loc);
  if (isIndoor) return 'none';
  if (/二月十三|二月十四|二月十五/.test(scene.lunar_date || '')) return 'snowing';
  if (/永定门|路上|城外|门外|场院|街面|痘神庙/.test(loc)) return 'light';
  return 'none';
}

type TimeMood = 'dawn' | 'day' | 'dusk' | 'night';

function getTimeMood(timeOfDay: string): TimeMood {
  if (/夜|晚|子|亥|丑|深宵|更|灯|烛/.test(timeOfDay)) return 'night';
  if (/暮|傍晚|黄昏|日落|酉|申/.test(timeOfDay)) return 'dusk';
  if (/晨|早|清早|卯|辰|寅|拂晓/.test(timeOfDay)) return 'dawn';
  return 'day';
}

/**
 * Theatrical Character & Background Stage.
 * Defensively enforces R14/R15 visibility rules:
 * NEVER renders any character sprite unless visibility_mode === 'face_to_face'.
 */
export function CharacterStage({
  manifest,
  stage,
  scene,
  routeKey = '',
  mode,
  reducedMotion = false,
  demoPreviewSpriteId,
  onDemoPreviewSprite,
  showExpressionPreviewStrip = false,
  onStageClick
}: CharacterStageProps) {
  const bgAsset =
    getCachedAsset(manifest, stage.background_asset_id) ??
    getCachedAsset(manifest, resolveFallbackBgId(scene.location_label));

  // Double-buffered pre-decoded background crossfade (zero blank-frame flash)
  const [shownBg, setShownBg] = useState<PublicAssetEntry | null>(bgAsset);
  const [prevBg, setPrevBg] = useState<PublicAssetEntry | null>(null);
  const initializedBgRef = useRef(false);
  const shownBgUrlRef = useRef<string | null>(bgAsset?.url ?? null);

  useEffect(() => {
    const nextUrl = bgAsset?.url ?? null;
    if (nextUrl === shownBgUrlRef.current) return;
    let cancelled = false;
    let clearTimer: number | null = null;

    const commit = () => {
      if (cancelled) return;
      const hadPrev = Boolean(shownBgUrlRef.current);
      if (initializedBgRef.current && nextUrl && hadPrev) {
        audioEngine.playUiSfx('scene');
      }
      initializedBgRef.current = true;
      setShownBg((current) => {
        setPrevBg(current);
        return bgAsset;
      });
      shownBgUrlRef.current = nextUrl;
      clearTimer = window.setTimeout(() => setPrevBg(null), 500);
    };

    if (nextUrl) {
      void preloadAndDecode(nextUrl).then(commit);
    } else {
      commit();
    }

    return () => {
      cancelled = true;
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [bgAsset]);

  // Strict defensive visibility lock: behind_wall / unknown_voice / offstage NEVER renders face sprite.
  // Inside face_to_face only, hold the last expression (or fallback to neutral exp_01) if a turn omits expression.
  const canShowCharacter = stage.visibility_mode === 'face_to_face';
  const lastFaceSpriteRef = useRef<{ route: string; assetId: string } | null>(null);

  if (!canShowCharacter) {
    lastFaceSpriteRef.current = null;
  } else if (stage.character_asset_id) {
    lastFaceSpriteRef.current = { route: routeKey, assetId: stage.character_asset_id };
  }

  const effectiveSpriteId = canShowCharacter
    ? demoPreviewSpriteId ||
      stage.character_asset_id ||
      (lastFaceSpriteRef.current?.route === routeKey
        ? lastFaceSpriteRef.current.assetId
        : null) ||
      'char_pianpian_exp_01'
    : null;
  const spriteAsset = getCachedAsset(manifest, effectiveSpriteId);
  const pianpianExpression =
    canShowCharacter && !reducedMotion && spriteAsset?.kind === 'character_sprite'
      ? parsePianpianExpression(effectiveSpriteId)
      : null;
  const nextStaticUrl = spriteAsset?.url ?? null;
  const characterAlt = stage.character_display_name ?? '林翩翩';

  // Zero-jitter, anchor-locked pre-decoded double-buffered sprite crossfade (strictly NO shake/bounce)
  const [shownUrl, setShownUrl] = useState<string | null>(nextStaticUrl);
  const [prevUrl, setPrevUrl] = useState<string | null>(null);
  const [skipStaticEnterFade, setSkipStaticEnterFade] = useState(false);
  const shownSpriteUrlRef = useRef<string | null>(nextStaticUrl);
  const shownSpriteRouteRef = useRef(routeKey);
  const latestSpriteUrlRef = useRef<string | null>(nextStaticUrl);

  const [portraitReady, setPortraitReady] = useState(false);
  const [failedRouteKey, setFailedRouteKey] = useState<string | null>(null);
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);

  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey);
    setPortraitReady(false);
    setFailedRouteKey(null);
    setPrevUrl(null);
    setShownUrl(nextStaticUrl);
    setSkipStaticEnterFade(false);
  }

  const portraitFailed = failedRouteKey === routeKey;
  const shouldMountPortrait = pianpianExpression !== null && !portraitFailed;

  if (!shouldMountPortrait && portraitReady) {
    setPortraitReady(false);
  }

  if (!canShowCharacter && skipStaticEnterFade) {
    setSkipStaticEnterFade(false);
  }

  const isPortraitLive = shouldMountPortrait && portraitReady;

  useLayoutEffect(() => {
    latestSpriteUrlRef.current = nextStaticUrl;
  }, [nextStaticUrl]);

  const handlePortraitReady = useCallback(() => {
    setPortraitReady(true);
    setPrevUrl(null);
    setSkipStaticEnterFade(false);
  }, []);

  const handlePortraitFailure = useCallback(() => {
    const currentUrl = latestSpriteUrlRef.current;
    setPortraitReady(false);
    setFailedRouteKey(routeKey);
    setPrevUrl(null);
    setShownUrl(currentUrl);
    shownSpriteUrlRef.current = currentUrl;
    setSkipStaticEnterFade(true);
  }, [routeKey]);

  useEffect(() => {
    const nextUrl = nextStaticUrl;

    if (shownSpriteRouteRef.current !== routeKey) {
      shownSpriteRouteRef.current = routeKey;
      shownSpriteUrlRef.current = nextUrl;
      setPrevUrl(null);
      setShownUrl(nextUrl);
      return;
    }

    if (!nextUrl) {
      shownSpriteUrlRef.current = null;
      setPrevUrl(null);
      setShownUrl(null);
      return;
    }

    if (isPortraitLive) {
      shownSpriteUrlRef.current = nextUrl;
      setPrevUrl(null);
      setShownUrl(nextUrl);
      return;
    }

    if (nextUrl === shownSpriteUrlRef.current) return;
    let cancelled = false;
    let clearTimer: number | null = null;

    const commit = () => {
      if (cancelled) return;
      setSkipStaticEnterFade(false);
      setShownUrl((current) => {
        setPrevUrl(current);
        return nextUrl;
      });
      shownSpriteUrlRef.current = nextUrl;
      clearTimer = window.setTimeout(() => setPrevUrl(null), 260);
    };

    void preloadAndDecode(nextUrl).then(commit);

    return () => {
      cancelled = true;
      if (clearTimer !== null) window.clearTimeout(clearTimer);
    };
  }, [nextStaticUrl, routeKey, isPortraitLive]);

  // Gently pre-warm whitelisted expressions once face-to-face begins (WebP ~217KB each)
  const whitelistedSprites = getWhitelistedPianpianSprites(manifest);
  useEffect(() => {
    if (!canShowCharacter || whitelistedSprites.length === 0) return;
    const timer = window.setTimeout(() => {
      for (const sp of whitelistedSprites.slice(0, 6)) {
        void preloadAndDecode(sp.url);
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [canShowCharacter, whitelistedSprites]);

  // Transient Xuan-paper chapter plaque + ink-wash veil ONLY on genuine in-campaign location change
  const [scenePlaque, setScenePlaque] = useState<{ location: string; time: string } | null>(null);
  const [inkWashKey, setInkWashKey] = useState<number>(0);
  const prevSceneRef = useRef<{ route: string; location: string }>({
    route: routeKey,
    location: scene.location_label
  });

  useEffect(() => {
    const prev = prevSceneRef.current;
    prevSceneRef.current = { route: routeKey, location: scene.location_label };
    if (prev.route !== routeKey) {
      setScenePlaque(null);
      return;
    }
    if (!prev.location || !scene.location_label || prev.location === scene.location_label) {
      return;
    }
    setScenePlaque({
      location: scene.location_label,
      time: `${scene.lunar_date} · ${scene.time_of_day}`
    });
    if (!reducedMotion) {
      setInkWashKey((k) => k + 1);
    }
    const timer = window.setTimeout(() => setScenePlaque(null), 2800);
    return () => window.clearTimeout(timer);
  }, [routeKey, scene.location_label, scene.lunar_date, scene.time_of_day, reducedMotion]);

  const snowIntensity = getSnowIntensity(scene);
  const timeMood = getTimeMood(scene.time_of_day || '');

  return (
    <div
      className={`stage-root mode-${mode} mood-${timeMood}`}
      onClick={onStageClick}
      role={onStageClick ? 'button' : undefined}
      tabIndex={onStageClick ? 0 : undefined}
      onKeyDown={
        onStageClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onStageClick();
              }
            }
          : undefined
      }
      aria-label={onStageClick ? '切换戏台与书卷视图' : '场景与人物戏台'}
    >
      {prevBg && (
        <motion.div
          key={`bg-prev-${prevBg.asset_id}`}
          className="stage-bg-layer is-exiting"
          initial={{ opacity: canShowCharacter ? 0.56 : 0.72 }}
          animate={{ opacity: 0 }}
          transition={TRANSITION_SCENE}
          style={backgroundStyle(prevBg, scene.location_label)}
        />
      )}

      {shownBg && (
        <motion.div
          key={`bg-shown-${shownBg.asset_id}`}
          className={`stage-bg-layer ${canShowCharacter ? 'is-dimmed' : ''}`}
          initial={{ opacity: prevBg ? 0.25 : 0 }}
          animate={{ opacity: canShowCharacter ? 0.68 : 0.78 }}
          transition={TRANSITION_SCENE}
          style={backgroundStyle(shownBg, scene.location_label)}
        />
      )}

      {inkWashKey > 0 && !reducedMotion && (
        <div key={`ink-wash-${inkWashKey}`} className="stage-ink-wash" aria-hidden="true" />
      )}

      <div className={`stage-time-tint mood-${timeMood}`} />
      <div className="stage-atmosphere" />

      {snowIntensity !== 'none' && (
        <SnowCanvas intensity={snowIntensity} disabled={reducedMotion} />
      )}

      {canShowCharacter && (isPortraitLive || shownUrl) && <div className="stage-figure-halo" />}

      {/* Strict defensive visibility lock: immediately unmounts with ZERO exit linger when leaving face_to_face */}
      {canShowCharacter && (
        <div className="stage-sprite-wrap">
          {!isPortraitLive && prevUrl && (
            <motion.img
              key={`sprite-prev-${prevUrl}`}
              src={prevUrl}
              alt=""
              className="stage-sprite-img"
              initial={{ opacity: 1 }}
              animate={{ opacity: 0 }}
              transition={TRANSITION_SPRITE}
              draggable={false}
            />
          )}
          {!isPortraitLive && shownUrl && (
            <motion.img
              key={`sprite-shown-${shownUrl}`}
              src={shownUrl}
              alt={characterAlt}
              className="stage-sprite-img"
              initial={skipStaticEnterFade && !prevUrl ? false : { opacity: prevUrl ? 0 : 0.01 }}
              animate={{ opacity: 1 }}
              transition={TRANSITION_SPRITE}
              draggable={false}
            />
          )}
          {shouldMountPortrait && pianpianExpression !== null && (
            <PianpianPortraitCanvas
              key={routeKey}
              expression={pianpianExpression}
              ready={portraitReady}
              ariaLabel={characterAlt}
              onReady={handlePortraitReady}
              onFailure={handlePortraitFailure}
            />
          )}
        </div>
      )}

      {/* Transient location-change title plaque */}
      <AnimatePresence>
        {scenePlaque && (
          <motion.div
            key={`${scenePlaque.location}-${scenePlaque.time}`}
            className="stage-scene-plaque"
            variants={plaqueVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="status"
            aria-live="polite"
          >
            <span className="stage-scene-plaque-seal" aria-hidden="true" />
            <span className="stage-scene-plaque-loc">{scenePlaque.location}</span>
            <span className="stage-scene-plaque-time tabular">{scenePlaque.time}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Behind-wall or unknown-voice acoustic indicator — zero face, zero leaked identity */}
      <AnimatePresence>
        {!canShowCharacter &&
          (stage.visibility_mode === 'behind_wall' || stage.visibility_mode === 'unknown_voice') && (
            <motion.div
              key={stage.visibility_mode}
              className="stage-acoustic-pill"
              variants={pillPopVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
            >
              <IconAcoustic size={17} />
              <span>
                {stage.visibility_mode === 'unknown_voice' ? '门内有声' : '隔门闻声'}
              </span>
            </motion.div>
          )}
      </AnimatePresence>

      {/* Optional S02 whitelisted expression quick-preview strip (demo verification aid) */}
      {showExpressionPreviewStrip &&
        canShowCharacter &&
        mode === 'desktop' &&
        onDemoPreviewSprite &&
        whitelistedSprites.length > 0 && (
          <div
            className="stage-exp-strip"
            onClick={(e) => e.stopPropagation()}
            aria-label="临时立绘差分预览（S02 白名单）"
          >
            {whitelistedSprites.map((sp) => (
              <button
                key={sp.asset_id}
                type="button"
                className={`stage-exp-chip ${effectiveSpriteId === sp.asset_id ? 'is-current' : ''}`}
                onClick={() => onDemoPreviewSprite(sp.asset_id)}
                title={`预览临时差分：${sp.expression_label}`}
              >
                {sp.expression_label}
              </button>
            ))}
          </div>
        )}

      {/* Quiet non-duplicate time-mood caption on desktop stage (titlebar already displays date + location once) */}
      {mode === 'desktop' && scene.time_of_day && (
        <div className="stage-footer-bar">
          <div className="stage-quiet-caption" title={`${scene.location_label} · ${scene.time_of_day}`}>
            <span className="stage-quiet-bar" aria-hidden="true" />
            <span>{scene.time_of_day}</span>
          </div>
        </div>
      )}
    </div>
  );
}
