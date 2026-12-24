import { useMemo, useRef, useState } from 'react';
import { getCachedAsset } from '../contracts/assetManifest';
import type { BranchSummary, StoryBlock } from '../contracts/public';
import { ConfirmDialog } from '../design/ConfirmDialog';
import {
  IconBranch,
  IconClock,
  IconClose,
  IconDownload,
  IconEye,
  IconSeal,
  IconSearch
} from '../design/icons';
import { exportTextFile } from '../platform/fileExport';
import { usePreserveScroll } from '../platform/usePreserveScroll';
import type { GameSessionController } from '../session/useGameSession';
import {
  BEIJING_LANDMARKS,
  BeijingFootprintMap,
  classifyBeijingLandmark,
  type BeijingLandmarkId,
  type BeijingLandmarkSpec,
  type LandmarkVisitSummary
} from './BeijingFootprintMap';
import { PUBLIC_CG_CATALOG } from './cgCatalog';
import '../play/play.css';

interface HistoryArchiveViewProps {
  session: GameSessionController;
  active?: boolean;
}

interface BranchTreeNode {
  branch: BranchSummary;
  depth: number;
  parentLabel: string | null;
}

function buildBranchTree(branches: BranchSummary[]): BranchTreeNode[] {
  const byId = new Map(branches.map((b) => [b.branch_id, b]));
  const childrenMap = new Map<string | null, BranchSummary[]>();
  for (const br of branches) {
    const parentKey =
      br.parent_branch_id && byId.has(br.parent_branch_id) ? br.parent_branch_id : null;
    const list = childrenMap.get(parentKey) ?? [];
    list.push(br);
    childrenMap.set(parentKey, list);
  }

  const ordered: BranchTreeNode[] = [];
  const visited = new Set<string>();

  const walk = (parentId: string | null, depth: number) => {
    const kids = childrenMap.get(parentId) ?? [];
    for (const br of kids) {
      if (visited.has(br.branch_id)) continue;
      visited.add(br.branch_id);
      ordered.push({
        branch: br,
        depth: Math.min(4, depth),
        parentLabel: parentId ? (byId.get(parentId)?.label ?? null) : null
      });
      walk(br.branch_id, depth + 1);
    }
  };

  walk(null, 0);
  for (const br of branches) {
    if (!visited.has(br.branch_id)) {
      ordered.push({ branch: br, depth: 0, parentLabel: null });
    }
  }
  return ordered;
}

interface TurnAnchorItem {
  turnId: string;
  turnNum: number;
  lunarDate: string;
  locationLabel: string;
  landmarkId: BeijingLandmarkId | null;
  sceneKey: string;
  sceneHeader: string;
  excerpt: string;
  fullText: string;
  searchHaystack: string;
}

const TOTAL_CG_SLOTS = PUBLIC_CG_CATALOG.length;

/**
 * 旧卷 — v0.7.4 Redesigned Chronicle Archive:
 * 1. 画卷典藏: Unlocks all 7 CGs for instant Moment-Replay preview in Writer Mode;
 *    normal players replay unlocked CGs with sound, quote & 1-click "回到此幕重演" (R17 zero-spoiler).
 * 2. 行迹脉络: Merges branches into an unobtrusive bar (hidden when only 1 branch exists) +
 *    Early-Qing Beijing Ink Footprint Map bidirectionally linked with the Lunar Timeline.
 */
