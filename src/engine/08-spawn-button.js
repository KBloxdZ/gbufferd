// the spawn portals stay hidden til u press the red button, then they pop in with a pile of particles so it feels like smth actualy happend
let spawnPortalsOpen = /[?&]portals(?:[=&]|$)/.test(location.search),
  spawnButton = null,
  spawnButtonTextures = null,
  spawnButtonLoading = false,
  spawnParticles = [],
  spawnParticleClock = null;
const spawnPortalCells = new Map(),
  spawnButtonMeshes = {};
const SPAWN_PARTICLE_COLORS = {
  obsidian: [0.36, 0.16, 0.62],
  nether_portal: [0.66, 0.28, 1],
  end_frame: [0.86, 0.95, 0.62],
  end_portal: [0.22, 0.92, 0.78],
  stone: [0.72, 0.72, 0.72],
};
function buttonRayHit(x, y, z, boxes) {
  const cp = Math.cos(pitch),
    dir = [Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp],
    o = cameraPosition;
  const lo = [x + boxes[0].x0, y, z + boxes[0].z0],
    hi = [x + boxes[0].x1, y + boxes[1].y1, z + boxes[0].z1];
  let near = 0,
    far = 5;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dir[i]) < 1e-9) {
      if (o[i] < lo[i] || o[i] > hi[i]) return false;
      continue;
    }
    let t0 = (lo[i] - o[i]) / dir[i],
      t1 = (hi[i] - o[i]) / dir[i];
    if (t0 > t1) [t0, t1] = [t1, t0];
    near = Math.max(near, t0);
    far = Math.min(far, t1);
    if (near > far) return false;
  }
  for (let t = 0; t < near; t += 0.05)
    if (solidBlockAt(Math.floor(o[0] + dir[0] * t), Math.floor(o[1] + dir[1] * t), Math.floor(o[2] + dir[2] * t)))
      return false;
  return true;
}
function spawnButtonBoxes(pressed) {
  const p = 1 / 16;
  return [
    { x0: 3 * p, y0: 0, z0: 3 * p, x1: 13 * p, y1: p, z1: 13 * p, type: 'base' },
    { x0: 5 * p, y0: p, z0: 5 * p, x1: 11 * p, y1: (pressed ? 2 : 5) * p, z1: 11 * p, type: 'button' },
  ];
}
function setupSpawnButton() {
  if (spawnButton) return spawnButton;
  const nearPortal = (x, z) => {
    for (const k of spawnPortalCells.keys()) {
      const parts = k.split(',');
      if (Math.abs(+parts[0] - x) <= 1 && Math.abs(+parts[2] - z) <= 1) return true;
    }
    return false;
  };
  const fits = (x, z) => {
    if (x === SPAWN_X && z === SPAWN_Z) return null;
    const column = physicsColumn(x, z);
    if (column.water || column.slope > 1 || nearPortal(x, z)) return null;
    const y = column.height + 1;
    if (solidBlockAt(x, y, z) || solidBlockAt(x, y + 1, z)) return null;
    return { x, y, z };
  };
  const sx = SPAWN_X - 2,
    sz = SPAWN_Z - 2;
  for (let r = 0; r <= 5 && !spawnButton; r++)
    for (let dx = -r; dx <= r && !spawnButton; dx++)
      for (let dz = -r; dz <= r && !spawnButton; dz++)
        if (Math.max(Math.abs(dx), Math.abs(dz)) === r) spawnButton = fits(sx + dx, sz + dz);
  return (spawnButton ??= { x: sx, y: terrainHeight(sx, sz) + 1, z: sz });
}
function applySpawnButton(touch) {
  const button = setupSpawnButton(),
    k = button.x + ',' + button.y + ',' + button.z,
    chunk = Math.floor(button.x / CHUNK_SIZE) + ',' + Math.floor(button.z / CHUNK_SIZE);
  touch.add(chunk);
  removedBlocks.add(k);
  if (!removedByChunk.has(chunk)) removedByChunk.set(chunk, new Set());
  removedByChunk.get(chunk).add(k);
}
function refreshOverworldPortals() {
  const touched = applyOverworldPortal(),
    columns = new Map();
  collisionTrees.clear();
  treeTops.clear();
  for (const k of [...spawnPortalCells.keys(), ...removedBlocks, ...placedBlocks.keys()]) {
    const parts = k.split(',');
    columns.set(parts[0] + ',' + parts[2], [+parts[0], +parts[2]]);
  }
  for (const key of rebuildBlockLighting()) touched.add(key);
  for (const key of rebuildSkyLighting([...columns.values()])) touched.add(key);
  for (const key of touched) {
    noteChunkEdit(key);
    pendingChunkRebuilds.delete(key);
    if (worldChunks.has(key) && !rebuildChunkInWorker(key)) rebuildChunkNow(key);
  }
  refreshVisibleChunkMeshes();
  temporalHistoryValid = false;
}
function spawnButtonDown() {
  return !!spawnButton && spawnButton.pressedUntil > performance.now();
}
function pressSpawnButton() {
  if (GB.state.active || sceneVoid() || window.wgpuDimension !== 'overworld' || !spawnButton) return false;
  const { x, y, z } = spawnButton;
  if (!buttonRayHit(x, y, z, spawnButtonBoxes(false))) return false;
  if (spawnButtonDown()) return true;
  spawnButton.pressedUntil = performance.now() + 1000;
  if (!spawnPortalsOpen) {
    spawnPortalsOpen = true;
    refreshOverworldPortals();
    burstSpawnPortals();
    window.dispatchEvent(new CustomEvent('wgpuSpawnPortals', { detail: { x, y, z } }));
  }
  return true;
}
function burstSpawnPortals() {
  const start = performance.now() / 1000,
    r = Math.random;
  let minY = Infinity;
  for (const [k, kind] of spawnPortalCells) if (kind !== 'air') minY = Math.min(minY, +k.split(',')[1]);
  for (const [k, kind] of spawnPortalCells) {
    const color = SPAWN_PARTICLE_COLORS[kind];
    if (!color) continue;
    const [x, y, z] = k.split(',').map(Number),
      delay = (y - minY) * 0.08;
    for (let i = 0; i < 3; i++)
      spawnParticles.push({
        puff: true,
        x: x + r(),
        y: y + r(),
        z: z + r(),
        vx: 0,
        vy: 0.7,
        vz: 0,
        born: start + delay + r() * 0.2,
        life: 0.5 + r() * 0.5,
        size: 0.45 + r() * 0.35,
        color,
      });
    for (let i = 0; i < 7; i++) {
      const angle = r() * Math.PI * 2,
        speed = 1 + r() * 3;
      spawnParticles.push({
        x: x + 0.5,
        y: y + 0.5,
        z: z + 0.5,
        vx: Math.cos(angle) * speed,
        vy: 2.5 + r() * 4.5,
        vz: Math.sin(angle) * speed,
        born: start + delay + r() * 0.3,
        life: 1.1 + r() * 1.4,
        size: 0.05 + r() * 0.06,
        color: r() < 0.25 ? [1, 0.85, 0.35] : color,
      });
    }
  }
  const b = spawnButton;
  if (b)
    for (let i = 0; i < 48; i++) {
      const angle = (i / 48) * Math.PI * 2;
      spawnParticles.push({
        x: b.x + 0.5,
        y: b.y + 0.2,
        z: b.z + 0.5,
        vx: Math.cos(angle) * 4,
        vy: 1.5 + r(),
        vz: Math.sin(angle) * 4,
        born: start,
        life: 0.8 + r() * 0.5,
        size: 0.06 + r() * 0.04,
        color: [1, 0.25 + r() * 0.2, 0.2],
      });
    }
}
function updateSpawnParticles(time) {
  const dt = spawnParticleClock === null ? 0 : Math.min(0.1, Math.max(0, time - spawnParticleClock));
  spawnParticleClock = time;
  spawnParticles = spawnParticles.filter(p => time < p.born + p.life);
  for (const p of spawnParticles) {
    if (time < p.born) continue;
    if (!p.puff) {
      p.vy -= 9 * dt;
      const drag = Math.pow(0.35, dt);
      p.vx *= drag;
      p.vz *= drag;
      if (p.vy < 0 && solidBlockAt(Math.floor(p.x), Math.floor(p.y + p.vy * dt), Math.floor(p.z))) {
        p.vy *= -0.3;
        p.vx *= 0.5;
        p.vz *= 0.5;
      }
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
  }
}
function loadSpawnButtonTextures() {
  if (spawnButtonLoading) return;
  spawnButtonLoading = true;
  Promise.all([END_VANILLA_TEXTURES.end_button.src, END_VANILLA_TEXTURES.end_button_base.src].map(loadImage)).then(
    ([button, base]) => {
      const tex = image => textureFromImage(image, gl.RGBA8, gl.RGBA, gl.NEAREST, gl.NEAREST);
      spawnButtonTextures = { button: tex(button), base: tex(base) };
    },
  );
}
function spawnButtonVertices(button, light) {
  const parts = { base: [[], []], button: [[], []] },
    { x, y, z } = button;
  for (const b of spawnButtonBoxes(spawnButtonDown())) {
    const [v, idx] = parts[b.type],
      X0 = x + b.x0,
      Y0 = y + b.y0,
      Z0 = z + b.z0,
      X1 = x + b.x1,
      Y1 = y + b.y1,
      Z1 = z + b.z1;
    const face = (p, n, u0, v0, u1, v1, shade) =>
      dragonQuad(
        v,
        idx,
        p,
        n,
        [
          [u0, v1],
          [u1, v1],
          [u1, v0],
          [u0, v0],
        ],
        [[shade, shade, shade, 1]],
        light,
      );
    face(
      [
        [X0, Y1, Z1],
        [X1, Y1, Z1],
        [X1, Y1, Z0],
        [X0, Y1, Z0],
      ],
      [0, 1, 0],
      b.x0,
      b.z0,
      b.x1,
      b.z1,
      1,
    );
    const v0 = 1 - b.y1,
      v1 = 1 - b.y0;
    face(
      [
        [X1, Y0, Z0],
        [X0, Y0, Z0],
        [X0, Y1, Z0],
        [X1, Y1, Z0],
      ],
      [0, 0, -1],
      b.x0,
      v0,
      b.x1,
      v1,
      0.8,
    );
    face(
      [
        [X0, Y0, Z1],
        [X1, Y0, Z1],
        [X1, Y1, Z1],
        [X0, Y1, Z1],
      ],
      [0, 0, 1],
      b.x0,
      v0,
      b.x1,
      v1,
      0.8,
    );
    face(
      [
        [X0, Y0, Z0],
        [X0, Y0, Z1],
        [X0, Y1, Z1],
        [X0, Y1, Z0],
      ],
      [-1, 0, 0],
      b.z0,
      v0,
      b.z1,
      v1,
      0.6,
    );
    face(
      [
        [X1, Y0, Z1],
        [X1, Y0, Z0],
        [X1, Y1, Z0],
        [X1, Y1, Z1],
      ],
      [1, 0, 0],
      b.z0,
      v0,
      b.z1,
      v1,
      0.6,
    );
  }
  return parts;
}
function spawnParticleVertices(time) {
  const V = cameraViewMatrix,
    right = [V[0], V[4], V[8]],
    up = [V[1], V[5], V[9]],
    puffs = [[], []],
    sparks = [[], []];
  for (const p of spawnParticles) {
    if (time < p.born) continue;
    const age = (time - p.born) / p.life,
      s = p.puff ? p.size : p.size * (1 - age * 0.7),
      [v, idx] = p.puff ? puffs : sparks;
    const corner = (a, b) => [
      p.x + right[0] * a * s + up[0] * b * s,
      p.y + right[1] * a * s + up[1] * b * s,
      p.z + right[2] * a * s + up[2] * b * s,
    ];
    const sprite = Math.min(15, Math.floor(age * 16)),
      u0 = p.puff ? sprite / 16 : 0,
      u1 = p.puff ? (sprite + 1) / 16 : 1;
    dragonQuad(
      v,
      idx,
      [corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)],
      [0, 1, 0],
      [
        [u1, 1],
        [u1, 0],
        [u0, 0],
        [u0, 1],
      ],
      [[...p.color, 1]],
      [248, 248],
    );
  }
  return { puffs, sparks };
}
const spawnParticlesWarmed = new WeakSet();
function renderSpawnButton(eye, now) {
  if (GB.state.active || sceneVoid() || window.wgpuDimension !== 'overworld' || !spawnButton) return;
  if (!spawnButtonTextures) {
    loadSpawnButtonTextures();
    return;
  }
  const vanilla = window.wgpuPackBlockProgram === false,
    b = spawnButton,
    block = blockLightLevels.get(b.x + ',' + b.y + ',' + b.z) || 0,
    sky = skyLightAt(b.x, b.y, b.z) ?? 15,
    parts = spawnButtonVertices(b, [block * 16 + 8, sky * 16 + 8]);
  for (const type of ['base', 'button']) {
    const [v, idx] = parts[type];
    spawnButtonMeshes[type] = uploadVanillaSkyMesh(v, idx, spawnButtonMeshes[type]);
    dragonDraw(
      {
        vanilla,
        name: 'gbuffers_block',
        mode: 0,
        mesh: spawnButtonMeshes[type],
        texture: spawnButtonTextures[type],
        stage: 12,
      },
      eye,
      now,
    );
  }
  const time = performance.now() / 1000;
  updateSpawnParticles(time);
  if (!spawnParticles.length) {
    if (spawnParticlesWarmed.has(gbufferPrograms)) return;
    spawnParticlesWarmed.add(gbufferPrograms);
    const v = [],
      idx = [],
      at = [0, -3000, 0];
    dragonQuad(
      v,
      idx,
      [at, at, at, at],
      [0, 1, 0],
      [
        [0, 1],
        [0, 0],
        [1, 0],
        [1, 1],
      ],
      [[1, 1, 1, 0]],
      [248, 248],
    );
    spawnButtonMeshes.warm = uploadVanillaSkyMesh(v, idx, spawnButtonMeshes.warm);
    dragonDraw(
      { vanilla, name: 'gbuffers_particles', mode: 0, mesh: spawnButtonMeshes.warm, texture: whiteTexture, stage: 19 },
      eye,
      now,
    );
    return;
  }
  if (!dragonTextures) {
    loadDragonTextures();
    return;
  }
  const { puffs, sparks } = spawnParticleVertices(time);
  for (const [name, [v, idx], texture] of [
    ['puffs', puffs, dragonTextures.explosion],
    ['sparks', sparks, whiteTexture],
  ]) {
    if (!idx.length) continue;
    spawnButtonMeshes[name] = uploadVanillaSkyMesh(v, idx, spawnButtonMeshes[name]);
    dragonDraw(
      { vanilla, name: 'gbuffers_particles', mode: 0, mesh: spawnButtonMeshes[name], texture, stage: 19 },
      eye,
      now,
    );
  }
}
