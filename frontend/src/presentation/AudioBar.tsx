import { useEffect, useMemo } from 'react';
import { getCachedAsset, type PublicAssetManifest } from '../contracts/assetManifest';
import type { PresentationCue, StoryBlock } from '../contracts/public';
import { IconMusic, IconMute } from '../design/icons';
import { audioEngine } from './audioEngine';
import './presentation.css';

interface AudioBarProps {
  manifest?: PublicAssetManifest | null;
  cues?: PresentationCue[];
  storyBlocks?: StoryBlock[];
  trackId: string | null;
  trackTitle: string | null;
  sceneLocation?: string | null;
  endingPhase?: string | null;
  playing: boolean;
  muted: boolean;
  volume: number;
  bgmVolume?: number;
  ambienceVolume?: number;
  sfxVolume?: number;
  onTogglePlay: (trackId: string | null, bgmUrl: string | null) => void;
  variant?: 'default' | 'dark';
  compact?: boolean;
}

const OTHER_SPEAKER_RE = /知宥|老林头|春杏|多铎|多尔衮|顾福|婆子|掌柜|管事|门卫|郎中/;
const NEGATION_OR_HYPOTHETICAL_RE =
  /不能|不会|不愿|不想|不敢|别|莫|岂能|怎能|怎敢|还没|并未|并非|不是要|没说要|拒绝|摇头|若|如果|假如|尚未/;
const AFFIRMATIVE_DIALOGUE_RE =
  /(?:我(?:愿意|答应|肯)?(?:跟|同|随|与)你(?:一起|一道|一块儿?)?(?:走|离开|回扬州|南下|出城|出京|离府)|(?:好|嗯)[，,、\s]+(?:我)?(?:跟|同|随)你走)/;
const AFFIRMATIVE_NARRATION_RE =
  /(?:(?:翩翩|她)[^。！？]{0,18}(?:亲口)?(?:答应|点头|应承|应下)[^。！？]{0,10}(?:跟|同|随|与)(?:他|知宥)(?:一起|一道)?(?:走|离开|离府|出城|同行)|「[^」]{0,8}我(?:愿意|答应)?(?:跟|同|随)你(?:一起)?走[^」]{0,4}」)/;

function hasPianpianAgreedToLeave(blocks: StoryBlock[]): boolean {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (block.kind !== 'dialogue' && block.kind !== 'narration') continue;
    const text = block.text?.trim();
    if (!text) continue;

    const sentences = text.split(/[。！？!?\n]+/).filter(Boolean);
    if (block.kind === 'dialogue') {
      const speakerName = block.speaker?.display_name ?? '';
      if (speakerName && OTHER_SPEAKER_RE.test(speakerName)) continue;
      for (const sentence of sentences) {
        if (/[？?吗么呢]$/.test(sentence.trim())) continue;
        if (NEGATION_OR_HYPOTHETICAL_RE.test(sentence)) continue;
        if (AFFIRMATIVE_DIALOGUE_RE.test(sentence)) return true;
      }
    } else {
      for (const sentence of sentences) {
        if (/[？?]$/.test(sentence.trim())) continue;
        if (NEGATION_OR_HYPOTHETICAL_RE.test(sentence)) continue;
        if (AFFIRMATIVE_NARRATION_RE.test(sentence)) return true;
      }
    }
  }
  return false;
}

export function resolveSceneBgmAsset(
  manifest: PublicAssetManifest | null | undefined,
  explicitTrackId: string | null | undefined,
  sceneLocation: string | null | undefined,
  endingPhase: string | null | undefined,
  storyBlocks: StoryBlock[] = []
): { id: string; title: string; url: string | null } {
  const safeManifest = manifest ?? null;
  const explicitAsset =
    explicitTrackId && explicitTrackId !== 'bgm_default'
      ? getCachedAsset(safeManifest, explicitTrackId)
      : null;
  if (explicitAsset && explicitAsset.url) {
    return {
      id: explicitTrackId!,
      title: explicitAsset.title || '',
      url: explicitAsset.url
    };
  }

  const elopementAgreed = hasPianpianAgreedToLeave(storyBlocks);
  const loc = sceneLocation || '';
  let picked: { id: string; title: string };
  if (endingPhase || /北京城外|渡口|江南|河岸|歇脚/.test(loc)) {
    picked = { id: 'bgm_spring_thaw', title: '融冰南归' };
  } else if (elopementAgreed) {
    picked = { id: 'bgm_elopement_promise', title: '前世' };
  } else if (/偏院|梳妆|门边|内室|客房|观察院|里屋|屋内|厢房|书房/.test(loc)) {
    picked = { id: 'bgm_courtyard_whisper', title: '偏院低语' };
  } else {
    picked = { id: 'bgm_winter_snow', title: '早春静雪' };
  }

  const asset =
    getCachedAsset(safeManifest, picked.id) ?? getCachedAsset(safeManifest, 'bgm_winter_snow');
  return {
    id: asset?.asset_id ?? picked.id,
    title: asset?.title ?? picked.title,
    url: asset?.url ?? null
  };
}

