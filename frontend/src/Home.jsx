import React, {useEffect, useRef} from 'react';
import './home.css';

const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Scroll-driven scenes. Each [data-scene] element gets a CSS variable --p that runs 0 → 1
 * while it is pinned on screen. Only transform/opacity/colour change, set straight on the
 * DOM once per animation frame, so React never re-renders while scrolling.
 */
function useScenes(deps) {
  useEffect(() => {
    if (reduceMotion()) return;
    const scenes = [...document.querySelectorAll('[data-scene]')];
    let frame = null;
    const update = () => {
      frame = null;
      const vh = window.innerHeight;
      for (const el of scenes) {
        const r = el.getBoundingClientRect();
        const travel = r.height - vh;
        const p = travel > 0 ? Math.min(1, Math.max(0, -r.top / travel)) : 0;
        el.style.setProperty('--p', p.toFixed(4));
        el.onProgress?.(p);
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    window.addEventListener('scroll', schedule, {passive: true});
    window.addEventListener('resize', schedule);
    update();
    return () => { window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); if (frame) cancelAnimationFrame(frame); };
  }, deps);
}

const STORIES = [
  {title: 'Plant it.', body: 'Every lush aquascape starts with a single cutting, pressed gently into rich aquasoil.', link: ['#shop/plants', 'Shop aquatic plants']},
  {title: 'Let it root.', body: 'Out of sight, fine white roots reach through the substrate and anchor it for the long run.', link: ['#shop/essentials', 'Find the essentials']},
  {title: 'Watch it climb.', body: 'With good light and a little patience, new shoots rise toward the surface, a pair of leaves at a time.', link: ['#guides', 'Read the care notes']},
  {title: 'Let it thrive.', body: 'Fully grown, the tips blush pink in bright light and the leaves bead with tiny bubbles of oxygen.', link: ['#shop/shrimp', 'Add a little life']},
];
const STAGES = ['Planting', 'Rooting', 'Growing', 'Thriving'];
const STAGE_STARTS = [0, 0.14, 0.38, 0.76]; // matches the growth timeline in PlantScene.js
const STATEMENT = 'A quiet corner. A living landscape. Something that grows with you. The best aquascapes start with curiosity, and a few good plants.';

/** The 3D growth scene, loaded only when the visitor nears it. Falls back to a still photo without WebGL. */
function PlantStage({stage}) {
  const canvas = useRef(null);
  useEffect(() => {
    const el = canvas.current, section = el?.closest('.dive'); if (!el || !section) return;
    let scene = null, cancelled = false, visible = false;
    const start = async () => {
      if (scene || cancelled) return;
      try {
        const {createPlantScene} = await import('./PlantScene.js');
        if (cancelled) return;
        scene = createPlantScene(el, {mobile: window.innerWidth <= 760});
        stage.current = scene;
        if (reduceMotion()) scene.renderStill(1);
        else { scene.setProgress(section.lastProgress || 0); scene.setActive(visible); }
        section.classList.add('ready');
      } catch {
        section.classList.add('no-3d');
      }
    };
    const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) start(); }, {rootMargin: '800px 0px'});
    const onScreen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (!reduceMotion()) scene?.setActive(visible); });
    near.observe(section); onScreen.observe(section);
    const ro = new ResizeObserver(() => { if (reduceMotion()) scene?.renderStill(1); else scene?.setProgress(section.lastProgress || 0); });
    ro.observe(el);
    return () => { cancelled = true; near.disconnect(); onScreen.disconnect(); ro.disconnect(); scene?.dispose(); stage.current = null; };
  }, []);
  return <canvas className="plant-canvas" ref={canvas} role="img" aria-label="A 3D aquarium plant growing from a planted cutting to a full bush with pink tips"/>;
}

