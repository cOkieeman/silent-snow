import * as AlertDialog from '@radix-ui/react-alert-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useState } from 'react';
import { backdropVariants, dialogVariants, useRestoreFocus } from './motion';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  /** Return true (or void) to close on success; return false or throw to keep open with error. */
  onConfirm: () => Promise<boolean | void> | boolean | void;
}

/**
 * Accessible Radix AlertDialog + Motion confirmation modal for destructive/branching actions
 * (delete save, backtrack fork, reset story override).
 * - Traps focus and restores focus cleanly to the trigger on close.
 * - Closes ONLY after async confirmation succeeds; retains dialog and shows error on failure.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'primary',
  onConfirm
}: ConfirmDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const { handleCloseAutoFocus } = useRestoreFocus(open);

  const handleOpenChange = (next: boolean) => {
    if (submitting) return;
    if (!next) setErrorText(null);
    onOpenChange(next);
  };

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      const res = await onConfirm();
      if (res !== false) {
        onOpenChange(false);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '操作未能完成，请重试。');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AlertDialog.Root open={open} onOpenChange={handleOpenChange}>
      <AnimatePresence>
        {open && (
          <AlertDialog.Portal forceMount>
            <AlertDialog.Overlay asChild forceMount>
              <motion.div
                className="xueluo-dialog-overlay"
                variants={backdropVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                <AlertDialog.Content
                  asChild
                  forceMount
                  onCloseAutoFocus={handleCloseAutoFocus}
                >
                  <motion.div
                    className="xueluo-dialog-content"
                    variants={dialogVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <AlertDialog.Title className="xueluo-dialog-title">{title}</AlertDialog.Title>
                    <AlertDialog.Description className="xueluo-dialog-desc">
                      {description}
                    </AlertDialog.Description>
                    {errorText && (
                      <p className="xueluo-dialog-error" role="alert">
                        {errorText}
                      </p>
                    )}
                    <div className="xueluo-dialog-actions">
                      <AlertDialog.Cancel asChild>
                        <button type="button" className="btn btn-subtle" disabled={submitting}>
                          {cancelLabel}
                        </button>
                      </AlertDialog.Cancel>
                      <button
                        type="button"
                        className={`btn ${tone === 'danger' ? 'btn-cinnabar' : 'btn-primary'}`}
                        disabled={submitting}
                        onClick={() => void handleConfirm()}
                      >
                        {submitting ? '处理中…' : confirmLabel}
                      </button>
                    </div>
                  </motion.div>
                </AlertDialog.Content>
              </motion.div>
            </AlertDialog.Overlay>
          </AlertDialog.Portal>
        )}
      </AnimatePresence>
    </AlertDialog.Root>
  );
}
