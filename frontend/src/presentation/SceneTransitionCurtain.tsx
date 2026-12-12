import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SceneMeta } from '../contracts/public';
import { sceneTimeLabel } from '../play/storyTime';
import { audioEngine } from './audioEngine';
import './presentation.css';

interface SceneTransitionCurtainProps {
  campaignId: string | null;
  scene: SceneMeta | null;
  active: boolean;
  enabled: boolean;
  reducedMotion: boolean;
}

interface TransitionBannerState {
  id: string;
  isDayTurn: boolean;
  era: string;
  dayHeading: string;
  place: string;
  mood: string;
}

function deriveSceneMoodLine(locationLabel: string, timeOfDay: string): string {
  const loc = locationLabel || '';
  if (/永定门|城门/.test(loc)) return '残雪压城砖 · 暮风吹客衣';
  if (/偏院|梳妆|内室|里屋|厢房/.test(loc)) return '旧墙垂雪 · 院内静寂';
  if (/外墙|墙缝/.test(loc)) return '一墙隔寒风 · 细语声可闻';
  if (/痘神庙/.test(loc)) return '冷庙残香 · 檐雪微融';
  if (/火德|什刹海/.test(loc)) return '香灰初冷 · 古柏风清';
  if (/观察院/.test(loc)) return '孤灯照冬夜 · 静候晨钟';
  if (/王府|府邸/.test(loc)) return '朱门深锁 · 庭院幽沉';
  if (/渡口|城外|江南|河岸/.test(loc)) return '冰消春水生 · 帆影向南去';
  if (/街|市|茶肆|酒楼|铺|戏院/.test(loc)) return '早春京师 · 人声渐起';
  if (/夜|子|亥|戌/.test(timeOfDay || '')) return '更声远去 · 夜色渐深';
  return '早春京师 · 雪落无声';
}

/**
 * Cinematic dual-theme Scene Shift Curtain (宣纸浅雾 / 松烟墨幕).
 * Triggers ONLY when location or lunar date genuinely changes inside the same active campaign.
 * Tap/click anywhere to dismiss immediately; auto-skips when reducedMotion or disabled.
 */
export function SceneTransitionCurtain({
  campaignId,
  scene,
  active,
  enabled,
  reducedMotion
}: SceneTransitionCurtainProps) {
  const [banner, setBanner] = useState<TransitionBannerState | null>(null);
  const prevRef = useRef<{ campaignId: string; location: string; date: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  const dismiss = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setBanner(null);
  };

  useEffect(() => {
    if (!campaignId || !scene) {
      prevRef.current = null;
      return;
    }

    const curLoc = (scene.location_label || '').trim();
    const curDate = (scene.lunar_date || '').trim();
    const prev = prevRef.current;
    prevRef.current = { campaignId, location: curLoc, date: curDate };

    // Only animate real in-story transitions within the same campaign while actively playing
    if (!prev || prev.campaignId !== campaignId || !active || !enabled || reducedMotion) {
      return;
    }

    const locationChanged = Boolean(curLoc && curLoc !== prev.location);
    const dateChanged = Boolean(curDate && curDate !== prev.date);
    if (!locationChanged && !dateChanged) return;

    const era = dateChanged
      ? '顺治六年 · 早春北京'
      : [curDate, sceneTimeLabel(scene)].filter(Boolean).join(' · ') || '顺治六年 · 早春';
    const dayHeading = curDate || '次日';
    const place = curLoc || '京师';
    const mood = dateChanged
      ? [place, sceneTimeLabel(scene)].filter(Boolean).join(' · ')
      : deriveSceneMoodLine(place, scene.time_of_day);

    audioEngine.playUiSfx('scene');
    setBanner({
      id: `${Date.now()}_${place}`,
      isDayTurn: dateChanged,
      era,
      dayHeading,
      place,
      mood
    });

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setBanner(null);
      timerRef.current = null;
    }, dateChanged ? 1850 : 1450);
  }, [campaignId, scene?.location_label, scene?.lunar_date, scene?.time_of_day, active, enabled, reducedMotion]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    },
    []
  );

  return (
    <AnimatePresence>
      {banner && (
        <motion.div
          key={banner.id}
          className="scene-shift-curtain"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
          onClick={dismiss}
          role="status"
          aria-live="polite"
          aria-label={`场景切换至 ${banner.place}`}
        >
          <motion.div
            className={`scene-shift-card ${banner.isDayTurn ? 'is-almanac' : ''}`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          >
            {banner.isDayTurn ? (
              <>
                <span className="almanac-vline" aria-hidden="true" />
                <div className="scene-shift-era">{banner.era}</div>
                <div className="almanac-day-heading tabular">{banner.dayHeading}</div>
                <div className="scene-shift-mood">{banner.mood}</div>
                <span className="almanac-vline is-bottom" aria-hidden="true" />
              </>
            ) : (
              <>
                <div className="scene-shift-era tabular">{banner.era}</div>
                <div className="scene-shift-place-row">
                  <span className="scene-shift-rule" aria-hidden="true" />
                  <span className="scene-shift-place">{banner.place}</span>
                  <span className="scene-shift-rule" aria-hidden="true" />
                </div>
                <div className="scene-shift-mood">{banner.mood}</div>
              </>
            )}
            <div className="scene-shift-skip">轻点画面可立即略过</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
