import type { KeyboardEvent } from 'react';
import type { PlayerSnapshot, StoryBlock } from '../contracts/public';

/**
 * Shared composer permission, gate-hint, fast-forward presets, and IME-safe submit guard
 * consumed identically by Desktop `PlayComposer` and Mobile `MobilePlayBar`.
 */

export const FAST_FORWARD_OPTIONS = [
  { minutes: 60, label: '半个时辰' },
  { minutes: 240, label: '两个时辰' },
  { minutes: 720, label: '至次日' }
] as const;

export interface ComposerGateState {
  isIntroBlocked: boolean;
  canAsk: boolean;
  canContinue: boolean;
  canFastForward: boolean;
  canRegenerate: boolean;
  canRewriteFailedTurn: boolean;
  actionGateHint: string | null;
  softRecoveryHint: string | null;
  isInputBlocked: boolean;
  placeholder: string;
  submitLabel: string;
}

export function submissionType(intro: boolean, mode: 'action' | 'ooc', text: string) {
  if (intro && text.trim() === '开始') return 'confirm_intro';
  return intro || mode === 'ooc' ? 'ooc_question' : 'player_action';
}

export function deriveComposerGateState(
  snapshot: PlayerSnapshot,
  composerMode: 'action' | 'ooc',
  draft: string,
  compactCopy = false
): ComposerGateState {
  const isIntroBlocked =
    Boolean(snapshot.intro_pending) || snapshot.allowed_commands.includes('confirm_intro');
  const canAsk = snapshot.allowed_commands.includes('ooc_question');

  const canContinue =
    snapshot.allowed_commands.includes('continue_narration') &&
    snapshot.response_point !== 'npc_question_pending' &&
    snapshot.response_point !== 'decision_confirmation' &&
    snapshot.response_point !== 'ended_or_epilogue' &&
    !snapshot.pending_fate &&
    !snapshot.needs_specialty_setup &&
    !isIntroBlocked;

  // Strictly honor engine permission so Rewrite NEVER appears on forbidden/dice-locked turns
  const canRegenerate = snapshot.allowed_commands.includes('regenerate_latest');

  const canRewriteFailedTurn =
    (snapshot.turn_phase === 'failed' || snapshot.turn_phase === 'stopped') &&
    snapshot.allowed_commands.includes('player_action');

  const canFastForward =
    snapshot.allowed_commands.includes('fast_forward') &&
    (canContinue || snapshot.response_point === 'free_action') &&
    !isIntroBlocked &&
    !canRewriteFailedTurn;

  const actionGateHint = (() => {
    // During intro_pending, keep composer WIDE OPEN for free pre-game Q&A (auto-routed as ooc_question)
    if (isIntroBlocked) {
      return null;
    }
    if (composerMode !== 'action') {
      if (!canAsk && (snapshot.turn_phase === 'failed' || snapshot.turn_phase === 'stopped')) {
        return compactCopy
          ? '本轮未落笔，请先切回行动改写重发或点「重试本轮」'
          : '本轮尚未落笔，请先切回「行动」改写重发，或点击上方「重试本轮」';
      }
      return canAsk ? null : '请先处理当前回合，再场外提问';
    }
    if (snapshot.needs_specialty_setup) {
      return compactCopy ? '请先在上方择定一项本事' : '请先在上方择定方知宥的一项本事';
    }
    if (snapshot.pending_fate) return '请先在上方完成命运骰掷点';
    if (snapshot.pending_decision && !snapshot.allowed_commands.includes('player_action')) {
      return compactCopy ? '请先在上方完成或取消检定' : '请先在上方完成或取消本次检定';
    }
    if (
      (snapshot.turn_phase === 'failed' || snapshot.turn_phase === 'stopped') &&
      !canRewriteFailedTurn
    ) {
      return compactCopy
        ? '本次骰点已锁定，请点击上方「重试本轮」'
        : '本次骰点已锁定，请点击上方「重试本轮」完成结算';
    }
    if (snapshot.ending?.phase === 'afterword') {
      return compactCopy
        ? '已入终章后记，请点上方「续读后记」收束此卷'
        : '已进入终章后记，请点击上方「续读后记」收束此卷，或点上方「回溯」续写前文';
    }
    if (snapshot.ending?.phase === 'finished') {
      return '此卷已终，可前往「旧卷」回溯另开支线';
    }
    if (
      !snapshot.allowed_commands.includes('player_action') &&
      snapshot.allowed_commands.includes('continue_narration')
    ) {
      return compactCopy
        ? '请点「更多操作」中的「继续推进」续读下文'
        : '当前段落需由主持续写，请点击右侧「…」中的「继续推进」';
    }
    return null;
  })();

  const softRecoveryHint =
    !isIntroBlocked && composerMode === 'action' && canRewriteFailedTurn && draft.trim().length === 0
      ? compactCopy
        ? '本轮未落笔：可直接改写重发，或点上方「重试本轮」'
        : '本轮尚未落笔：可直接改写重发，或点击上方「重试本轮」'
      : null;

  const asking = composerMode === 'ooc';
  const placeholder = isIntroBlocked
    ? '输入“开始”或提出疑问'
    : asking
      ? '想问什么？'
      : snapshot.pending_question
        ? `回复${snapshot.pending_question.asker_display_name}…`
        : '写下你的话或动作';
  const type = submissionType(isIntroBlocked, composerMode, draft);
  const submitLabel = type === 'confirm_intro' ? '开始' : type === 'ooc_question' ? '提问' : '落笔';

  return {
    isIntroBlocked,
    canAsk,
    canContinue,
    canFastForward,
    canRegenerate,
    canRewriteFailedTurn,
    actionGateHint,
    softRecoveryHint,
    isInputBlocked: Boolean(actionGateHint),
    placeholder: actionGateHint ? '等待本轮处理' : placeholder,
    submitLabel
  };
}

