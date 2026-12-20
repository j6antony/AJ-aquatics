import {
  ACESFilmicToneMapping, AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture,
  CatmullRomCurve3, Color, RepeatWrapping, CylinderGeometry, DirectionalLight, DodecahedronGeometry, DoubleSide, FogExp2,
  Group, HemisphereLight, IcosahedronGeometry, InstancedMesh, MathUtils, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, Object3D, PerspectiveCamera, PlaneGeometry, Points, PointsMaterial, Scene,
  SRGBColorSpace, TubeGeometry, Vector3, WebGLRenderer,
} from 'three';

/**
 * Scroll-driven 3D growth of a stem plant (Rotala-style): a cutting is planted, roots spread
 * through the substrate, shoots climb a leaf pair at a time, then the tips blush pink and the
 * leaves pearl oxygen. setProgress(p) takes 0 → 1; nothing else drives the growth.
 */

const clamp01 = v => Math.min(1, Math.max(0, v));
const ease = v => { v = clamp01(v); return v * v * (3 - 2 * v); };
const span = (p, a, b) => ease((p - a) / (b - a));

// Seeded random so the plant looks the same for every visitor.
function rng(seed) {
  return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
}

function canvasTexture(size, draw) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new CanvasTexture(c); t.colorSpace = SRGBColorSpace; return t;
}

