// lod terrain out to 900 chunks for packs that have dh_terrain, the heights come from a compute shader becuz the cpu was way to slow for evrything
const DH_CHUNKS = 900,
  DH_DISTANCE = DH_CHUNKS * 16,
  DH_TILE = 64,
  DH_SIDE = DH_TILE + 2,
  DH_SAMPLES = DH_SIDE * DH_SIDE,
  DH_BATCH = 8,
  DH_SPLIT = [0, 3.5, 3.25, 2, 1.5, 7.1, 3.6, 1.225, 1],
  DH_MAX_QUADS = 65536,
  DH_PLANT_DISTANCE = 400 * 16,
  DH_VERTEX_BYTES = 24;
const DH_MATERIAL = {
  grass: 13,
  sand: 9,
  gravel: 5,
  snow: 8,
  stone: 2,
  dirt: 5,
  water: 12,
  leaves: 1,
  wood: 3,
  sandstone: 9,
  snowy_grass: 8,
  ice: 0,
};
const DH_TREE_LEVELS = 3,
  DH_CHUNK = 16,
  DH_SPAWN = [SPAWN_X, SPAWN_Z];
const DH_SURFACES = ['grass', 'sand', 'gravel', 'snow', 'stone', 'sandstone', 'snowy_grass', 'ice'];
const dh = {
  tiles: new Map(),
  wanted: [],
  queue: [],
  retiring: new Set(),
  centerX: NaN,
  centerZ: NaN,
  gpu: null,
  inFlight: false,
  meshQueue: [],
  uploadQueue: [],
  jobs: new Map(),
  depth: null,
  depthTextures: [],
  depthSize: '',
  indexBuffer: null,
  constantBuffer: null,
  previousProjection: null,
  projection: null,
  colors: null,
  stats: { ready: 0, total: 0 },
};
function dhHostSource() {
  if (GB.hooks.distantColumns !== GB.defaults.distantColumns) return 'host';
  if (!sceneVoid()) return null;
  const world = sceneWorldNow();
  return world?.height && world.distant !== false ? 'scene' : null;
}
function dhActive() {
  if (!dhEnabled || !dhSupported || !gbufferPrograms.has('dh_terrain')) return false;
  if (dhHostSource()) return true;
  return !GB.state.active && window.wgpuDimension === 'overworld' && !sceneVoid();
}
const dhOrigin = () => (GB.state.active ? GB.state.renderOrigin : [0, 0, 0]);
const dhEye = () => {
  const o = dhOrigin();
  return [cameraPosition[0] + o[0], cameraPosition[1] + o[1], cameraPosition[2] + o[2]];
};
function dhViewMatrix() {
  const o = dhOrigin();
  return o[0] || o[1] || o[2] ? M4.multiply(cameraViewMatrix, M4.translation(-o[0], -o[1], -o[2])) : cameraViewMatrix;
}
function dhHostPalette() {
  if (dh.palette) return dh.palette;
  const colors = dhBlockColors(),
    average = blockAverageColors || {},
    list = dhHostSource() === 'host' ? GB.hooks.distantPalette() || [] : ['grass'];
  const rgb = value =>
    Array.isArray(value)
      ? value.map(v => v / 255)
      : Number.isFinite(value)
        ? [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
        : null;
  const guess = name =>
    DH_MATERIAL[name] ??
    (/leaves/.test(name)
      ? DH_MATERIAL.leaves
      : /log|wood|planks|stem/.test(name)
        ? DH_MATERIAL.wood
        : /sand/.test(name)
          ? DH_MATERIAL.sand
          : /snow/.test(name)
            ? DH_MATERIAL.snow
            : /ice/.test(name)
              ? DH_MATERIAL.ice
              : /water/.test(name)
                ? DH_MATERIAL.water
                : /dirt|gravel|mud|clay/.test(name)
                  ? DH_MATERIAL.dirt
                  : /grass|moss/.test(name)
                    ? DH_MATERIAL.grass
                    : undefined);
  const material = (value, fallback) =>
    Number.isFinite(value) ? value : (guess(value || '') ?? guess(fallback || '') ?? DH_MATERIAL.stone);
  dh.palette = list.map(entry => {
    const e = typeof entry === 'string' ? { block: entry } : entry || {},
      name = e.block,
      known =
        name === 'grass'
          ? colors.grass
          : name
            ? colors[name] ||
              colors[name.replace(/_(\w)/g, (_, c) => c.toUpperCase())] ||
              (/leaves/.test(name) ? colors.leaves : null) ||
              (average[name] || average[name + '_top'])?.map(v => v / 255)
            : null,
      top = rgb(e.color) || known || colors.stone,
      side = rgb(e.side) || (name === 'grass' ? colors.dirt : top),
      topMaterial = material(e.material, name);
    return {
      top: [dhPackColor(top), topMaterial],
      side: [
        -Infinity,
        Infinity,
        dhPackColor(side),
        material(e.sideMaterial, name === 'grass' ? 'dirt' : (e.material ?? name)),
      ],
    };
  });
  return dh.palette;
}
function dhHostColumns(source, tile) {
  const step = tile.size / DH_TILE,
    request = { x: tile.x0 - step, z: tile.z0 - step, step, side: DH_SIDE, size: tile.size, level: tile.level };
  if (source === 'host') return GB.hooks.distantColumns(request);
  const height = sceneWorldNow()?.height;
  if (!height) return null;
  const heights = new Float64Array(DH_SAMPLES);
  for (let j = 0; j < DH_SIDE; j++)
    for (let i = 0; i < DH_SIDE; i++)
      heights[j * DH_SIDE + i] = height(request.x + (i + 0.5) * step, request.z + (j + 0.5) * step);
  return { height: heights };
}
function dhHostSpans(layers) {
  const starts = new Uint32Array(DH_SAMPLES + 1),
    spans = [];
  const clampY = y => Math.max(-1023, Math.min(1023, Math.floor(y)));
  const push = (bottom, top, block) => {
    if (!Number.isFinite(bottom) || !Number.isFinite(top) || top < bottom) return;
    spans.push(((clampY(bottom) + 1024) | ((clampY(top + 1) + 1024) << 16)) >>> 0, block >>> 0);
  };
  for (let k = 0; k < DH_SAMPLES; k++) {
    starts[k] = spans.length / 2;
    if (!layers) continue;
    if (Array.isArray(layers))
      for (const span of layers[k] || []) push(span.bottom ?? span[0], span.top ?? span[1], span.block ?? span[2] ?? 0);
    else if (layers.start)
      for (let n = layers.start[k]; n < layers.start[k + 1]; n++)
        push(layers.bottom[n], layers.top[n], layers.block?.[n] ?? 0);
  }
  starts[DH_SAMPLES] = spans.length / 2;
  return { starts, spans };
}
function dhHostWords(result) {
  const { starts, spans } = dhHostSpans(result.layers),
    words = new Uint32Array(DH_SAMPLES * 3 + 1 + spans.length),
    water = new Float32Array(words.buffer, DH_SAMPLES * 4, DH_SAMPLES);
  words.set(starts, DH_SAMPLES * 2);
  words.set(spans, DH_SAMPLES * 3 + 1);
  for (let k = 0; k < DH_SAMPLES; k++) {
    const raw = Math.floor(result.height?.[k]),
      h = Number.isFinite(raw) ? Math.max(-1023, Math.min(1022, raw)) : -1023,
      w = result.water?.[k],
      wet = Number.isFinite(w) && w > h;
    words[k] = (((h + 1024) & 0x7ff) | (wet ? 1 << 14 : 0) | ((result.block?.[k] ?? 0) << 16)) >>> 0;
    water[k] = wet ? w : NaN;
  }
  return words;
}
function dhGenerateHost(batch) {
  const source = dhHostSource(),
    generation = dh.generation;
  let left = batch.length;
  dh.inFlight = true;
  for (const tile of batch) {
    let result = null;
    try {
      result = dhHostColumns(source, tile);
    } catch (error) {
      console.warn('distantColumns failed', error);
    }
    Promise.resolve(result)
      .then(columns => {
        if (generation !== dh.generation || dh.tiles.get(tile.key) !== tile) return;
        if (columns) dh.meshQueue.push({ tile, data: dhHostWords(columns), offset: 0 });
        else
          dh.uploadQueue.push({
            tile,
            mesh: { bytes: new Uint8Array(0), opaqueQuads: 0, waterQuads: 0, minY: 0, maxY: 0 },
          });
      })
      .catch(error => console.warn('distantColumns failed', error))
      .finally(() => {
        if (--left === 0) dh.inFlight = false;
      });
  }
}
function dhUniformValues() {
  if (!dhActive() || !dh.projection) return null;
  const view = cameraGbufferViewMatrix;
  return {
    dhRenderDistance: DH_DISTANCE,
    dhNearPlane: dhNear(),
    dhFarPlane: dhFar(),
    dhZnear: dhNear(),
    dhZfar: dhFar(),
    dhProjection: dh.projection,
    dhProjectionInverse: M4.invert(dh.projection),
    dhPreviousProjection: dh.previousProjection || dh.projection,
    dhPreviousProjectionInverse: M4.invert(dh.previousProjection || dh.projection),
    dhModelView: view,
    dhModelViewInverse: M4.invert(view),
    dhPreviousModelView: previousGbufferViewMatrix,
    dhPreviousModelViewInverse: M4.invert(previousGbufferViewMatrix),
  };
}
const dhNear = () => 16;
const dhFar = () => DH_DISTANCE * 1.5;
function dhSetUniforms(program) {
  const values = dhUniformValues();
  if (!values) return;
  for (const [name, value] of Object.entries(values)) {
    if (value instanceof Float32Array || Array.isArray(value)) um4(program, name, value);
    else if (name === 'dhRenderDistance') u1i(program, name, value);
    else u1f(program, name, value);
  }
}

function dhUpdateProjection() {
  if (!dhActive()) return;
  dh.previousProjection = dh.projection || null;
  const p = new Float32Array(cameraProjectionMatrix),
    n = dhNear(),
    f = dhFar();
  p[10] = -(f + n) / (f - n);
  p[14] = (-2 * f * n) / (f - n);
  dh.projection = p;
  const clip = M4.multiply(p, dhViewMatrix());
  dh.frustum = [];
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [-1, 1]) {
      if (axis === 2 && sign === 1) continue;
      dh.frustum.push([
        clip[3] + sign * clip[axis],
        clip[7] + sign * clip[4 + axis],
        clip[11] + sign * clip[8 + axis],
        clip[15] + sign * clip[12 + axis],
      ]);
    }
}

