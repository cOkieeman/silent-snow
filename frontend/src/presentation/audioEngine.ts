/**
 * Three-channel local audio engine (`bgm`, `ambience`, `sfx`) + understated
 * procedural antique foley for 《哀鸿 · 雪落无声》.
 *
 * v0.7.0 Lifecycle Hardening:
 * - Every active or fading-out HTMLAudioElement owns an independent TrackHandle
 *   and fadeTimer (never shares a single channel timer — fixes overlapping BGM leak).
 * - Monotonic per-channel `requestSeq` cancels stale `play()` Promises on rapid switches.
 * - Unified `activeHandles` + `activeSfx` tracking ensures mute, volume changes,
 *   background suspend, and disposal clean up EVERY playing/fading element.
 * - Supports per-channel volume weights (bgm / ambience / sfx) alongside master volume.
 * - Preserves R16: NEVER restarts an unchanged active track across turns.
 */

export type UiSfxKind = 'dice' | 'pass' | 'fail' | 'cg' | 'scene' | 'paper' | 'click';

export interface ChannelVolumes {
  bgm: number;
  ambience: number;
  sfx: number;
}

interface TrackHandle {
  channel: 'bgm' | 'ambience';
  trackId: string | null;
  url: string;
  el: HTMLAudioElement;
  baseWeight: number;
  fadeTimer: number | null;
  fadingOut: boolean;
  disposed: boolean;
}

interface LoopingChannelState {
  kind: 'bgm' | 'ambience';
  trackId: string | null;
  url: string | null;
  current: TrackHandle | null;
  requestSeq: number;
}

class ThreeChannelAudioEngine {
  private unlocked = false;
  private enabled = false;
  private muted = false;
  private masterVolume = 0.55;
  private channelVolumes: ChannelVolumes = { bgm: 1, ambience: 0.8, sfx: 0.9 };
  private isOutdoorScene = true;
  private inBackground = false;

  private bgm: LoopingChannelState = {
    kind: 'bgm',
    trackId: null,
    url: null,
    current: null,
    requestSeq: 0
  };
  private ambience: LoopingChannelState = {
    kind: 'ambience',
    trackId: null,
    url: null,
    current: null,
    requestSeq: 0
  };

  private activeHandles = new Set<TrackHandle>();
  private activeSfx = new Set<HTMLAudioElement>();

  private synthCtx: AudioContext | null = null;
  private padGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private sfxBus: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private synthRunning = false;

  private playedSfxCueIds = new Set<string>();
  private visibilityBound = false;
  private oggSupported: boolean | null = null;
  private sfxFileUrls: Partial<Record<UiSfxKind, string>> = {
    dice: './media/v0.1/audio/sfx_dice_roll.ogg',
    pass: './media/v0.1/audio/sfx_check_pass.ogg',
    fail: './media/v0.1/audio/sfx_check_fail.ogg',
    cg: './media/v0.1/audio/sfx_cg_unveil.ogg',
    scene: './media/v0.1/audio/sfx_scene_shift.ogg'
  };

  private canPlayOggVorbis(): boolean {
    if (this.oggSupported !== null) return this.oggSupported;
    if (typeof Audio === 'undefined') {
      this.oggSupported = true;
      return true;
    }
    try {
      const probe = new Audio();
      const can = probe.canPlayType('audio/ogg; codecs="vorbis"');
      this.oggSupported = can === 'probably' || can === 'maybe';
    } catch {
      this.oggSupported = false;
    }
    return this.oggSupported;
  }

  private resolveAudioUrl(url: string | null): string | null {
    if (!url) return null;
    if (!this.canPlayOggVorbis() && /\.ogg(?:$|\?)/i.test(url)) {
      return url.replace(/\.ogg(\?.*)?$/i, '.m4a$1');
    }
    return url;
  }

