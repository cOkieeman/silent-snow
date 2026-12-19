import { isEditableBook } from '../../shared/storyBooks.mjs';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  PromptSegment,
  PromptSegmentKind,
  StoryBlock,
  TurnSourceTrace
} from '../contracts/public';
import {
  IconClose,
  IconDownload,
  IconHistoryBack,
  IconRefresh
} from '../design/icons';
import { exportTextFile } from '../platform/fileExport';
import { fetchLastTurnSourceTrace } from '../platform/writerWorkbench';
import type { GameSessionController } from '../session/useGameSession';
import {
  PermanentDocEditor,
  TailReminderEditor,
  WorldbookEditor
} from './WriterInlineEditors';

export type WriterViewportTab = 'live' | 'permanent' | 'worldbook' | 'tail';

export interface WriterLastEditedHint {
  kind: 'manual' | 'characters' | 'supplement';
  label: string;
  snippet: string;
  savedAt: string;
}

interface WriterPromptViewportProps {
  open: boolean;
  onClose: () => void;
  mode: 'desktop' | 'mobile';
  docked?: boolean;
  activeTab?: WriterViewportTab;
  onActiveTabChange?: (tab: WriterViewportTab) => void;
  session: GameSessionController;
  lastEditedHint?: WriterLastEditedHint | null;
  onLastEditedHintChange?: (hint: WriterLastEditedHint | null) => void;
}

const KIND_META: Record<
  PromptSegmentKind,
  { badge: string; short: string; colorClass: string; defaultExpanded: boolean }
> = {
  manual: {
    badge: '主持手册',
    short: '手册',
    colorClass: 'is-purple',
    defaultExpanded: false
  },
  characters: {
    badge: '人物设定',
    short: '人物',
    colorClass: 'is-blue',
    defaultExpanded: false
  },
  supplement: {
    badge: '编剧补充规则',
    short: '补充规则',
    colorClass: 'is-emerald',
    defaultExpanded: true
  },
  player_input: {
    badge: '我的本轮输入',
    short: '我的输入',
    colorClass: 'is-red',
    defaultExpanded: true
  },
  lore_excerpt: {
    badge: '原著考据摘录',
    short: '原著考据',
    colorClass: 'is-cyan',
    defaultExpanded: true
  },
  scene_state: {
    badge: '当前场景与状态',
    short: '场景状态',
    colorClass: 'is-slate',
    defaultExpanded: false
  },
  history: {
    badge: '近期对话流',
    short: '近期对话',
    colorClass: 'is-slate',
    defaultExpanded: false
  },
  system_rules: {
    badge: '系统契约',
    short: '契约',
    colorClass: 'is-slate',
    defaultExpanded: false
  }
};

type FilterKey = 'all' | 'manual' | 'characters' | 'supplement' | 'player_input' | 'other';

function classifyLegacySourceRef(ref: string): PromptSegmentKind {
  if (ref.includes('00_开团与主持手册')) return 'manual';
  if (ref.includes('01_人物')) return 'characters';
  if (ref.includes('03_编剧补充规则')) return 'supplement';
  return 'lore_excerpt';
}

function buildFallbackSegments(
  trace: TurnSourceTrace | null,
  blocks: StoryBlock[]
): PromptSegment[] {
  const list: PromptSegment[] = [];
  if (trace) {
    trace.sources.forEach((src, idx) => {
      const kind = classifyLegacySourceRef(src.ref);
      list.push({
        id: `legacy_${idx}_${src.ref}`,
        kind,
        label: src.ref,
        role: kind === 'lore_excerpt' ? 'user' : 'system',
        characters: src.characters,
        est_tokens: Math.round(src.characters * 0.72),
        text: `【当前引擎返回摘要】${src.ref}（${src.characters} 字${src.truncated ? '，已截断' : ''}）。\n待引擎完成全本常驻升级后，此处将直接展开 100% 原文内容。`,
        truncated: src.truncated
      });
    });
  }

  const latestPlayer = [...blocks].reverse().find(
    (b) => b.kind === 'player_action' && b.turn_id === trace?.turn_id
  );
  if (latestPlayer) {
    list.push({
      id: `player_${latestPlayer.block_id}`,
      kind: 'player_input',
      label: '本轮我的输入',
      role: 'user',
      characters: latestPlayer.text.length,
      est_tokens: Math.round(latestPlayer.text.length * 0.72),
      text: latestPlayer.text,
      truncated: false
    });
  }
  return list;
}

