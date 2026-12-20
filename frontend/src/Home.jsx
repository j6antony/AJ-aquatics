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
  {title: 'Living greens.', body: 'Anubias, Java fern, Bucephalandra and crypts: easy, slow-growing plants that turn bare rock and wood into a landscape.', link: ['#shop/plants', 'Shop aquatic plants']},
  {title: 'Tiny creatures.', body: 'Cherry and jelly shrimp and nerite snails bring colour and movement to the scape, and help keep it tidy.', link: ['#shop/shrimp', 'Meet shrimp & friends']},
  {title: 'A world of your own.', body: 'A good pair of scissors and tweezers, and every trim and planting is yours to shape. It grows with you.', link: ['#shop/essentials', 'Find the essentials']},
];
const DEPTHS = ['Surface', 'Midground', 'Substrate'];
const STATEMENT = 'A quiet corner. A living landscape. Something that grows with you. The best aquascapes start with curiosity, and a few good plants.';

function Leaf({x, y, r, s = 1, c}) {
  return <ellipse cx={x} cy={y} rx={14 * s} ry={34 * s} transform={`rotate(${r} ${x} ${y})`} fill={c}/>;
}

/** Hand-drawn aquascape: light from the top left, five depth layers, shadow planes on rock and wood. */
function Aquascape() {
  return <svg className="scape" viewBox="0 0 1200 700" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <defs>
      <linearGradient id="sand" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#e3d4ac"/><stop offset="1" stopColor="#b89f6c"/></linearGradient>
      <linearGradient id="rock" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#a3aea9"/><stop offset="1" stopColor="#6d7a75"/></linearGradient>
      <linearGradient id="wood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8a6440"/><stop offset="1" stopColor="#5a3c22"/></linearGradient>
      <linearGradient id="ray" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".35"/><stop offset="1" stopColor="#fff" stopOpacity="0"/></linearGradient>
    </defs>
    <g className="scape-rays">
      <polygon points="160,0 260,0 520,700 330,700" fill="url(#ray)"/>
      <polygon points="430,0 490,0 760,700 640,700" fill="url(#ray)"/>
      <polygon points="700,0 820,0 1080,700 900,700" fill="url(#ray)"/>
    </g>
    <g className="scape-far">
      {[80, 190, 300, 860, 980, 1090].map((x, i) => <path key={x} className="sway slow" style={{animationDelay: -i * 0.7 + 's'}}
        d={`M${x},640 C${x - 20},520 ${x + 25},430 ${x + 5},${300 + (i % 3) * 40}`} stroke="#6fa58b" strokeOpacity=".45" strokeWidth="16" fill="none" strokeLinecap="round"/>)}
    </g>
    <g className="scape-mid">
      <path d="M0,610 C220,560 420,600 600,585 C820,566 1000,600 1200,575 L1200,820 L0,820 Z" fill="url(#sand)"/>
      <rect x="0" y="700" width="1200" height="140" fill="#b89f6c"/>
      <path d="M340,600 C350,500 420,440 500,450 C560,458 600,520 610,598 Z" fill="url(#rock)"/>
      <path d="M500,450 C560,458 600,520 610,598 L520,598 C540,540 530,480 500,450 Z" fill="#5d6964"/>
      <path d="M350,560 C370,490 420,452 492,451" stroke="#d3dcd7" strokeWidth="5" fill="none" strokeLinecap="round"/>
      <path d="M760,595 C770,520 820,480 880,488 C930,495 960,545 962,596 Z" fill="url(#rock)"/>
      <path d="M880,488 C930,495 960,545 962,596 L900,596 C910,550 905,510 880,488 Z" fill="#5d6964"/>
      <path d="M770,560 C785,515 820,490 872,488" stroke="#d3dcd7" strokeWidth="4" fill="none" strokeLinecap="round"/>
      <ellipse cx="480" cy="602" rx="150" ry="12" fill="#8a7650" opacity=".45"/>
      <ellipse cx="865" cy="600" rx="110" ry="10" fill="#8a7650" opacity=".45"/>
    </g>
    <g className="scape-near">
      <path className="wood" d="M150,610 C260,560 380,520 560,470 C700,432 820,380 1010,300 L1030,330 C850,410 720,470 600,505 C430,555 300,590 190,630 Z" fill="url(#wood)"/>
      <path d="M190,630 C300,590 430,555 600,505 C720,470 850,410 1030,330 L1022,318 C850,398 720,456 598,490 C430,540 300,578 175,618 Z" fill="#4a3019"/>
      <path d="M160,606 C270,556 390,516 560,466 C700,428 820,376 1005,296" stroke="#b48a5f" strokeWidth="4" fill="none" strokeLinecap="round"/>
      {[[260, 560], [300, 548], [610, 470], [655, 458], [700, 446], [930, 335], [965, 320]].map(([x, y], i) =>
        <circle key={i} cx={x} cy={y} r={16 + (i % 3) * 5} fill={i % 2 ? '#2f7d43' : '#3f9a55'}/>)}
      {[[90, 640, 1], [130, 645, .8], [1080, 640, 1.1], [1130, 646, .9], [700, 600, .8]].map(([x, y, s], i) =>
        <g key={i} className="sway" style={{animationDelay: -i * 0.9 + 's', transformOrigin: `${x}px ${y}px`}}>
          <path d={`M${x},${y} C${x - 6},${y - 60 * s} ${x + 6},${y - 120 * s} ${x},${y - 170 * s}`} stroke="#2e6f3d" strokeWidth="5" fill="none"/>
          <Leaf x={x - 16 * s} y={y - 60 * s} r={-35} s={s} c="#3f9a55"/>
          <Leaf x={x + 16 * s} y={y - 95 * s} r={35} s={s} c="#56b06a"/>
          <Leaf x={x - 12 * s} y={y - 135 * s} r={-25} s={s * .85} c="#3f9a55"/>
          <Leaf x={x + 6} y={y - 175 * s} r={10} s={s * .7} c="#6cc27d"/>
        </g>)}
      <g className="shrimp-path">
        {[0, 1].map(i => <g key={i} className="shrimp" transform={`translate(${380 + i * 340} ${i ? 418 : 512}) rotate(${-14}) scale(${i ? .85 : 1})`}>
          <path d="M0,0 C10,-18 40,-24 62,-14 C72,-9 76,0 70,6 C50,14 20,14 0,8 Z" fill="#d8342c"/>
          <path d="M30,-16 C42,-18 58,-14 66,-8" stroke="#f07a6f" strokeWidth="3" fill="none" strokeLinecap="round"/>
          <path d="M0,4 L-14,-6 L-16,10 Z" fill="#b72a22"/>
          <path d="M68,-6 C90,-26 110,-30 130,-26 M68,-4 C92,-16 112,-14 128,-6" stroke="#b72a22" strokeWidth="1.5" fill="none"/>
          {[14, 26, 38, 50].map(l => <path key={l} d={`M${l},10 l-4,12`} stroke="#b72a22" strokeWidth="2"/>)}
          <circle cx="60" cy="-6" r="2.6" fill="#1a1a1a"/>
        </g>)}
      </g>
    </g>
    <g className="bubbles">
      {[[540, 430, 0], [552, 470, 1.4], [890, 470, .6], [900, 520, 2.1], [200, 520, 1]].map(([x, y, d], i) =>
        <circle key={i} className="bubble" cx={x} cy={y} r={4 + (i % 3) * 2} style={{animationDelay: d + 's'}} fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="1.5"/>)}
    </g>
  </svg>;
}

export default function Home({products, card}) {
  const dive = useRef(null), statement = useRef(null), rail = useRef(null), railTrack = useRef(null);
  useScenes([products.length]);

  // Dive: swap the active story and depth label as the visitor scrolls down through the water.
  useEffect(() => {
    const el = dive.current; if (!el) return;
    let last = -1;
    el.onProgress = p => {
      const i = Math.min(STORIES.length - 1, Math.floor(p * STORIES.length));
      if (i === last) return; last = i;
      el.querySelectorAll('.story').forEach((s, j) => s.classList.toggle('on', j === i));
      el.querySelector('.depth b').textContent = DEPTHS[i];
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
        <span className="h-cue" aria-hidden="true">Scroll to dive<i/></span>
      </div>
    </section>

    <section className="dive" data-scene ref={dive} aria-label="Inside an aquascape">
      <div className="dive-stage">
        <div className="dive-water"/>
        <Aquascape/>
        <div className="dive-copy">
          <div className="depth" aria-hidden="true"><b>Surface</b><ol>{DEPTHS.map(d => <li key={d}/>)}</ol></div>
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