  private toM4aFallbackUrl(url: string): string | null {
    if (/\.ogg(?:$|\?)/i.test(url)) {
      return url.replace(/\.ogg(\?.*)?$/i, '.m4a$1');
    }
    return null;
  }

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === 'undefined') return;
    this.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.suspendForBackground();
      } else {
        this.inBackground = false;
        if (this.enabled && !this.muted) {
          void this.resumeFromBackground();
        }
      }
    });
  }

  private clamp01(v: number): number {
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  }

  private getChannelGain(channel: 'bgm' | 'ambience' | 'sfx', baseWeight: number): number {
    if (this.muted || this.inBackground) return 0;
    if (channel !== 'sfx' && !this.enabled) return 0;
    const chMult = this.channelVolumes[channel];
    return this.clamp01(this.masterVolume * chMult * baseWeight);
  }

  private clearHandleTimer(handle: TrackHandle): void {
    if (handle.fadeTimer !== null) {
      window.clearInterval(handle.fadeTimer);
      handle.fadeTimer = null;
    }
  }

  private disposeHandle(handle: TrackHandle): void {
    if (handle.disposed) return;
    handle.disposed = true;
    this.clearHandleTimer(handle);
    try {
      handle.el.pause();
      handle.el.currentTime = 0;
      handle.el.removeAttribute('src');
      handle.el.load();
    } catch {
      // ignore teardown errors on detached elements
    }
    this.activeHandles.delete(handle);
    if (this.bgm.current === handle) this.bgm.current = null;
    if (this.ambience.current === handle) this.ambience.current = null;
  }

  private fadeHandle(
    handle: TrackHandle,
    targetVol: number,
    durationMs: number,
    disposeOnZero = false,
    pauseOnZero = false
  ): void {
    if (handle.disposed) return;
    this.clearHandleTimer(handle);
    const clampedTarget = this.clamp01(targetVol);
    const startVol = this.clamp01(handle.el.volume);

    if (durationMs <= 16 || Math.abs(startVol - clampedTarget) < 0.004) {
      handle.el.volume = clampedTarget;
      if (clampedTarget <= 0.001) {
        if (disposeOnZero) {
          this.disposeHandle(handle);
        } else if (pauseOnZero) {
          handle.el.pause();
        }
      }
      return;
    }

    const steps = Math.max(1, Math.round(durationMs / 40));
    let currentStep = 0;
    handle.fadeTimer = window.setInterval(() => {
      if (handle.disposed) {
        this.clearHandleTimer(handle);
        return;
      }
      currentStep += 1;
      const ratio = Math.min(1, currentStep / steps);
      handle.el.volume = this.clamp01(startVol + (clampedTarget - startVol) * ratio);
      if (ratio >= 1) {
        this.clearHandleTimer(handle);
        if (clampedTarget <= 0.001) {
          if (disposeOnZero) {
            this.disposeHandle(handle);
          } else if (pauseOnZero) {
            handle.el.pause();
          }
        }
      }
    }, 40);
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.synthCtx) {
      const ctx = new AudioCtx();
      const sfx = ctx.createGain();
      sfx.gain.value = Math.max(0.0001, this.getChannelGain('sfx', 0.45));
      sfx.connect(ctx.destination);
      this.sfxBus = sfx;

      const sampleCount = Math.floor(ctx.sampleRate * 2);
      const buf = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < sampleCount; i += 1) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        ch[i] = (b0 + b1 + b2 + white * 0.015) * 0.6;
      }
      this.noiseBuffer = buf;
      this.synthCtx = ctx;
    }
    return this.synthCtx;
  }

  private async ensureAmbientBed(): Promise<void> {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;

    if (!this.padGain) {
      const pad = ctx.createGain();
      pad.gain.value = 0.0001;
      pad.connect(ctx.destination);

      const freqs = [146.83, 220.0, 329.63];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const subGain = ctx.createGain();
        osc.type = idx === 0 ? 'sine' : 'triangle';
        osc.frequency.value = f;
        filter.type = 'lowpass';
        filter.frequency.value = 400;
        subGain.gain.value = idx === 0 ? 0.085 : 0.03;
        osc.connect(filter);
        filter.connect(subGain);
        subGain.connect(pad);
        osc.start();
      });
      this.padGain = pad;
    }

    if (!this.windGain && this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = this.isOutdoorScene ? 340 : 210;
      filter.Q.value = 1.4;

      const wind = ctx.createGain();
      wind.gain.value = 0.0001;

      src.connect(filter);
      filter.connect(wind);
      wind.connect(ctx.destination);
      src.start();

      this.windFilter = filter;
      this.windGain = wind;
    }

    if (ctx.state === 'suspended' && !this.inBackground) {
      await ctx.resume().catch(() => undefined);
    }
    this.synthRunning = true;
    this.syncSynthLevels();
  }

  private syncSynthLevels(): void {
    if (!this.synthCtx) return;
    const now = this.synthCtx.currentTime;

    if (this.sfxBus) {
      const sfxTarget = Math.max(0.0001, this.getChannelGain('sfx', 0.48));
      this.sfxBus.gain.setTargetAtTime(sfxTarget, now, 0.08);
    }

    if (this.padGain) {
      const usingRealBgm = Boolean(this.bgm.current && !this.bgm.current.disposed);
      const target = usingRealBgm
        ? 0.0001
        : Math.max(0.0001, this.getChannelGain('bgm', 0.19));
      this.padGain.gain.setTargetAtTime(target, now, 0.35);
    }

    if (this.windGain && this.windFilter) {
      const usingRealAmb = Boolean(this.ambience.current && !this.ambience.current.disposed);
      const windWeight = this.isOutdoorScene ? 0.11 : 0.045;
      const target = usingRealAmb
        ? 0.0001
        : Math.max(0.0001, this.getChannelGain('ambience', windWeight));
      this.windFilter.frequency.setTargetAtTime(this.isOutdoorScene ? 350 : 200, now, 0.5);
      this.windGain.gain.setTargetAtTime(target, now, 0.4);
    }
  }

  private async setLoopingChannel(
    channel: LoopingChannelState,
    trackId: string | null,
    rawUrl: string | null,
    baseWeight: number
  ): Promise<void> {
    const url = this.resolveAudioUrl(rawUrl);
    // R16: Never restart an unchanged active track across turns!
    if (channel.trackId === trackId && channel.url === url) {
      const cur = channel.current;
      if (cur && !cur.disposed && this.enabled && !this.muted && !this.inBackground) {
        if (cur.el.paused) {
          try {
            await cur.el.play();
          } catch {
            // wait for user gesture
          }
        }
        if (!cur.disposed && channel.current === cur) {
          this.fadeHandle(cur, this.getChannelGain(channel.kind, baseWeight), 500);
        }
      }
      return;
    }

    const reqSeq = ++channel.requestSeq;
    const prevHandle = channel.current;
    channel.trackId = trackId;
    channel.url = url;
    channel.current = null;

    // Fade out & dispose old handle independently (never canceled by incoming handle's fade!)
    if (prevHandle && !prevHandle.disposed) {
      prevHandle.fadingOut = true;
      this.fadeHandle(prevHandle, 0, 850, true, true);
    }

    if (!url || !this.unlocked || typeof Audio === 'undefined') {
      this.syncSynthLevels();
      return;
    }

    const createHandle = (playUrl: string): TrackHandle => {
      const el = new Audio(playUrl);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0;
      el.setAttribute('playsinline', '');
      return {
        channel: channel.kind,
        trackId,
        url: playUrl,
        el,
        baseWeight,
        fadeTimer: null,
        fadingOut: false,
        disposed: false
      };
    };

    let handle = createHandle(url);
    this.activeHandles.add(handle);
    channel.current = handle;

    if (this.enabled && !this.muted && !this.inBackground) {
      try {
        await handle.el.play();
      } catch (err) {
        const fallbackUrl = this.toM4aFallbackUrl(url);
        if (fallbackUrl && reqSeq === channel.requestSeq && channel.current === handle) {
          this.disposeHandle(handle);
          handle = createHandle(fallbackUrl);
          channel.url = fallbackUrl;
          this.activeHandles.add(handle);
          channel.current = handle;
          try {
            await handle.el.play();
          } catch (fallbackErr) {
            console.warn('[xueluo-audio] playback failed:', fallbackUrl, fallbackErr);
            if (channel.current === handle) {
              channel.url = null;
              channel.current = null;
            }
            this.disposeHandle(handle);
            this.syncSynthLevels();
            return;
          }
        } else {
          // Track unavailable or autoplay rejected -> clean dispose & silent fallback
          console.warn('[xueluo-audio] playback failed:', url, err);
          if (channel.current === handle) {
            channel.url = null;
            channel.current = null;
          }
          this.disposeHandle(handle);
          this.syncSynthLevels();
          return;
        }
      }

      // If another switch/mute/background happened while play() was pending, clean up immediately!
      if (reqSeq !== channel.requestSeq || handle.disposed || channel.current !== handle) {
        this.disposeHandle(handle);
        return;
      }
      if (!this.enabled || this.muted || this.inBackground) {
        handle.el.pause();
        return;
      }
      this.fadeHandle(handle, this.getChannelGain(channel.kind, baseWeight), 1100);
    }
    this.syncSynthLevels();
  }

  setSceneOutdoor(outdoor: boolean): void {
    if (this.isOutdoorScene === outdoor) return;
    this.isOutdoorScene = outdoor;
    this.syncSynthLevels();
  }

  setChannelVolumes(partial: Partial<ChannelVolumes>): void {
    this.channelVolumes = {
      bgm: partial.bgm !== undefined ? this.clamp01(partial.bgm) : this.channelVolumes.bgm,
      ambience:
        partial.ambience !== undefined
          ? this.clamp01(partial.ambience)
          : this.channelVolumes.ambience,
      sfx: partial.sfx !== undefined ? this.clamp01(partial.sfx) : this.channelVolumes.sfx
    };
    this.reapplyLiveVolumes(200);
  }

  private reapplyLiveVolumes(durationMs: number): void {
    const silent = !this.enabled || this.muted || this.inBackground;
    for (const handle of [...this.activeHandles]) {
      if (handle.disposed) continue;
      if (handle.fadingOut) {
        if (silent) {
          this.disposeHandle(handle);
        }
        continue;
      }
      const target = this.getChannelGain(handle.channel, handle.baseWeight);
      if (!silent && handle.el.paused && target > 0.001) {
        void handle.el
          .play()
          .then(() => {
            if (!handle.disposed && !handle.fadingOut) {
              this.fadeHandle(handle, target, durationMs);
            }
          })
          .catch(() => undefined);
      } else {
        this.fadeHandle(handle, target, durationMs, false, silent);
      }
    }
    if (silent) {
      this.stopAllSfx();
    }
    this.syncSynthLevels();
  }

  private stopAllSfx(): void {
    for (const el of [...this.activeSfx]) {
      try {
        el.pause();
        el.currentTime = 0;
        el.removeAttribute('src');
      } catch {
        // ignore
      }
      this.activeSfx.delete(el);
    }
  }

  async unlockAndEnable(bgmTrackId: string | null, bgmUrl: string | null): Promise<boolean> {
    this.bindVisibility();
    this.unlocked = true;
    this.enabled = true;
    this.muted = false;
    this.inBackground = typeof document !== 'undefined' && document.visibilityState === 'hidden';

    // Synchronously resume AudioContext inside the user-gesture call stack (critical for iOS WKWebView)
    const ctx = this.ensureAudioContext();
    if (ctx && ctx.state === 'suspended' && !this.inBackground) {
      void ctx.resume().catch(() => undefined);
    }

    if (bgmUrl) {
      await this.setLoopingChannel(this.bgm, bgmTrackId, bgmUrl, 0.82);
    }
    await this.ensureAmbientBed();
    this.reapplyLiveVolumes(350);
    return this.isActuallyPlaying();
  }

  isActuallyPlaying(): boolean {
    if (!this.enabled || this.muted) return false;
    const bgmEl = this.bgm.current?.el;
    if (bgmEl && !bgmEl.paused) return true;
    if (this.synthRunning && this.synthCtx?.state === 'running') return true;
    return false;
  }

  pauseAll(): void {
    this.enabled = false;
    this.stopAllSfx();
    for (const handle of [...this.activeHandles]) {
      if (handle.disposed) continue;
      if (handle.fadingOut) {
        this.disposeHandle(handle);
      } else {
        this.fadeHandle(handle, 0, 360, false, true);
      }
    }
    this.syncSynthLevels();
  }

  setVolumeAndMute(volume: number, muted: boolean): void {
    this.masterVolume = this.clamp01(volume);
    this.muted = muted;
    this.reapplyLiveVolumes(220);
  }

  async syncBgm(trackId: string | null, url: string | null): Promise<void> {
    await this.setLoopingChannel(this.bgm, trackId, url, 0.82);
    if (this.enabled && !this.muted && this.unlocked && !this.inBackground) {
      await this.ensureAmbientBed();
    } else {
      this.syncSynthLevels();
    }
  }

  async syncAmbience(trackId: string | null, url: string | null): Promise<void> {
    await this.setLoopingChannel(this.ambience, trackId, url, 0.55);
    this.syncSynthLevels();
  }

  resetForRouteChange(): void {
    this.playedSfxCueIds.clear();
    this.stopAllSfx();
    // Dispose any orphaned fade-out tracks immediately on route switch
    for (const handle of [...this.activeHandles]) {
      if (handle.fadingOut) {
        this.disposeHandle(handle);
      }
    }
  }

  playSfxOnce(cueId: string, url: string | null): void {
    if (!url || !this.unlocked || !this.enabled || this.muted || this.inBackground) return;
    if (this.playedSfxCueIds.has(cueId)) return;
    this.playedSfxCueIds.add(cueId);
    this.playTrackedOneShot(url, this.getChannelGain('sfx', 0.9));
  }

  playUiSfx(kind: UiSfxKind): void {
    if (this.muted || this.inBackground || this.getChannelGain('sfx', 1) <= 0.01) return;
    const fileUrl = this.sfxFileUrls[kind];
    if (fileUrl && typeof Audio !== 'undefined') {
      const ok = this.playTrackedOneShot(fileUrl, this.getChannelGain('sfx', 0.68), () =>
        this.playSynthUiSfx(kind)
      );
      if (ok) return;
    }
    this.playSynthUiSfx(kind);
  }

  private playTrackedOneShot(rawUrl: string, vol: number, onFail?: () => void): boolean {
    const url = this.resolveAudioUrl(rawUrl);
    if (!url || vol <= 0.005 || typeof Audio === 'undefined') return false;
    try {
      const el = new Audio(url);
      el.volume = this.clamp01(vol);
      el.setAttribute('playsinline', '');
      this.activeSfx.add(el);
      const cleanup = () => {
        this.activeSfx.delete(el);
      };
      el.addEventListener('ended', cleanup, { once: true });
      el.addEventListener('error', cleanup, { once: true });
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        void playPromise.catch(() => {
          cleanup();
          const fallbackUrl = this.toM4aFallbackUrl(url);
          if (fallbackUrl) {
            this.playTrackedOneShot(fallbackUrl, vol, onFail);
          } else {
            onFail?.();
          }
        });
      }
      return true;
    } catch {
      return false;
    }
  }

  private playSynthUiSfx(kind: UiSfxKind): void {
    if (this.muted || this.inBackground || this.getChannelGain('sfx', 1) <= 0.01) return;
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.sfxBus) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const now = ctx.currentTime;

    if (kind === 'dice') {
      const offsets = [0, 0.065, 0.145, 0.255];
      const freqs = [920, 790, 1040, 680];
      offsets.forEach((dt, i) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freqs[i], now + dt);
        osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.45, now + dt + 0.045);
        g.gain.setValueAtTime(0.001, now + dt);
        g.gain.linearRampToValueAtTime(0.24 - i * 0.03, now + dt + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0008, now + dt + 0.055);
        osc.connect(g);
        g.connect(this.sfxBus!);
        osc.start(now + dt);
        osc.stop(now + dt + 0.06);
      });
      return;
    }

    if (kind === 'pass') {
      [587.33, 880.0].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        const start = now + idx * 0.07;
        osc.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.001, start);
        g.gain.linearRampToValueAtTime(idx === 0 ? 0.18 : 0.12, start + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0008, start + 0.45);
        osc.connect(g);
        g.connect(this.sfxBus!);
        osc.start(start);
        osc.stop(start + 0.48);
      });
      return;
    }

    if (kind === 'fail') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(175, now);
      osc.frequency.exponentialRampToValueAtTime(88, now + 0.18);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.22, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.2);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.22);
      return;
    }

    if (kind === 'cg') {
      [440.0, 659.25].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        const start = now + idx * 0.09;
        osc.frequency.setValueAtTime(freq, start);
        g.gain.setValueAtTime(0.001, start);
        g.gain.linearRampToValueAtTime(idx === 0 ? 0.14 : 0.09, start + 0.04);
        g.gain.exponentialRampToValueAtTime(0.0008, start + 0.95);
        osc.connect(g);
        g.connect(this.sfxBus!);
        osc.start(start);
        osc.stop(start + 1.0);
      });
      return;
    }

    if (kind === 'scene' && this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1100, now);
      filter.Q.value = 1.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.16, now + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.24);
      src.connect(filter);
      filter.connect(g);
      g.connect(this.sfxBus);
      src.start(now);
      src.stop(now + 0.26);
      return;
    }

    // Ultra-restrained scroll paper rustle (~80ms) for Esc scroll / tab transitions
    if (kind === 'paper' && this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1650, now);
      filter.Q.value = 1.1;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.09, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.085);
      src.connect(filter);
      filter.connect(g);
      g.connect(this.sfxBus);
      src.start(now);
      src.stop(now + 0.095);
      return;
    }

    // Ultra-restrained warm wood/go-stone tap (~35ms) for deliberate selections
    if (kind === 'click') {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(135, now + 0.032);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.095, now + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.036);
      osc.connect(g);
      g.connect(this.sfxBus);
      osc.start(now);
      osc.stop(now + 0.042);
    }
  }

  suspendForBackground(): void {
    this.inBackground = true;
    this.stopAllSfx();
    for (const handle of [...this.activeHandles]) {
      if (handle.disposed) continue;
      if (handle.fadingOut) {
        this.disposeHandle(handle);
      } else {
        this.clearHandleTimer(handle);
        if (!handle.el.paused) {
          handle.el.pause();
        }
      }
    }
    if (this.synthCtx && this.synthCtx.state === 'running') {
      void this.synthCtx.suspend().catch(() => undefined);
    }
  }

  async resumeFromBackground(): Promise<void> {
    this.inBackground = false;
    if (!this.enabled || this.muted) return;
    for (const handle of [...this.activeHandles]) {
      if (handle.disposed || handle.fadingOut) continue;
      try {
        await handle.el.play();
        if (!handle.disposed && !handle.fadingOut && !this.inBackground) {
          this.fadeHandle(handle, this.getChannelGain(handle.channel, handle.baseWeight), 450);
        }
      } catch {
        // ignore if OS revoked autoplay until next tap
      }
    }
    if (this.synthCtx && this.synthRunning && this.synthCtx.state === 'suspended') {
      await this.synthCtx.resume().catch(() => undefined);
    }
    this.syncSynthLevels();
  }

  getDiagnostics(): { activeLooping: number; fadingOut: number; activeSfx: number } {
    let fadingOut = 0;
    for (const h of this.activeHandles) {
      if (h.fadingOut) fadingOut += 1;
    }
    return {
      activeLooping: this.activeHandles.size,
      fadingOut,
      activeSfx: this.activeSfx.size
    };
  }
}

export const audioEngine = new ThreeChannelAudioEngine();