function findPreviousTurnId(blocks: StoryBlock[], currentTurnId: string | undefined): string | null {
  const seen: string[] = [];
  for (const b of blocks) {
    if (!b.turn_id) continue;
    if (seen[seen.length - 1] !== b.turn_id) {
      seen.push(b.turn_id);
    }
  }
  if (seen.length < 2) return null;
  if (currentTurnId) {
    const idx = seen.lastIndexOf(currentTurnId);
    if (idx > 0) return seen[idx - 1];
  }
  return seen[seen.length - 2] ?? null;
}

function extractLatestTurnReplies(
  trace: TurnSourceTrace | null,
  blocks: StoryBlock[],
  currentTurnId: string | undefined
): Array<{ kind: string; text: string; speaker?: string }> {
  if (trace?.assistant_blocks && trace.assistant_blocks.length > 0) {
    return trace.assistant_blocks;
  }
  if (trace?.status === 'failed' || trace?.status === 'generating') return [];
  const targetTurn = trace?.turn_id || currentTurnId;
  const matched = blocks.filter(
    (b) =>
      (!targetTurn || b.turn_id === targetTurn) &&
      (b.kind === 'narration' ||
        b.kind === 'dialogue' ||
        b.kind === 'ooc_answer' ||
        b.kind === 'ending' ||
        b.kind === 'system_notice')
  );
  return matched.map((b) => ({
    kind: b.kind,
    text: b.text,
    speaker: b.speaker?.display_name
  }));
}

export function traceForBranch(
  trace: TurnSourceTrace | null,
  branchId?: string,
  turnId?: string
): TurnSourceTrace | null {
  if (!trace || !branchId || trace.branch_id !== branchId) return null;
  // A failed or pending request may have a new turn ID before the snapshot advances.
  if (trace.status === 'completed' && turnId && trace.turn_id !== turnId) return null;
  return trace;
}

export function segmentEditorBook(
  segment: PromptSegment,
  trace: TurnSourceTrace | null,
  previous?: string
): string {
  if (segment.kind === 'characters') return '01_人物.md';
  const packs = segment.id === 'active' ? trace?.active_packs
    : segment.id === 'recalled' ? trace?.recalled_packs : undefined;
  const books = packs?.filter((name) => name.includes('/') && isEditableBook(name));
  if (previous && books?.includes(previous)) return previous;
  const day = packs?.[0]?.match(/^(\d+)\/\d+$/)?.[1];
  const current = '详本/' + day + '.md';
  return day && books?.includes(current) ? current : books?.[0] ?? '00_开团与主持手册.md';
}

export function promptCharacterCount(trace: TurnSourceTrace | null, segments: PromptSegment[]) {
  return trace?.total_characters ?? segments.reduce((sum, segment) => sum + segment.characters, 0);
}

export function formatExportMarkdown(
  trace: TurnSourceTrace | null,
  segments: PromptSegment[],
  replies: Array<{ kind: string; text: string; speaker?: string }>,
  sceneLabel: string
): string {
  const modeLabel =
    trace?.context_mode === 'segmented'
      ? '分幕挂载'
      : trace?.context_mode === 'full_document'
        ? '全本常驻（零切片）'
        : '兼容摘要';
  const lines: string[] = [
    `# 本轮诊断包（Prompt 注入 + 模型回复 + 复核轨迹）`,
    ``,
    `- 场景：${sceneLabel || '未知'}`,
    `- 分支：${trace?.branch_id ?? '未记录'}`,
    `- 回合：${trace?.turn_id ?? '未记录'}`,
    `- 状态：${trace?.status ?? 'completed'}`,
    `- 模式：${modeLabel}`,
    `- 模型：${trace?.model_label ?? '当前配置模型'}`,
    `- 导出时间：${new Date().toLocaleString()}`,
    `- 总注入字符数：${promptCharacterCount(trace, segments).toLocaleString()} 字`,
    ...(trace?.context_mode === 'segmented'
      ? [
          ...(trace.static_core_characters
            ? [`- 静态不变核：${trace.static_core_characters.toLocaleString()} 字`]
            : []),
          ...(trace.active_packs?.length ? [`- 当前装载：${trace.active_packs.join('、')}`] : []),
          ...(trace.recalled_packs?.length ? [`- 临时回挂：${trace.recalled_packs.join('、')}`] : []),
          ...(trace.omitted_packs?.length ? [`- 未装入分册：${trace.omitted_packs.join('、')}`] : [])
        ]
      : []),
    ``
  ];
  if (trace?.usage) {
    lines.push(
      `- 实际 Token：输入 ${trace.usage.input_tokens ?? '-'} / 缓存命中 ${trace.usage.cached_input_tokens ?? '-'} / 输出 ${trace.usage.output_tokens ?? '-'}`,
      ``
    );
  }
  if (trace?.error_message) {
    lines.push(`> ⚠️ **本轮报错信息**：${trace.error_message}`, ``);
  }
  if (trace?.repair_attempts && trace.repair_attempts.length > 0) {
    lines.push(`## 复核 / 打回 / 降级轨迹（共 ${trace.repair_attempts.length} 条）`, ``);
    trace.repair_attempts.forEach((a) => {
      lines.push(
        `- **第 ${a.attempt} 次（${a.stage}）**：${a.reason}${a.correction ? `\n  - 修正提示：${a.correction}` : ''}`
      );
    });
    lines.push(``);
  }
  lines.push(`## 本轮模型回复（共 ${replies.length} 块）`, ``);
  if (replies.length === 0) {
    lines.push(`（本轮尚未生成落盘回复或中途报错）`, ``);
  } else {
    replies.forEach((r) => {
      lines.push(r.speaker ? `**${r.speaker}**：${r.text}` : r.text, ``);
    });
  }
  if (trace?.writer_raw_output) {
    lines.push(`### 写作器原始输出 (writer_raw_output)`, ``, '```json', trace.writer_raw_output, '```', ``);
  }
  if (trace?.extractor_raw_output) {
    lines.push(`### 抽取器原始输出 (extractor_raw_output)`, ``, '```json', trace.extractor_raw_output, '```', ``);
  }
  lines.push(`## 本轮完整注入分块（按严格发给 API 的先后顺序）`, ``);
  segments.forEach((seg, idx) => {
    const meta = KIND_META[seg.kind];
    lines.push(
      `---`,
      `### #${idx + 1} [${seg.role.toUpperCase()} · ${meta.badge}] ${seg.label}`,
      `> 字数：${seg.characters.toLocaleString()} · 估算 Token：~${seg.est_tokens.toLocaleString()}${seg.truncated ? ' · ⚠️ 已截断' : ''}`,
      ``,
      seg.text,
      ``
    );
  });
  return lines.join('\n');
}

