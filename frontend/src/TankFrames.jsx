import React, {useEffect, useRef} from 'react';

/**
 * Photoreal tank, pre-rendered in Blender and played back like a video on a canvas.
 * Frames live in /public/tank:
 *   g000…g095  growth, frame i = growth progress i/95
 *   t000…t046  turntable of the grown tank, -90° → +90°, t023 = front (same view as g095)
 * Growth plays by itself when the section is on screen (neighbouring frames are cross-faded so it
 * runs smoothly), and a timeline lets visitors pause and scrub through it. Once grown, dragging,
 * swiping or the arrow keys turn the tank.
 */
const BASE = '/tank';
const G = 96, T = 47, FRONT = 23;
const DURATION = 16000; // ms for the whole growth at normal speed
const FOCUS_X = 0.52; // horizontal position of the plant in the frame, kept centred when cropping
const pad = i => String(i).padStart(3, '0');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Load order: first frame, every 8th growth frame, every 4th, all, then the turntable outward from the front. */
function loadOrder() {
  const order = [], seen = new Set();
  const add = (kind, i) => { const k = kind + i; if (!seen.has(k)) { seen.add(k); order.push([kind, i]); } };
  add('g', 0);
  for (const step of [8, 4, 1]) { for (let i = 0; i < G; i += step) add('g', i); add('g', G - 1); }
  for (let d = 0; d <= FRONT; d++) { add('t', FRONT - d); add('t', FRONT + d); }
  return order;
}

/** Nearest already-loaded frame to index i (so scrubbing never shows a blank). */
function nearest(list, i) {
  for (let d = 0; d < list.length; d++) {
    if (list[i - d]) return list[i - d];
    if (list[i + d]) return list[i + d];
  }
  return null;
}

