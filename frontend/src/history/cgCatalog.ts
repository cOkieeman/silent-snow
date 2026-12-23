import type { PresentationCue, StoryBlock } from '../contracts/public';

/**
 * Public-safe CG gallery metadata for 《哀鸿 · 雪落无声》.
 * Strictly contains NO private trigger conditions, GM notes, or spoiler plots (R17).
 * Unseen slots NEVER reveal these labels to normal players; only unlocked CGs
 * or explicit Writer Mode previews display poetic scene framing.
 */

export interface PublicCgCatalogEntry {
  assetId: string;
  poeticLabel: string;
  eraLocation: string;
  moodBgmId: 'bgm_winter_snow' | 'bgm_courtyard_whisper' | 'bgm_elopement_promise' | 'bgm_spring_thaw';
  atmosphereExcerpt: string;
}

export const PUBLIC_CG_CATALOG: readonly PublicCgCatalogEntry[] = [
  {
    assetId: 'cg_01',
    poeticLabel: '雪落故人面',
    eraLocation: '顺治六年 · 偏院门边',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '门开着，寒风裹着院里的药香吹出来。四年别离，此刻只隔着一道门槛。'
  },
  {
    assetId: 'cg_02',
    poeticLabel: '镜前旧妆痕',
    eraLocation: '顺治六年 · 梳妆内室',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '铜镜里的烛火微微一晃，她垂眸理了理袖口，神色收得极静。'
  },
  {
    assetId: 'cg_03',
    poeticLabel: '青灯共语夜',
    eraLocation: '顺治六年 · 偏院灯下',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '窗纸外雪声细碎，一盏油灯把两人的影子并排拉在青砖墙上。'
  },
  {
    assetId: 'cg_04',
    poeticLabel: '廊檐残雪霁',
    eraLocation: '顺治六年 · 府邸回廊',
    moodBgmId: 'bgm_winter_snow',
    atmosphereExcerpt: '檐角冰棱滴滴答答落下，院里四下无人，风声里夹着隐约的脚步。'
  },
  {
    assetId: 'cg_05',
    poeticLabel: '古庙冷香烟',
    eraLocation: '顺治六年 · 城北旧庙',
    moodBgmId: 'bgm_winter_snow',
    atmosphereExcerpt: '香灰早冷，残雪从破窗斜扑进来，殿角只余一缕未散的沉静气息。'
  },
  {
    assetId: 'cg_06',
    poeticLabel: '掌中约南归',
    eraLocation: '顺治六年 · 离京前夜',
    moodBgmId: 'bgm_elopement_promise',
    atmosphereExcerpt: '她轻轻抬眼望过来，声音很轻，却把往后的路一字一字落进了心里。'
  },
  {
    assetId: 'cg_07',
    poeticLabel: '春水渡江风',
    eraLocation: '顺治六年 · 城外渡口',
    moodBgmId: 'bgm_spring_thaw',
    atmosphereExcerpt: '冰面初融，渡船离岸渐远。回望北城烟云，早春的风正迎面吹来。'
  },
  {
    assetId: 'cg_08',
    poeticLabel: '雪窗留蝶影',
    eraLocation: '顺治六年 · 偏院窗前',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '窗棂外寒色未退，她轻声说起落在眼前的微光，语气里添了几分舍不得。'
  },
  {
    assetId: 'cg_09',
    poeticLabel: '素庭雪中舞',
    eraLocation: '顺治六年 · 府中雪庭',
    moodBgmId: 'bgm_winter_snow',
    atmosphereExcerpt: '残雪映着青砖庭院，长袖翻飞之际，静得只剩衣袂拂过寒风的轻响。'
  },
  {
    assetId: 'cg_10',
    poeticLabel: '薄纱隔戏声',
    eraLocation: '顺治六年 · 鸣玉园纱帐',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '台上锣鼓正远，一重轻纱隔开满园喧嚣，她回过脸来轻轻抬了抬手。'
  },
  {
    assetId: 'cg_11',
    poeticLabel: '霜台初上弦',
    eraLocation: '顺治六年 · 什刹海夜宴',
    moodBgmId: 'bgm_winter_snow',
    atmosphereExcerpt: '灯火倒映在冰湖之上，青衣身影缓缓步下木台，四下万籁俱寂。'
  },
  {
    assetId: 'cg_12',
    poeticLabel: '并辔出北城',
    eraLocation: '顺治六年 · 京郊官道',
    moodBgmId: 'bgm_elopement_promise',
    atmosphereExcerpt: '车轮碾过早春微融的积雪，城门渐远，帘外风声里终于透出几分松快。'
  },
  {
    assetId: 'cg_13',
    poeticLabel: '窗影落子声',
    eraLocation: '顺治六年 · 府中静室',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '暖阁窗棂半掩，黑白棋子轻落枰上，偶有低声浅笑隔着寒风飘出。'
  },
  {
    assetId: 'cg_14',
    poeticLabel: '寒冰生死拥',
    eraLocation: '顺治六年 · 什刹海冰面',
    moodBgmId: 'bgm_elopement_promise',
    atmosphereExcerpt: '冰湖夜色苍茫，寒水浸透衣襟，却被那一双死死攥紧的手拉回人间。'
  },
  {
    assetId: 'cg_15',
    poeticLabel: '病榻雪霁时',
    eraLocation: '顺治六年 · 病榻窗前',
    moodBgmId: 'bgm_courtyard_whisper',
    atmosphereExcerpt: '药香漫过静室，雪光透窗落在素被一角，她轻轻抬眼望向床前的人。'
  }
] as const;

