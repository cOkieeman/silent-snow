import { OFFICIAL_BOOKS } from '../../shared/storyBooks.mjs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchStoryOverrideStatus,
  listEditableChapters,
  readEditableSection,
  readSupplementRuleText,
  readWorldbook,
  saveEditableSection,
  saveSupplementRuleText,
  saveWorldbook,
  SUPPLEMENT_QUICK_TEMPLATES,
  WRITER_CHECKPOINT_PRESETS,
  type EditableChapterItem,
  type WorldbookDocument,
  type WorldbookEntry
} from '../platform/writerWorkbench';
import type { PlayerSnapshot, WriterCheckpointId } from '../contracts/public';
import type { StoryOverrideStatus } from '../platform/desktopWindow';
import type { WriterLastEditedHint } from './WriterPromptViewport';

interface SharedEditorCallbacks {
  onSaved?: (status: StoryOverrideStatus, message: string, hint?: WriterLastEditedHint) => void;
  onError?: (message: string) => void;
  compact?: boolean;
}

interface BookEditorProps extends SharedEditorCallbacks {
  initialBook?: string;
  editableBooks?: readonly string[];
  activeBooks?: readonly string[];
  onBookChange?: (book: string) => void;
}

export function PermanentDocEditor({
  initialBook = '01_人物.md',
  editableBooks,
  activeBooks = [],
  onBookChange,
  onSaved,
  onError,
  compact = false
}: BookEditorProps) {
  const [book, setBook] = useState(initialBook);
  const [available, setAvailable] = useState<readonly string[]>(OFFICIAL_BOOKS);
  const books = editableBooks ?? available;
  const active = books.filter((path) => activeBooks.includes(path));
  const others = books.filter((path) => !activeBooks.includes(path));
  const reportError = useRef(onError);
  const request = useRef(0);
  useEffect(() => { reportError.current = onError; }, [onError]);

  useEffect(() => {
    if (editableBooks) return;
    let current = true;
    void fetchStoryOverrideStatus().then((status) => {
      if (current && status.editableBooks) setAvailable(status.editableBooks);
    }).catch(() => {
      if (current) reportError.current?.('未能刷新剧本目录');
    });
    return () => { current = false; };
  }, [editableBooks]);

  const [chapters, setChapters] = useState<EditableChapterItem[]>([]);
  const [selectedTarget, setSelectedTarget] = useState('');
  const [headingLine, setHeadingLine] = useState('');
  const [draft, setDraft] = useState('');
  const [savedDraft, setSavedDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadChapter = useCallback(async (fileName: string, target: string) => {
    if (!target) return;
    const id = ++request.current;
    setLoading(true);
    try {
      const data = await readEditableSection(fileName, target);
      if (id !== request.current) return;
      setSelectedTarget(target);
      setHeadingLine(data.headingLine);
      setDraft(data.body);
      setSavedDraft(data.body);
    } catch (err) {
      if (id === request.current) reportError.current?.(err instanceof Error ? err.message : '读取章节失败');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setChapters([]);
    setSelectedTarget('');
    setHeadingLine('');
    setDraft('');
    setSavedDraft('');
    void listEditableChapters(book).then((list) => {
      if (id !== request.current) return;
      setChapters(list);
      if (list[0]) void loadChapter(book, list[0].target);
      else setLoading(false);
    }).catch((err) => {
      if (id !== request.current) return;
      setLoading(false);
      reportError.current?.(err instanceof Error ? err.message : '读取目录失败');
    });
    return () => { ++request.current; };
  }, [book, loadChapter]);

  const dirty = draft !== savedDraft;

  const handleSave = async () => {
    if (!selectedTarget || saving) return;
    setSaving(true);
    try {
      const status = await saveEditableSection(book, selectedTarget, draft);
      setSavedDraft(draft);
      const curItem = chapters.find((c) => c.target === selectedTarget);
      onSaved?.(
        status,
        `已保存「${curItem?.title ?? selectedTarget}」并立即生效`,
        {
          kind: book === '01_人物.md' ? 'characters' : 'manual',
          label: curItem?.title ?? selectedTarget,
          snippet: draft.trim().slice(0, 20),
          savedAt: new Date().toISOString()
        }
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`w-inline-editor ${compact ? 'is-compact' : ''}`}>
      <select
        className="w-inline-select"
        aria-label="选择剧本文稿或分册"
        value={book}
        disabled={saving || dirty}
        onChange={(e) => {
          setBook(e.target.value);
          onBookChange?.(e.target.value);
        }}
      >
        {!books.includes(book) && <option disabled value={book}>{book}（未装载）</option>}
        {active.length > 0 && (
          <optgroup label="本轮装载">
            {active.map((path) => <option key={path}>{path}</option>)}
          </optgroup>
        )}
        <optgroup label={active.length ? '其他文稿' : '剧本文稿'}>
          {others.map((path) => <option key={path}>{path}</option>)}
        </optgroup>
      </select>

      <select
        className="w-inline-select"
        value={selectedTarget}
        disabled={loading || saving || dirty || chapters.length === 0}
        onChange={(e) => void loadChapter(book, e.target.value)}
        aria-label="选择要编辑的章节"
      >
        {!selectedTarget && <option value="">{loading ? '正在读取章节…' : '请选择章节'}</option>}
        {chapters.map((c) => (
          <option key={`${c.file}_${c.target}`} value={c.target}>
            {c.depth >= 3 ? '　· ' : ''}
            {c.title}（{c.chars.toLocaleString()} 字）
          </option>
        ))}
      </select>

      {headingLine && (
        <div className="w-inline-meta tabular">
          <span className="w-inline-locked-title" title={headingLine}>
            已锁定标题：{headingLine}
          </span>
          <span>{draft.length.toLocaleString()} 字</span>
        </div>
      )}

      <textarea
        className="w-inline-textarea mac-scroll"
        rows={compact ? 12 : 14}
        value={draft}
        disabled={loading || saving || !selectedTarget}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={loading ? '正在读取章节内容…' : '直接修改本节正文，保存后下一轮或点重Roll即生效…'}
      />

      <div className="w-inline-foot">
        <span className="w-inline-dirty">
          {dirty ? '有未保存改动' : loading ? '正在读取…' : selectedTarget ? '已与当前剧本同步' : '暂无可编辑章节'}
        </span>
        {dirty && <button type="button" className="prompt-vp-act-btn" disabled={saving}
          onClick={() => setDraft(savedDraft)}>撤销修改</button>}
        <button
          type="button"
          className="prompt-vp-act-btn is-primary"
          disabled={loading || saving || !selectedTarget || !dirty}
          onClick={() => void handleSave()}
        >
          {saving ? '保存中…' : '保存并生效'}
        </button>
      </div>
    </div>
  );
}

/**
 * 2. 🩵 原文世界书编辑器（预拆词条 + 关键词命中即注入 #4）
 */
export function WorldbookEditor({ onSaved, onError, compact = false }: SharedEditorCallbacks) {
  const [doc, setDoc] = useState<WorldbookDocument>({ version: 1, entries: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void readWorldbook().then((loaded) => {
      if (!active) return;
      setDoc(loaded);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const persist = async (nextDoc: WorldbookDocument, message: string, edited?: WorldbookEntry) => {
    setDoc(nextDoc);
    setSaving(true);
    try {
      const status = await saveWorldbook(nextDoc);
      onSaved?.(
        status,
        message,
        edited
          ? {
              kind: 'characters',
              label: `世界书 · ${edited.title}`,
              snippet: edited.title,
              savedAt: new Date().toISOString()
            }
          : undefined
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '保存世界书失败');
    } finally {
      setSaving(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return doc.entries;
    return doc.entries.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.keywords.some((k) => k.toLowerCase().includes(q)) ||
        e.content.toLowerCase().includes(q)
    );
  }, [doc.entries, search]);

  const enabledCount = useMemo(
    () => doc.entries.filter((e) => e.enabled).length,
    [doc.entries]
  );

  const handleToggle = (entry: WorldbookEntry) => {
    const next = {
      ...doc,
      entries: doc.entries.map((e) => (e.id === entry.id ? { ...e, enabled: !e.enabled } : e))
    };
    void persist(next, `${!entry.enabled ? '已启用' : '已停用'}词条「${entry.title}」`);
  };

  const handleAdd = () => {
    const id = `wb_custom_${Date.now()}`;
    const created: WorldbookEntry = {
      id,
      title: '新建世界书词条',
      enabled: true,
      keywords: ['关键词1', '关键词2'],
      content: ''
    };
    setDoc((prev) => ({ ...prev, entries: [created, ...prev.entries] }));
    setOpenId(id);
  };

  const handleUpdateField = (
    id: string,
    patch: Partial<WorldbookEntry>
  ) => {
    setDoc((prev) => ({
      ...prev,
      entries: prev.entries.map((e) => (e.id === id ? { ...e, ...patch } : e))
    }));
  };

  const handleDelete = (entry: WorldbookEntry) => {
    const next = {
      ...doc,
      entries: doc.entries.filter((e) => e.id !== entry.id)
    };
    if (openId === entry.id) setOpenId(null);
    void persist(next, `已删除词条「${entry.title}」`);
  };

  return (
    <div className={`w-inline-editor ${compact ? 'is-compact' : ''}`}>
      <div className="w-inline-top-row">
        <span className="w-inline-hint tabular">
          已启用 {enabledCount} / {doc.entries.length} 条 · 提到关键词即自动注入
        </span>
        <button type="button" className="prompt-vp-act-btn is-primary" onClick={handleAdd}>
          + 新增词条
        </button>
      </div>

      <input
        type="search"
        className="prompt-vp-search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="搜词条名、触发关键词或原文内容…"
      />

      <div className="w-wb-list mac-scroll">
        {loading ? (
          <div className="prompt-vp-empty">正在读取原文世界书…</div>
        ) : filtered.length === 0 ? (
          <div className="prompt-vp-empty">没有匹配的词条，点右上角「+ 新增词条」可新建。</div>
        ) : (
          filtered.map((entry) => {
            const isOpen = openId === entry.id;
            return (
              <div
                key={entry.id}
                className={`w-wb-card ${isOpen ? 'is-open' : ''} ${!entry.enabled ? 'is-off' : ''}`}
              >
                <div className="w-wb-card-head">
                  <button
                    type="button"
                    className={`w-wb-toggle ${entry.enabled ? 'is-on' : ''}`}
                    onClick={() => handleToggle(entry)}
                    title={entry.enabled ? '点击停用此词条' : '点击启用此词条'}
                    aria-pressed={entry.enabled}
                  />
                  <button
                    type="button"
                    className="w-wb-title-btn"
                    onClick={() => setOpenId(isOpen ? null : entry.id)}
                  >
                    <span className="w-wb-title">{entry.title}</span>
                    <span className="w-wb-kws">
                      {entry.keywords.slice(0, 4).join(' / ') || '未填关键词'}
                    </span>
                  </button>
                </div>

                {isOpen && (
                  <div className="w-wb-body">
                    <label className="w-wb-field">
                      <span>词条名称</span>
                      <input
                        type="text"
                        value={entry.title}
                        onChange={(e) => handleUpdateField(entry.id, { title: e.target.value })}
                      />
                    </label>
                    <label className="w-wb-field">
                      <span>触发关键词（中英文逗号隔开，提到任一词即注入）</span>
                      <input
                        type="text"
                        value={entry.keywords.join('，')}
                        onChange={(e) =>
                          handleUpdateField(entry.id, {
                            keywords: e.target.value
                              .split(/[,，、;；\s]+/)
                              .map((x) => x.trim())
                              .filter(Boolean)
                          })
                        }
                      />
                    </label>
                    <label className="w-wb-field">
                      <span>
                        命中后注入的原文内容（{entry.content.length} 字
                        {entry.source_ref ? ` · 出处 ${entry.source_ref}` : ''}）
                      </span>
                      <textarea
                        rows={compact ? 6 : 7}
                        value={entry.content}
                        onChange={(e) => handleUpdateField(entry.id, { content: e.target.value })}
                        placeholder="填入命中关键词后要给 AI 参考的原作片段或设定…"
                      />
                    </label>
                    <div className="w-wb-actions">
                      <button
                        type="button"
                        className="prompt-vp-act-btn"
                        onClick={() => handleDelete(entry)}
                      >
                        删除
                      </button>
                      <button
                        type="button"
                        className="prompt-vp-act-btn is-primary"
                        disabled={saving}
                        onClick={() =>
                          void persist(doc, `已保存词条「${entry.title}」并立即生效`, entry)
                        }
                      >
                        {saving ? '保存中…' : '保存词条'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

type TailScopeKey = 'global' | WriterCheckpointId;

const TAIL_SCOPE_OPTIONS: ReadonlyArray<{ key: TailScopeKey; label: string }> = [
  { key: 'global', label: '全局通用（每轮必带）' },
  ...WRITER_CHECKPOINT_PRESETS.map((cp) => ({
    key: cp.id as TailScopeKey,
    label: `${cp.tag} · ${cp.title}（${cp.dateLabel}）`
  }))
];

function guessTailScopeFromSnapshot(snapshot?: PlayerSnapshot | null): TailScopeKey {
  if (!snapshot) return 'global';
  const loc = snapshot.scene.location_label || '';
  const date = snapshot.scene.lunar_date || '';
  const vis = snapshot.active_stage.visibility_mode;
  if (snapshot.ending?.phase === 'reconciliation' || snapshot.ending?.phase === 'afterword') {
    return 'W11_RECONCILIATION';
  }
  if (/渡口|城外|官道|江南/.test(loc)) return 'W10_DEPARTURE_FERRY_FATE';
  if (/火德观/.test(loc)) return 'W04_HUODE_OLD_LIN';
  if (/衣饰铺|戏院|京城街面|木料行/.test(loc)) return 'W05_CITY_SHOP_INVESTIGATION';
  if (/梳妆|夜宴/.test(loc) || /十五/.test(date)) return 'W06_DAY15_BANQUET';
  if (/外墙|墙缝/.test(loc) || vis === 'behind_wall' || vis === 'unknown_voice') {
    return 'W08_COURTYARD_WALL_SACHET';
  }
  if (/偏院|王府|里屋/.test(loc)) {
    return /十九|二十|廿/.test(date) ? 'W09_INQUIRY_TIGHTENED' : 'W07_COURTYARD_DAILY';
  }
  if (/痘神庙/.test(loc)) {
    return /十一/.test(date) ? 'W02_POX_TEMPLE_DAY11' : 'W03_POX_TEMPLE_DAY12_TALK';
  }
  if (/观察院|收容处|永定门/.test(loc)) return 'W01_FIRST_NIGHT';
  return 'global';
}

function parseScopedTailMarkdown(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const headingRe = /^## \[(global|stage:[A-Z0-9_]+)\][^\n]*$/gm;
  const matches = Array.from(text.matchAll(headingRe));
  if (matches.length === 0) {
    // Legacy plain 03 file without scoped headings -> treat entire non-comment text as global
    const cleaned = text
      .replace(/^#\s+[^\n]*\n?/u, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim();
    if (cleaned) map.global = cleaned;
    return map;
  }
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i];
    const token = m[1];
    const key = token === 'global' ? 'global' : token.replace(/^stage:/, '');
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const body = text.slice(start, end).trim();
    if (body) map[key] = body;
  }
  return map;
}

function serializeScopedTailMarkdown(map: Record<string, string>): string {
  const blocks: string[] = [];
  for (const opt of TAIL_SCOPE_OPTIONS) {
    const body = (map[opt.key] ?? '').trim();
    if (!body) continue;
    const tag = opt.key === 'global' ? '[global]' : `[stage:${opt.key}]`;
    blocks.push(`## ${tag} ${opt.label}\n${body}`);
  }
  return blocks.length > 0 ? `${blocks.join('\n\n')}\n` : '';
}

/**
 * 3. 🟢 尾部强提醒编辑器（03_编剧补充规则.md：支持「全局 + W01–W11 细节点」按阶段自动切换）
 */
export function TailReminderEditor({
  snapshot = null,
  onSaved,
  onError,
  compact = false
}: SharedEditorCallbacks & { snapshot?: PlayerSnapshot | null }) {
  const detectedScope = useMemo(() => guessTailScopeFromSnapshot(snapshot), [snapshot]);
  const [scope, setScope] = useState<TailScopeKey>(() => detectedScope);
  const [sections, setSections] = useState<Record<string, string>>({});
  const [savedSections, setSavedSections] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void readSupplementRuleText().then((txt) => {
      if (!active) return;
      const parsed = parseScopedTailMarkdown(txt);
      setSections(parsed);
      setSavedSections(parsed);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const currentDraft = sections[scope] ?? '';
  const currentSaved = savedSections[scope] ?? '';
  const dirty = currentDraft !== currentSaved;

  const setCurrentDraft = (next: string | ((prev: string) => string)) => {
    setSections((prev) => {
      const prevVal = prev[scope] ?? '';
      const resolved = typeof next === 'function' ? next(prevVal) : next;
      return { ...prev, [scope]: resolved };
    });
  };

  const handleSave = async (overrideScopeText?: string) => {
    const nextMap = {
      ...sections,
      ...(overrideScopeText !== undefined ? { [scope]: overrideScopeText } : {})
    };
    const serialized = serializeScopedTailMarkdown(nextMap);
    const scopeLabel = TAIL_SCOPE_OPTIONS.find((o) => o.key === scope)?.label ?? scope;
    setSaving(true);
    try {
      const status = await saveSupplementRuleText(serialized);
      const normalized = parseScopedTailMarkdown(serialized);
      setSections(normalized);
      setSavedSections(normalized);
      const val = (normalized[scope] ?? '').trim();
      onSaved?.(
        status,
        val ? `已保存「${scopeLabel}」尾部强提醒并立即生效` : `已清空「${scopeLabel}」尾部强提醒`,
        val
          ? {
              kind: 'supplement',
              label: `03 · ${scopeLabel}`,
              snippet: val.slice(0, 20),
              savedAt: new Date().toISOString()
            }
          : undefined
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '保存尾部强提醒失败');
    } finally {
      setSaving(false);
    }
  };

  const configuredCount = useMemo(
    () => TAIL_SCOPE_OPTIONS.filter((o) => Boolean((sections[o.key] ?? '').trim())).length,
    [sections]
  );

  return (
    <div className={`w-inline-editor ${compact ? 'is-compact' : ''}`}>
      <div className="w-inline-top-row">
        <span className="w-inline-hint">
          运行时自动拼入「全局 + 当前细节点」，已配 {configuredCount} 项
        </span>
      </div>

      <select
        className="w-inline-select"
        value={scope}
        disabled={loading}
        onChange={(e) => setScope(e.target.value as TailScopeKey)}
        aria-label="选择尾部强提醒生效范围"
      >
        {TAIL_SCOPE_OPTIONS.map((opt) => {
          const hasContent = Boolean((sections[opt.key] ?? '').trim());
          const isHere = opt.key !== 'global' && opt.key === detectedScope;
          return (
            <option key={opt.key} value={opt.key}>
              {hasContent ? '● ' : '○ '}
              {opt.label}
              {isHere ? '  [当前所在]' : ''}
            </option>
          );
        })}
      </select>

      <div className="w-template-row">
        {SUPPLEMENT_QUICK_TEMPLATES.map((tpl) => (
          <button
            key={tpl.label}
            type="button"
            className="w-tpl-chip"
            onClick={() =>
              setCurrentDraft((prev) =>
                prev.trim() ? `${prev.trimEnd()}\n${tpl.snippet}` : tpl.snippet
              )
            }
          >
            + {tpl.label}
          </button>
        ))}
      </div>

      <textarea
        className="w-inline-textarea mac-scroll"
        rows={compact ? 10 : 12}
        value={currentDraft}
        disabled={loading}
        onChange={(e) => setCurrentDraft(e.target.value)}
        placeholder={
          scope === 'global'
            ? '写整局每轮都必带的演戏铁律，例如：\n- 禁止出现「拢袖」「垂眼抿唇」\n- 对白简短克制'
            : '写仅在当前这一节才重点强调的演戏分寸，例如：\n- 林翩翩此刻仍未彻底放下戒备，先回应眼前实际事'
        }
      />

      <div className="w-inline-foot">
        <span className="w-inline-dirty tabular">
          本项 {currentDraft.length.toLocaleString()} 字 · {dirty ? '有未保存改动' : '已生效'}
        </span>
        <div style={{ display: 'inline-flex', gap: 6 }}>
          {currentDraft.trim().length > 0 && (
            <button
              type="button"
              className="prompt-vp-act-btn"
              disabled={saving}
              onClick={() => void handleSave('')}
            >
              清空本项
            </button>
          )}
          <button
            type="button"
            className="prompt-vp-act-btn is-primary"
            disabled={loading || saving || !dirty}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : '保存并生效'}
          </button>
        </div>
      </div>
    </div>
  );
}
