import { useMemo } from 'react';
import { IconPin } from '../design/icons';
import type { WriterCheckpointId } from '../contracts/public';

export type BeijingLandmarkId =
  | 'yongding_gate'
  | 'city_street'
  | 'prince_residence'
  | 'courtyard'
  | 'huode_temple'
  | 'pox_temple'
  | 'observation_ward'
  | 'outside_beijing';

export interface BeijingLandmarkSpec {
  id: BeijingLandmarkId;
  label: string;
  subtitle: string;
  /** SVG viewBox 0..640 x 0..330 coordinates (geographically inspired Qing-dynasty Beijing layout) */
  x: number;
  y: number;
  labelDx?: number;
  labelDy?: number;
  writerCheckpointId?: WriterCheckpointId;
  devCheckpointId?: 'S01_GATE';
  writerJumpLabel: string;
}

export const BEIJING_LANDMARKS: readonly BeijingLandmarkSpec[] = [
  {
    id: 'huode_temple',
    label: '火德真君庙',
    subtitle: '什刹海北岸',
    x: 274,
    y: 86,
    labelDx: 0,
    labelDy: -16,
    writerCheckpointId: 'W04_HUODE_OLD_LIN',
    writerJumpLabel: 'W04 · 火德观访老林头'
  },
  {
    id: 'pox_temple',
    label: '痘神庙',
    subtitle: '西城偏巷',
    x: 162,
    y: 124,
    labelDx: 0,
    labelDy: -15,
    writerCheckpointId: 'W02_POX_TEMPLE_DAY11',
    writerJumpLabel: 'W02 · 痘神庙重逢'
  },
  {
    id: 'prince_residence',
    label: '王府正院',
    subtitle: '内城东隅',
    x: 416,
    y: 118,
    labelDx: 0,
    labelDy: -16,
    writerCheckpointId: 'W06_DAY15_BANQUET',
    writerJumpLabel: 'W06 · 十五王府夜宴'
  },
  {
    id: 'courtyard',
    label: '偏院门边',
    subtitle: '王府后宅深院',
    x: 468,
    y: 160,
    labelDx: 8,
    labelDy: 24,
    writerCheckpointId: 'W07_COURTYARD_DAILY',
    writerJumpLabel: 'W07 · 偏院日间照面'
  },
  {
    id: 'city_street',
    label: '京师街市',
    subtitle: '前门宣武一带',
    x: 288,
    y: 214,
    labelDx: 0,
    labelDy: -15,
    writerCheckpointId: 'W05_CITY_SHOP_INVESTIGATION',
    writerJumpLabel: 'W05 · 京城街市打探'
  },
  {
    id: 'observation_ward',
    label: '观察院',
    subtitle: '城西静养院落',
    x: 136,
    y: 224,
    labelDx: 0,
    labelDy: 24,
    writerCheckpointId: 'W01_FIRST_NIGHT',
    writerJumpLabel: 'W01 · 初到观察院'
  },
  {
    id: 'yongding_gate',
    label: '永定门外',
    subtitle: '南城门与客栈',
    x: 312,
    y: 286,
    labelDx: 0,
    labelDy: 23,
    devCheckpointId: 'S01_GATE',
    writerJumpLabel: '序幕 · 永定门外暮寒'
  },
  {
    id: 'outside_beijing',
    label: '城外渡口',
    subtitle: '通州南下水路',
    x: 548,
    y: 256,
    labelDx: -6,
    labelDy: 23,
    writerCheckpointId: 'W10_DEPARTURE_FERRY_FATE',
    writerJumpLabel: 'W10 · 城外渡口启程'
  }
] as const;

export function classifyBeijingLandmark(locationLabel: string): BeijingLandmarkId | null {
  const loc = locationLabel || '';
  if (/永定门|城外客栈|客栈|南门/.test(loc)) return 'yongding_gate';
  if (/偏院|梳妆|内室|里屋|屋内|厢房|书房|外墙|院门边/.test(loc)) return 'courtyard';
  if (/王府|府邸|正院|前厅|府内|府门/.test(loc)) return 'prince_residence';
  if (/火德|什刹海/.test(loc)) return 'huode_temple';
  if (/痘神|旧庙|庙/.test(loc)) return 'pox_temple';
  if (/观察院|隔离|医馆|诊/.test(loc)) return 'observation_ward';
  if (/渡口|北京城外|出城|通州|江南|河岸|歇脚|船/.test(loc)) return 'outside_beijing';
  if (/街|市|集|茶肆|酒楼|戏院|铺|胡同|前门|京师|北京/.test(loc)) return 'city_street';
  return null;
}

export interface LandmarkVisitSummary {
  landmarkId: BeijingLandmarkId;
  count: number;
  latestDate: string;
  firstOrder: number;
}

interface BeijingFootprintMapProps {
  visits: LandmarkVisitSummary[];
  currentLandmarkId: BeijingLandmarkId | null;
  selectedLandmarkId: BeijingLandmarkId | null;
  hoveredLandmarkId?: BeijingLandmarkId | null;
  developerMode?: boolean;
  busy?: boolean;
  onSelectLandmark: (id: BeijingLandmarkId | null) => void;
  onWriterJumpLandmark?: (spec: BeijingLandmarkSpec) => void;
}