/** A small rounded-oblong leaf along +X, cupped and gently arched. */
function leafGeometry() {
  const segs = 10, pos = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const x = i / segs, w = Math.sin(Math.PI * Math.pow(x, 0.7)) * 0.4;
    for (const side of [-1, 0, 1]) {
      const z = side * w;
      pos.push(x, -0.18 * x * x + 0.12 * Math.abs(side) * w, z);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < 2; j++) {
    const a = i * 3 + j, b = a + 1, c = a + 3, d = a + 4;
    idx.push(a, c, b, b, c, d);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

const GREEN_DEEP = new Color('#2c6e2e'), GREEN = new Color('#4f9e3c'), GREEN_TIP = new Color('#9fd05a');
const BLUSH = new Color('#ff8fa6'), BLUSH_DEEP = new Color('#f2607f'), STEM = new Color('#4f8f3c'), STEM_BLUSH = new Color('#f59aa4');

export function createPlantScene(canvas, {mobile = false} = {}) {
  const renderer = new WebGLRenderer({canvas, antialias: true, alpha: true, powerPreference: 'high-performance'});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.75 : 2));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = SRGBColorSpace;

  const scene = new Scene();
  scene.fog = new FogExp2('#1c4a44', 0.11);
  const camera = new PerspectiveCamera(38, 1, 0.05, 60);

  scene.add(new HemisphereLight('#e2f7ec', '#7d8a5c', 1.7));
  const sun = new DirectionalLight('#fff6e0', 2.6); sun.position.set(2.5, 6, 3.5); scene.add(sun);
  const rim = new DirectionalLight('#8fe0d0', 1.4); rim.position.set(-3, 3, -4); scene.add(rim);
  const fill = new DirectionalLight('#e8fff2', 0.9); fill.position.set(0.5, 1.2, 5); scene.add(fill);

  const rand = rng(7);
  const disposables = [];
  const keep = (...items) => { disposables.push(...items); return items[0]; };

  // ---- Substrate: a slice of aquasoil seen through the front glass, so the roots show. ----
  const soilTex = keep(canvasTexture(256, (g, s) => {
    g.fillStyle = '#4a3626'; g.fillRect(0, 0, s, s);
    const r = rng(3);
    for (let i = 0; i < 900; i++) {
      const l = 14 + r() * 26; g.fillStyle = `hsl(${22 + r() * 14} 32% ${l}%)`;
      g.beginPath(); g.ellipse(r() * s, r() * s, 2 + r() * 4, 2 + r() * 3.4, r() * 3, 0, Math.PI * 2); g.fill();
    }
  }));
  soilTex.wrapS = soilTex.wrapT = RepeatWrapping; soilTex.repeat.set(16, 0.62);
  // Only the front face is a see-through glass cross-section; the top is plain dark soil under the grains.
  const soilMat = keep(new MeshStandardMaterial({map: soilTex, roughness: 1, transparent: true, opacity: 0.72, depthWrite: false}));
  const soilTop = keep(new MeshStandardMaterial({color: '#2a1d14', roughness: 1}));
  const soil = new Mesh(keep(new BoxGeometry(16, 0.62, 7)), [soilTop, soilTop, soilTop, soilTop, soilMat, soilTop]);
  soil.position.set(0, -0.31, -2.95); soil.renderOrder = 2; scene.add(soil);
  const glassEdge = new Mesh(keep(new PlaneGeometry(16, 0.01)), keep(new MeshBasicMaterial({color: '#cfe9e1', transparent: true, opacity: 0.5})));
  glassEdge.position.set(0, -0.004, 0.551); scene.add(glassEdge);

  const granules = mobile ? 2600 : 4200;
  const grainMesh = new InstancedMesh(keep(new IcosahedronGeometry(1, 1)), keep(new MeshStandardMaterial({roughness: 0.9})), granules);
  const v = new Vector3(), q = new Object3D(), col = new Color(), tinted = new Color();
  for (let i = 0; i < granules; i++) {
    const x = (rand() - 0.5) * 6 * Math.sqrt(rand() + 0.05), z = 0.55 - Math.pow(rand(), 1.6) * 3.4, r = 0.008 + rand() * 0.01;
    q.position.set(x, -0.006 + rand() * 0.01, z); q.scale.set(r, r * 0.8, r); q.rotation.set(rand() * 3, rand() * 3, 0);
    q.updateMatrix(); grainMesh.setMatrixAt(i, q.matrix);
    grainMesh.setColorAt(i, col.setHSL(0.06 + rand() * 0.04, 0.3, 0.06 + rand() * 0.08));
  }
  scene.add(grainMesh);

  const stoneMat = keep(new MeshStandardMaterial({color: '#6f7d7a', roughness: 0.8, flatShading: true}));
  [[-1.35, 0.3, -0.9, 0.42], [1.2, 0.2, -0.7, 0.28], [-0.55, 0.1, 0.25, 0.1], [2.6, 0.4, -1.8, 0.55], [-2.6, 0.3, -2.2, 0.5]].forEach(([x, y, z, s]) => {
    const st = new Mesh(keep(new DodecahedronGeometry(1, 1)), stoneMat);
    st.position.set(x, y * 0.3, z); st.scale.set(s * 1.3, s * 0.75, s); st.rotation.set(rand(), rand() * 3, rand() * 0.4); scene.add(st);
  });

  const shadowTex = keep(canvasTexture(128, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(0,0,0,.55)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s);
  }));
  const shadow = new Mesh(keep(new PlaneGeometry(1.6, 1.6)), keep(new MeshBasicMaterial({map: shadowTex, transparent: true, depthWrite: false})));
  shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.012; scene.add(shadow);

  // ---- Light shafts and drifting particles. ----
  const rayTex = keep(canvasTexture(64, (g, s) => {
    const gr = g.createLinearGradient(0, 0, 0, s);
    gr.addColorStop(0, 'rgba(255,255,240,.9)'); gr.addColorStop(1, 'rgba(255,255,240,0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s);
  }));
  const rays = [];
  for (let i = 0; i < 5; i++) {
    const mat = keep(new MeshBasicMaterial({map: rayTex, transparent: true, opacity: 0.08, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false}));
    const ray = new Mesh(keep(new PlaneGeometry(0.7 + rand() * 0.8, 7)), mat);
    ray.position.set(-3 + i * 1.5, 3.2, -2 + rand()); ray.rotation.z = 0.32; ray.rotation.y = rand() * 0.6;
    ray.userData.phase = rand() * 6; rays.push(ray); scene.add(ray);
  }

  const dotTex = keep(canvasTexture(64, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, s, s);
  }));
  const motes = mobile ? 160 : 320, motePos = new Float32Array(motes * 3);
  for (let i = 0; i < motes; i++) motePos.set([(rand() - 0.5) * 8, rand() * 4, (rand() - 0.5) * 5], i * 3);
  const moteGeo = keep(new BufferGeometry()); moteGeo.setAttribute('position', new BufferAttribute(motePos, 3));
  scene.add(new Points(moteGeo, keep(new PointsMaterial({map: dotTex, size: 0.035, transparent: true, opacity: 0.55, depthWrite: false, color: '#e9fff5'}))));

  // ---- The plant: each stem is a chain of nodes (like bones); segments and leaves are instanced. ----
  const STEMS = 15, NODE = 0.075;
  const stems = [];
  for (let s = 0; s < STEMS; s++) {
    const first = s === 0;
    const a = rand() * Math.PI * 2, d = first ? 0 : 0.04 + rand() * 0.26;
    const n = first ? 30 : 18 + Math.floor(rand() * 13);
    const root = new Group();
    root.position.set(Math.cos(a) * d, -0.1, Math.sin(a) * d);
    root.rotation.set((rand() - 0.5) * 0.35 + Math.sin(a) * d * 0.9, 0, (rand() - 0.5) * 0.35 - Math.cos(a) * d * 0.9);
    scene.add(root);
    const nodes = [], segs = [], leaves = [];
    let parent = root;
    const bx = (rand() - 0.5) * 0.06, bz = (rand() - 0.5) * 0.06;
    for (let i = 0; i < n; i++) {
      const node = new Group(); parent.add(node);
      node.userData.bend = [bx + (rand() - 0.5) * 0.03, bz + (rand() - 0.5) * 0.03];
      const seg = new Object3D(); node.add(seg);
      const whorl = new Group(); whorl.rotation.y = i * Math.PI / 2 + rand() * 0.3; node.add(whorl);
      const pair = [0, 1].map(k => { const pivot = new Group(); pivot.rotation.y = k * Math.PI; whorl.add(pivot); const leaf = new Object3D(); leaf.userData.tint = 0.88 + rand() * 0.24; pivot.add(leaf); return leaf; });
      nodes.push(node); segs.push(seg); leaves.push({whorl, pair});
      parent = node;
    }
    stems.push({root, nodes, segs, leaves, n, first, phase: rand() * 6,
      start: first ? 0.28 : 0.34 + rand() * 0.26, end: first ? 0.82 : 0.78 + rand() * 0.14, startNodes: first ? 4 : 0});
  }
  const totalNodes = stems.reduce((t, s) => t + s.n, 0);

  const cyl = keep(new CylinderGeometry(1, 1, 1, 7, 1)); cyl.translate(0, 0.5, 0);
  const stemMesh = new InstancedMesh(cyl, keep(new MeshStandardMaterial({color: '#ffffff', roughness: 0.6})), totalNodes);
  const leafMesh = new InstancedMesh(keep(leafGeometry()), keep(new MeshStandardMaterial({color: '#ffffff', roughness: 0.5, side: DoubleSide})), totalNodes * 2);
  stemMesh.frustumCulled = leafMesh.frustumCulled = false;
  scene.add(stemMesh, leafMesh);

  // Roots: tubes revealed along their length with drawRange.
  const rootMat = keep(new MeshStandardMaterial({color: '#fbf4e4', emissive: '#a89c84', roughness: 0.7}));
  const roots = [];
  for (let i = 0; i < 22; i++) {
    const a = rand() * Math.PI * 2, reach = 0.25 + rand() * 0.7, depth = 0.25 + rand() * 0.3;
    const base = stems[i % 4 === 0 ? 0 : 1 + (i % (STEMS - 1))].root.position;
    const pts = [new Vector3(base.x, -0.06, base.z)];
    for (let k = 1; k <= 4; k++) {
      const t = k / 4;
      pts.push(new Vector3(base.x + Math.cos(a) * reach * t + (rand() - 0.5) * 0.08, -0.06 - depth * Math.pow(t, 0.8), Math.min(0.5, base.z + Math.sin(a) * reach * t * 0.5 + (rand() - 0.5) * 0.08)));
    }
    const geo = keep(new TubeGeometry(new CatmullRomCurve3(pts), 40, 0.005 + rand() * 0.004, 5));
    const mesh = new Mesh(geo, rootMat); mesh.renderOrder = 1; scene.add(mesh);
    roots.push({mesh, total: geo.index.count, start: 0.12 + (i / 22) * 0.3});
  }

  // Oxygen pearls on the grown leaves.
  const PEARLS = mobile ? 50 : 90, pearlPos = new Float32Array(PEARLS * 3), pearls = [];
  const pearlTex = keep(canvasTexture(64, (g, s) => {
    g.strokeStyle = 'rgba(255,255,255,.95)'; g.lineWidth = 5; g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 6, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.25)'; g.fill();
    g.fillStyle = 'rgba(255,255,255,.95)'; g.beginPath(); g.arc(s * 0.38, s * 0.36, s * 0.08, 0, Math.PI * 2); g.fill();
  }));
  for (let i = 0; i < PEARLS; i++) { pearls.push({life: -1, speed: 0, x: 0, y: -10, z: 0, seed: rand() * 6}); pearlPos[i * 3 + 1] = -10; }
  const pearlGeo = keep(new BufferGeometry()); pearlGeo.setAttribute('position', new BufferAttribute(pearlPos, 3));
  const pearlMat = keep(new PointsMaterial({map: pearlTex, size: 0.075, transparent: true, depthWrite: false, opacity: 0}));
  const pearlPoints = new Points(pearlGeo, pearlMat); pearlPoints.frustumCulled = false; scene.add(pearlPoints);

  // ---- State ----
  let progress = 0, active = false, frame = null, width = 0, height = 0, last = performance.now(), clock = 0;
  const leafWorld = [];

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w; height = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Make room for the copy card: plant to the right on wide screens, lower on narrow ones.
    if (w > 760) camera.setViewOffset(w, h, -w * 0.16, 0, w, h);
    else camera.setViewOffset(w, h, 0, -h * 0.16, w, h);
    camera.updateProjectionMatrix();
  }

  function grow(p, t) {
    const planted = span(p, 0.02, 0.14), blush = span(p, 0.72, 0.95), sway = 0.4 + 0.6 * span(p, 0.3, 0.9);
    leafWorld.length = 0;
    let si = 0, li = 0;
    for (const s of stems) {
      let grown = s.startNodes + (s.n - s.startNodes) * span(p, s.start, s.end);
      if (s.first) {
        // The cutting is lowered into the soil before anything grows.
        s.root.position.y = MathUtils.lerp(0.6, -0.12, planted);
        s.root.rotation.z = MathUtils.lerp(0.35, 0.04, planted);
      } else if (grown < 0.02) grown = 0;
      for (let i = 0; i < s.n; i++) {
        const f = clamp01(grown - i), len = NODE * f, node = s.nodes[i];
        node.position.y = i ? NODE * clamp01(grown - i + 1) : 0;
        const w = Math.sin(t * 0.8 + s.phase + i * 0.45) * 0.022 * sway * (0.3 + i / s.n);
        node.rotation.x = s.nodes[i].userData.bend[0] + w;
        node.rotation.z = s.nodes[i].userData.bend[1] + w * 0.6;
        const r = 0.013 * (1 - 0.45 * i / s.n) * (0.4 + 0.6 * f);
        s.segs[i].scale.set(r, Math.max(len, 1e-4), r);
        const fromTip = grown - i, size = clamp01((fromTip + 0.5) / 2.6), open = clamp01((fromTip - 0.3) / 2.4);
        const leafLen = 0.16 * (0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, (i + 3) / (s.n + 2)))) * size;
        s.leaves[i].whorl.position.y = len;
        for (const leaf of s.leaves[i].pair) {
          leaf.rotation.z = MathUtils.lerp(1.35, 0.42, open);
          leaf.scale.setScalar(Math.max(leafLen, 1e-4));
        }
        s.leaves[i].tipness = clamp01(1 - fromTip / 9);
      }
    }
    scene.updateMatrixWorld();
    for (const s of stems) {
      for (let i = 0; i < s.n; i++) {
        stemMesh.setMatrixAt(si, s.segs[i].matrixWorld);
        stemMesh.setColorAt(si++, col.copy(STEM).lerp(STEM_BLUSH, blush * s.leaves[i].tipness));
        const tip = s.leaves[i].tipness;
        col.copy(GREEN_DEEP).lerp(GREEN, clamp01(i / 8)).lerp(GREEN_TIP, tip * 0.6);
        col.lerp(BLUSH, blush * Math.pow(tip, 0.6)).lerp(BLUSH_DEEP, blush * tip * tip * 0.5);
        for (const leaf of s.leaves[i].pair) {
          leafMesh.setMatrixAt(li, leaf.matrixWorld);
          leafMesh.setColorAt(li++, tinted.copy(col).multiplyScalar(leaf.userData.tint));
          if (leaf.scale.x > 0.06 && tip < 0.6) leafWorld.push(leaf);
        }
      }
    }
    stemMesh.instanceMatrix.needsUpdate = leafMesh.instanceMatrix.needsUpdate = true;
    stemMesh.instanceColor.needsUpdate = leafMesh.instanceColor.needsUpdate = true;

    for (const r of roots) r.mesh.geometry.setDrawRange(0, Math.floor(span(p, r.start, r.start + 0.3) * r.total / 30) * 30);
    shadow.scale.setScalar(0.4 + span(p, 0.3, 0.9) * 1.1);
  }

  function pearl(p, dt, t) {
    const on = p > 0.82;
    pearlMat.opacity = Math.min(0.9, pearlMat.opacity + (on ? dt : -dt * 2));
    for (let i = 0; i < PEARLS; i++) {
      const b = pearls[i];
      if (b.life < 0) {
        if (!on || !leafWorld.length || Math.random() > dt * 2.5) continue;
        const leaf = leafWorld[Math.floor(Math.random() * leafWorld.length)];
        v.set(0.75, 0, 0).applyMatrix4(leaf.matrixWorld);
        Object.assign(b, {x: v.x, y: v.y, z: v.z, life: 0, speed: 0.18 + Math.random() * 0.25, cling: 0.6 + Math.random() * 1.6});
      }
      b.life += dt;
      if (b.life > b.cling) { b.y += b.speed * dt; b.x += Math.sin(t * 3 + b.seed) * 0.002; }
      if (b.y > 3.6) { b.life = -1; b.y = -10; }
      pearlPos.set([b.x, b.y, b.z], i * 3);
    }
    pearlGeo.attributes.position.needsUpdate = true;
  }

  function placeCamera(p, t) {
    const k = ease(p), drift = Math.sin(t * 0.12) * 0.04;
    const low = span(p, 0, 0.36), high = span(p, 0.36, 1);
    // Planting and rooting: eye level with the soil, looking through the glass. Then up and around.
    const turn = -0.15 + high * 0.95 + drift;
    const radius = MathUtils.lerp(MathUtils.lerp(1.35, 1.6, low), 3.6, Math.pow(high, 0.7));
    const rise = Math.pow(high, 0.6);
    const y = MathUtils.lerp(MathUtils.lerp(0.28, 0.02, low), 1.55, rise);
    const look = MathUtils.lerp(MathUtils.lerp(0.05, -0.14, low), 0.95, rise);
    camera.position.set(Math.sin(turn) * radius, y, Math.cos(turn) * radius);
    camera.lookAt(0, look, 0);
    void k;
  }

  function render() {
    frame = null;
    const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000); last = now; clock += dt;
    resize();
    grow(progress, clock);
    pearl(progress, dt, clock);
    for (const ray of rays) ray.material.opacity = 0.06 + 0.04 * Math.sin(clock * 0.4 + ray.userData.phase);
    for (let i = 0; i < motes; i++) motePos[i * 3 + 1] = (motePos[i * 3 + 1] + dt * 0.03) % 4;
    moteGeo.attributes.position.needsUpdate = true;
    placeCamera(progress, clock);
    renderer.render(scene, camera);
    if (active) frame = requestAnimationFrame(render);
  }

  return {
    setProgress(p) { progress = p; if (!active && !frame) frame = requestAnimationFrame(render); },
    setActive(on) { if (on === active) return; active = on; last = performance.now(); if (on && !frame) frame = requestAnimationFrame(render); },
    renderStill(p) { progress = p; active = false; resize(); grow(p, 0); placeCamera(p, 0); renderer.render(scene, camera); },
    dispose() {
      active = false; if (frame) cancelAnimationFrame(frame);
      disposables.forEach(d => d.dispose?.()); stemMesh.dispose(); leafMesh.dispose(); grainMesh.dispose(); renderer.dispose();
    },
  };
}