function dhSelectTiles(cx, cz) {
  const out = [],
    inner = 0;
  let rootLevel = 0;
  while (DH_TILE << rootLevel < DH_DISTANCE) rootLevel++;
  const rootSize = DH_TILE << rootLevel;
  const visit = (level, ix, iz) => {
    const size = DH_TILE << level,
      x0 = ix * size,
      z0 = iz * size,
      dx = Math.max(x0 - cx, 0, cx - (x0 + size)),
      dz = Math.max(z0 - cz, 0, cz - (z0 + size)),
      near = Math.hypot(dx, dz);
    if (near > DH_DISTANCE) return;
    const far = Math.hypot(
      Math.max(Math.abs(x0 - cx), Math.abs(x0 + size - cx)),
      Math.max(Math.abs(z0 - cz), Math.abs(z0 + size - cz)),
    );
    if (far < inner) return;
    if (level > 0 && near < size * (DH_SPLIT[level] ?? DH_SPLIT.at(-1))) {
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) visit(level - 1, ix * 2 + i, iz * 2 + j);
      return;
    }
    out.push({ key: level + ',' + ix + ',' + iz, level, ix, iz, x0, z0, size, distance: near });
  };
  for (let iz = Math.floor((cz - DH_DISTANCE) / rootSize); iz <= Math.floor((cz + DH_DISTANCE) / rootSize); iz++)
    for (let ix = Math.floor((cx - DH_DISTANCE) / rootSize); ix <= Math.floor((cx + DH_DISTANCE) / rootSize); ix++)
      visit(rootLevel, ix, iz);
  return out.sort((a, b) => a.distance - b.distance);
}

function dhWorldgenWgsl() {
  return `
struct Batch { count: u32, pad0: u32, pad1: u32, pad2: u32, tiles: array<vec4<i32>> }
@group(0) @binding(0) var<storage, read> batch: Batch;
@group(0) @binding(1) var<storage, read_write> result: array<u32>;
const SIDE: i32 = ${DH_SIDE};
const SAMPLES: u32 = ${DH_SAMPLES}u;
const WORLD_Y_OFFSET: f32 = ${WORLD_Y_OFFSET}.0;
const RIVER_LEVEL: f32 = ${RIVER_LEVEL}.0;
fn hashNoise(x: i32, z: i32, seed: i32) -> f32 {
  var v = (u32(x) * 0x1f123bb5u) ^ (u32(z) * 0x5f356495u) ^ u32(seed);
  v = (v ^ (v >> 15u)) * 0x2c1b3c6du;
  v = (v ^ (v >> 12u)) * 0x297a2d39u;
  return f32(v ^ (v >> 15u)) / 4294967295.0;
}
fn grad(ix: i32, iz: i32, seed: i32, dx: f32, dz: f32) -> f32 {
  let h = i32(floor(hashNoise(ix, iz, seed) * 8.0)) & 7;
  if (h < 4) { return select(dx, -dx, (h & 1) != 0) + select(dz, -dz, (h & 2) != 0); }
  if (h == 4) { return dx; }
  if (h == 5) { return -dx; }
  if (h == 6) { return dz; }
  return -dz;
}
fn fade(t: f32) -> f32 { return t * t * t * (t * (t * 6.0 - 15.0) + 10.0); }
fn lerp(a: f32, b: f32, t: f32) -> f32 { return a + (b - a) * t; }
fn gradientNoise(px: f32, pz: f32, scale: f32, seed: i32) -> f32 {
  let x = px / scale;
  let z = pz / scale;
  let fx0 = floor(x);
  let fz0 = floor(z);
  let ix = i32(fx0);
  let iz = i32(fz0);
  let fx = x - fx0;
  let fz = z - fz0;
  return lerp(
    lerp(grad(ix, iz, seed, fx, fz), grad(ix + 1, iz, seed, fx - 1.0, fz), fade(fx)),
    lerp(grad(ix, iz + 1, seed, fx, fz - 1.0), grad(ix + 1, iz + 1, seed, fx - 1.0, fz - 1.0), fade(fx)),
    fade(fz));
}
fn fractalNoise(x: f32, z: f32, scale0: f32, seed: i32, octaves: i32) -> f32 {
  var value = 0.0;
  var amplitude = 1.0;
  var total = 0.0;
  var scale = scale0;
  for (var octave = 0; octave < octaves; octave++) {
    value += gradientNoise(x, z, scale, seed + octave * 7919) * amplitude;
    total += amplitude;
    scale *= 0.49;
    amplitude *= 0.5;
  }
  return value / total;
}
fn smoothRange(a: f32, b: f32, x: f32) -> f32 {
  let t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
fn jsMod(a: f32, b: f32) -> f32 { return a - b * trunc(a / b); }
fn river(x: f32, z: f32) -> vec2<f32> {
  let bend = 70.0 + sin(z / 83.0) * 23.0 + gradientNoise(z, 17.0, 125.0, 0x481a) * 32.0;
  let main = abs(jsMod(jsMod(x - bend + 160.0, 320.0) + 320.0, 320.0) - 160.0);
  let branch = abs(z - (145.0 + sin(x / 97.0) * 26.0 + gradientNoise(x, 39.0, 160.0, 0x394a) * 24.0));
  let width = 11.0 + 5.0 * (0.5 + 0.5 * gradientNoise(x, z, 100.0, 0x171a));
  return vec2<f32>(min(main, branch), width);
}
fn biomeAt(x: f32, z: f32) -> i32 {
  let away = smoothRange(300.0, 560.0, length(vec2<f32>(x - ${SPAWN_X}.0, z - ${SPAWN_Z}.0)));
  if (away <= 0.0) { return 0; }
  let t = (fractalNoise(x + 2711.0, z - 1913.0, 1400.0, 0x3b10e, 2) + gradientNoise(x, z, 19.0, 0x5e3a) * 0.05) * away;
  if (t > 0.17) { return 1; }
  if (t < -0.17) { return 2; }
  return 0;
}
fn terrainHeight(x: f32, z: f32) -> f32 {
  let wx = x + gradientNoise(x + 913.0, z - 247.0, 190.0, 0x154a) * 45.0;
  let wz = z + gradientNoise(x - 531.0, z + 821.0, 190.0, 0x648e) * 45.0;
  let continents = fractalNoise(wx, wz, 330.0, 0x51f15e, 3);
  let mountainRegion = smoothRange(0.4, 0.71, 0.5 + 0.5 * gradientNoise(wx + 177.0, wz - 263.0, 240.0, 0x912fe));
  let ridge = 1.0 - abs(fractalNoise(wx - 311.0, wz + 167.0, 98.0, 0x1977a5, 4) * 1.65);
  let erosion = 0.68 + 0.32 * (0.5 + 0.5 * fractalNoise(wx, wz, 55.0, 0x64e8, 3));
  let mountains = mountainRegion * (30.0 + 92.0 * pow(max(0.0, ridge), 2.5)) * erosion;
  let foothills = fractalNoise(wx, wz, 72.0, 0x5148, 4) * 13.0;
  let natural = WORLD_Y_OFFSET + 9.0 + continents * 25.0 + foothills + mountains + gradientNoise(x, z, 12.0, 0x6d2b79) * 1.8;
  let r = river(x, z);
  let bed = RIVER_LEVEL - 6.0 + 7.0 * smoothRange(0.0, r.y + 2.0, r.x);
  let bank = smoothRange(r.y + 2.0, r.y + 42.0, r.x);
  return floor(bed * (1.0 - bank) + natural * bank);
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let tile = id.x / SAMPLES;
  if (tile >= batch.count) { return; }
  let sample = i32(id.x % SAMPLES);
  let t = batch.tiles[tile];
  let step = t.z;
  let x = f32(t.x + (sample % SIDE - 1) * step + step / 2);
  let z = f32(t.y + (sample / SIDE - 1) * step + step / 2);
  let center = terrainHeight(x, z);
  // like distant horizons, a coarse column stands as high as the highest column it covers
  var height = center;
  if (step > 1) {
    let n = min(step, 4);
    let spacing = f32(step) / f32(n);
    let x0 = f32(t.x + (sample % SIDE - 1) * step);
    let z0 = f32(t.y + (sample / SIDE - 1) * step);
    for (var j = 0; j < n; j++) {
      for (var i = 0; i < n; i++) {
        height = max(height, terrainHeight(x0 + (f32(i) + 0.5) * spacing, z0 + (f32(j) + 0.5) * spacing));
      }
    }
  }
  let slope = max(max(abs(center - terrainHeight(x + 1.0, z)), abs(center - terrainHeight(x - 1.0, z))),
                  max(abs(center - terrainHeight(x, z + 1.0)), abs(center - terrainHeight(x, z - 1.0))));
  let forest = smoothRange(-0.25, 0.4, fractalNoise(x + 600.0, z - 120.0, 95.0, 0x294df, 3));
  let snowLine = 142.0 + gradientNoise(x, z, 42.0, 0x2857) * 12.0;
  let exposed = height > 112.0 && (slope >= 3.0 || height > 132.0 + gradientNoise(x, z, 28.0, 0x72f1) * 10.0);
  let r = river(x, z);
  var biome = biomeAt(x, z);
  if (biome == 1 && center > 92.0 + gradientNoise(x, z, 34.0, 0x41d7) * 8.0) { biome = 0; }
  var water = center < RIVER_LEVEL && r.x < r.y + 2.0;
  var surface = 0u;
  if (r.x < r.y + 3.0) { surface = select(1u, 2u, fractalNoise(x, z, 14.0, 0x28a, 2) > 0.06); }
  else if (biome == 1) { surface = select(1u, 5u, exposed); }
  else if (height > snowLine && slope < 6.0) { surface = 3u; }
  else if (exposed) { surface = 4u; }
  else if (biome == 2) { surface = 6u; }
  if (water && biome == 2) {
    water = false;
    surface = 7u;
    height = max(height, RIVER_LEVEL);
  }
  result[id.x] = (u32(i32(height) + 1024) & 0x7ffu) | (surface << 11u) | (select(0u, 1u, water) << 14u) |
    (select(0u, 1u, biome == 1) << 15u) |
    (u32(clamp(forest, 0.0, 1.0) * 255.0) << 16u);
}`;
}