export function getPublicCgEntry(assetId: string | null | undefined): PublicCgCatalogEntry | null {
  if (!assetId) return null;
  return PUBLIC_CG_CATALOG.find((item) => item.assetId === assetId) ?? null;
}

export interface CgReplayMoment {
  assetId: string;
  poeticLabel: string;
  eraLocation: string;
  excerpt: string;
  moodBgmId: PublicCgCatalogEntry['moodBgmId'];
  unlockedByPlayer: boolean;
  isWriterPreview: boolean;
  turnId: string | null;
}

/**
 * Builds the rich "moment the CG unfolded" replay payload for CgCurtain.
 * - If the player unlocked this CG during play, extracts the real lunar date, location,
 *   and narration/dialogue excerpt from the matching turn (plus turnId for 1-click backtrack).
 * - In Writer Mode preview (when not yet unlocked in this save), falls back to public-safe
 *   poetic scene framing without mutating seen_cg_asset_ids.
 */
export function buildCgReplayMoment(params: {
  assetId: string | null | undefined;
  seenCgAssetIds: string[];
  developerMode: boolean;
  cues: PresentationCue[];
  blocks: StoryBlock[];
  fallbackDate?: string;
  fallbackLocation?: string;
}): CgReplayMoment | null {
  const { assetId, seenCgAssetIds, developerMode, cues, blocks, fallbackDate, fallbackLocation } =
    params;
  if (!assetId) return null;

  const unlockedByPlayer = seenCgAssetIds.includes(assetId);
  if (!unlockedByPlayer && !developerMode) return null;

  const catalog = getPublicCgEntry(assetId);
  const matchingCue = [...cues]
    .reverse()
    .find((c) => c.channel === 'cg' && c.asset_id === assetId);

  let eraLocation = catalog?.eraLocation ?? '顺治六年 · 早春北京';
  let excerpt = catalog?.atmosphereExcerpt ?? '画卷徐徐展开，那一刻的声息与光影仍历历在目。';
  let turnId: string | null = null;

  if (unlockedByPlayer && matchingCue) {
    // Match turn by anchor block or turn_id on cue
    const anchorBlock = matchingCue.anchor_block_id
      ? blocks.find((b) => b.block_id === matchingCue.anchor_block_id)
      : undefined;
    const matchedTurnId = anchorBlock?.turn_id ?? null;

    if (matchedTurnId) {
      turnId = matchedTurnId;
      let curDate = fallbackDate || '顺治六年';
      let curLoc = fallbackLocation || '京师';
      const turnLines: string[] = [];

      for (const b of blocks) {
        if (b.kind === 'scene_break' && b.scene_meta) {
          curDate = b.scene_meta.lunar_date || curDate;
          curLoc = b.scene_meta.location_label || curLoc;
        }
        if (b.turn_id === matchedTurnId) {
          if (b.kind === 'dialogue' && b.text?.trim()) {
            const who = b.speaker?.display_name ? `${b.speaker.display_name}：` : '';
            turnLines.push(`${who}${b.text.trim()}`);
          } else if (b.kind === 'narration' && b.text?.trim()) {
            turnLines.push(b.text.trim());
          }
        }
      }

      if (curDate || curLoc) {
        eraLocation = [curDate, curLoc].filter(Boolean).join(' · ');
      }
      if (turnLines.length > 0) {
        const joined = turnLines.slice(0, 2).join('\n');
        excerpt = joined.length > 130 ? `${joined.slice(0, 128)}…` : joined;
      }
    }
  }

  return {
    assetId,
    poeticLabel: catalog?.poeticLabel ?? '画卷旧影',
    eraLocation,
    excerpt,
    moodBgmId: catalog?.moodBgmId ?? 'bgm_courtyard_whisper',
    unlockedByPlayer,
    isWriterPreview: !unlockedByPlayer && developerMode,
    turnId
  };
}