export default function TankFrames({onGrowth}) {
  const canvas = useRef(null), bar = useRef(null), range = useRef(null), toggle = useRef(null);

  useEffect(() => {
    const el = canvas.current, section = el?.closest('.dive');
    if (!el || !section) return;
    const ctx = el.getContext('2d');
    const calm = reduceMotion();
    const growth = new Array(G).fill(null), turn = new Array(T).fill(null);
    let drawnKey = '', sizeKey = '', disposed = false, visible = false, growthLoaded = 0;
    // g = growth progress 0..1, pos = turntable position in frames (FRONT = front view).
    let g = calm ? 1 : 0, pos = FRONT, vel = 0, target = null, dragging = false;
    let playing = false, wantPlay = !calm, lastNow = 0, loop = 0;
    const turnable = () => g >= 0.999;

    const paint = (img, alpha, cw, ch) => {
      const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
      const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
      const dx = clamp(cw / 2 - FOCUS_X * dw, cw - dw, 0), dy = (ch - dh) / 2;
      ctx.globalAlpha = alpha; ctx.drawImage(img, dx, dy, dw, dh); ctx.globalAlpha = 1;
    };

    // Draw the frame at a fractional index, cross-fading the two neighbours.
    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.round(el.clientWidth * dpr), ch = Math.round(el.clientHeight * dpr);
      const size = cw + 'x' + ch;
      if (size !== sizeKey) { el.width = cw; el.height = ch; sizeKey = size; drawnKey = ''; }
      if (!cw || !ch) return;
      const turned = Math.abs(pos - FRONT) >= 0.02;
      const list = turned ? turn : growth, f = turned ? pos : g * (G - 1);
      const i0 = Math.floor(f), i1 = Math.min(i0 + 1, list.length - 1), t = f - i0;
      let a = list[i0], b = list[i1];
      if (!a || !b) { a = nearest(list, Math.round(f)) || nearest(growth, G - 1); b = null; }
      if (!a) return;
      const key = (turned ? 't' : 'g') + i0 + ':' + (b ? Math.round(t * 64) : 'x') + ':' + size;
      if (key === drawnKey) return;
      paint(a, 1, cw, ch);
      if (b && b !== a && t > 0.01) paint(b, t, cw, ch);
      drawnKey = key;
      section.classList.add('ready');
    };

    const sync = () => {
      if (range.current) {
        range.current.value = String(Math.round(g * 1000));
        range.current.style.setProperty('--fill', (g * 100).toFixed(2) + '%');
      }
      if (toggle.current) {
        const label = playing ? 'Pause' : g >= 0.999 ? 'Replay' : 'Play';
        toggle.current.dataset.state = playing ? 'pause' : g >= 0.999 ? 'replay' : 'play';
        toggle.current.setAttribute('aria-label', label + ' growth');
      }
      section.classList.toggle('turnable', turnable());
      section.classList.toggle('explore', turnable());
      onGrowth?.(g);
    };

    // One loop drives playback, turntable inertia and eased moves.
    const tick = now => {
      loop = 0;
      const dt = lastNow ? Math.min(now - lastNow, 64) : 16; lastNow = now;
      if (playing) {
        g = Math.min(1, g + dt / DURATION);
        if (g >= 1) { playing = false; wantPlay = false; }
        sync();
      }
      if (!turnable() && !dragging && pos !== FRONT) target = FRONT;
      if (!dragging) {
        if (target != null) {
          pos += (target - pos) * 0.16;
          if (Math.abs(target - pos) < 0.02) { pos = target; target = null; }
        } else if (Math.abs(vel) > 0.01) {
          pos = clamp(pos + vel, 0, T - 1); vel *= 0.93;
          if (pos === 0 || pos === T - 1) vel = 0;
        } else vel = 0;
      }
      draw();
      if (playing || target != null || vel) loop = requestAnimationFrame(tick);
      else lastNow = 0;
    };
    const kick = () => { if (!loop) loop = requestAnimationFrame(tick); };

    // Play only while on screen and once the growth frames are in.
    const update = () => {
      const should = wantPlay && visible && growthLoaded >= G;
      if (should !== playing) { playing = should; lastNow = 0; sync(); if (playing) kick(); }
    };
    const play = () => { if (g >= 0.999) { g = 0; pos = FRONT; target = null; vel = 0; } wantPlay = true; update(); sync(); draw(); };
    const pause = () => { wantPlay = false; update(); sync(); };

    // Loading, started when the section nears the viewport.
    let started = false;
    const load = async () => {
      if (started) return; started = true;
      const conn = navigator.connection;
      const set = window.innerWidth <= 760 || conn?.saveData ? 'mobile' : 'desktop';
      const queue = loadOrder();
      const total = queue.length;
      let done = 0;
      const progress = () => {
        if (bar.current) bar.current.style.transform = `scaleX(${done / total})`;
        if (done === total) section.classList.add('loaded');
      };
      const fetchOne = async ([kind, i]) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = `${BASE}/${set}/${kind}${pad(i)}.webp`;
        try {
          await img.decode();
          if (disposed) return;
          (kind === 'g' ? growth : turn)[i] = img;
          drawnKey = ''; draw();
        } catch { /* missing frame: neighbours stand in */ }
        if (kind === 'g') { growthLoaded++; update(); }
        done++; progress();
      };
      await fetchOne(queue.shift()); // first frame on its own
      const worker = async () => { while (queue.length && !disposed) await fetchOne(queue.shift()); };
      await Promise.all(Array.from({length: 6}, worker));
    };
    const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) { near.disconnect(); load(); } }, {rootMargin: '80% 0px'});
    near.observe(section);
    const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; update(); }, {threshold: 0.45});
    seen.observe(section);
    const ro = new ResizeObserver(() => { sizeKey = ''; draw(); });
    ro.observe(el);

    // Timeline and play button.
    const onToggle = () => (playing || (wantPlay && g < 1) ? pause() : play());
    const onScrub = () => {
      wantPlay = false; playing = false;
      g = clamp(Number(range.current.value) / 1000, 0, 1);
      sync(); draw(); kick();
    };
    toggle.current.addEventListener('click', onToggle);
    range.current.addEventListener('input', onScrub);

    // Drag / swipe to turn (touch-action: pan-y in CSS keeps vertical swipes scrolling the page).
    let lastX = 0, lastT = 0, downX = 0, lastTap = 0;
    const framesPerPx = () => (T - 1) / Math.max(el.clientWidth * 0.9, 1);
    const onDown = e => {
      if (!turnable() || e.button > 0) return;
      dragging = true; vel = 0; target = null;
      lastX = downX = e.clientX; lastT = e.timeStamp;
      el.setPointerCapture(e.pointerId);
      section.classList.add('grabbing', 'turned');
    };
    const onMove = e => {
      if (!dragging) return;
      const dx = e.clientX - lastX, dt = Math.max(e.timeStamp - lastT, 1);
      const step = -dx * framesPerPx();
      pos = clamp(pos + step, 0, T - 1);
      vel = vel * 0.6 + step * (16 / dt) * 0.4;
      lastX = e.clientX; lastT = e.timeStamp;
      draw();
    };
    const onUp = e => {
      if (!dragging) return;
      dragging = false; section.classList.remove('grabbing');
      if (e.timeStamp - lastT > 80) vel = 0; // paused before letting go: no fling
      if (e.type === 'pointerup' && Math.abs(e.clientX - downX) < 8) { // a tap: double-tap resets
        if (e.timeStamp - lastTap < 320) { target = FRONT; vel = 0; lastTap = 0; } else lastTap = e.timeStamp;
      }
      kick();
    };
    const onKey = e => {
      if (e.key === ' ' || e.key === 'k') { e.preventDefault(); onToggle(); return; }
      if (!turnable() || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      vel = 0;
      target = clamp(Math.round(target ?? pos) + (e.key === 'ArrowLeft' ? -3 : 3), 0, T - 1);
      section.classList.add('turned');
      kick();
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('keydown', onKey);
    sync();
    return () => {
      disposed = true; near.disconnect(); seen.disconnect(); ro.disconnect(); cancelAnimationFrame(loop);
      toggle.current?.removeEventListener('click', onToggle);
      range.current?.removeEventListener('input', onScrub);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('keydown', onKey);
    };
  }, []);

  return <>
    <canvas className="tank-canvas" ref={canvas} tabIndex={0} role="img"
      aria-label="Photo-real aquarium: a plant grows from a fresh cutting in dark soil to a full bush. Space pauses or plays; once grown, drag or use the left and right arrow keys to turn the tank."/>
    <p className="turn-hint" aria-hidden="true"><span className="hint-wide">Drag to turn the tank</span><span className="hint-touch">Swipe to turn the tank</span></p>
    <div className="tank-controls">
      <button type="button" className="tank-toggle" ref={toggle} data-state="play" aria-label="Play growth"><i/></button>
      <input type="range" className="tank-range" ref={range} min="0" max="1000" step="1" defaultValue="0" aria-label="Growth timeline"/>
    </div>
    <div className="tank-loading" aria-hidden="true"><i ref={bar}/></div>
  </>;
}