function dhGpuInit() {
  if (dh.gpu) return dh.gpu;
  const device = gl.device,
    bytes = DH_BATCH * DH_SAMPLES * 4;
  const module = device.createShaderModule({ code: dhWorldgenWgsl(), label: 'dh worldgen' });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const tiles = device.createBuffer({
    size: 16 + DH_BATCH * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const output = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: tiles } },
      { binding: 1, resource: { buffer: output } },
    ],
  });
  dh.gpu = { device, pipeline, tiles, output, read, group };
  return dh.gpu;
}
function dhGenerate(batch) {
  const gpu = dhGpuInit(),
    params = new Int32Array(4 + batch.length * 4);
  params[0] = batch.length;
  batch.forEach((tile, i) => {
    params[4 + i * 4] = tile.x0;
    params[5 + i * 4] = tile.z0;
    params[6 + i * 4] = tile.size / DH_TILE;
  });
  gpu.device.queue.writeBuffer(gpu.tiles, 0, params);
  const encoder = gpu.device.createCommandEncoder(),
    pass = encoder.beginComputePass();
  pass.setPipeline(gpu.pipeline);
  pass.setBindGroup(0, gpu.group);
  pass.dispatchWorkgroups(Math.ceil((batch.length * DH_SAMPLES) / 64));
  pass.end();
  const bytes = batch.length * DH_SAMPLES * 4;
  encoder.copyBufferToBuffer(gpu.output, 0, gpu.read, 0, bytes);
  gpu.device.queue.submit([encoder.finish()]);
  dh.inFlight = true;
  const generation = dh.generation;
  gpu.read
    .mapAsync(GPUMapMode.READ, 0, bytes)
    .then(() => {
      const data = new Uint32Array(gpu.read.getMappedRange(0, bytes).slice(0));
      gpu.read.unmap();
      dh.inFlight = false;
      if (generation !== dh.generation) return;
      batch.forEach((tile, i) => dh.meshQueue.push({ tile, data, offset: i * DH_SAMPLES }));
    })
    .catch(error => {
      dh.inFlight = false;
      console.warn('Distant Horizons worldgen failed', error);
    });
}

function dhBlockColors() {
  if (dh.colors) return dh.colors;
  const average = blockAverageColors || {},
    get = (name, fallback) => (average[name] || fallback).map(v => v / 255),
    tint = (color, t) => color.map((v, i) => v * t[i]);
  const grass = tint(get('grass_top', [150, 150, 150]), [145 / 255, 189 / 255, 89 / 255]),
    leaves = tint(get('oak_leaves', [140, 140, 140]), [119 / 255, 171 / 255, 47 / 255]);
  dh.colors = {
    grass,
    leaves,
    grassSide: get('grass_side', [120, 110, 80]),
    dirt: get('dirt', [134, 96, 67]),
    stone: get('stone', [125, 125, 125]),
    sand: get('sand', [219, 207, 163]),
    gravel: get('gravel', [131, 127, 126]),
    snow: get('snow', [249, 254, 254]),
    sandstone: get('sandstone_top', [216, 203, 155]),
    snowy_grass: get('snow', [249, 254, 254]),
    snowySide: get('grass_block_snow', [200, 200, 200]),
    ice: get('ice', [145, 183, 253]),
    water: tint(get('water_still', [180, 180, 180]), [0.247, 0.463, 0.894]),
    oakLeaves: leaves,
    birchLeaves: tint(get('birch_leaves', [140, 140, 140]), [128 / 255, 167 / 255, 85 / 255]),
    spruceLeaves: tint(get('spruce_leaves', [140, 140, 140]), [97 / 255, 153 / 255, 97 / 255]),
    oakLog: get('oak_log', [109, 85, 50]),
    birchLog: get('birch_log', [216, 215, 210]),
    spruceLog: get('spruce_log', [58, 37, 16]),
    shortGrass: tint(get('short_grass', [120, 120, 120]), [145 / 255, 189 / 255, 89 / 255]),
    fern: tint(get('fern', [110, 110, 110]), [145 / 255, 189 / 255, 89 / 255]),
    poppy: get('poppy', [200, 40, 30]),
    dandelion: get('dandelion', [240, 210, 40]),
    oxeyeDaisy: get('oxeye_daisy', [230, 230, 220]),
    cornflower: get('cornflower', [70, 100, 220]),
    deadBush: get('dead_bush', [120, 85, 45]),
  };
  return dh.colors;
}
const dhPackColor = c =>
  (Math.round(Math.min(1, c[0]) * 255) |
    (Math.round(Math.min(1, c[1]) * 255) << 8) |
    (Math.round(Math.min(1, c[2]) * 255) << 16) |
    (255 << 24)) >>>
  0;
const dhPackNormal = (x, y, z) => ((x & 255) | ((y & 255) << 8) | ((z & 255) << 16)) >>> 0;
const DH_NORMALS = {
  up: dhPackNormal(0, 127, 0),
  down: dhPackNormal(0, -127, 0),
  north: dhPackNormal(0, 0, -127),
  south: dhPackNormal(0, 0, 127),
  west: dhPackNormal(-127, 0, 0),
  east: dhPackNormal(127, 0, 0),
};

