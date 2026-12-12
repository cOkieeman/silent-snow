import * as Dialog from '@radix-ui/react-dialog';
import { useRef, type RefObject } from 'react';
import { IconChevronUp, IconClose } from '../design/icons';
import { audioEngine } from '../presentation/audioEngine';
import './composerModes.css';

interface ComposerModesProps {
  mode: 'action' | 'ooc';
  busy: boolean;
  canAsk: boolean;
  hasDraft: boolean;
  suggestions: string[];
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onModeChange: (mode: 'action' | 'ooc') => void;
  onQuickAction: (text: string) => void;
}

export function ComposerModes({
  mode, busy, canAsk, hasDraft, suggestions, inputRef, onModeChange, onQuickAction
}: ComposerModesProps) {
  const picked = useRef(false);
  const asking = mode === 'ooc';
  return (
    <div className="composer-modes" role="group" aria-label="输入方式">
      <button type="button" disabled={busy} aria-pressed={!asking} onClick={() => onModeChange('action')}>
        行动
      </button>
      <button
        type="button"
        disabled={busy || !canAsk}
        aria-pressed={asking}
        title={canAsk ? '提问不会推进故事时间' : '请先处理当前回合'}
        onClick={() => onModeChange('ooc')}
      >
        场外提问
      </button>
      {asking && canAsk && <span className="composer-ooc-note">不推进时间</span>}
      {!busy && !asking && suggestions.length > 0 && (
        <Dialog.Root>
          <Dialog.Trigger type="button" className="composer-ideas-button">
            想一想 <IconChevronUp size={15} />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="xueluo-dialog-overlay composer-ideas-overlay">
              <Dialog.Content
                className="composer-ideas-dialog mac-scroll"
                onCloseAutoFocus={(event) => {
                  if (!picked.current) return;
                  picked.current = false;
                  const input = inputRef.current;
                  if (!input || input.disabled) return;
                  event.preventDefault();
                  input.focus({ preventScroll: true });
                  input.setSelectionRange(input.value.length, input.value.length);
                }}
              >
                <Dialog.Title className="composer-ideas-title">想一想</Dialog.Title>
                <Dialog.Close type="button" className="composer-ideas-close" aria-label="关闭">
                  <IconClose size={20} />
                </Dialog.Close>
                <Dialog.Description className="xueluo-dialog-desc">
                  {hasDraft ? '点选后会追加在原有草稿末尾，可以再改。' : '点一下写进草稿。你可以改，也可以不选。'}
                </Dialog.Description>
                <div role="group" aria-label="行动建议" className="composer-ideas-list">
                  {suggestions.map((text) => (
                    <Dialog.Close
                      key={text}
                      type="button"
                      onClick={() => {
                        picked.current = true;
                        audioEngine.playUiSfx('click');
                        onQuickAction(text);
                      }}
                    >
                      {text}
                    </Dialog.Close>
                  ))}
                </div>
              </Dialog.Content>
            </Dialog.Overlay>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}
