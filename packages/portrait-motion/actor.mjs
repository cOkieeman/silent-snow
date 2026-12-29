import { clipId, sample, cycle, fps, blendFrames } from './timeline.mjs';
import { renderer } from './renderer.mjs';
import curveUrl from './assets/motion.json?url';
import rigUrl from './assets/rig.bin?url';
import bodyUrl from './assets/body.webp?url';
import headUrl from './assets/head.webp?url';
import tasselUrl from './assets/tassel.webp?url';

const atlases = import.meta.glob('./assets/pose-*.webp', { eager: true, import: 'default', query: '?url' });

async function image(url) {
  if (!url) throw Error('Missing portrait texture');
  const value = new Image();
  value.src = url;
  await value.decode();
  return value;
}
async function read(url, signal, type) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error('Missing portrait data');
  return response[type]();
}

export function createPortrait(canvas, expression, onReady, onFailure) {
  const abort = new AbortController();
  let view, data, parts, observer, resize, current, previous;
  let stopped = false, ready = false, visible = true, pending = 0, requested = null;
  let raf = 0, lastTick = null, clock = 0, nextTick = 0, sizeDirty = true;

  function dispose() {
    if (stopped) return;
    stopped = true;
    abort.abort();
    cancelAnimationFrame(raf);
    observer?.disconnect();
    resize?.disconnect();
    document.removeEventListener('visibilitychange', schedule);
    window.removeEventListener('resize', invalidateSize);
    canvas.removeEventListener('webglcontextlost', fail);
    view?.dispose();
    current = previous = parts = view = null;
  }
  function fail() {
    if (stopped) return;
    dispose();
    onFailure();
  }
  function schedule() {
    if (stopped || !current || !visible || document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
      lastTick = null;
      nextTick = 0;
    } else if (!raf) {
      raf = requestAnimationFrame(tick);
    }
  }
  function invalidateSize() {
    sizeDirty = true;
  }
  function tick(now) {
    raf = 0;
    if (stopped || !visible || document.hidden) return;
    if (now + 0.5 < nextTick) return schedule();
    try {
      if (sizeDirty) {
        const height = Math.min(2160, Math.max(480, Math.round(canvas.clientHeight * window.devicePixelRatio)));
        if (canvas.height !== height) {
          canvas.height = height;
          canvas.width = Math.round(height * 967 / 2160);
        }
        sizeDirty = false;
      }
      if (lastTick !== null) clock += Math.min(100, Math.max(0, now - lastTick)) * fps / 1000;
      lastTick = now;
      nextTick = Math.max(now - 8, nextTick) + 1000 / fps;
      const age = clock - current.start;
      if (previous && age >= blendFrames) {
        if (current.texture !== previous.texture) view.release(previous.texture);
        previous = null;
      }
      current.pose = sample(current.expression, age, current.from);
      view.paint(parts, clock % cycle, current, previous, age);
      canvas.dataset.expression = String(current.expression);
      canvas.dataset.frame = current.pose.frame.toFixed(1);
      canvas.dataset.renderer = 'webgl';
      if (!ready) {
        view.check();
        ready = true;
        onReady();
      }
      schedule();
    } catch {
      fail();
    }
  }
  async function load(target, ticket) {
    const id = clipId(target);
    await base;
    if (stopped || ticket !== pending || current?.expression === target) return;
    let texture;
    if (current?.id === id) texture = current.texture;
    else if (previous?.id === id) texture = previous.texture;
    else {
      const sheet = await image(atlases['./assets/pose-' + String(id).padStart(2, '0') + '.webp']);
      if (stopped || ticket !== pending) return;
      texture = view.upload(sheet);
    }
    const outgoing = previous && clock - current.start < 3 ? previous : current;
    for (const layer of [previous, current]) {
      if (layer && layer.texture !== outgoing?.texture && layer.texture !== texture) view.release(layer.texture);
    }
    previous = outgoing;
    const from = previous?.expression;
    current = { id, expression: target, from, texture, start: clock,
      pose: sample(target, 0, from), clip: data.clips[id] };
    schedule();
  }
  function setExpression(target) {
    if (stopped || target === requested) return;
    requested = target;
    const ticket = ++pending;
    load(target, ticket).catch(() => {
      if (ticket === pending) fail();
    });
  }

  canvas.addEventListener('webglcontextlost', fail);
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('resize', invalidateSize);
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0;
      schedule();
    });
    observer.observe(canvas);
  }
  if (typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(invalidateSize);
    resize.observe(canvas);
  }

  const base = Promise.all([
    read(curveUrl, abort.signal, 'json'), read(rigUrl, abort.signal, 'arrayBuffer'),
    image(bodyUrl), image(headUrl), image(tasselUrl)
  ]).then(([motion, rig, body, head, tassel]) => {
    if (stopped) return;
    data = motion;
    view = renderer(canvas, data, rig);
    parts = { body: view.upload(body), head: view.upload(head), tassel: view.upload(tassel) };
  });
  setExpression(expression);
  return { setExpression, dispose };
}