function dhMeshTile(tile, data, offset) {
  const colors = dhBlockColors(),
    s = tile.size / DH_TILE,
    words = (dh.scratch ??= new ArrayBuffer(DH_MAX_QUADS * 4 * DH_VERTEX_BYTES)),
    f32 = (dh.scratchF32 ??= new Float32Array(words)),
    u32 = (dh.scratchU32 ??= new Uint32Array(words)),
    i32 = (dh.scratchI32 ??= new Int32Array(words));
  let quads = 0,
    minY = Infinity,
    maxY = -Infinity;
  const at = (i, j) => data[offset + (j + 1) * DH_SIDE + (i + 1)];
  const host = tile.host ? dhHostPalette() : null,
    hostWater = host ? new Float32Array(data.buffer, data.byteOffset + (offset + DH_SAMPLES) * 4, DH_SAMPLES) : null,
    kindOf = v => (host ? v >>> 16 : (v >> 11) & 7),
    entryOf = block => host[block] || host[0] || { top: [0x7f7f7f, 2], side: [-Infinity, Infinity, 0x7f7f7f, 2] },
    hostEntry = v => entryOf(v >>> 16);
  const heightOf = v => (v & 0x7ff) - 1024;
  const topOf = v => heightOf(v) + 1;
  const vertex = (o, x, y, z, normal, color, material) => {
    f32[o] = x;
    f32[o + 1] = y;
    f32[o + 2] = z;
    u32[o + 3] = normal;
    u32[o + 4] = color;
    i32[o + 5] = material;
  };
  const quad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, normal, color, material) => {
    if (quads >= DH_MAX_QUADS) return;
    const o = quads * 24;
    vertex(o, ax, ay, az, normal, color, material);
    vertex(o + 6, bx, by, bz, normal, color, material);
    vertex(o + 12, cx, cy, cz, normal, color, material);
    vertex(o + 18, dx, dy, dz, normal, color, material);
    quads++;
  };
  const topColor = value => {
    const surface = DH_SURFACES[(value >> 11) & 7] || 'stone';
    if (surface !== 'grass') return [colors[surface], DH_MATERIAL[surface]];
    const forest = (((value >>> 20) & 15) + 0.5) / 16,
      mixAmount = forest * 0.5;
    return [colors.grass.map((v, i) => v + (colors.leaves[i] - v) * mixAmount), DH_MATERIAL.grass];
  };
  const packedTop = new Map();
  const topPacked = value => {
    if (host) return hostEntry(value).top;
    const key = value & 0xf03800;
    let entry = packedTop.get(key);
    if (!entry) {
      const [color, material] = topColor(value);
      packedTop.set(key, (entry = [dhPackColor(color), material]));
    }
    return entry;
  };
  const segmentCache = new Map();
  const wallSegments = (surface, top) => {
    if (s > 1) {
      let entry = segmentCache.get(surface);
      if (!entry) {
        const color =
          surface === 'grass' ? colors.dirt : surface === 'snowy_grass' ? colors.snowySide : colors[surface];
        segmentCache.set(surface, (entry = [[-Infinity, Infinity, dhPackColor(color), DH_MATERIAL[surface]]]));
      }
      return entry;
    }
    const grassy = surface === 'grass' || surface === 'snowy_grass';
    return [
      [
        top - 1,
        top,
        surface === 'grass' ? colors.grassSide : surface === 'snowy_grass' ? colors.snowySide : colors[surface],
        DH_MATERIAL[surface],
      ],
      ...(grassy ? [[top - 4, top - 1, colors.dirt, DH_MATERIAL.dirt]] : []),
      [-Infinity, grassy ? top - 4 : top - 1, colors.stone, DH_MATERIAL.stone],
    ].map(([low, high, color, material]) => [low, high, dhPackColor(color), material]);
  };
  const sideQuad = (side, x0, z0, x1, z1, y0, y1, packed, material) => {
    if (side === 0) quad(x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, DH_NORMALS.west, packed, material);
    else if (side === 1) quad(x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, DH_NORMALS.east, packed, material);
    else if (side === 2) quad(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, DH_NORMALS.north, packed, material);
    else quad(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, DH_NORMALS.south, packed, material);
  };
  const wall = (side, x0, z0, x1, z1, top, bottom, value) => {
    if (top <= bottom) return;
    const surface = DH_SURFACES[(value >> 11) & 7] || 'stone';
    for (const [low, high, packed, material] of host ? [hostEntry(value).side] : wallSegments(surface, top)) {
      const y0 = Math.max(bottom, low),
        y1 = Math.min(top, high);
      if (y1 > y0) sideQuad(side, x0, z0, x1, z1, y0, y1, packed, material);
    }
  };
  // top faces: runs along x, runs with the same span and key in the next row grow into one rectangle
  const topKey = v =>
    host ? topOf(v) + 1024 + (v >>> 16) * 4096 : (topOf(v) + 1024) | (((v >> 11) & 7) << 12) | ((v >>> 20) << 16);
  let open = new Map();
  const emitTop = rect => {
    const y = topOf(rect.value),
      [color, material] = topPacked(rect.value);
    quad(
      tile.x0 + rect.start * s,
      y,
      tile.z0 + rect.z0 * s,
      tile.x0 + rect.start * s,
      y,
      tile.z0 + rect.z1 * s,
      tile.x0 + rect.end * s,
      y,
      tile.z0 + rect.z1 * s,
      tile.x0 + rect.end * s,
      y,
      tile.z0 + rect.z0 * s,
      DH_NORMALS.up,
      color,
      material,
    );
  };
  for (let j = 0; j < DH_TILE; j++) {
    const next = new Map();
    let run = -1;
    for (let i = 0; i <= DH_TILE; i++) {
      if (run >= 0 && (i === DH_TILE || topKey(at(i, j)) !== topKey(at(run, j)))) {
        const value = at(run, j),
          id = run + ',' + i + ',' + topKey(value),
          rect = open.get(id);
        if (rect) {
          rect.z1 = j + 1;
          open.delete(id);
          next.set(id, rect);
        } else next.set(id, { start: run, end: i, z0: j, z1: j + 1, value });
        run = -1;
      }
      if (i < DH_TILE && run < 0) run = i;
    }
    for (const rect of open.values()) emitTop(rect);
    open = next;
    for (let i = 0; i < DH_TILE; i++) {
      const top = topOf(at(i, j));
      minY = Math.min(minY, top - 2 * s);
      maxY = Math.max(maxY, top);
    }
  }
  for (const rect of open.values()) emitTop(rect);
  // walls of neighbouring cells with the same top, bottom and surface become one long wall
  for (let side = 0; side < 4; side++) {
    const alongX = side >= 2,
      di = side === 0 ? -1 : side === 1 ? 1 : 0,
      dj = side === 2 ? -1 : side === 3 ? 1 : 0;
    for (let a = 0; a < DH_TILE; a++) {
      let start = -1,
        runTop = 0,
        runBottom = 0,
        runValue = 0;
      for (let b = 0; b <= DH_TILE; b++) {
        let top = 0,
          bottom = 0,
          value = 0,
          valid = false;
        if (b < DH_TILE) {
          const i = alongX ? b : a,
            j = alongX ? a : b;
          value = at(i, j);
          top = topOf(value);
          const border = i + di < 0 || i + di >= DH_TILE || j + dj < 0 || j + dj >= DH_TILE,
            neighbor = topOf(at(i + di, j + dj));
          bottom = border ? Math.min(neighbor, top) - 2 * s : neighbor;
          valid = top > bottom;
        }
        const same =
          valid && start >= 0 && top === runTop && bottom === runBottom && kindOf(value) === kindOf(runValue);
        if (start >= 0 && !same) {
          if (alongX)
            wall(
              side,
              tile.x0 + start * s,
              tile.z0 + a * s,
              tile.x0 + b * s,
              tile.z0 + (a + 1) * s,
              runTop,
              runBottom,
              runValue,
            );
          else
            wall(
              side,
              tile.x0 + a * s,
              tile.z0 + start * s,
              tile.x0 + (a + 1) * s,
              tile.z0 + b * s,
              runTop,
              runBottom,
              runValue,
            );
          start = -1;
        }
        if (valid && start < 0) {
          start = b;
          runTop = top;
          runBottom = bottom;
          runValue = value;
        }
      }
    }
  }
  if (host && data.length > offset + DH_SAMPLES * 3 + 1) {
    const startAt = offset + DH_SAMPLES * 2,
      spanAt = offset + DH_SAMPLES * 3 + 1,
      first = (i, j) => data[startAt + (j + 1) * DH_SIDE + (i + 1)],
      last = (i, j) => data[startAt + (j + 1) * DH_SIDE + (i + 2)],
      low = n => (data[spanAt + 2 * n] & 0xffff) - 1024,
      high = n => (data[spanAt + 2 * n] >>> 16) - 1024,
      blockOf = n => data[spanAt + 2 * n + 1];
    const covered = (i, j, y) => {
      if (y < topOf(at(i, j))) return true;
      for (let n = first(i, j), end = last(i, j); n < end; n++) if (low(n) <= y && y < high(n)) return true;
      return false;
    };
    const open = (i, j, y0, y1) => {
      let parts = [[Math.max(y0, topOf(at(i, j))), y1]];
      for (let n = first(i, j), end = last(i, j); n < end && parts.length; n++) {
        const a = low(n),
          b = high(n),
          next = [];
        for (const [p0, p1] of parts) {
          if (b <= p0 || a >= p1) next.push([p0, p1]);
          else {
            if (a > p0) next.push([p0, a]);
            if (b < p1) next.push([b, p1]);
          }
        }
        parts = next;
      }
      return parts.filter(([p0, p1]) => p1 > p0);
    };
    const flat = (up, y, block, start, end, j) => {
      const x0 = tile.x0 + start * s,
        x1 = tile.x0 + end * s,
        z0 = tile.z0 + j * s,
        z1 = z0 + s,
        entry = entryOf(block);
      if (up) quad(x0, y, z0, x0, y, z1, x1, y, z1, x1, y, z0, DH_NORMALS.up, entry.top[0], entry.top[1]);
      else quad(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1, DH_NORMALS.down, entry.side[2], entry.side[3]);
    };
    for (let j = 0; j < DH_TILE; j++) {
      const runs = new Map();
      for (let i = 0; i <= DH_TILE; i++) {
        const here = new Map();
        if (i < DH_TILE)
          for (let n = first(i, j), end = last(i, j); n < end; n++) {
            const a = low(n),
              b = high(n),
              block = blockOf(n);
            minY = Math.min(minY, a);
            maxY = Math.max(maxY, b);
            if (!covered(i, j, b)) here.set((b + 1024) * 2 + 1 + block * 4096, [true, b, block]);
            if (!covered(i, j, a - 1)) here.set((a + 1024) * 2 + block * 4096, [false, a, block]);
          }
        for (const [key, run] of runs)
          if (!here.has(key)) {
            flat(run[0], run[1], run[2], run[3], i, j);
            runs.delete(key);
          }
        for (const [key, face] of here) if (!runs.has(key)) runs.set(key, [...face, i]);
      }
      for (let i = 0; i < DH_TILE; i++)
        for (let n = first(i, j), end = last(i, j); n < end; n++) {
          const entry = entryOf(blockOf(n)),
            x0 = tile.x0 + i * s,
            z0 = tile.z0 + j * s;
          for (let side = 0; side < 4; side++) {
            const ni = i + (side === 0 ? -1 : side === 1 ? 1 : 0),
              nj = j + (side === 2 ? -1 : side === 3 ? 1 : 0);
            for (const [y0, y1] of open(ni, nj, low(n), high(n)))
              sideQuad(side, x0, z0, x0 + s, z0 + s, y0, y1, entry.side[2], entry.side[3]);
          }
        }
    }
  }
  if (!host && tile.level < DH_TREE_LEVELS)
    dhMeshTrees(tile, s, at, heightOf, topOf, colors, quad, (low, high) => {
      minY = Math.min(minY, low);
      maxY = Math.max(maxY, high);
    });
  if (!host && tile.distance < DH_PLANT_DISTANCE)
    dhMeshPlants(tile, s, at, heightOf, topOf, colors, quad, (low, high) => {
      minY = Math.min(minY, low);
      maxY = Math.max(maxY, high);
    });
  const opaqueQuads = quads,
    waterY = RIVER_LEVEL + 0.875,
    waterColor = dhPackColor(colors.water);
  const levelAt = host ? (i, j) => hostWater[(j + 1) * DH_SIDE + (i + 1)] : () => waterY;
  for (let j = 0; j < DH_TILE; j++) {
    const z0 = tile.z0 + j * s,
      z1 = z0 + s;
    let run = -1,
      runY = waterY;
    for (let i = 0; i <= DH_TILE; i++) {
      const wet = i < DH_TILE && (at(i, j) >> 14) & 1,
        y = wet ? levelAt(i, j) : runY;
      if (run >= 0 && (!wet || y !== runY)) {
        const x0 = tile.x0 + run * s,
          x1 = tile.x0 + i * s;
        quad(x0, runY, z0, x0, runY, z1, x1, runY, z1, x1, runY, z0, DH_NORMALS.up, waterColor, DH_MATERIAL.water);
        maxY = Math.max(maxY, runY);
        run = -1;
      }
      if (wet && run < 0) {
        run = i;
        runY = y;
      }
    }
  }
  return {
    bytes: new Uint8Array(words.slice(0, quads * 4 * DH_VERTEX_BYTES)),
    opaqueQuads,
    waterQuads: quads - opaqueQuads,
    minY,
    maxY,
  };
}