/**
 * Prefer public per-turn suggestions. Only the fixed opening offers local drafts
 * outside developer mode, while its final question is still the current block.
 */
export function getSuggestedActions(
  snapshot: PlayerSnapshot,
  includeSceneFallback: boolean,
  latestBlock?: StoryBlock
): string[] {
  if (
    snapshot.pending_decision ||
    snapshot.needs_specialty_setup ||
    snapshot.pending_fate ||
    snapshot.intro_pending ||
    snapshot.allowed_commands.includes('confirm_intro') ||
    snapshot.ending?.phase === 'afterword' ||
    snapshot.ending?.phase === 'finished' ||
    !snapshot.allowed_commands.includes('player_action')
  ) {
    return [];
  }

  if (Array.isArray(snapshot.suggested_actions) && snapshot.suggested_actions.length > 0) {
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const raw of snapshot.suggested_actions) {
      if (typeof raw !== 'string') continue;
      const text = raw.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      cleaned.push(text);
      if (cleaned.length >= 3) break;
    }
    if (cleaned.length > 0) return cleaned;
  }

  if (
    snapshot.scene.location_label === '永定门外' &&
    snapshot.turn_phase === 'committed' &&
    latestBlock?.turn_id === snapshot.current_turn_id &&
    latestBlock.kind === 'narration' &&
    latestBlock.text.startsWith('顺治六年二月初十，傍晚。你叫方知宥') &&
    latestBlock.text.endsWith('你要不要凑近一点偷听？')
  ) {
    return [
      '我把行囊往肩上提了提，往前挪半步，听听他们说什么。',
      '我不往前凑，只留心当差的人在查什么。',
      '我问身后的人：“这几天进城都查得这么细吗？”'
    ];
  }

  return includeSceneFallback ? getDevQuickPrompts(snapshot) : [];
}