/**
 * Live Color-Coded Prompt Inspector Viewport (strictly Writer/Edit Mode only).
 * - Purple: 00 主持手册 | Blue: 01 人物 | Emerald: 03 编剧补充规则 | Red: 本轮我的输入
 * - Auto-refreshes live on turn submission and completion.
 * - Includes Writer-only Backtrack one turn, Re-roll latest turn, and Export (.md / .json).
 */
export function WriterPromptViewport({
  open,
  onClose,
  mode,
  docked = false,
  activeTab: controlledTab,
  onActiveTabChange,
  session,
  lastEditedHint = null,
  onLastEditedHintChange
}: WriterPromptViewportProps) {
  const [internalTab, setInternalTab] = useState<WriterViewportTab>('live');
  const [permanentBook, setPermanentBook] = useState('01_人物.md');
  const selectedForTrace = useRef('');
  const [record, setRecord] = useState<{ key: string; trace: TurnSourceTrace | null } | null>(null);
  const traceRequest = useRef(0);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [replyExpanded, setReplyExpanded] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [confirmBacktrack, setConfirmBacktrack] = useState(false);

  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = useCallback(
    (next: WriterViewportTab) => {
      if (onActiveTabChange) onActiveTabChange(next);
      else setInternalTab(next);
    },
    [onActiveTabChange]
  );

  const campaignId = session.snapshot?.campaign_id ?? null;
  const stateVersion = session.snapshot?.state_version ?? 0;
  const currentTurnId = session.snapshot?.current_turn_id;
  const errorKey = session.errorBanner?.message ?? '';
  const prevBusyRef = useRef(session.busy);

  const branchId = session.snapshot?.branch_id;
  const traceKey = JSON.stringify([campaignId, branchId, currentTurnId, stateVersion]);
  const trace = record?.key === traceKey ? record.trace : null;
  const refreshTrace = useCallback(async () => {
    if (!campaignId || !branchId) return;
    const request = ++traceRequest.current;
    setLoading(true);
    try {
      const next = await fetchLastTurnSourceTrace(campaignId);
      if (request === traceRequest.current) {
        setRecord({ key: traceKey, trace: traceForBranch(next, branchId, currentTurnId) });
      }
    } finally {
      if (request === traceRequest.current) setLoading(false);
    }
  }, [campaignId, branchId, currentTurnId, traceKey]);

  // Invalidate pending polls on navigation, even if the prior branch responds last.
  useEffect(() => {
    if (!open || !campaignId || !branchId) {
      setLoading(false);
      return;
    }
    void refreshTrace();
    return () => { ++traceRequest.current; };
  }, [open, campaignId, branchId, errorKey, refreshTrace]);

  // Also capture busy -> idle transitions (covers failed turns where stateVersion never increments)
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = session.busy;
    if (!open || !campaignId) return;
    if (wasBusy && !session.busy) {
      void refreshTrace();
      return;
    }
    if (!session.busy) return;
    const t1 = window.setTimeout(() => void refreshTrace(), 350);
    const t2 = window.setTimeout(() => void refreshTrace(), 1300);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [open, campaignId, session.busy, refreshTrace]);

  const segments = useMemo<PromptSegment[]>(() => {
    if (trace?.segments && trace.segments.length > 0) {
      return trace.segments;
    }
    return trace ? buildFallbackSegments(trace, session.blocks) : [];
  }, [trace, session.blocks]);

  const hasVerbatimSegments = Boolean(trace?.segments && trace.segments.length > 0);

  const totalChars = promptCharacterCount(trace, segments);

  const editSegment = (segment: PromptSegment) => {
    if (segment.kind === 'manual' || segment.kind === 'characters') {
      const previous = selectedForTrace.current === traceKey ? permanentBook : undefined;
      selectedForTrace.current = traceKey;
      setPermanentBook(segmentEditorBook(segment, trace, previous));
      setActiveTab('permanent');
    } else if (segment.kind === 'lore_excerpt') {
      setActiveTab('worldbook');
    } else if (segment.kind === 'supplement') {
      setActiveTab('tail');
    }
  };

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return segments.filter((seg) => {
      if (filter === 'other') {
        if (['manual', 'characters', 'supplement', 'player_input'].includes(seg.kind)) return false;
      } else if (filter !== 'all' && seg.kind !== filter) {
        return false;
      }
      if (!q) return true;
      return seg.label.toLowerCase().includes(q) || seg.text.toLowerCase().includes(q);
    });
  }, [segments, filter, searchQuery]);

  const isExpanded = (seg: PromptSegment): boolean => {
    if (searchQuery.trim().length > 0) return true;
    if (seg.id in expandedIds) return expandedIds[seg.id];
    return KIND_META[seg.kind].defaultExpanded;
  };

  const toggleExpand = (id: string, current: boolean) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !current }));
  };

  const prevTurnId = useMemo(
    () => findPreviousTurnId(session.blocks, currentTurnId),
    [session.blocks, currentTurnId]
  );

  const canRegenerate =
    Boolean(session.snapshot) &&
    !session.busy &&
    ((session.snapshot?.latest_candidates?.length ?? 0) > 0 ||
      Boolean(session.snapshot?.allowed_commands.includes('regenerate_latest')));

  const handleBacktrackOneTurn = async () => {
    if (!prevTurnId || session.busy) return;
    setConfirmBacktrack(false);
    const ok = await session.dispatchCommand('backtrack_to_turn', { turn_id: prevTurnId });
    if (ok) {
      session.showToast('已后退一轮（另起测试支线），可改稿后重新输入');
    }
  };

  const handleReroll = async () => {
    if (!canRegenerate) return;
    setConfirmBacktrack(false);
    await session.dispatchCommand('regenerate_latest');
  };

  const latestReplies = useMemo(
    () => trace ? extractLatestTurnReplies(trace, session.blocks, currentTurnId) : [],
    [trace, session.blocks, currentTurnId]
  );

  const handleExport = async (format: 'md' | 'json') => {
    if (!trace || exporting) return;
    setExporting(true);
    try {
      const sceneLabel = session.snapshot
        ? `${session.snapshot.scene.location_label} · ${session.snapshot.scene.lunar_date}`
        : '未知场景';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const content =
        format === 'md'
          ? formatExportMarkdown(trace, segments, latestReplies, sceneLabel)
          : JSON.stringify(
              {
                exported_at: new Date().toISOString(),
                scene: session.snapshot?.scene ?? null,
                trace,
                segments,
                assistant_replies: latestReplies
              },
              null,
              2
            );
      const res = await exportTextFile({
        title: format === 'md' ? '导出本轮诊断包（注入+回复 .md）' : '导出本轮诊断包（原始 .json）',
        defaultName: `雪落无声_本轮诊断包_${stamp}.${format}`,
        content,
        mimeType: format === 'md' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8'
      });
      if (res.saved) {
        session.showToast(res.message || `已导出本轮诊断包 (.${format})`);
      }
    } finally {
      setExporting(false);
    }
  };

  const handleJumpLastEdited = () => {
    if (!lastEditedHint) return;
    setFilter(lastEditedHint.kind);
    const needle = lastEditedHint.snippet.trim().slice(0, 18);
    if (needle) setSearchQuery(needle);
  };

  const isDockedDesktop = mode === 'desktop' && docked;
  const cacheHitPct =
    trace?.usage?.input_tokens != null &&
    trace.usage.input_tokens > 0 &&
    trace.usage.cached_input_tokens != null
      ? Math.round((trace.usage.cached_input_tokens / trace.usage.input_tokens) * 100)
      : null;

  return (
    <AnimatePresence>
      {open && (
        <>
          {!isDockedDesktop && (
            <motion.div
              className="prompt-vp-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={onClose}
              aria-hidden="true"
            />
          )}
          <motion.aside
            className={`prompt-vp-panel is-${mode} ${isDockedDesktop ? 'is-docked' : ''}`}
            role="complementary"
            aria-label="编剧 Prompt 实时视窗"
            initial={
              isDockedDesktop
                ? { opacity: 0 }
                : mode === 'desktop'
                  ? { x: 40, opacity: 0 }
                  : { y: 40, opacity: 0 }
            }
            animate={{ x: 0, y: 0, opacity: 1 }}
            exit={
              isDockedDesktop
                ? { opacity: 0 }
                : mode === 'desktop'
                  ? { x: 40, opacity: 0 }
                  : { y: 40, opacity: 0 }
            }
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
          <div className="prompt-vp-head">
            {mode === 'mobile' && (
              <div className="prompt-vp-drag-handle" onClick={onClose} aria-hidden="true" />
            )}

            <div className="prompt-vp-title-row">
              <div className="prompt-vp-title-group">
                <span className={`prompt-vp-live-dot ${session.busy ? 'is-pulsing' : ''}`} />
                <strong className="prompt-vp-title">Prompt 实时视窗</strong>
                <span className="prompt-vp-mode-pill">
                  {trace?.context_mode === 'segmented'
                    ? trace.active_packs?.[0] && /^\d+\/\d+$/.test(trace.active_packs[0])
                      ? `分幕挂载 · ${trace.active_packs[0]}`
                      : '分幕挂载'
                    : trace?.context_mode === 'full_document'
                      ? '全本常驻'
                      : '编辑态'}
                </span>
              </div>
              <div className="prompt-vp-top-tools">
                {confirmBacktrack ? (
                  <>
                    <button
                      type="button"
                      className="prompt-vp-act-btn is-danger"
                      disabled={!prevTurnId || session.busy}
                      onClick={() => void handleBacktrackOneTurn()}
                    >
                      确认后退
                    </button>
                    <button
                      type="button"
                      className="prompt-vp-act-btn"
                      onClick={() => setConfirmBacktrack(false)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="prompt-vp-act-btn"
                    disabled={!prevTurnId || session.busy}
                    onClick={() => setConfirmBacktrack(true)}
                    title="回溯到上一轮（仅编辑模式），方便改稿后重发"
                  >
                    <IconHistoryBack size={13} />
                    <span className="prompt-vp-btn-lbl">后退</span>
                  </button>
                )}

                <button
                  type="button"
                  className="prompt-vp-act-btn is-primary"
                  disabled={!canRegenerate}
                  onClick={() => void handleReroll()}
                  title="保留当前输入，用最新文稿重新生成本轮"
                >
                  <IconRefresh size={13} />
                  <span>重Roll</span>
                </button>

                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void refreshTrace()}
                  disabled={loading}
                  title="手动刷新本轮注入"
                  aria-label="手动刷新本轮注入"
                >
                  <IconRefresh size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={onClose}
                  title="收起 Prompt 视窗"
                  aria-label="收起 Prompt 视窗"
                >
                  <IconClose size={15} />
                </button>
              </div>
            </div>

            {/* 4-in-1 Side-by-Side Mode Bar: Live Prompt | Permanent (00/01) | Worldbook (02/04) | Tail Reminder (03) */}
            <div className="prompt-vp-tabs" role="tablist" aria-label="编剧视窗功能切换">
              <button
                type="button"
                className={`prompt-vp-tab ${activeTab === 'live' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('live')}
              >
                实时注入
              </button>
              <button
                type="button"
                className={`prompt-vp-tab ${activeTab === 'permanent' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('permanent')}
              >
                <i className="prompt-vp-swatch is-purple" />
                剧本
              </button>
              <button
                type="button"
                className={`prompt-vp-tab ${activeTab === 'worldbook' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('worldbook')}
              >
                <i className="prompt-vp-swatch is-cyan" />
                世界书
              </button>
              <button
                type="button"
                className={`prompt-vp-tab ${activeTab === 'tail' ? 'is-active' : ''}`}
                onClick={() => setActiveTab('tail')}
              >
                <i className="prompt-vp-swatch is-emerald" />
                尾部
              </button>
            </div>

            {activeTab === 'live' && (
              <>
                {/* Row 2: Clean Live Search + Just-edited jump (cache info moved quietly to footer) */}
                <div className="prompt-vp-search-row">
                  <input
                    type="search"
                    className="prompt-vp-search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜刚改的设定/台词，核对是否已注入…"
                    aria-label="在注入 Prompt 中搜索"
                  />
                  {lastEditedHint && (
                    <button
                      type="button"
                      className="prompt-vp-jump-edited"
                      onClick={handleJumpLastEdited}
                      title={`定位刚保存的改动：${lastEditedHint.label}`}
                    >
                      查刚改
                    </button>
                  )}
                  {trace?.status === 'generating' && (
                    <span className="prompt-vp-cache-pill is-live">注入中</span>
                  )}
                </div>

                {trace?.context_mode === 'segmented' && (trace.active_packs?.length || trace.static_core_characters) && (
                  <div
                    className="prompt-vp-pack-bar"
                    style={{
                      fontSize: '11px',
                      lineHeight: 1.45,
                      color: 'var(--ink-secondary, #6b655c)',
                      padding: '4px 2px 2px',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: '6px 10px'
                    }}
                    title={[
                      trace.active_packs?.length ? `已装分册：${trace.active_packs.join('、')}` : '',
                      trace.recalled_packs?.length ? `临时回挂：${trace.recalled_packs.join('、')}` : '',
                      trace.omitted_packs?.length ? `未装入：${trace.omitted_packs.join('、')}` : ''
                    ]
                      .filter(Boolean)
                      .join('\n')}
                  >
                    {trace.static_core_characters ? (
                      <span>静态核 {trace.static_core_characters.toLocaleString()} 字</span>
                    ) : null}
                    {trace.active_packs?.length ? (
                      <span>
                        已装{' '}
                        {trace.active_packs[0] && /^\d+\/\d+$/.test(trace.active_packs[0])
                          ? `${trace.active_packs[0]}（${trace.active_packs.length - 1} 册：${trace.active_packs.slice(1).join('、')}）`
                          : trace.active_packs.join('、')}
                      </span>
                    ) : null}
                    {trace.recalled_packs?.length ? (
                      <span>回挂 {trace.recalled_packs.join('、')}</span>
                    ) : null}
                    {trace.omitted_packs?.length ? (
                      <span>未装 {trace.omitted_packs.length} 册</span>
                    ) : null}
                  </div>
                )}

                {/* Row 3: Hairline Mineral-Color Proportion Bar + Single-Row Scrollable Filters */}
                {segments.length > 0 && (
                  <div className="prompt-vp-meter" aria-hidden="true">
                    {segments.map((seg) => {
                      const meta = KIND_META[seg.kind];
                      const pct = Math.max(
                        seg.kind === 'player_input' || seg.kind === 'supplement' ? 4 : 2,
                        (seg.characters / Math.max(1, totalChars)) * 100
                      );
                      return (
                        <span
                          key={`m_${seg.id}`}
                          className={`prompt-vp-meter-seg ${meta.colorClass}`}
                          style={{ flex: `${pct} 0 0` }}
                          title={`${meta.badge}：${seg.characters.toLocaleString()} 字`}
                        />
                      );
                    })}
                  </div>
                )}

                <div className="prompt-vp-filters">
                  <button
                    type="button"
                    className={`prompt-vp-filter ${filter === 'all' ? 'is-active' : ''}`}
                    onClick={() => setFilter('all')}
                  >
                    全部 ({segments.length})
                  </button>
                  <button
                    type="button"
                    className={`prompt-vp-filter is-purple ${filter === 'manual' ? 'is-active' : ''}`}
                    onClick={() => setFilter('manual')}
                  >
                    <i className="prompt-vp-swatch is-purple" /> 手册
                  </button>
                  <button
                    type="button"
                    className={`prompt-vp-filter is-blue ${filter === 'characters' ? 'is-active' : ''}`}
                    onClick={() => setFilter('characters')}
                  >
                    <i className="prompt-vp-swatch is-blue" /> 人物
                  </button>
                  <button
                    type="button"
                    className={`prompt-vp-filter is-emerald ${filter === 'supplement' ? 'is-active' : ''}`}
                    onClick={() => setFilter('supplement')}
                  >
                    <i className="prompt-vp-swatch is-emerald" /> 尾部
                  </button>
                  <button
                    type="button"
                    className={`prompt-vp-filter is-red ${filter === 'player_input' ? 'is-active' : ''}`}
                    onClick={() => setFilter('player_input')}
                  >
                    <i className="prompt-vp-swatch is-red" /> 输入
                  </button>
                  <button
                    type="button"
                    className={`prompt-vp-filter is-slate ${filter === 'other' ? 'is-active' : ''}`}
                    onClick={() => setFilter('other')}
                  >
                    <i className="prompt-vp-swatch is-slate" /> 动态/世界书
                  </button>
                </div>
              </>
            )}
          </div>

          {activeTab === 'permanent' && (
            <div className="prompt-vp-editor-pane mac-scroll">
              <PermanentDocEditor
                initialBook={permanentBook}
                onBookChange={(book) => {
                  selectedForTrace.current = traceKey;
                  setPermanentBook(book);
                }}
                activeBooks={[...(trace?.active_packs ?? []), ...(trace?.recalled_packs ?? [])]}
                compact
                onSaved={(_status, msg, hint) => {
                  if (hint) onLastEditedHintChange?.(hint);
                  session.showToast(msg);
                }}
                onError={(msg) => session.showToast(msg)}
              />
            </div>
          )}

          {activeTab === 'worldbook' && (
            <div className="prompt-vp-editor-pane mac-scroll">
              <WorldbookEditor
                compact
                onSaved={(_status, msg, hint) => {
                  if (hint) onLastEditedHintChange?.(hint);
                  session.showToast(msg);
                }}
                onError={(msg) => session.showToast(msg)}
              />
            </div>
          )}

          {activeTab === 'tail' && (
            <div className="prompt-vp-editor-pane mac-scroll">
              <TailReminderEditor
                snapshot={session.snapshot}
                compact
                onSaved={(_status, msg, hint) => {
                  if (hint) onLastEditedHintChange?.(hint);
                  session.showToast(msg);
                }}
                onError={(msg) => session.showToast(msg)}
              />
            </div>
          )}

          {activeTab === 'live' && (
          <div className="prompt-vp-body mac-scroll">
            {!hasVerbatimSegments && segments.length > 0 && (
              <div className="prompt-vp-notice">
                当前显示本轮注入色块与字数摘要；待引擎合入全本常驻升级后，每张卡片将自动展开 100% 原始注入全文与缓存命中数据。
              </div>
            )}

            {filteredSegments.length === 0 ? (
              <div className="prompt-vp-empty">
                {!trace
                  ? loading ? '正在读取当前分支的诊断记录…' : '当前分支暂无请求记录。发出一次玩家输入后即可查看诊断。'
                  : segments.length === 0 ? '本轮暂无提示词片段。'
                  : '当前筛选或搜索下没有匹配的 Prompt 片段。'}
              </div>
            ) : (
              filteredSegments.map((seg, idx) => {
                const meta = KIND_META[seg.kind];
                const expanded = isExpanded(seg);
                const orderNum = segments.indexOf(seg) + 1;
                const prevSeg = idx > 0 ? filteredSegments[idx - 1] : null;
                const showRoleDivider = !prevSeg || prevSeg.role !== seg.role;
                const matchesEdited =
                  lastEditedHint &&
                  lastEditedHint.kind === seg.kind &&
                  lastEditedHint.snippet.trim().length > 2 &&
                  seg.text.includes(lastEditedHint.snippet.trim().slice(0, 14));

                return (
                  <div key={seg.id} style={{ display: 'flex', flexDirection: 'column', gap: 7, flexShrink: 0 }}>
                    {showRoleDivider && (
                      <div className="prompt-vp-role-divider">
                        <span>
                          {seg.role === 'system'
                            ? 'SYSTEM · 静态缓存前缀（整局不动）'
                            : 'USER · 每轮动态注入（越靠后权重越高）'}
                        </span>
                      </div>
                    )}
                    <article className={`prompt-vp-card ${meta.colorClass} ${expanded ? 'is-open' : ''}`}>
                      <button
                        type="button"
                        className="prompt-vp-card-head"
                        onClick={() => toggleExpand(seg.id, expanded)}
                        aria-expanded={expanded}
                      >
                        <div className="prompt-vp-card-meta">
                          <span className="prompt-vp-order tabular">#{orderNum}</span>
                          <span className={`prompt-vp-tag ${meta.colorClass}`}>
                            <i className={`prompt-vp-swatch ${meta.colorClass}`} />
                            {meta.short}
                          </span>
                          <span className="prompt-vp-card-label">{seg.label}</span>
                          {matchesEdited && <span className="prompt-vp-edited-badge">刚改</span>}
                        </div>
                        <div className="prompt-vp-card-right tabular">
                          {(seg.kind === 'manual' ||
                            seg.kind === 'characters' ||
                            seg.kind === 'lore_excerpt' ||
                            seg.kind === 'supplement') && (
                            <span
                              role="button"
                              tabIndex={0}
                              className="prompt-vp-inline-edit-link"
                              onClick={(e) => {
                                e.stopPropagation();
                                editSegment(seg);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  editSegment(seg);
                                }
                              }}
                            >
                              修改
                            </span>
                          )}
                          <span>{seg.characters.toLocaleString()} 字</span>
                          {seg.truncated && <span className="prompt-vp-trunc">截断</span>}
                          <svg
                            className={`prompt-vp-chev-ico ${expanded ? 'is-open' : ''}`}
                            viewBox="0 0 24 24"
                            width="14"
                            height="14"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            fill="none"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </div>
                      </button>

                      {expanded && <pre className="prompt-vp-pre">{seg.text}</pre>}
                    </article>
                  </div>
                );
              })
            )}

            {/* Model Reply + Repair/Error Diagnostics (included in 1-click export!) */}
            {(latestReplies.length > 0 ||
              trace?.error_message ||
              (trace?.repair_attempts && trace.repair_attempts.length > 0)) && (
              <>
                <div className="prompt-vp-role-divider">
                  <span>OUTPUT · 本轮模型回复与复核诊断（随诊断包一并导出）</span>
                </div>
                <article
                  className={`prompt-vp-card ${trace?.error_message ? 'is-red' : 'is-amber'} ${replyExpanded ? 'is-open' : ''}`}
                >
                  <button
                    type="button"
                    className="prompt-vp-card-head"
                    onClick={() => setReplyExpanded((v) => !v)}
                    aria-expanded={replyExpanded}
                  >
                    <div className="prompt-vp-card-meta">
                      <span
                        className={`prompt-vp-tag ${trace?.error_message ? 'is-red' : 'is-amber'}`}
                      >
                        <i className={`prompt-vp-swatch ${trace?.error_message ? 'is-red' : 'is-amber'}`} />
                        {trace?.error_message ? '本轮报错' : '模型回复'}
                      </span>
                      <span className="prompt-vp-card-label">
                        {latestReplies.length} 段输出
                        {trace?.repair_attempts?.length
                          ? ` · 复核记录 ${trace.repair_attempts.length} 条`
                          : ''}
                      </span>
                    </div>
                    <div className="prompt-vp-card-right tabular">
                      <svg
                        className={`prompt-vp-chev-ico ${replyExpanded ? 'is-open' : ''}`}
                        viewBox="0 0 24 24"
                        width="14"
                        height="14"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        fill="none"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </div>
                  </button>

                  {replyExpanded && (
                    <div className="prompt-vp-reply-body">
                      {trace?.error_message && (
                        <div className="prompt-vp-error-box">
                          <strong>本轮报错：</strong>
                          {trace.error_message}
                        </div>
                      )}
                      {trace?.repair_attempts && trace.repair_attempts.length > 0 && (
                        <div className="prompt-vp-repair-list">
                          {trace.repair_attempts.map((a, i) => (
                            <div key={`${a.attempt}_${i}`} className="prompt-vp-repair-item">
                              <strong>
                                第 {a.attempt} 次复核（{a.stage}）：
                              </strong>
                              <span>{a.reason}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {latestReplies.length > 0 && (
                        <pre className="prompt-vp-pre">
                          {latestReplies
                            .map((r) => (r.speaker ? `${r.speaker}：${r.text}` : r.text))
                            .join('\n\n')}
                        </pre>
                      )}
                    </div>
                  )}
                </article>
              </>
            )}
          </div>
          )}

          {activeTab === 'live' && (
          <div className="prompt-vp-foot">
            <span
              className="prompt-vp-foot-stats tabular"
              title={
                cacheHitPct != null
                  ? `本轮输入约 ${cacheHitPct}% 复用了大模型前缀缓存（不重复计费、首字更快）`
                  : '本轮注入总字符与估算 Token 数'
              }
            >
              {totalChars.toLocaleString()} 字
              {trace?.usage?.input_tokens != null
                ? ` · ${trace.usage.input_tokens.toLocaleString()} tok`
                : ` · ~${Math.round(totalChars * 0.72).toLocaleString()} tok`}
              {cacheHitPct != null ? ` · 缓存 ${cacheHitPct}%` : ''}
            </span>
            <div className="prompt-vp-foot-btns">
              <button
                type="button"
                className="prompt-vp-act-btn"
                disabled={exporting || !trace || (!trace.error_message && segments.length === 0 && latestReplies.length === 0)}
                onClick={() => void handleExport('md')}
                title="一键导出本轮完整注入 + 模型回复 + 复核报错日志 (.md)"
              >
                <IconDownload size={13} />
                <span>导出诊断 MD</span>
              </button>
              <button
                type="button"
                className="prompt-vp-act-btn"
                disabled={exporting || !trace || (!trace.error_message && segments.length === 0 && latestReplies.length === 0)}
                onClick={() => void handleExport('json')}
                title="导出本轮原始 system + user + 回复 JSON"
              >
                <span>JSON</span>
              </button>
            </div>
          </div>
          )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