function dhWorkerSource() {
  return [
    `const DH_TILE = ${DH_TILE}, DH_SIDE = ${DH_SIDE}, DH_MAX_QUADS = ${DH_MAX_QUADS}, DH_VERTEX_BYTES = ${DH_VERTEX_BYTES}, RIVER_LEVEL = ${RIVER_LEVEL};`,
    `const DH_MATERIAL = ${JSON.stringify(DH_MATERIAL)}, DH_SURFACES = ${JSON.stringify(DH_SURFACES)};`,
    `const DH_TREE_LEVELS = ${DH_TREE_LEVELS}, DH_CHUNK = ${DH_CHUNK}, DH_SPAWN = ${JSON.stringify(DH_SPAWN)};`,
    String(hashNoise),
    String(gradientNoise),
    String(dhMeshTrees),
    String(dhMeshPlants),
    `const DH_PLANT_DISTANCE = ${DH_PLANT_DISTANCE};`,
    `const dhPackColor = ${dhPackColor};`,
    `const DH_NORMALS = ${JSON.stringify(DH_NORMALS)};`,
    'const dh = {};',
    'let workerColors = null, workerPalette = null;',
    'const dhBlockColors = () => workerColors, dhHostPalette = () => workerPalette;',
    String(dhMeshTile),
    `onmessage = ({ data: job }) => {
  if (job.colors) workerColors = job.colors;
  if (job.palette) workerPalette = job.palette;
  const mesh = dhMeshTile(job.tile, job.data, 0);
  postMessage({ id: job.id, buffer: mesh.bytes.buffer, opaqueQuads: mesh.opaqueQuads, waterQuads: mesh.waterQuads, minY: mesh.minY, maxY: mesh.maxY }, [mesh.bytes.buffer]);
};`,
  ].join('\n');
}
function dhWorkers() {
  if (dh.workers !== undefined) return dh.workers;
  dh.workers = null;
  try {
    const url = URL.createObjectURL(new Blob([dhWorkerSource()], { type: 'text/javascript' })),
      count = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
    dh.workers = Array.from({ length: count }, () => {
      const worker = new Worker(url);
      const entry = { worker, busy: 0, colors: null };
      worker.onmessage = ({ data }) => {
        entry.busy--;
        const job = dh.jobs.get(data.id);
        dh.jobs.delete(data.id);
        if (!job || job.generation !== dh.generation) return;
        const { buffer, opaqueQuads, waterQuads, minY, maxY } = data;
        dh.uploadQueue.push({
          tile: job.tile,
          mesh: { bytes: new Uint8Array(buffer), opaqueQuads, waterQuads, minY, maxY },
        });
      };
      worker.onerror = error => {
        console.warn('Distant Horizons mesh worker failed', error.message);
        for (const entry of dh.workers || []) entry.worker.terminate();
        dh.workers = null;
        for (const job of dh.jobs.values()) if (job.tile.state === 'generating') job.tile.state = 'queued';
        dh.queue.unshift(...[...dh.jobs.values()].map(job => job.tile).filter(tile => tile.state === 'queued'));
        dh.jobs.clear();
      };
      return entry;
    });
  } catch (error) {
    dh.workers = null;
  }
  return dh.workers;
}
function dhSendToWorkers() {
  const workers = dhWorkers();
  if (!workers) return false;
  const colors = dhBlockColors(),
    palette = dhHostSource() ? dhHostPalette() : null;
  while (dh.meshQueue.length) {
    const target = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    if (target.busy >= 3) break;
    const { tile, data, offset } = dh.meshQueue.shift();
    if (dh.tiles.get(tile.key) !== tile || tile.state !== 'generating') continue;
    const id = (dh.jobId = (dh.jobId || 0) + 1),
      slice = tile.host ? data : data.slice(offset, offset + DH_SAMPLES);
    dh.jobs.set(id, { tile, generation: dh.generation });
    target.busy++;
    target.worker.postMessage(
      {
        id,
        tile: {
          x0: tile.x0,
          z0: tile.z0,
          size: tile.size,
          level: tile.level,
          distance: tile.distance,
          host: tile.host,
        },
        data: slice,
        colors: target.colors === colors ? null : colors,
        palette: palette && target.palette !== palette ? palette : null,
      },
      [slice.buffer],
    );
    target.colors = colors;
    if (palette) target.palette = palette;
  }
  return true;
}

