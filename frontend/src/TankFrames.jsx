import React, {useEffect, useRef} from 'react';

/**
 * Photoreal tank, pre-rendered in Blender and scrubbed frame by frame (the Apple product-page
 * technique). Frames live in /public/tank:
 *   g000…g095  growth, frame i = growth progress i/95
 *   t000…t046  turntable of the grown tank, -90° → +90°, t023 = front (same view as g095)
 * The section's scroll progress p drives growth over p ∈ [0, GROWTH_END]; the rest of the
 * section is an "explore" beat where dragging turns the tank.
 */
export const GROWTH_END = 0.88;
const BASE = '/tank';
const G = 96, T = 47, FRONT = 23;
const FOCUS_X = 0.52; // horizontal position of the plant in the frame, kept centred when cropping
const pad = i => String(i).padStart(3, '0');
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Load order: poster, every 8th growth frame, every 4th, all, then the turntable outward from the front. */
function loadOrder() {
  const order = [], seen = new Set();
  const add = (kind, i) => { const k = kind + i; if (!seen.has(k)) { seen.add(k); order.push([kind, i]); } };
  add('poster', 0);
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

export default function TankFrames({player}) {
  const canvas = useRef(null), bar = useRef(null);

  useEffect(() => {
    const el = canvas.current, section = el?.closest('.dive');
    if (!el || !section) return;
    const ctx = el.getContext('2d');
    const still = reduceMotion();
    const growth = new Array(G).fill(null), turn = new Array(T).fill(null);
    let poster = null, drawn = null, sizeKey = '', disposed = false, started = false;
    // Playback state: g = growth progress 0..1, pos = turntable position in frames (FRONT = front view).
    let g = still ? 1 : 0, pos = FRONT, vel = 0, target = null, dragging = false, loop = 0;
    const turnable = () => !still && g >= 0.98;

    const pick = () => {
      if (still) return poster || growth[G - 1];
      if (Math.abs(pos - FRONT) >= 0.5) return nearest(turn, Math.round(pos)) || growth[G - 1] || poster;
      return nearest(growth, Math.round(g * (G - 1))) || poster;
    };

    const draw = () => {
      const img = pick();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.round(el.clientWidth * dpr), ch = Math.round(el.clientHeight * dpr);
      const key = cw + 'x' + ch;
      if (key !== sizeKey) { el.width = cw; el.height = ch; sizeKey = key; drawn = null; }
      if (!img || img === drawn || !cw || !ch) return;
      // object-fit: cover, cropping around FOCUS_X so the plant stays centred on portrait screens.
      const s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
      const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
      const dx = clamp(cw / 2 - FOCUS_X * dw, cw - dw, 0), dy = (ch - dh) / 2;
      ctx.drawImage(img, dx, dy, dw, dh);
      drawn = img;
      section.classList.add('ready');
    };

    // Turntable motion: inertia after a drag, eased moves for keys / reset / scrolling back.
    const tick = () => {
      loop = 0;
      if (!turnable() && !dragging) target = FRONT;
      if (dragging) return;
      if (target != null) {
        pos += (target - pos) * 0.18;
        if (Math.abs(target - pos) < 0.05) { pos = target; target = null; }
      } else if (Math.abs(vel) > 0.02) {
        pos = clamp(pos + vel, 0, T - 1); vel *= 0.92;
        if (pos === 0 || pos === T - 1) vel = 0;
      } else vel = 0;
      draw();
      if (target != null || vel) loop = requestAnimationFrame(tick);
    };
    const kick = () => { if (!loop) loop = requestAnimationFrame(tick); };

    player.current = {
      setProgress(p) {
        if (still) return;
        g = clamp(p / GROWTH_END, 0, 1);
        section.classList.toggle('explore', p >= GROWTH_END);
        section.classList.toggle('turnable', turnable());
        if (!turnable() && pos !== FRONT) kick();
        draw();
      },
    };

    // Loading, started when the section nears the viewport.
    const load = async () => {
      if (started) return; started = true;
      const conn = navigator.connection;
      const set = window.innerWidth <= 760 || conn?.saveData ? 'mobile' : 'desktop';
      const queue = still ? [['poster', 0]] : loadOrder();
      const total = queue.length;
      let done = 0;
      const progress = () => {
        if (bar.current) bar.current.style.transform = `scaleX(${done / total})`;
        if (done === total) section.classList.add('loaded');
      };
      const fetchOne = async ([kind, i]) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = kind === 'poster' ? `${BASE}/poster.webp` : `${BASE}/${set}/${kind}${pad(i)}.webp`;
        try {
          await img.decode();
          if (disposed) return;
          if (kind === 'poster') poster = img; else (kind === 'g' ? growth : turn)[i] = img;
          draw();
        } catch { /* missing frame: neighbours stand in */ }
        done++; progress();
      };
      await fetchOne(queue.shift()); // poster first, on its own
      const worker = async () => { while (queue.length && !disposed) await fetchOne(queue.shift()); };
      await Promise.all(Array.from({length: 6}, worker));
    };
    const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) { near.disconnect(); load(); } }, {rootMargin: '60% 0px'});
    near.observe(section);
    const ro = new ResizeObserver(() => { sizeKey = ''; draw(); });
    ro.observe(el);
    if (still) return () => { disposed = true; near.disconnect(); ro.disconnect(); };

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
      vel = vel * 0.6 + step * (16 / dt) * 0.4; // frames per ~frame, smoothed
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
    return () => {
      disposed = true; near.disconnect(); ro.disconnect(); cancelAnimationFrame(loop);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('keydown', onKey);
      player.current = null;
    };
  }, []);

  return <>
    <canvas className="tank-canvas" ref={canvas} tabIndex={0} role="img"
      aria-label="Photo-real aquarium: a plant grows from a fresh cutting in dark soil to a full bush as you scroll. Once grown, drag or use the left and right arrow keys to turn the tank."/>
    <p className="turn-hint" aria-hidden="true"><span className="hint-wide">Drag to turn the tank</span><span className="hint-touch">Swipe to turn the tank</span></p>
    <div className="tank-loading" aria-hidden="true"><i ref={bar}/></div>
  </>;
}