/**
 * 《翩翩集》-inspired pill audio control backed by the 3-channel audio engine
 * (`bgm` / `ambience` / `sfx`).
 * - Shares global `playing` state across Desktop/Mobile shells & Settings volume slider.
 * - Plays real antique Ogg Vorbis tracks from PublicAssetManifest when present.
 * - Unlocks cleanly on user gesture and NEVER restarts when trackId stays unchanged (R16).
 */
export function AudioBar({
  manifest = null,
  cues = [],
  storyBlocks = [],
  trackId,
  trackTitle,
  sceneLocation = null,
  endingPhase = null,
  playing,
  muted,
  volume,
  bgmVolume = 1,
  ambienceVolume = 0.8,
  sfxVolume = 0.9,
  onTogglePlay,
  variant = 'default',
  compact = false
}: AudioBarProps) {
  const resolvedBgm = useMemo(
    () => resolveSceneBgmAsset(manifest, trackId, sceneLocation, endingPhase, storyBlocks),
    [manifest, trackId, sceneLocation, endingPhase, storyBlocks]
  );
  const bgmUrl = resolvedBgm.url;
  const effectiveTrackId = resolvedBgm.id;

  const loc = sceneLocation || '';
  const isIndoor =
    /内|屋|房|殿|院门边|梳妆|铺|戏院|观|客房|观察院|偏院|歇脚|里屋|书房|厢房/.test(loc) &&
    !/门外|路上|场院|街面|城外|渡口|外墙/.test(loc);
  const defaultAmbId = isIndoor ? 'amb_indoor_hearth' : 'amb_winter_wind';
  const defaultAmbUrl = getCachedAsset(manifest, defaultAmbId)?.url ?? null;

  // Adjust winter wind warmth between outdoor scenes and interior rooms
  useEffect(() => {
    audioEngine.setSceneOutdoor(!isIndoor);
  }, [isIndoor]);

  // Sync volume, per-channel weights & mute smoothly
  useEffect(() => {
    audioEngine.setChannelVolumes({
      bgm: bgmVolume,
      ambience: ambienceVolume,
      sfx: sfxVolume
    });
  }, [bgmVolume, ambienceVolume, sfxVolume]);

  useEffect(() => {
    audioEngine.setVolumeAndMute(volume, muted || !playing);
  }, [volume, muted, playing]);

  // Sync BGM channel on track changes without interrupting unchanged tracks (R16)
  useEffect(() => {
    if (!playing) return;
    void audioEngine.syncBgm(effectiveTrackId, bgmUrl);
  }, [effectiveTrackId, bgmUrl, playing]);

  // Sync ambience (explicit cue or scene-aware real Ogg ambience) & one-shot sfx cues
  useEffect(() => {
    if (!playing || muted || !manifest) return;
    const latestAmbience = [...cues]
      .reverse()
      .find((c) => c.channel === 'ambience' && (c.action === 'play' || c.action === 'stop'));
    if (latestAmbience) {
      if (latestAmbience.action === 'stop') {
        void audioEngine.syncAmbience(null, null);
      } else {
        const ambAsset = getCachedAsset(manifest, latestAmbience.asset_id);
        void audioEngine.syncAmbience(latestAmbience.asset_id, ambAsset?.url ?? null);
      }
    } else if (defaultAmbUrl) {
      void audioEngine.syncAmbience(defaultAmbId, defaultAmbUrl);
    }

    for (const cue of cues) {
      if (cue.channel === 'sfx' && cue.action === 'play') {
        const sfxAsset = getCachedAsset(manifest, cue.asset_id);
        audioEngine.playSfxOnce(cue.cue_id, sfxAsset?.url ?? null);
      }
    }
  }, [cues, manifest, playing, muted, defaultAmbId, defaultAmbUrl]);

  const label = resolvedBgm.title || trackTitle || '早春静雪';
  const active = playing && !muted;

  return (
    <button
      type="button"
      className={`audio-pill ${variant === 'dark' ? 'on-dark' : ''} ${compact ? 'is-compact' : ''}`}
      onClick={() => onTogglePlay(effectiveTrackId, bgmUrl)}
      aria-pressed={active}
      title={active ? `暂停环境配乐（${label}）` : `开启环境配乐（${label}）`}
    >
      {active ? <IconMusic size={14} /> : <IconMute size={14} />}
      <span className={`audio-pill-dot ${active ? 'is-playing' : ''}`} />
      <span>{active ? '配乐' : '静音'}</span>
      {!compact && (
        <>
          <span className="audio-pill-sep">|</span>
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