function dhMeshPlants(tile, s, at, heightOf, topOf, colors, quad, grow) {
  const packed = {};
  const paint = name => (packed[name] ??= dhPackColor(colors[name]));
  const up = DH_NORMALS.up,
    flowers = ['poppy', 'dandelion', 'oxeyeDaisy', 'cornflower'],
    scale = s <= 4 ? 1 : Math.min(3, s / 4);
  const cross = (x, y, z, width, height, color) => {
    const a = x + 0.5 - width / 2,
      b = x + 0.5 + width / 2,
      c = z + 0.5 - width / 2,
      d = z + 0.5 + width / 2,
      top = y + height;
    quad(a, y, c, b, y, d, b, top, d, a, top, c, up, color, DH_MATERIAL.grass);
    quad(b, y, d, a, y, c, a, top, c, b, top, d, up, color, DH_MATERIAL.grass);
    quad(b, y, c, a, y, d, a, top, d, b, top, c, up, color, DH_MATERIAL.grass);
    quad(a, y, d, b, y, c, b, top, c, a, top, d, up, color, DH_MATERIAL.grass);
    grow(y, top);
  };
  for (let j = 0; j < DH_TILE; j++)
    for (let i = 0; i < DH_TILE; i++) {
      const value = at(i, j),
        ground = (value >> 11) & 7,
        desert = (value >> 15) & 1;
      if ((ground !== 0 && !(ground === 1 && desert)) || (value >> 14) & 1) continue;
      const x = tile.x0 + i * s + (s > 1 ? Math.floor(hashNoise(i + tile.x0, j + tile.z0, 0x5a1d) * s) : 0),
        z = tile.z0 + j * s + (s > 1 ? Math.floor(hashNoise(j + tile.z0, i + tile.x0, 0x2b7c) * s) : 0),
        y = s === 1 ? heightOf(value) + 1 : topOf(value),
        chance = hashNoise(x, z, 0x958c);
      if (ground === 1) {
        if (chance < 0.014 * Math.max(1, s)) cross(x, y, z, 0.8 * scale, 0.7 * scale, paint('deadBush'));
        continue;
      }
      if (chance > (0.3 + 0.28 * (0.5 + gradientNoise(x, z, 26, 0x4392))) * Math.min(0.6, 1.2 / s)) continue;
      const kind = hashNoise(x, z, 0x115e),
        forest = ((value >>> 16) & 255) / 255;
      if (kind < 0.055)
        cross(x, y, z, 0.4 * scale, 0.6 * scale, paint(flowers[Math.floor(hashNoise(x, z, 0x715a) * flowers.length)]));
      else if (kind < 0.19) cross(x, y, z, 0.8 * scale, 1.6 * scale, paint('shortGrass'));
      else cross(x, y, z, 0.75 * scale, 0.55 * scale, paint(forest > 0.5 && kind > 0.65 ? 'fern' : 'shortGrass'));
    }
}
function dhMeshTrees(tile, s, at, heightOf, topOf, colors, quad, grow) {
  const box = (x0, y0, z0, x1, y1, z1, color, material, bottom = true) => {
    if (y1 <= y0) return;
    quad(x0, y1, z0, x0, y1, z1, x1, y1, z1, x1, y1, z0, DH_NORMALS.up, color, material);
    if (bottom) quad(x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, DH_NORMALS.down, color, material);
    quad(x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, DH_NORMALS.west, color, material);
    quad(x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, DH_NORMALS.east, color, material);
    quad(x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, DH_NORMALS.north, color, material);
    quad(x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, DH_NORMALS.south, color, material);
    grow(y0, y1);
  };
  const packed = {};
  const paint = name => (packed[name] ??= dhPackColor(colors[name]));
  const chunks = tile.size / DH_CHUNK,
    cx0 = Math.floor(tile.x0 / DH_CHUNK),
    cz0 = Math.floor(tile.z0 / DH_CHUNK);
  for (let cz = cz0; cz < cz0 + chunks; cz++)
    for (let cx = cx0; cx < cx0 + chunks; cx++)
      for (let slot = 0; slot < 4; slot++) {
        const x = cx * DH_CHUNK + (slot % 2) * 8 + 2 + Math.floor(hashNoise(cx, cz, 0x7135 + slot) * 4),
          z = cz * DH_CHUNK + Math.floor(slot / 2) * 8 + 2 + Math.floor(hashNoise(cz, cx, 0x291d + slot) * 4),
          i = Math.floor((x - tile.x0) / s),
          j = Math.floor((z - tile.z0) / s),
          value = at(i, j);
        const ground = (value >> 11) & 7;
        if (ground !== 0 && ground !== 6) continue;
        const height = heightOf(value),
          forest = ((value >>> 16) & 255) / 255;
        if (height > 133 || hashNoise(x, z, 0x4f1bb) > 0.08 + forest * 0.6) continue;
        if (s === 1) {
          let slope = 0;
          for (const [di, dj] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ])
            slope = Math.max(slope, Math.abs(heightOf(at(i + di, j + dj)) - height));
          if (slope > 3) continue;
        }
        if (Math.hypot(x - DH_SPAWN[0], z - DH_SPAWN[1]) < 4) continue;
        const species = height > 106 || ground === 6 ? 'spruce' : hashNoise(x, z, 0x73ed) < 0.23 ? 'birch' : 'oak',
          trunk = (species === 'spruce' ? 8 : species === 'birch' ? 6 : 4) + Math.floor(hashNoise(x, z, 0x93e5) * 3),
          base = s === 1 ? height + 1 : topOf(value),
          crown = base + trunk,
          shade = 0.84 + hashNoise(x, z, 0x6d21) * 0.24,
          leafColor = colors[species + 'Leaves'],
          leaves = dhPackColor(leafColor.map(c => c * shade)),
          under = dhPackColor(leafColor.map(c => c * shade * 0.86)),
          log = paint(species + 'Log');
        const crownLayer = (r, y0, y1, color) => {
          if (r < 2) return box(x - r, y0, z - r, x + r + 1, y1, z + r + 1, color, DH_MATERIAL.leaves);
          box(x - r, y0, z - r + 1, x + r + 1, y1, z + r, color, DH_MATERIAL.leaves);
          box(x - r + 1, y0, z - r, x + r, y1, z - r + 1, color, DH_MATERIAL.leaves);
          box(x - r + 1, y0, z + r, x + r, y1, z + r + 1, color, DH_MATERIAL.leaves);
        };
        if (species === 'spruce') {
          box(x, base - (s > 1 ? s : 0), z, x + 1, base + 3, z + 1, log, DH_MATERIAL.wood, false);
          crownLayer(3, base + 3, crown - 3, under);
          crownLayer(2, crown - 3, crown, leaves);
          crownLayer(1, crown, crown + 2, leaves);
        } else {
          box(x, base - (s > 1 ? s : 0), z, x + 1, crown - 2, z + 1, log, DH_MATERIAL.wood, false);
          crownLayer(2, crown - 2, crown, under);
          crownLayer(1, crown, crown + 2, leaves);
        }
      }
}