/**
 * 清初北京水墨足迹舆图 — Custom SVG atmospheric map of Early-Qing Beijing
 * (Convex Inner + Outer City walls, Yongdingmen, Prince's Residence & Courtyard,
 * Temples, Observation Ward, Southern Ferry).
 * - Normal mode: visited landmarks glow in antique brass & filter the Lunar Timeline.
 * - Writer mode: ALL 8 landmarks unlock for preview & 1-click jump testing!
 */
export function BeijingFootprintMap({
  visits,
  currentLandmarkId,
  selectedLandmarkId,
  hoveredLandmarkId = null,
  developerMode = false,
  busy = false,
  onSelectLandmark,
  onWriterJumpLandmark
}: BeijingFootprintMapProps) {
  const visitById = useMemo(() => new Map(visits.map((v) => [v.landmarkId, v])), [visits]);

  const trailPoints = useMemo(() => {
    const ordered = [...visits].sort((a, b) => a.firstOrder - b.firstOrder);
    return ordered
      .map((v) => BEIJING_LANDMARKS.find((l) => l.id === v.landmarkId))
      .filter((l): l is BeijingLandmarkSpec => Boolean(l));
  }, [visits]);

  const trailPath = useMemo(() => {
    if (trailPoints.length < 2) return '';
    return trailPoints
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
      .join(' ');
  }, [trailPoints]);

  const visitedCount = visits.length;
  const activeSpec = selectedLandmarkId
    ? BEIJING_LANDMARKS.find((l) => l.id === selectedLandmarkId) ?? null
    : null;
  const chipLandmarks = developerMode
    ? BEIJING_LANDMARKS
    : BEIJING_LANDMARKS.filter((lm) => visitById.has(lm.id));

  return (
    <div className="beijing-map-card">
      <div className="beijing-map-head">
        <div className="beijing-map-title-wrap">
          <span className="beijing-map-seal" aria-hidden="true">
            京舆
          </span>
          <div>
            <h3 className="beijing-map-title">顺治六年 · 京师足迹舆图</h3>
            <p className="beijing-map-sub">
              {activeSpec
                ? `${activeSpec.label}（${activeSpec.subtitle}）${
                    visitById.has(activeSpec.id)
                      ? ` · 已筛选 ${visitById.get(activeSpec.id)!.count} 段旧事`
                      : ' · 本局尚未涉足'
                  }`
                : developerMode
                  ? `编剧模式已全解锁 ${BEIJING_LANDMARKS.length} 处地标（本局已踏 ${visitedCount} 处）· 点按任意处可筛旧事或直达试戏`
                  : `已涉足 ${visitedCount} / ${BEIJING_LANDMARKS.length} 处地标 · 点按亮起处可直查对应旧事`}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {developerMode && activeSpec && onWriterJumpLandmark && (
            <button
              type="button"
              className="btn btn-primary beijing-map-reset"
              disabled={busy}
              onClick={() => onWriterJumpLandmark(activeSpec)}
              title={`新建测试局并直接空降到：${activeSpec.writerJumpLabel}`}
            >
              空降此地试戏
            </button>
          )}
          {selectedLandmarkId && (
            <button
              type="button"
              className="btn btn-subtle beijing-map-reset"
              onClick={() => onSelectLandmark(null)}
            >
              全部足迹
            </button>
          )}
        </div>
      </div>

      <div className="beijing-map-stage">
        <svg
          viewBox="0 0 640 330"
          className="beijing-map-svg"
          role="img"
          aria-label="清初北京足迹水墨舆图"
        >
          <defs>
            <radialGradient id="bjInkWash" cx="50%" cy="48%" r="58%">
              <stop offset="0%" stopColor="var(--brass)" stopOpacity="0.11" />
              <stop offset="68%" stopColor="var(--pine-accent)" stopOpacity="0.04" />
              <stop offset="100%" stopColor="transparent" stopOpacity="0" />
            </radialGradient>
            <filter id="bjSoftGlow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="3.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Subtle paper wash backdrop */}
          <rect x="0" y="0" width="640" height="330" rx="10" fill="url(#bjInkWash)" />

          {/* Subtle antique cartography grid */}
          <g className="bj-grid-lines" aria-hidden="true">
            <line x1="0" y1="110" x2="640" y2="110" />
            <line x1="0" y1="220" x2="640" y2="220" />
            <line x1="160" y1="0" x2="160" y2="330" />
            <line x1="320" y1="0" x2="320" y2="330" />
            <line x1="480" y1="0" x2="480" y2="330" />
          </g>

          {/* Shichahai / Canal water ink ribbons */}
          <path
            className="bj-water-stroke"
            d="M 218 52 C 242 74, 266 86, 276 112 C 282 132, 274 156, 286 178"
            fill="none"
          />
          <path
            className="bj-water-stroke"
            d="M 488 188 C 520 206, 536 232, 558 268 C 572 292, 594 312, 622 322"
            fill="none"
          />

          {/* Early-Qing Convex Beijing City Walls: Inner City (内城) + Imperial Center (紫禁微廓) + Outer City (外城) */}
          <g className="bj-city-walls" aria-hidden="true">
            {/* Inner City wall */}
            <rect x="170" y="54" width="308" height="136" rx="4" />
            {/* Imperial City subtle inner rectangle */}
            <rect x="276" y="102" width="76" height="68" rx="2" className="bj-imperial-wall" />
            {/* Outer City wall (wider southern belt) */}
            <path d="M 118 190 L 502 190 L 502 276 L 118 276 Z" />
            {/* Central north-south axis whisper */}
            <line x1="312" y1="42" x2="312" y2="296" className="bj-axis-line" />
          </g>

          {/* Quiet geographical annotations */}
          <g className="bj-geo-labels" aria-hidden="true">
            <text x="314" y="140" textAnchor="middle">
              紫禁城
            </text>
            <text x="206" y="72" textAnchor="start">
              内城
            </text>
            <text x="134" y="206" textAnchor="start">
              外城
            </text>
            <text x="588" y="42" textAnchor="end" className="bj-compass">
              北 ↑
            </text>
          </g>

          {/* Chronological ink footprint trail connecting visited locations */}
          {trailPath && (
            <path
              d={trailPath}
              fill="none"
              className="bj-trail-path"
              strokeDasharray="5 5"
            />
          )}

          {/* Landmarks */}
          {BEIJING_LANDMARKS.map((lm) => {
            const visit = visitById.get(lm.id);
            const visited = Boolean(visit);
            const interactive = visited || developerMode;
            const isWriterOpenOnly = !visited && developerMode;
            const isCurrent = currentLandmarkId === lm.id;
            const isSelected = selectedLandmarkId === lm.id;
            const isHovered = hoveredLandmarkId === lm.id;
            const lx = lm.x + (lm.labelDx ?? 0);
            const ly = lm.y + (lm.labelDy ?? -16);

            return (
              <g
                key={lm.id}
                className={`bj-node ${visited ? 'is-visited' : isWriterOpenOnly ? 'is-writer-open' : 'is-unvisited'} ${isCurrent ? 'is-current' : ''} ${isSelected ? 'is-selected' : ''} ${isHovered ? 'is-hovered' : ''}`}
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : -1}
                aria-label={
                  visited
                    ? `${lm.label}（已记 ${visit!.count} 段，点击筛选）`
                    : isWriterOpenOnly
                      ? `${lm.label}（编剧模式已解锁，点击可查看或空降试戏）`
                      : `${lm.label}（尚未涉足）`
                }
                aria-pressed={interactive ? isSelected : undefined}
                onClick={() => {
                  if (!interactive) return;
                  onSelectLandmark(isSelected ? null : lm.id);
                }}
                onKeyDown={(e) => {
                  if (!interactive) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectLandmark(isSelected ? null : lm.id);
                  }
                }}
              >
                {/* Invisible generous hit target for easy click/tap */}
                <circle cx={lm.x} cy={lm.y} r="22" fill="transparent" />

                {/* Outer halo ring for visited / writer-unlocked / current */}
                {(interactive || isCurrent) && (
                  <circle
                    cx={lm.x}
                    cy={lm.y}
                    r={isSelected || isHovered ? 15 : visited ? 11.5 : 9.5}
                    className="bj-node-halo"
                  />
                )}

                {/* Core marker dot */}
                <circle
                  cx={lm.x}
                  cy={lm.y}
                  r={visited ? 5.6 : isWriterOpenOnly ? 4.8 : 3.4}
                  className="bj-node-dot"
                  filter={visited ? 'url(#bjSoftGlow)' : undefined}
                />

                {/* Label pill */}
                <text x={lx} y={ly} textAnchor="middle" className="bj-node-label">
                  {lm.label}
                  {visited && visit!.count > 0 ? ` · ${visit!.count}` : ''}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Quick horizontal landmark chips (all 8 in Writer mode; visited ones in Player mode) */}
      <div className="beijing-map-chips" role="list" aria-label="京师地标快捷筛选">
        <button
          type="button"
          className={`beijing-chip ${selectedLandmarkId === null ? 'is-active' : ''}`}
          onClick={() => onSelectLandmark(null)}
        >
          <span>全部足迹</span>
        </button>
        {chipLandmarks.map((lm) => {
          const visit = visitById.get(lm.id);
          const isSelected = selectedLandmarkId === lm.id;
          const isCurrent = currentLandmarkId === lm.id;
          return (
            <button
              key={lm.id}
              type="button"
              className={`beijing-chip ${isSelected ? 'is-active' : ''} ${!visit ? 'is-writer-preview' : ''}`}
              onClick={() => onSelectLandmark(isSelected ? null : lm.id)}
            >
              {isCurrent && <IconPin size={11} />}
              <span>{lm.label}</span>
              {visit ? (
                <span className="beijing-chip-count tabular">{visit.count}</span>
              ) : (
                <span className="beijing-chip-count">直达</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
