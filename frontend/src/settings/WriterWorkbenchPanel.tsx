import { OFFICIAL_BOOKS } from '../../shared/storyBooks.mjs';
import { STORY_VERSION } from '@xueluo/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  VisibilityMode,
  WriterCheckpointId,
  WriterRelationshipStage,
  WriterSandboxSpec
} from '../contracts/public';
import { ConfirmDialog } from '../design/ConfirmDialog';
import { IconDownload, IconFolder, IconRefresh, IconUpload } from '../design/icons';
import { isCapacitorNativeHostReady } from '../platform/capacitorNativeHost';
import { isElectronDesktop, type StoryOverrideStatus } from '../platform/desktopWindow';
import {
  importWriterSelection,
  planWriterImport,
  summarizeWriterImport,
  type WriterImportItem,
  clearStoryOverrideNow,
  exportDesktopStarterFolder,
  exportEditableStoryFile,
  fetchStoryOverrideStatus,
  openDesktopStoryFolder,
  pickDesktopStoryFolder,
  reloadStoryOverrideNow,
  subscribeStoryOverrideChanged,
  WRITER_CHECKPOINT_PRESETS,
  WRITER_LOCATIONS,
  WRITER_RELATIONSHIPS,
  WRITER_TIME_OPTIONS,
  WRITER_VISIBILITIES
} from '../platform/writerWorkbench';
import {
  PermanentDocEditor,
  TailReminderEditor,
  WorldbookEditor
} from '../play/WriterInlineEditors';
import type { GameSessionController } from '../session/useGameSession';

interface WriterWorkbenchPanelProps {
  session: GameSessionController;
}

type WorkbenchTab = 'permanent' | 'worldbook' | 'tail' | 'jump' | 'export';

const writerExports = [
  ['00_开团与主持手册.md', '00 主持手册', 'btn-primary'],
  ['01_人物.md', '01 人物设定', 'btn-primary'],
  ['03_编剧补充规则.md', '03 尾部强提醒', 'btn-ghost'],
  ['04_原文世界书.json', '04 原文世界书', 'btn-ghost']
] as const;

/**
 * Clean 5-block Writer Workbench (Settings -> 编剧模式):
 * 1. 剧本编辑 (00 / 01 / 分册)
 * 2. 原文世界书 (预拆词条 + 关键词命中注入)
 * 3. 尾部强提醒 (03 演戏铁律与禁套话)
 * 4. 跳转测试 (章节一键直达 + 自由日期/地点空降)
 * 5. 导出 (一键导出全套剧本交稿 / 导入 / 恢复原稿)
 */