function dhSharedBuffers() {
  if (dh.indexBuffer) return;
  const indices = new Uint32Array(DH_MAX_QUADS * 6);
  for (let q = 0; q < DH_MAX_QUADS; q++) indices.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4 + 2, q * 4 + 3, q * 4], q * 6);
  dh.indexBuffer = gl.createBuffer();
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, dh.indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  dh.constantBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, dh.constantBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0.03125, 0.96875, 0, 1, 0, 0, 0, 1]), gl.STATIC_DRAW);
}
const dhTextureMatrices = new Float32Array([...identityMatrix, ...identityMatrix]);
function dhPlainTextureMatrices(program) {
  const both = uniform(program, 'mc_TextureMatrix[0]'),
    lightmap = uniform(program, 'mc_TextureMatrix[1]');
  if (both !== null) gl.uniformMatrix4fv(both, false, dhTextureMatrices);
  else if (lightmap !== null) gl.uniformMatrix4fv(lightmap, false, identityMatrix);
}
function dhUpload(tile, mesh) {
  dhSharedBuffers();
  const vao = gl.createVertexArray(),
    vertexBuffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, dh.indexBuffer);
  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.bytes.length ? mesh.bytes : new Uint8Array(DH_VERTEX_BYTES), gl.STATIC_DRAW);
  gl.vertexAttribLayout(0, vertexBuffer, 'float32x3', DH_VERTEX_BYTES, 0);
  gl.vertexAttribLayout(1, vertexBuffer, 'snorm8x4', DH_VERTEX_BYTES, 12);
  gl.vertexAttribLayout(4, vertexBuffer, 'unorm8x4', DH_VERTEX_BYTES, 16);
  gl.vertexAttribLayout(8, vertexBuffer, 'sint32', DH_VERTEX_BYTES, 20);
  gl.vertexAttribLayout(3, dh.constantBuffer, 'float32x4', 0, 0);
  gl.vertexAttribLayout(2, dh.constantBuffer, 'float32x4', 0, 16);
  gl.bindVertexArray(null);
  const waterBytes = mesh.waterQuads ? mesh.bytes.slice(mesh.opaqueQuads * 4 * DH_VERTEX_BYTES) : null;
  Object.assign(tile, { vao, vertexBuffer, ...mesh, bytes: null, waterBytes, state: 'ready' });
  dh.waterDirty = true;
}
function dhDestroy(tile) {
  if (tile.vao) {
    gl.deleteVertexArray(tile.vao);
    gl.deleteBuffer(tile.vertexBuffer);
  }
  tile.vao = null;
  tile.waterBytes = null;
  tile.state = 'gone';
  dh.waterDirty = true;
}
function dhClear() {
  dh.generation = (dh.generation || 0) + 1;
  for (const tile of dh.tiles.values()) dhDestroy(tile);
  for (const tile of dh.retiring) dhDestroy(tile);
  dh.tiles.clear();
  dh.retiring.clear();
  dh.queue = [];
  dh.meshQueue = [];
  dh.uploadQueue = [];
  dh.jobs = new Map();
  dh.wanted = [];
  dh.centerX = dh.centerZ = NaN;
  dh.colors = null;
  dh.palette = null;
  for (const entry of dh.workers || []) entry.palette = null;
  dh.waterBuilt = 0;
  dh.waterDirty = true;
  dh.stats = { ready: 0, total: 0 };
}

function dhNearChunksPending() {
  const near = key => {
    const comma = key.indexOf(','),
      dx = +key.slice(0, comma) - meshedChunkX,
      dz = +key.slice(comma + 1) - meshedChunkZ;
    return dx * dx + dz * dz <= 64;
  };
  if (meshJob && near(meshJob.key)) return true;
  for (const job of chunkWorkers.jobs.values()) if (near(job.key)) return true;
  for (const job of chunkWorkers.done) if (near(job.key)) return true;
  for (const key of pendingChunkKeys) if (near(key)) return true;
  return false;
}
function dhUpdate(budgetMs = pendingChunkKeys.length || meshJob ? 1.5 : 6) {
  if (!dhActive()) {
    if (dh.tiles.size || dh.retiring.size) dhClear();
    return;
  }
  const source = dhHostSource(),
    revision = source === 'host' ? GB.hooks.distantRevision() : source === 'scene' ? sceneWorldRevision : null;
  if (source !== dh.hostSource || revision !== dh.hostRevision) {
    dhClear();
    dh.hostSource = source;
    dh.hostRevision = revision;
  }
  dhUpdateProjection();
  const eye = dhEye(),
    cx = Math.floor(eye[0] / 64) * 64 + 32,
    cz = Math.floor(eye[2] / 64) * 64 + 32;
  if (cx !== dh.centerX || cz !== dh.centerZ) {
    dh.centerX = cx;
    dh.centerZ = cz;
    const next = new Map();
    for (const want of dhSelectTiles(cx, cz)) {
      const old = dh.tiles.get(want.key);
      next.set(want.key, old || { ...want, host: !!source, state: 'queued' });
    }
    for (const [key, tile] of dh.tiles) if (!next.has(key) && tile.state === 'ready') dh.retiring.add(tile);
    dh.tiles = next;
    dh.queue = [...next.values()].filter(tile => tile.state === 'queued');
    dh.wanted = [...next.values()];
    dh.queueYaw = NaN;
  }
  const yawBucket = Math.round(yaw / (Math.PI / 6));
  if (dh.queue.length && yawBucket !== dh.queueYaw) {
    dh.queueYaw = yawBucket;
    const order = tile => {
      const dx = tile.x0 + tile.size / 2 - eye[0],
        dz = tile.z0 + tile.size / 2 - eye[2],
        center = Math.hypot(dx, dz) || 1;
      const along = (dx * Math.sin(yaw) - dz * Math.cos(yaw)) / center;
      return (tile.distance + 48) * (along < -0.35 ? 4 : along < 0.35 ? 1.6 : 1);
    };
    dh.queue.sort((a, b) => order(a) - order(b));
  }
  const deadline = performance.now() + budgetMs;
  if (!dhSendToWorkers())
    while (dh.meshQueue.length && performance.now() < deadline) {
      const { tile, data, offset } = dh.meshQueue.shift();
      if (dh.tiles.get(tile.key) !== tile || tile.state !== 'generating') continue;
      dhUpload(tile, dhMeshTile(tile, data, offset));
    }
  while (dh.uploadQueue.length && performance.now() < deadline) {
    const { tile, mesh } = dh.uploadQueue.shift();
    if (dh.tiles.get(tile.key) === tile && tile.state === 'generating') dhUpload(tile, mesh);
  }
  const now = performance.now();
  if (!dhNearChunksPending()) dh.waitSince = 0;
  else if (!dh.waitSince) dh.waitSince = now;
  if (
    (!dh.waitSince || now - dh.waitSince > 2500) &&
    !dh.inFlight &&
    dh.queue.length &&
    dh.meshQueue.length < DH_BATCH &&
    dh.uploadQueue.length < DH_BATCH
  ) {
    const batch = dh.queue.splice(0, source ? 2 : DH_BATCH);
    for (const tile of batch) tile.state = 'generating';
    if (dh.waitSince) dh.waitSince = now;
    if (source) dhGenerateHost(batch);
    else dhGenerate(batch);
  }
  let ready = 0;
  for (const tile of dh.wanted) if (tile.state === 'ready') ready++;
  dh.stats = { ready, total: dh.wanted.length };
  if (dh.retiring.size) {
    const pending = dh.wanted.filter(tile => tile.state !== 'ready');
    for (const old of dh.retiring) {
      const covered = !pending.some(
        tile =>
          tile.x0 < old.x0 + old.size &&
          old.x0 < tile.x0 + tile.size &&
          tile.z0 < old.z0 + old.size &&
          old.z0 < tile.z0 + tile.size,
      );
      if (covered) {
        dhDestroy(old);
        dh.retiring.delete(old);
      }
    }
  }
}