export function getDevQuickPrompts(snapshot: PlayerSnapshot): string[] {
  if (
    snapshot.pending_decision ||
    snapshot.needs_specialty_setup ||
    snapshot.pending_fate ||
    snapshot.ending?.phase === 'afterword' ||
    snapshot.ending?.phase === 'finished' ||
    !snapshot.allowed_commands.includes('player_action')
  ) {
    return [];
  }

  const loc = snapshot.scene.location_label || '';
  const date = snapshot.scene.lunar_date || '';
  const time = snapshot.scene.time_of_day || '';
  const vis = snapshot.active_stage.visibility_mode;
  const phase = snapshot.ending?.phase;

  // 1. 终章与和解阶段（仅和解阶段允许自由发言；后记阶段仅续读收尾）
  if (phase === 'reconciliation') {
    return [
      '轻声回应她，把这几年心里没说完的话坦白说清',
      '不再急着催她，只静静听她把话说完'
    ];
  }

  // 2. 城门初入（仅真正身处永定门时才出现队列相关建议）
  if (/永定门/.test(loc)) {
    return [
      '凑近前头那两个人，偷听他们在说什么',
      '不动声色退出队伍，先去城外找客栈歇脚'
    ];
  }

  // 3. 痘神庙后殿 / 观察院 / 收容处 / 客舍初夜
  if (/后殿|观察院|收容处/.test(loc)) {
    if (/夜|晚|暮/.test(time) || /初十/.test(date)) {
      return [
        '道谢后在铺上躺下，闭眼睡到天亮',
        '向看院人打听这院子里的规矩与明日安排'
      ];
    }
    return [
      '起身整理衣裳，出门往痘神庙前殿走去',
      '向看院人打听附近有没有什么动静'
    ];
  }

  // 4. 城外渡口 / 离京官道
  if (/渡口|城外|官道/.test(loc)) {
    return [
      '留意周围渡口盘查的动静，先护着她登船',
      '低声问她：眼下真要动身离京了吗？'
    ];
  }

  // 5. 隔墙 / 未知声源（优先贴合视野，避免穿帮建议）
  if (vis === 'unknown_voice') {
    return [
      '屏住呼吸贴近墙边，先听清里头的说话声',
      '压低声音隔墙试探着问一句：“里头是哪位？”'
    ];
  }
  if (vis === 'behind_wall' || /外墙|墙缝/.test(loc)) {
    return [
      '隔着墙轻叩两下，压低声音问她近来可好',
      '留意四周巡夜动静，确认无人再把东西递进去'
    ];
  }

  // 6. 痘神庙（区分当面与未相遇）
  if (/痘神庙/.test(loc)) {
    if (vis === 'face_to_face') {
      return [
        '走近半步，低声说：“别一个人硬扛了，跟我离开北京吧。”',
        '先不急着劝，轻声问她眼下最放心不下的是什么'
      ];
    }
    return [
      '缓步走近神像前，看清那道正在上香的身影',
      '先站在殿门柱影下，静静观察四周动静'
    ];
  }

  // 7. 火德观 / 京城街面调查线
  if (/火德观/.test(loc)) {
    return [
      '上前向老林头拱手搭话，顺势打听近来府里的消息',
      '先站在观外香客堆里听听旁人都在议论什么'
    ];
  }
  if (/衣饰铺|戏院|京城街面|木料行/.test(loc)) {
    return [
      '不动声色向掌柜或伙计打听近几日王府与城里的风声',
      '先买些日常物件做掩护，再留意街面上来往的人'
    ];
  }

  // 8. 王府 / 偏院 / 梳妆室（含自由潜入场景）
  if (/王府|偏院|梳妆|里屋/.test(loc)) {
    if (vis === 'face_to_face') {
      return [
        '压低声音问她眼下府里盘查紧不紧，商量脱身时机',
        '先倾听她的话，确认她的心意再做打算'
      ];
    }
    return [
      '借着廊柱阴影细听屋里和外廊的脚步声',
      '先退到暗处观察侍卫巡逻的空当'
    ];
  }

  // 9. 开放世界任意未预设自由场景（按在场状态智能兜底）
  if (vis === 'face_to_face') {
    return [
      '接住她方才的话头，把你的想法坦诚相告',
      '暂不打断，留心她眼下的神色与周围动静'
    ];
  }
  return [
    '先环顾四周环境，留意附近有没有可疑动静或熟人',
    '顺着眼前线索往前走几步，找人打听情况'
  ];
}

/**
 * Returns true if the keydown event represents a genuine Enter-to-submit outside
 * Chinese/Japanese/Korean IME composition.
 */
export function isSafeComposerEnterSubmit(
  e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
  composing: boolean
): boolean {
  if (e.repeat || composing || e.nativeEvent.isComposing || e.keyCode === 229) return false;
  return e.key === 'Enter' && !e.shiftKey;
}