export default function Home({products, card}) {
  const dive = useRef(null), plant = useRef(null), statement = useRef(null), rail = useRef(null), railTrack = useRef(null);
  useScenes([products.length]);

  // Dive: swap the active story and depth label as the visitor scrolls down through the water.
  useEffect(() => {
    const el = dive.current; if (!el) return;
    let last = -1;
    el.onProgress = p => {
      el.lastProgress = p;
      plant.current?.setProgress(p);
      const i = STAGE_STARTS.findLastIndex(start => p >= start);
      if (i === last) return; last = i;
      el.querySelectorAll('.story').forEach((s, j) => s.classList.toggle('on', j === i));
      el.querySelector('.depth b').textContent = STAGES[i];
      el.querySelectorAll('.depth li').forEach((s, j) => s.classList.toggle('on', j <= i));
    };
    el.onProgress(0);
  }, []);

  // Statement: words fill in from soft to full ink as they pass.
  useEffect(() => {
    const el = statement.current; if (!el) return;
    const words = [...el.querySelectorAll('.w')];
    el.onProgress = p => words.forEach((w, i) => w.classList.toggle('lit', i / words.length < p * 1.15));
  }, []);

  // Product rail: vertical scroll drives a sideways glide on wide screens.
  useEffect(() => {
    const el = rail.current, track = railTrack.current; if (!el || !track) return;
    const size = () => {
      const wide = window.innerWidth > 760 && !reduceMotion();
      const shift = wide ? Math.max(0, track.scrollWidth - el.clientWidth) : 0;
      el.style.setProperty('--shift', shift + 'px');
      el.classList.toggle('pinned', wide && shift > 0);
    };
    const ro = new ResizeObserver(size); ro.observe(track); ro.observe(el); size();
    return () => ro.disconnect();
  }, [products.length]);

  return <div className="home">
    <section className="h-hero" data-scene>
      <div className="h-stage">
        <div className="h-photo" role="img" aria-label="A lush planted aquarium with moss, stone and driftwood"/>
        <div className="h-shade"/>
        <div className="h-copy">
          <p className="eyebrow">AJ AQUATICS · CANADA</p>
          <h1>A little wilderness.<br/>Underwater.</h1>
          <p>Living greens. Tiny creatures. A world of your own.</p>
          <div className="h-actions"><a className="button" href="#shop">EXPLORE THE COLLECTION <span>↗</span></a><a className="h-ghost" href="#guides">Care & field notes</a></div>
        </div>
        <span className="h-cue" aria-hidden="true">Scroll to grow<i/></span>
      </div>
    </section>

    <section className="dive" data-scene ref={dive} aria-label="How an aquarium plant grows">
      <div className="dive-stage">
        <div className="dive-water"/>
        <PlantStage stage={plant}/>
        <div className="dive-copy">
          <div className="depth" aria-hidden="true"><b>Planting</b><ol>{STAGES.map(d => <li key={d}/>)}</ol></div>
          {STORIES.map((s, i) => <article className={'story' + (i === 0 ? ' on' : '')} key={s.title}>
            <h2>{s.title}</h2><p>{s.body}</p><a className="underlink" href={s.link[0]}>{s.link[1]} ↗</a>
          </article>)}
        </div>
      </div>
    </section>

    <section className="statement" data-scene ref={statement}>
      <div className="statement-stage">
        <p>{STATEMENT.split(' ').map((w, i) => <span className="w" key={i}>{w} </span>)}</p>
        <a className="underlink" href="#about">GET TO KNOW AJ AQUATICS ↗</a>
      </div>
    </section>

    <nav className="category-bar" aria-label="Collections">{[['', 'SHOP ALL'], ['plants', 'AQUATIC PLANTS'], ['shrimp', 'SHRIMP & FRIENDS'], ['essentials', 'ESSENTIALS']].map(([key, label]) => <a key={key} href={'#shop' + (key ? '/' + key : '')}>{label}<span>↗</span></a>)}</nav>

    <section className="rail" data-scene ref={rail}>
      <div className="rail-stage">
        <div className="rail-head"><div><p className="eyebrow">SMALL ADDITIONS. BIG DIFFERENCE.</p><h2>Meet your next inhabitants.</h2></div><a className="underlink" href="#shop">VIEW ALL ↗</a></div>
        <div className="rail-track" ref={railTrack}>{products.slice(0, 8).map(card)}</div>
      </div>
    </section>

    <section className="editorial"><div className="editorial-image" role="img" aria-label="Lush green moss and driftwood in an underwater aquascape"/><div className="editorial-copy"><p className="eyebrow">MORE THAN A FISH TANK.</p><h2>Your own<br/>piece of wild.</h2><p>From your first fern to your next planted world, there’s something for every stage, and a little know-how in our care & field notes to help it thrive.</p><a className="underlink" href="#guides">READ THE FIELD NOTES ↗</a></div></section>
  </div>;
}