function dhLoadedRadius() {
  if (GB.state.active && !sceneVoid()) return RENDER_CHUNK_RADIUS;
  const cx = Math.floor(cameraPosition[0] / CHUNK_SIZE),
    cz = Math.floor(cameraPosition[2] / CHUNK_SIZE),
    key = cx + ',' + cz + ',' + worldChunks.size + ',' + RENDER_CHUNK_RADIUS;
  if (dh.loadedKey === key) return dh.loadedRadius;
  let radius = RENDER_CHUNK_RADIUS;
  for (let r = 0; r <= RENDER_CHUNK_RADIUS && radius === RENDER_CHUNK_RADIUS; r++)
    for (let dz = -r; dz <= r && radius === RENDER_CHUNK_RADIUS; dz++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || dx * dx + dz * dz > r * r + r) continue;
        if (!worldChunks.has(cx + dx + ',' + (cz + dz))) {
          radius = Math.max(0, r - 1);
          break;
        }
      }
  dh.loadedKey = key;
  dh.loadedRadius = radius;
  return radius;
}
function dhFadeFar() {
  const target = Math.min(RENDER_DISTANCE, Math.max(32, dhLoadedRadius() * CHUNK_SIZE) / 0.6),
    now = performance.now(),
    step = Math.min(1, (now - (dh.fadeTime || now)) / 1000);
  dh.fadeTime = now;
  dh.fadeFar = !dh.fadeFar || target < dh.fadeFar ? target : dh.fadeFar + (target - dh.fadeFar) * step;
  return dh.fadeFar;
}
function dhCoveredByChunks(tile) {
  if (tile.maxY === undefined || (GB.state.active && !sceneVoid())) return false;
  const dx = Math.max(Math.abs(tile.x0 - cameraPosition[0]), Math.abs(tile.x0 + tile.size - cameraPosition[0])),
    dz = Math.max(Math.abs(tile.z0 - cameraPosition[2]), Math.abs(tile.z0 + tile.size - cameraPosition[2])),
    dy = Math.max(Math.abs(tile.minY - cameraPosition[1]), Math.abs(tile.maxY - cameraPosition[1]));
  if (!(Math.max(Math.hypot(dx, dz), dy) < RENDER_DISTANCE * 0.6)) return false;
  const x0 = Math.floor(tile.x0 / CHUNK_SIZE),
    z0 = Math.floor(tile.z0 / CHUNK_SIZE),
    x1 = Math.ceil((tile.x0 + tile.size) / CHUNK_SIZE),
    z1 = Math.ceil((tile.z0 + tile.size) / CHUNK_SIZE);
  for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) if (!worldChunks.has(x + ',' + z)) return false;
  return true;
}
function dhVisibleTiles() {
  const list = [];
  const visible = tile =>
    !dh.frustum.some(
      p =>
        p[0] * (p[0] >= 0 ? tile.x0 + tile.size : tile.x0) +
          p[1] * (p[1] >= 0 ? tile.maxY : tile.minY) +
          p[2] * (p[2] >= 0 ? tile.z0 + tile.size : tile.z0) +
          p[3] <
        0,
    );
  const stamp =
    worldChunks.size +
    ',' +
    meshedChunkX +
    ',' +
    meshedChunkZ +
    ',' +
    Math.round(cameraPosition[1] / 16) +
    ',' +
    dh.stats.ready;
  if (dh.coverStamp !== stamp) {
    dh.coverStamp = stamp;
    for (const tile of dh.wanted) tile.covered = dhCoveredByChunks(tile);
    dh.waterDirty = true;
  }
  for (const tile of dh.wanted) if (tile.state === 'ready' && !tile.covered && visible(tile)) list.push(tile);
  for (const tile of dh.retiring) if (tile.vao && visible(tile)) list.push(tile);
  return list;
}
function dhEnsureDepth() {
  const size = width + 'x' + height;
  if (dh.depthSize === size && dh.depth) return;
  if (dh.depth) gl.deleteRenderbuffer?.(dh.depth);
  for (const texture of dh.depthTextures) gl.deleteTexture(texture);
  dh.depth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, dh.depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
  dh.depthTextures = [createDepthTexture(width, height), createDepthTexture(width, height)];
  dh.depthSize = size;
  clearDepthSnapshots(dh.depthTextures, width, height, depthCopyFramebuffer);
}
function dhDepthTexture(name) {
  if (!dhActive() || !dh.depthTextures.length) return null;
  return name === 'dhDepthTex1' ? dh.depthTextures[1] : dh.depthTextures[0];
}
function dhAttach(targets, textures) {
  attachColorTargets(targets, textures, true);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, dh.depth);
}
function dhDetach() {
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, sceneDepthAttachment);
}

function renderDistantTerrain(eye, now) {
  if (!dhActive()) return;
  dhEnsureDepth();
  const program = gbufferPrograms.get('dh_terrain'),
    targets = activePassTargets.dh_terrain || [0];
  dhAttach(targets, colortexCurrent);
  gl.viewport(0, 0, width, height);
  gl.depthMask(true);
  gl.clearBufferfv(gl.DEPTH, 0, new Float32Array([1]));
  const tiles = dhVisibleTiles();
  if (tiles.length) {
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.disable(gl.BLEND);
    applyPackBlend('dh_terrain', targets);
    gl.useProgram(program);
    setUniforms(program, dhViewMatrix(), dh.projection, eye, now);
    dhPlainTextureMatrices(program);
    u1f(program, 'far', dhFadeFar());
    for (const tile of tiles) {
      if (!tile.opaqueQuads) continue;
      gl.bindVertexArray(tile.vao);
      gl.drawElements(gl.TRIANGLES, tile.opaqueQuads * 6, gl.UNSIGNED_INT, 0);
    }
  }
  copyDepthSnapshots(framebuffer, depthCopyFramebuffer, dh.depthTextures, width, height);
  dhDetach();
  inspectorCapture('dh_terrain');
}
function dhWaterMesh() {
  const now = performance.now();
  if (!dh.waterDirty || now - (dh.waterBuilt || 0) < 250) return dh.water;
  dh.waterDirty = false;
  dh.waterBuilt = now;
  const parts = [];
  let quads = 0;
  for (const tile of dh.wanted)
    if (tile.state === 'ready' && !tile.covered && tile.waterBytes) parts.push(tile.waterBytes);
  for (const tile of dh.retiring) if (tile.waterBytes) parts.push(tile.waterBytes);
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  quads = bytes.length / (4 * DH_VERTEX_BYTES);
  const water = (dh.water ??= { vao: null, vertexBuffer: null, indexBuffer: null, capacity: 0, quads: 0 });
  water.quads = quads;
  if (!quads) return water;
  dhSharedBuffers();
  if (!water.vao) {
    water.vao = gl.createVertexArray();
    water.vertexBuffer = gl.createBuffer();
    water.indexBuffer = gl.createBuffer();
  }
  gl.bindVertexArray(water.vao);
  if (quads > water.capacity) {
    water.capacity = Math.max(1024, 2 ** Math.ceil(Math.log2(quads)));
    const indices = new Uint32Array(water.capacity * 6);
    for (let q = 0; q < water.capacity; q++)
      indices.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4 + 2, q * 4 + 3, q * 4], q * 6);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, water.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  } else gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, water.indexBuffer);
  gl.bindBuffer(gl.ARRAY_BUFFER, water.vertexBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
  gl.vertexAttribLayout(0, water.vertexBuffer, 'float32x3', DH_VERTEX_BYTES, 0);
  gl.vertexAttribLayout(1, water.vertexBuffer, 'snorm8x4', DH_VERTEX_BYTES, 12);
  gl.vertexAttribLayout(4, water.vertexBuffer, 'unorm8x4', DH_VERTEX_BYTES, 16);
  gl.vertexAttribLayout(8, water.vertexBuffer, 'sint32', DH_VERTEX_BYTES, 20);
  gl.vertexAttribLayout(3, dh.constantBuffer, 'float32x4', 0, 0);
  gl.vertexAttribLayout(2, dh.constantBuffer, 'float32x4', 0, 16);
  gl.bindVertexArray(null);
  return water;
}
function renderDistantWater(eye, now) {
  if (!dhActive() || !dh.depth) return;
  const water = dhWaterMesh();
  if (!water?.quads) return;
  const resolved = gbufferPrograms.has('dh_water') ? 'dh_water' : 'dh_terrain',
    program = gbufferPrograms.get(resolved),
    targets = activePassTargets[resolved] || [0];
  riverReadFramebuffer ??= gl.createFramebuffer();
  riverWriteFramebuffer ??= gl.createFramebuffer();
  for (const target of targets) riverCopy(colortexCurrent[target], riverScratchFor(target));
  dhAttach(targets, riverScratch);
  gl.viewport(0, 0, width, height);
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  gl.enable(gl.BLEND);
  gl.blendEquation(gl.FUNC_ADD);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  applyPackBlend(resolved, targets);
  gl.useProgram(program);
  setUniforms(program, dhViewMatrix(), dh.projection, eye, now);
  dhPlainTextureMatrices(program);
  u1f(program, 'far', dhFadeFar());
  gl.bindVertexArray(water.vao);
  gl.drawElements(gl.TRIANGLES, water.quads * 6, gl.UNSIGNED_INT, 0);
  gl.disable(gl.BLEND);
  copyDepthSnapshots(framebuffer, depthCopyFramebuffer, [dh.depthTextures[0]], width, height);
  dhDetach();
  for (const target of targets) riverCopy(riverScratch[target], colortexCurrent[target]);
  inspectorCapture('dh_water');
}

const distantHorizonsControl = {
  get supported() {
    return dhSupported;
  },
  get enabled() {
    return dhEnabled;
  },
  get chunks() {
    return DH_CHUNKS;
  },
  get progress() {
    return { ...dh.stats };
  },
  async set(on) {
    on = !!on;
    if (on === dhEnabled) return dhEnabled;
    if (on && !dhSupported) return false;
    dhEnabled = on;
    try {
      localStorage.setItem('gbufferd.distantHorizons', on ? '1' : '0');
    } catch {}
    dhApplyMacro();
    dhClear();
    announce('distantHorizons', on);
    if (packSettings?.zip)
      await loadZipData(packSettings.zip, packSettings.label, {
        profile: packSettings.profile,
        values: { ...packSettings.values },
      });
    return dhEnabled;
  },
};
function dhApplyMacro() {
  if (dhEnabled && dhSupported) GLSL_ENGINE_MACROS.DISTANT_HORIZONS = '';
  else delete GLSL_ENGINE_MACROS.DISTANT_HORIZONS;
}
function dhNoticePack(paths) {
  dhSupported = paths.some(path => /^shaders\/(?:world0\/)?dh_terrain\.(?:vsh|fsh)$/.test(path));
  dhApplyMacro();
  dhClear();
  announce('distantHorizons', dhEnabled && dhSupported);
  return paths;
}