export function WriterWorkbenchPanel({ session }: WriterWorkbenchPanelProps) {
  const [tab, setTab] = useState<WorkbenchTab>('permanent');
  const [status, setStatus] = useState<StoryOverrideStatus | null>(null);
  const [working, setWorking] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [customJumpOpen, setCustomJumpOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [selection, setSelection] = useState<WriterImportItem[]>([]);
  const report = summarizeWriterImport(selection);
  const books = status?.editableBooks ?? OFFICIAL_BOOKS;
  const packs = books.filter((book) => book.includes('/'));
  const [pack, setPack] = useState('');
  const [editorBook, setEditorBook] = useState('01_人物.md');
  const exportPack = packs.includes(pack) ? pack : packs[0];

  const isElectron = isElectronDesktop();
  const isNativeMobile = isCapacitorNativeHostReady();

  // Custom sandbox jump state
  const [sbMonth, setSbMonth] = useState(2);
  const [sbDay, setSbDay] = useState(12);
  const [sbTime, setSbTime] = useState('午后');
  const [sbLocation, setSbLocation] = useState('pox_temple');
  const [sbVisibility, setSbVisibility] = useState<VisibilityMode>('face_to_face');
  const [sbIdentityKnown, setSbIdentityKnown] = useState(true);
  const [sbRelationship, setSbRelationship] = useState<WriterRelationshipStage>('offered');
  const [sbFirstSleep, setSbFirstSleep] = useState(true);
  const [sbRecognized, setSbRecognized] = useState(true);
  const [sbWallDiscovered, setSbWallDiscovered] = useState(false);
  const [sbDoduoOnset, setSbDoduoOnset] = useState(false);
  const [sbTightened, setSbTightened] = useState(false);
  const [sbLeftEstate, setSbLeftEstate] = useState(false);
  const [sbPremise, setSbPremise] = useState(
    '你与林翩翩在痘神庙后殿衣架旁重逢，旧忆已回笼，眼下正谈及往后去向。'
  );

  const refreshStatus = useCallback(async () => {
    const next = await fetchStoryOverrideStatus();
    setStatus(next);
  }, []);

  useEffect(() => {
    void refreshStatus();
    return subscribeStoryOverrideChanged((payload) => {
      setStatus(payload.status);
    });
  }, [refreshStatus]);

  const handleExportFile = async (fileName: string) => {
    setWorking(true);
    try {
      const result = await exportEditableStoryFile(fileName);
      if (result.saved) session.showToast(result.message || `已导出 ${fileName}`);
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '导出文稿失败');
    } finally {
      setWorking(false);
    }
  };

  const handleExportAllDesktop = async () => {
    setWorking(true);
    try {
      const res = await exportDesktopStarterFolder();
      if (!res.canceled && res.status) {
        setStatus(res.status);
        session.showToast('已导出当前全套剧本并打开目录');
      }
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '导出全套剧本失败');
    } finally {
      setWorking(false);
    }
  };

  const handlePickFolder = async () => {
    setWorking(true);
    try {
      const res = await pickDesktopStoryFolder();
      if (!res.canceled && res.status) {
        setStatus(res.status);
        session.showToast('已连接本地剧本目录，用外部编辑器保存也会同步生效');
      }
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '连接目录失败');
    } finally {
      setWorking(false);
    }
  };

  const chooseFiles = (input: HTMLInputElement) => {
    if (input.files?.length) setSelection(planWriterImport(Array.from(input.files), books));
    input.value = '';
  };

  const handleImportFiles = async () => {
    if (working || !report.ready) return;
    setWorking(true);
    try {
      const { status: next, count } = await importWriterSelection(selection);
      setStatus(next);
      setSelection([]);
      session.showToast(`已导入 ${count} 份文稿并立即生效`);
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '导入文稿失败');
    } finally {
      setWorking(false);
    }
  };

  const handleClear = async () => {
    setConfirmResetOpen(false);
    setWorking(true);
    try {
      const next = await clearStoryOverrideNow();
      setStatus(next);
      setSelection([]);
      session.showToast('已恢复官方原稿');
    } catch (err) {
      session.showToast(err instanceof Error ? err.message : '恢复失败');
    } finally {
      setWorking(false);
    }
  };

  const handleJumpPreset = async (id: WriterCheckpointId) => {
    await session.startNewCampaign({ opening_mode: 'skip_intro', writer_checkpoint_id: id });
  };

  const handleLaunchSandbox = async () => {
    const locObj = WRITER_LOCATIONS.find((l) => l.id === sbLocation) ?? WRITER_LOCATIONS[0];
    const spec: WriterSandboxSpec = {
      title: `测试 · ${sbMonth}月${sbDay}日 ${locObj.label}`,
      month: sbMonth,
      day: sbDay,
      time_of_day: sbTime,
      location: locObj.id,
      location_label: locObj.label,
      visibility: sbVisibility,
      identity_known: sbIdentityKnown,
      relationships: sbRelationship,
      milestones: {
        player_first_sleep: sbFirstSleep,
        recognized_pianpian: sbRecognized,
        wall_discovered: sbWallDiscovered,
        doduo_onset: sbDoduoOnset,
        courtyard_tightened: sbTightened,
        left_estate: sbLeftEstate
      },
      opening_premise: sbPremise.trim() || `此刻你在${locObj.label}。`
    };
    await session.startNewCampaign({ opening_mode: 'skip_intro', custom_sandbox: spec });
  };

  const acts = Array.from(new Set(WRITER_CHECKPOINT_PRESETS.map((p) => p.act)));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="writer-wb-header">
        <div className="mac-row-info">
          <div className="mac-row-label">编剧工作台</div>
          <div className="mac-row-desc">
            修改即刻保存生效；游玩时点击顶栏「编剧」按钮也可一边看对话、一边直接改。
          </div>
        </div>
        <div className="writer-wb-tabs" role="tablist" aria-label="编剧工作台功能切换">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'permanent'}
            className={`writer-wb-tab ${tab === 'permanent' ? 'is-active' : ''}`}
            onClick={() => setTab('permanent')}
          >
            <span className="tab-label-full">剧本编辑</span>
            <span className="tab-label-short">剧本</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'worldbook'}
            className={`writer-wb-tab ${tab === 'worldbook' ? 'is-active' : ''}`}
            onClick={() => setTab('worldbook')}
          >
            <span className="tab-label-full">原文世界书</span>
            <span className="tab-label-short">世界书</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'tail'}
            className={`writer-wb-tab ${tab === 'tail' ? 'is-active' : ''}`}
            onClick={() => setTab('tail')}
          >
            <span className="tab-label-full">尾部强提醒</span>
            <span className="tab-label-short">强提醒</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'jump'}
            className={`writer-wb-tab ${tab === 'jump' ? 'is-active' : ''}`}
            onClick={() => setTab('jump')}
          >
            <span className="tab-label-full">跳转测试</span>
            <span className="tab-label-short">跳转</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'export'}
            className={`writer-wb-tab ${tab === 'export' ? 'is-active' : ''}`}
            onClick={() => setTab('export')}
          >
            <span className="tab-label-full">导入导出</span>
            <span className="tab-label-short">导出</span>
          </button>
        </div>
      </div>

      {/* 1. 剧本编辑 (00 / 01 / 分册) */}
      {tab === 'permanent' && (
        <div className="mac-group" style={{ padding: 14 }}>
          <PermanentDocEditor
            editableBooks={books}
            initialBook={books.includes(editorBook) ? editorBook : '01_人物.md'}
            onBookChange={setEditorBook}
            onSaved={(nextStatus, msg) => {
              setStatus(nextStatus);
              session.showToast(msg);
            }}
            onError={(msg) => session.showToast(msg)}
          />
        </div>
      )}

      {/* 2. 原文世界书 (预拆词条 + 关键词命中注入) */}
      {tab === 'worldbook' && (
        <div className="mac-group" style={{ padding: 14 }}>
          <WorldbookEditor
            onSaved={(nextStatus, msg) => {
              setStatus(nextStatus);
              session.showToast(msg);
            }}
            onError={(msg) => session.showToast(msg)}
          />
        </div>
      )}

      {/* 3. 尾部强提醒 (03：全局 + W01–W11 细节点) */}
      {tab === 'tail' && (
        <div className="mac-group" style={{ padding: 14 }}>
          <TailReminderEditor
            snapshot={session.snapshot}
            onSaved={(nextStatus, msg) => {
              setStatus(nextStatus);
              session.showToast(msg);
            }}
            onError={(msg) => session.showToast(msg)}
          />
        </div>
      )}

      {/* 4. 跳转测试 (章节一键直达 + 可展开自由空降) */}
      {tab === 'jump' && (
        <div className="mac-group" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="mac-row-desc">点任意节点新建独立测试档直达开测，不覆盖原有存档。</span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setCustomJumpOpen((v) => !v)}
            >
              {customJumpOpen ? '收起自由设定' : '自由设定时间/地点'}
            </button>
          </div>

          {customJumpOpen && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: '1px solid var(--hairline)',
                background: 'var(--bg-paper)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10
              }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span>农历月份</span>
                  <select className="w-inline-select" value={sbMonth} onChange={(e) => setSbMonth(Number(e.target.value))}>
                    <option value={2}>顺治六年 · 二月</option>
                    <option value={3}>顺治六年 · 三月</option>
                    <option value={4}>顺治六年 · 四月</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span>日期</span>
                  <input
                    className="w-inline-select"
                    type="number"
                    min={1}
                    max={30}
                    value={sbDay}
                    onChange={(e) => setSbDay(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span>时段</span>
                  <select className="w-inline-select" value={sbTime} onChange={(e) => setSbTime(e.target.value)}>
                    {WRITER_TIME_OPTIONS.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span>地点</span>
                  <select className="w-inline-select" value={sbLocation} onChange={(e) => setSbLocation(e.target.value)}>
                    {WRITER_LOCATIONS.map((l) => (
                      <option key={l.id} value={l.id}>{l.label}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span>在场与视野</span>
                  <select
                    className="w-inline-select"
                    value={sbVisibility}
                    onChange={(e) => setSbVisibility(e.target.value as VisibilityMode)}
                  >
                    {WRITER_VISIBILITIES.map((v) => (
                      <option key={v.id} value={v.id}>{v.label}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                  <span>同行进展</span>
                  <select
                    className="w-inline-select"
                    value={sbRelationship}
                    onChange={(e) => setSbRelationship(e.target.value as WriterRelationshipStage)}
                  >
                    {WRITER_RELATIONSHIPS.map((r) => (
                      <option key={r.id} value={r.id}>{r.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12 }}>
                <label><input type="checkbox" checked={sbIdentityKnown} onChange={(e) => setSbIdentityKnown(e.target.checked)} /> 已确认身份</label>
                <label><input type="checkbox" checked={sbFirstSleep} onChange={(e) => setSbFirstSleep(e.target.checked)} /> 旧忆已回笼</label>
                <label><input type="checkbox" checked={sbRecognized} onChange={(e) => setSbRecognized(e.target.checked)} /> 已相认</label>
                <label><input type="checkbox" checked={sbWallDiscovered} onChange={(e) => setSbWallDiscovered(e.target.checked)} /> 已发现墙缝</label>
                <label><input type="checkbox" checked={sbDoduoOnset} onChange={(e) => setSbDoduoOnset(e.target.checked)} /> 多铎已起病</label>
                <label><input type="checkbox" checked={sbTightened} onChange={(e) => setSbTightened(e.target.checked)} /> 门禁收紧</label>
                <label><input type="checkbox" checked={sbLeftEstate} onChange={(e) => setSbLeftEstate(e.target.checked)} /> 已离府</label>
              </div>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>开场前情（方知宥眼下已知的事）</span>
                <textarea
                  className="w-inline-textarea"
                  style={{ minHeight: 64 }}
                  rows={2}
                  value={sbPremise}
                  onChange={(e) => setSbPremise(e.target.value)}
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={session.busy}
                  onClick={() => void handleLaunchSandbox()}
                >
                  空降开测
                </button>
              </div>
            </div>
          )}

          {acts.map((act) => (
            <div key={act} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--brass)' }}>{act}</span>
              <div className="checkpoint-list">
                {WRITER_CHECKPOINT_PRESETS.filter((p) => p.act === act).map((cp) => (
                  <button
                    key={cp.id}
                    type="button"
                    className="checkpoint-item"
                    disabled={session.busy}
                    onClick={() => void handleJumpPreset(cp.id)}
                  >
                    <div className="checkpoint-item-top">
                      <span className="checkpoint-item-title">{cp.title}</span>
                      <span className="checkpoint-tag-pill tabular">{cp.dateLabel}</span>
                    </div>
                    <p className="checkpoint-item-desc">{cp.desc}</p>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 5. 导出与交稿 */}
      {tab === 'export' && (
        <div className="mac-group" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <strong style={{ fontSize: 13.5 }}>
              {status?.health.ok === false ? '文稿检查未通过' : status?.active ? '当前状态：自定义修改生效中' : '当前状态：官方原稿 ' + STORY_VERSION}
            </strong>
            <span className="mac-row-desc">
              {!isNativeMobile && '导入目录会保留分册路径。'}同名文件请分别指定目标册，确认后才会生效。
            </span>
          </div>

          {status?.health.ok === false && (
            <div className="mac-row-desc" role="alert">
              {status.health.missingAnchors.map(({ file, target }) => file + ' · ' + target).join('，')}
            </div>
          )}
          {!isElectron && exportPack && (
            <div className="w-inline-top-row">
              <select
                className="w-inline-select"
                style={{ flex: '1 1 170px', minWidth: 0 }}
                aria-label="选择要导出的分册"
                value={exportPack}
                disabled={working}
                onChange={(e) => setPack(e.target.value)}
              >
                {packs.map((path) => <option key={path}>{path}</option>)}
              </select>
              <button type="button" className="btn btn-primary" disabled={working}
                onClick={() => void handleExportFile(exportPack)}>
                <IconDownload size={14} />
                <span>导出分册</span>
              </button>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {isElectron ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={working}
                  onClick={() => void handleExportAllDesktop()}
                >
                  <IconDownload size={14} />
                  <span>一键导出当前全套剧本</span>
                </button>
                {status?.folderPath && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={working}
                    onClick={() => void openDesktopStoryFolder()}
                  >
                    <IconFolder size={14} />
                    <span>打开剧本目录</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={working}
                  onClick={() => void handlePickFolder()}
                >
                  <span>连接外部本地目录</span>
                </button>
              </>
            ) : (
              <>
                {writerExports.map(([fileName, label, style]) => (
                  <button
                    key={fileName}
                    type="button"
                    className={`btn ${style}`}
                    disabled={working}
                    onClick={() => void handleExportFile(fileName)}
                  >
                    <IconDownload size={14} />
                    <span>导出 {label}</span>
                  </button>
                ))}
              </>
            )}

            <button
              type="button"
              className="btn btn-ghost"
              disabled={working}
              onClick={() => fileInputRef.current?.click()}
            >
              <IconUpload size={14} />
              <span>导入剧本文件 (.md / .json)</span>
            </button>

            {!isNativeMobile && (
              <button type="button" className="btn btn-ghost" disabled={working}
                onClick={() => folderInputRef.current?.click()}>
                <IconFolder size={14} />
                <span>导入目录</span>
              </button>
            )}

            {!isNativeMobile && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={working}
                onClick={() =>
                  void reloadStoryOverrideNow().then((next) => {
                    setStatus(next);
                    session.showToast(next.health.ok ? '已刷新文稿' : '文稿检查未通过');
                  }).catch((error) => session.showToast(error instanceof Error ? error.message : '刷新文稿失败'))
                }
              >
                <IconRefresh size={14} />
                <span>刷新</span>
              </button>
            )}

            {status?.active && (
              <button
                type="button"
                className="btn btn-ghost"
                style={{ color: 'var(--cinnabar)' }}
                disabled={working}
                onClick={() => setConfirmResetOpen(true)}
              >
                恢复官方原稿
              </button>
            )}

            <input
              ref={folderInputRef}
              type="file"
              {...{ webkitdirectory: '' }}
              multiple
              hidden
              onChange={(e) => chooseFiles(e.currentTarget)}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.json"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => chooseFiles(e.currentTarget)}
            />
          </div>

          {selection.length > 0 && (
            <div className="w-inline-editor">
              <strong role="status">
                可接收 {report.accepted.length} 份 · 待指定 {report.pending} 份 · 冲突 {report.conflicts.length} 处 · 跳过 {report.rejected.length} 份
              </strong>
              {status?.mode === 'folder' && (
                <span className="w-inline-hint">导入后会断开当前外部目录。原目录中的文件将保留。</span>
              )}
              {selection.map(({ file, candidates, target }, index) => candidates.length > 1 && (
                <label key={index} className="w-inline-hint">
                  第 {index + 1} 份 · {file.name}（{file.size.toLocaleString()} 字节）
                  <select className="w-inline-select" value={target} disabled={working}
                    onChange={(e) => setSelection(selection.map((item, i) =>
                      i === index ? { ...item, target: e.target.value } : item
                    ))}>
                    <option value="">请选择目标册</option>
                    {candidates.map((path) => <option key={path}>{path}</option>)}
                  </select>
                </label>
              ))}
              {report.conflicts.length > 0 && (
                <span role="alert">目标重复，请重新选择 · {report.conflicts.join('、')}</span>
              )}
              <details className="w-inline-hint">
                <summary>查看接收与跳过清单</summary>
                <div className="mac-scroll" style={{ maxHeight: 132, overflow: 'auto', overflowWrap: 'anywhere' }}>
                  {report.accepted.map(({ target }, i) => <div key={i}>接收 · {target}</div>)}
                  {report.rejected.map(({ file }, i) => <div key={i}>跳过 · {file.webkitRelativePath || file.name}</div>)}
                </div>
              </details>
              {!report.ready && !report.pending && !report.conflicts.length && (
                <span role="alert">未找到可导入的文稿，原设置未变。</span>
              )}
              <div className="w-inline-top-row">
                <button type="button" className="btn btn-ghost" disabled={working}
                  onClick={() => setSelection([])}>取消</button>
                <button type="button" className="btn btn-primary" disabled={!report.ready || working}
                  onClick={() => void handleImportFiles()}>
                  确认导入 {report.accepted.length} 份
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmResetOpen}
        onOpenChange={setConfirmResetOpen}
        title="恢复官方原稿？"
        description="将取消当前自定义修改并切回官方原稿；已导出到电脑的剧本文件不会被删除。"
        confirmLabel="恢复官方原稿"
        onConfirm={handleClear}
      />
    </div>
  );
}
