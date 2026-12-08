import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import type { PlayerSnapshot, SpecialtyKey } from '../contracts/public';
import { IconArchive, IconClose, IconSeal } from '../design/icons';
import { backdropVariants, drawerRightVariants, useRestoreFocus } from '../design/motion';
import './play.css';

interface StatusDrawerProps {
  open: boolean;
  snapshot: PlayerSnapshot | null;
  onClose: () => void;
  onOpenArchive: () => void;
}

const SPECIALTY_DETAIL: Record<SpecialtyKey, { label: string; desc: string }> = {
  writing: { label: '笔墨', desc: '抄书、起草、留帖、辨认文书与字句（相关判定 +2）' },
  social: { label: '应酬', desc: '看脸色、搭话、探口风、与人周旋（相关判定 +2）' },
  physique: { label: '体魄', desc: '赶路、撑病、抬扶与熬夜奔走（相关判定 +2）' },
  cunning: { label: '机变', desc: '察看门路、侧耳细听、寻隙脱身（相关判定 +2）' }
};

/**
 * 方知宥近况 — Public-only pocket status drawer backed by Radix Dialog + Motion.
 * Strictly surfaces player-visible state (date, location, specialty, branch, seen CG count).
 * Contains ZERO private GM notes, hidden stats, or spoiler triggers.
 */
export function StatusDrawer({ open, snapshot, onClose, onOpenArchive }: StatusDrawerProps) {
  const isOpen = open && Boolean(snapshot);
  const { handleCloseAutoFocus } = useRestoreFocus(isOpen);

  const spec = snapshot?.protagonist_specialty
    ? SPECIALTY_DETAIL[snapshot.protagonist_specialty]
    : null;

  return (
    <Dialog.Root
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AnimatePresence>
        {isOpen && snapshot && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div
                className="status-drawer-backdrop"
                variants={backdropVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
              />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              forceMount
              aria-describedby={undefined}
              onCloseAutoFocus={handleCloseAutoFocus}
            >
              <motion.aside
                className="status-drawer-panel"
                style={{
                  position: 'fixed',
                  top: 0,
                  right: 0,
                  bottom: 0,
                  zIndex: 'calc(var(--z-drawer, 60) + 1)'
                }}
                variants={drawerRightVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                <div className="status-drawer-crest">
                  <div className="status-drawer-crest-top">
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                      <span
                        className="cinnabar-seal-mark"
                        style={{ width: 26, height: 26, fontSize: 10 }}
                      >
                        <span>名</span>
                        <span>帖</span>
                      </span>
                      <div>
                        <Dialog.Title className="status-drawer-title">方知宥</Dialog.Title>
                        <span className="status-drawer-sub tabular">
                          {snapshot.scene.lunar_date} · {snapshot.scene.time_of_day}
                        </span>
                      </div>
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="status-drawer-close"
                        aria-label="关闭近况"
                      >
                        <IconClose size={17} />
                      </button>
                    </Dialog.Close>
                  </div>
                  <div className="status-drawer-loc-line">
                    <IconSeal size={13} />
                    <span>身处：{snapshot.scene.location_label}</span>
                  </div>
                </div>

                <div className="status-drawer-body mac-scroll">
                  <div className="status-info-card">
                    <span className="status-info-label">安身本事</span>
                    <strong className="status-info-value">
                      {spec ? spec.label : '尚未定下'}
                    </strong>
                    <span className="status-info-sub">
                      {spec ? spec.desc : '将于首次需要掷骰判定时择定一项所长。'}
                    </span>
                  </div>

                  <div className="status-info-grid">
                    <div className="status-info-card">
                      <span className="status-info-label">当前脉络</span>
                      <strong className="status-info-value">{snapshot.branch_label}</strong>
                    </div>
                    <div className="status-info-card">
                      <span className="status-info-label">画卷收录</span>
                      <strong className="status-info-value tabular">
                        {snapshot.seen_cg_asset_ids.length} / 7
                      </strong>
                      <div className="status-cg-meter" aria-hidden="true">
                        <span
                          className="status-cg-meter-fill"
                          style={{
                            width: `${Math.min(100, Math.round((snapshot.seen_cg_asset_ids.length / 7) * 100))}%`
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="status-info-card">
                    <span className="status-info-label">入京随身行囊</span>
                    <ul className="status-items-list">
                      <li>《狮驼国》上半部手稿（贴身棉袍夹层）</li>
                      <li>手抄禁书《扬州十日记》（分开收妥）</li>
                      <li>旧毡帽、秃笔、半块墨与暂住盘缠</li>
                    </ul>
                  </div>
                </div>

                <div className="status-drawer-foot">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ width: '100%' }}
                    onClick={() => {
                      onClose();
                      onOpenArchive();
                    }}
                  >
                    <IconArchive size={15} />
                    <span>前往旧卷查看分支与画卷</span>
                  </button>
                </div>
              </motion.aside>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