export function HistoryArchiveView({ session, active = true }: HistoryArchiveViewProps) {
  const { snapshot, branches, manifest, blocks, busy, prefs } = session;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { recordScroll } = usePreserveScroll(scrollRef, active);
  const [previewBranchId, setPreviewBranchId] = useState<string | null>(null);
  const [previewBlocks, setPreviewBlocks] = useState<StoryBlock[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [newestFirst, setNewestFirst] = useState(true);
  const [selectedLandmarkId, setSelectedLandmarkId] = useState<BeijingLandmarkId | null>(null);
  const [hoveredLandmarkId, setHoveredLandmarkId] = useState<BeijingLandmarkId | null>(null);
  const [pendingBacktrackItem, setPendingBacktrackItem] = useState<TurnAnchorItem | null>(null);

  const branchTree = useMemo(() => buildBranchTree(branches), [branches]);

  const turnAnchors = useMemo<TurnAnchorItem[]>(() => {
    if (!snapshot) return [];
    const list: TurnAnchorItem[] = [];
    const byTurn = new Map<
      string,
      {
        turnNum: number;
        lunarDate: string;
        locationLabel: string;
        sceneKey: string;
        sceneHeader: string;
        firstText: string;
        allTexts: string[];
      }
    >();

    let curDate = snapshot.scene.lunar_date || '早春';
    let curLocation = snapshot.scene.location_label || '京师';
    let seqNum = 0;

    for (const b of blocks) {
      if (b.kind === 'scene_break' && b.scene_meta) {
        curDate = b.scene_meta.lunar_date || curDate;
        curLocation = b.scene_meta.location_label || curLocation;
        continue;
      }
      if (b.kind === 'narration' || b.kind === 'dialogue' || b.kind === 'player_action') {
        const existing = byTurn.get(b.turn_id);
        const line =
          b.kind === 'dialogue' && b.speaker
            ? `${b.speaker.display_name}：${b.text}`
            : b.kind === 'player_action'
              ? `方知宥：${b.text}`
              : b.text;
        if (!existing) {
          seqNum += 1;
          const sceneHeader = `${curDate} · ${curLocation}`;
          byTurn.set(b.turn_id, {
            turnNum: seqNum,
            lunarDate: curDate,
            locationLabel: curLocation,
            sceneKey: sceneHeader,
            sceneHeader,
            firstText: b.text,
            allTexts: [line]
          });
        } else {
          existing.allTexts.push(line);
        }
      }
    }

    for (const [turnId, info] of byTurn.entries()) {
      const compact = info.firstText.replace(/\s+/g, ' ').trim();
      list.push({
        turnId,
        turnNum: info.turnNum,
        lunarDate: info.lunarDate,
        locationLabel: info.locationLabel,
        landmarkId: classifyBeijingLandmark(info.locationLabel),
        sceneKey: info.sceneKey,
        sceneHeader: info.sceneHeader,
        excerpt: compact.length > 62 ? `${compact.slice(0, 62)}…` : compact,
        fullText: info.firstText,
        searchHaystack: `${info.sceneHeader} ${info.allTexts.join(' ')}`.toLowerCase()
      });
    }
    return list;
  }, [blocks, snapshot]);

  const landmarkVisits = useMemo<LandmarkVisitSummary[]>(() => {
    const map = new Map<BeijingLandmarkId, LandmarkVisitSummary>();
    turnAnchors.forEach((item, idx) => {
      if (!item.landmarkId) return;
      const existing = map.get(item.landmarkId);
      if (!existing) {
        map.set(item.landmarkId, {
          landmarkId: item.landmarkId,
          count: 1,
          latestDate: item.lunarDate,
          firstOrder: idx
        });
      } else {
        existing.count += 1;
        existing.latestDate = item.lunarDate;
      }
    });
    // Ensure current live scene landmark shows on the map even on opening turn
    const liveLandmark = snapshot ? classifyBeijingLandmark(snapshot.scene.location_label) : null;
    if (liveLandmark && !map.has(liveLandmark)) {
      map.set(liveLandmark, {
        landmarkId: liveLandmark,
        count: turnAnchors.length > 0 ? 1 : 0,
        latestDate: snapshot?.scene.lunar_date || '顺治六年',
        firstOrder: turnAnchors.length
      });
    }
    return Array.from(map.values());
  }, [turnAnchors, snapshot]);

  const currentLandmarkId = useMemo(
    () => (snapshot ? classifyBeijingLandmark(snapshot.scene.location_label) : null),
    [snapshot]
  );

  const groupedAnchors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = turnAnchors.filter((item) => {
      if (selectedLandmarkId && item.landmarkId !== selectedLandmarkId) return false;
      if (q && !item.searchHaystack.includes(q)) return false;
      return true;
    });
    const ordered = newestFirst ? [...filtered].reverse() : filtered;

    const groups: Array<{
      sceneHeader: string;
      lunarDate: string;
      locationLabel: string;
      landmarkId: BeijingLandmarkId | null;
      items: TurnAnchorItem[];
    }> = [];
    for (const item of ordered) {
      const last = groups[groups.length - 1];
      if (last && last.sceneHeader === item.sceneHeader) {
        last.items.push(item);
      } else {
        groups.push({
          sceneHeader: item.sceneHeader,
          lunarDate: item.lunarDate,
          locationLabel: item.locationLabel,
          landmarkId: item.landmarkId,
          items: [item]
        });
      }
    }
    return { groups, matchCount: ordered.length };
  }, [turnAnchors, searchQuery, newestFirst, selectedLandmarkId]);

  if (!snapshot) {
    return (
      <div className="page-scroll-shell mac-scroll">
        <div className="page-container">
          <div className="page-head">
            <div>
              <h1 className="page-title">画廊与回顾</h1>
              <p className="page-subtitle">暂无游玩记录</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const handlePreviewBranch = async (branchId: string) => {
    if (previewBranchId === branchId) {
      setPreviewBranchId(null);
      setPreviewBlocks(null);
      return;
    }
    setPreviewBranchId(branchId);
    const page = await session.runtime.getHistory(snapshot.campaign_id, branchId);
    setPreviewBlocks(page.blocks);
  };

  const handleActivateBranch = async (branchId: string) => {
    const ok = await session.dispatchCommand('activate_branch', { branch_id: branchId });
    if (ok) {
      setPreviewBranchId(null);
      setPreviewBlocks(null);
      session.showToast('已切换脉络分支');
      session.setSection('play');
    }
  };

  const handleBacktrack = async (turnId: string) => {
    await session.backtrackFromTurn(turnId);
  };

  const handleDownloadNovel = async () => {
    const md = await session.exportNovelMd();
    if (!md) return;
    const defaultName = `雪落无声_${snapshot.branch_label}.md`;
    const res = await exportTextFile({
      title: '导出小说文稿',
      defaultName,
      mimeType: 'text/markdown',
      content: md,
      filters: [{ name: 'Markdown 文稿', extensions: ['md', 'txt'] }]
    });
    if (res.saved) {
      session.showToast(res.message || '已导出小说文稿');
    } else if (!res.canceled && res.message) {
      session.showToast(res.message);
    }
  };

  const handleWriterJumpLandmark = async (spec: BeijingLandmarkSpec) => {
    if (spec.writerCheckpointId) {
      await session.startNewCampaign({
        opening_mode: 'skip_intro',
        writer_checkpoint_id: spec.writerCheckpointId
      });
    } else {
      await session.startNewCampaign({
        opening_mode: 'skip_intro',
        dev_checkpoint_id: spec.devCheckpointId ?? 'S01_GATE'
      });
    }
    session.showToast(`已空降至「${spec.writerJumpLabel}」`);
  };

  const selectedLandmarkSpec = selectedLandmarkId
    ? BEIJING_LANDMARKS.find((l) => l.id === selectedLandmarkId) ?? null
    : null;

  const seenSet = new Set(snapshot.seen_cg_asset_ids);
  const seenCgCount = snapshot.seen_cg_asset_ids.length;
  const unlockedMaps = snapshot.unlocked_map_asset_ids ?? [];
  const unlockedMapSet = new Set(unlockedMaps);
  const allPublicMapIds = ['map_mansion_courtyard', 'map_mansion_perimeter'] as const;
  const lockedSlotCount = Math.max(0, TOTAL_CG_SLOTS - seenCgCount);
  const isWriterPreviewAll = prefs.developerMode;

  return (
    <div ref={scrollRef} className="page-scroll-shell mac-scroll" onScroll={recordScroll}>
      <div className="page-container">
        <div className="page-head archive-page-head">
          <div>
            <h1 className="page-title hide-on-mobile">画廊与行迹回顾</h1>
            <p className="page-subtitle">
              当前路线：{snapshot.branch_label}
              {branches.length > 1 ? ` · 共 ${branches.length} 支` : ''}
            </p>
          </div>
          <button type="button" className="btn btn-ghost" onClick={() => void handleDownloadNovel()}>
            <IconDownload size={14} />
            <span>导出文本</span>
          </button>
        </div>

        {/* 1. 画卷典藏 — Moment-Replay CG Gallery (Writer mode previews all 7 without spoofing player unlocks) */}
        <section className="archive-gallery-showcase" aria-label="画卷典藏">
          <div className="archive-gallery-head">
            <div className="archive-gallery-title-group">
              <span className="cinnabar-seal-mark" style={{ width: 24, height: 24, fontSize: 9.5 }}>
                <span>画</span>
                <span>卷</span>
              </span>
              <div>
                <h2 className="archive-gallery-heading">画卷典藏</h2>
                <p className="archive-gallery-sub">
                  {isWriterPreviewAll
                    ? `编剧模式已开放全部 ${TOTAL_CG_SLOTS} 张画卷预览，点击即可重看`
                    : '亲历关键瞬间后自动收录，点击可重看并回到此幕'}
                </p>
              </div>
            </div>
            <div className="archive-gallery-progress">
              <span className="archive-gallery-count tabular">
                已启 <strong>{seenCgCount}</strong> / {TOTAL_CG_SLOTS} 卷
                {isWriterPreviewAll ? ' · 全览' : ''}
              </span>
              <div className="archive-gallery-meter" aria-hidden="true">
                <span
                  className="archive-gallery-meter-fill"
                  style={{
                    width: `${Math.min(100, Math.round((seenCgCount / TOTAL_CG_SLOTS) * 100))}%`
                  }}
                />
              </div>
            </div>
          </div>

          <div className="cg-gallery-grid">
            {isWriterPreviewAll ? (
              PUBLIC_CG_CATALOG.map((entry, idx) => {
                const asset = getCachedAsset(manifest, entry.assetId);
                if (!asset) return null;
                const unlocked = seenSet.has(entry.assetId);
                return (
                  <button
                    key={entry.assetId}
                    type="button"
                    className={`cg-thumb-card ${unlocked ? 'is-unlocked' : 'is-writer-preview'}`}
                    onClick={() => session.setGalleryCgAssetId(entry.assetId)}
                    aria-label={`重演预览第 ${idx + 1} 卷：${entry.poeticLabel}`}
                  >
                    <span className="hui-corner hui-corner-tl" />
                    <span className="hui-corner hui-corner-tr" />
                    <span className="hui-corner hui-corner-bl" />
                    <span className="hui-corner hui-corner-br" />
                    <img
                      src={asset.url}
                      alt=""
                      className="cg-thumb-img"
                      style={{
                        objectPosition: `${Math.round((asset.focal_x ?? 0.5) * 100)}% ${Math.round((asset.focal_y ?? 0.45) * 100)}%`
                      }}
                    />
                    <span className={`cg-thumb-badge ${unlocked ? 'is-unlocked' : 'is-preview'}`}>
                      {unlocked ? '已亲历' : '编剧预览'}
                    </span>
                    <span className="cg-thumb-caption">
                      <strong>{entry.poeticLabel}</strong>
                      <span>重演展卷</span>
                    </span>
                  </button>
                );
              })
            ) : (
              <>
                {snapshot.seen_cg_asset_ids.map((assetId, idx) => {
                  const asset = getCachedAsset(manifest, assetId);
                  if (!asset) return null;
                  const entry = PUBLIC_CG_CATALOG.find((c) => c.assetId === assetId);
                  return (
                    <button
                      key={assetId}
                      type="button"
                      className="cg-thumb-card is-unlocked"
                      onClick={() => session.setGalleryCgAssetId(assetId)}
                      aria-label={`重演第 ${idx + 1} 幅已收录画卷`}
                    >
                      <span className="hui-corner hui-corner-tl" />
                      <span className="hui-corner hui-corner-tr" />
                      <span className="hui-corner hui-corner-bl" />
                      <span className="hui-corner hui-corner-br" />
                      <img
                        src={asset.url}
                        alt=""
                        className="cg-thumb-img"
                        style={{
                          objectPosition: `${Math.round((asset.focal_x ?? 0.5) * 100)}% ${Math.round((asset.focal_y ?? 0.45) * 100)}%`
                        }}
                      />
                      <span className="cg-thumb-caption">
                        <strong>{entry?.poeticLabel ?? `画卷 ${idx + 1}`}</strong>
                        <span>重演此幕</span>
                      </span>
                    </button>
                  );
                })}

                {Array.from({ length: lockedSlotCount }).map((_, idx) => (
                  <div
                    key={`unseen_slot_${idx}`}
                    className="cg-thumb-placeholder"
                    aria-hidden="true"
                  >
                    <IconSeal size={17} />
                    <span>待启之卷</span>
                  </div>
                ))}
              </>
            )}
          </div>
        </section>

        {/* 1b. 王府堪舆图 — Player-unlocked floorplans (spoiler-free, strictly driven by snapshot.unlocked_map_asset_ids) */}
        {(unlockedMaps.length > 0 || isWriterPreviewAll) && (
          <section className="archive-gallery-showcase" aria-label="王府堪舆图">
            <div className="archive-gallery-head">
              <div className="archive-gallery-title-group">
                <span className="cinnabar-seal-mark" style={{ width: 24, height: 24, fontSize: 9.5 }}>
                  <span>堪</span>
                  <span>舆</span>
                </span>
                <div>
                  <h2 className="archive-gallery-heading">王府堪舆图</h2>
                  <p className="archive-gallery-sub">
                    {isWriterPreviewAll
                      ? '编剧模式已开放全部 2 幅玩家平面图预览（不含主持专用图）'
                      : '实步踏勘王府前院或绕府查明线索后收录，点击可展卷细看'}
                  </p>
                </div>
              </div>
              <div className="archive-gallery-progress">
                <span className="archive-gallery-count tabular">
                  已录 <strong>{unlockedMaps.length}</strong> / {allPublicMapIds.length} 幅
                  {isWriterPreviewAll ? ' · 全览' : ''}
                </span>
              </div>
            </div>

            <div className="cg-gallery-grid">
              {(isWriterPreviewAll ? allPublicMapIds : unlockedMaps).map((mapId) => {
                const asset = getCachedAsset(manifest, mapId);
                if (!asset) return null;
                const unlocked = unlockedMapSet.has(mapId);
                return (
                  <button
                    key={mapId}
                    type="button"
                    className={`cg-thumb-card ${unlocked ? 'is-unlocked' : 'is-writer-preview'}`}
                    onClick={() => session.setGalleryCgAssetId(mapId)}
                    aria-label={`查看地图：${asset.title ?? mapId}`}
                  >
                    <span className="hui-corner hui-corner-tl" />
                    <span className="hui-corner hui-corner-tr" />
                    <span className="hui-corner hui-corner-bl" />
                    <span className="hui-corner hui-corner-br" />
                    <img src={asset.url} alt="" className="cg-thumb-img" />
                    {isWriterPreviewAll && (
                      <span className={`cg-thumb-badge ${unlocked ? 'is-unlocked' : 'is-preview'}`}>
                        {unlocked ? '已踏勘' : '编剧预览'}
                      </span>
                    )}
                    <span className="cg-thumb-caption">
                      <strong>{asset.title ?? '王府平面图'}</strong>
                      <span>展图细看</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 2. 脉络分支条 — Only shown when player actually has 2+ branches (no redundant single-branch box) */}
        {branches.length > 1 && (
          <section className="mac-section">
            <h2 className="mac-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <IconBranch size={15} />
                脉络分支
                <span className="archive-count-note tabular">（{branches.length} 支）</span>
              </span>
            </h2>
            <div className="archive-branch-bar">
              {branchTree.map(({ branch: br, parentLabel }) => {
                const isViewing = previewBranchId === br.branch_id;
                return (
                  <div
                    key={br.branch_id}
                    className={`archive-branch-pill ${br.is_active ? 'is-active' : ''}`}
                  >
                    <div className="archive-branch-pill-info">
                      <span className="archive-branch-pill-name">{br.label}</span>
                      {br.is_active && <span className="branch-badge is-active">当前</span>}
                      {parentLabel && (
                        <span className="archive-branch-pill-parent">分自「{parentLabel}」</span>
                      )}
                    </div>
                    <div className="archive-branch-pill-acts">
                      <button
                        type="button"
                        className="btn btn-subtle"
                        style={{ minHeight: 28, padding: '0 9px', fontSize: 12 }}
                        onClick={() => void handlePreviewBranch(br.branch_id)}
                      >
                        <IconEye size={12} />
                        <span>{isViewing ? '收起' : '预览'}</span>
                      </button>
                      {!br.is_active && (
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ minHeight: 28, padding: '0 10px', fontSize: 12 }}
                          disabled={busy}
                          onClick={() => void handleActivateBranch(br.branch_id)}
                        >
                          切换
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {previewBranchId && previewBlocks && (
              <div className="mac-group" style={{ padding: '14px 18px' }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 10
                  }}
                >
                  <span className="mac-row-label">分支片段预览</span>
                  <button
                    type="button"
                    className="btn btn-subtle"
                    onClick={() => {
                      setPreviewBranchId(null);
                      setPreviewBlocks(null);
                    }}
                  >
                    收起
                  </button>
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    maxHeight: 220,
                    overflowY: 'auto'
                  }}
                >
                  {previewBlocks.slice(-6).map((b) => (
                    <p
                      key={b.block_id}
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-reader)',
                        fontSize: 14.5,
                        lineHeight: 1.75,
                        color: 'var(--ink-body)'
                      }}
                    >
                      {b.speaker ? `${b.speaker.display_name}：` : ''}
                      {b.text}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* 3. 行迹脉络 — Qing-Dynasty Beijing Ink Footprint Map × Lunar Timeline */}
        <section className="mac-section">
          <div className="archive-section-bar">
            <h2 className="mac-section-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <IconClock size={15} />
                行迹脉络
                <span className="archive-count-note tabular">
                  （{searchQuery.trim() || selectedLandmarkId ? `${groupedAnchors.matchCount} / ` : ''}
                  {turnAnchors.length} 段）
                </span>
              </span>
            </h2>
            {turnAnchors.length > 0 && (
              <div className="archive-filter-controls">
                <div className="archive-search-box">
                  <IconSearch size={14} />
                  <input
                    type="text"
                    className="archive-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="检索对白、地点或日期…"
                    aria-label="检索历史行迹"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="archive-search-clear"
                      onClick={() => setSearchQuery('')}
                      aria-label="清空搜索"
                    >
                      <IconClose size={12} />
                    </button>
                  )}
                </div>
                <div className="segmented-control" role="tablist" aria-label="时间排序">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={newestFirst}
                    className={`segmented-btn ${newestFirst ? 'is-active' : ''}`}
                    onClick={() => setNewestFirst(true)}
                  >
                    最新
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!newestFirst}
                    className={`segmented-btn ${!newestFirst ? 'is-active' : ''}`}
                    onClick={() => setNewestFirst(false)}
                  >
                    正序
                  </button>
                </div>
              </div>
            )}
          </div>

          <BeijingFootprintMap
            visits={landmarkVisits}
            currentLandmarkId={currentLandmarkId}
            selectedLandmarkId={selectedLandmarkId}
            hoveredLandmarkId={hoveredLandmarkId}
            developerMode={prefs.developerMode}
            busy={busy}
            onSelectLandmark={setSelectedLandmarkId}
            onWriterJumpLandmark={(spec) => void handleWriterJumpLandmark(spec)}
          />

          {turnAnchors.length > 0 &&
            (groupedAnchors.groups.length === 0 ? (
              <div className="mac-group">
                <div className="mac-row">
                  <div className="mac-row-info">
                    <span className="mac-row-desc">
                      {selectedLandmarkSpec
                        ? `本局尚未在「${selectedLandmarkSpec.label}」留下记录。`
                        : '当前筛选条件下暂无旧事记录。'}
                      {selectedLandmarkId && ' 可点击上方「全部足迹」恢复查看。'}
                    </span>
                  </div>
                  {prefs.developerMode && selectedLandmarkSpec && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => void handleWriterJumpLandmark(selectedLandmarkSpec)}
                    >
                      空降「{selectedLandmarkSpec.label}」试戏
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="archive-timeline-spine">
                {groupedAnchors.groups.map((grp, gIdx) => (
                  <div
                    key={`${grp.sceneHeader}_${gIdx}`}
                    className="archive-timeline-chapter"
                    onMouseEnter={() => setHoveredLandmarkId(grp.landmarkId)}
                    onMouseLeave={() => setHoveredLandmarkId(null)}
                  >
                    <div className="archive-timeline-bead-row">
                      <span className="archive-timeline-bead" aria-hidden="true" />
                      <span className="archive-timeline-date tabular">{grp.lunarDate}</span>
                      <span className="archive-timeline-loc">{grp.locationLabel}</span>
                    </div>

                    <div className="mac-group archive-timeline-card">
                      {grp.items.map((item) => (
                        <div key={item.turnId} className="archive-turn-row">
                          <div className="archive-turn-head">
                            <div className="mac-row-info">
                              <div className="archive-turn-title-line">
                                <span className="archive-turn-num tabular">#{item.turnNum}</span>
                                <span
                                  className="mac-row-label"
                                  style={{ fontFamily: 'var(--font-reader)' }}
                                >
                                  {item.excerpt}
                                </span>
                              </div>
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                              <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={busy}
                                onClick={() => setPendingBacktrackItem(item)}
                              >
                                回溯至此
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ))}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(pendingBacktrackItem)}
        onOpenChange={(open) => {
          if (!open) setPendingBacktrackItem(null);
        }}
        title="从此节点另起支线？"
        description={
          pendingBacktrackItem
            ? `将从「${pendingBacktrackItem.sceneHeader} · #${pendingBacktrackItem.turnNum}」另开一条支线并回到游玩，原路线记录仍会保留在「画廊与回顾」中。`
            : ''
        }
        confirmLabel="另起支线"
        onConfirm={async () => {
          if (!pendingBacktrackItem) return true;
          await handleBacktrack(pendingBacktrackItem.turnId);
          return true;
        }}
      />
    </div>
  );
}
