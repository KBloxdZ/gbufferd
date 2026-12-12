function hashNoise(x, z, seed = 0) {
  let value = Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495) ^ seed;
  value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
  value = Math.imul(value ^ (value >>> 12), 0x297a2d39);
  return ((value ^ (value >>> 15)) >>> 0) / 4294967295;
}

function valueNoise(x, z, scale, seed) {
  const sx = x / scale,
    sz = z / scale,
    x0 = Math.floor(sx),
    z0 = Math.floor(sz),
    fx = sx - x0,
    fz = sz - z0;
  const tx = fx * fx * (3 - 2 * fx),
    tz = fz * fz * (3 - 2 * fz),
    mix = (a, b, t) => a + (b - a) * t;
  const a = mix(hashNoise(x0, z0, seed), hashNoise(x0 + 1, z0, seed), tx);
  const b = mix(hashNoise(x0, z0 + 1, seed), hashNoise(x0 + 1, z0 + 1, seed), tx);
  return mix(a, b, tz) * 2 - 1;
}

const smoothRange = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function gradientNoise(x, z, scale, seed) {
  x /= scale;
  z /= scale;
  const ix = Math.floor(x),
    iz = Math.floor(z),
    fx = x - ix,
    fz = z - iz;
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10),
    mix = (a, b, t) => a + (b - a) * t;
  const gradient = (dx, dz, ox, oz) => {
    const h = Math.floor(hashNoise(ix + ox, iz + oz, seed) * 8) & 7;
    return h < 4 ? (h & 1 ? -dx : dx) + (h & 2 ? -dz : dz) : h === 4 ? dx : h === 5 ? -dx : h === 6 ? dz : -dz;
  };
  return mix(
    mix(gradient(fx, fz, 0, 0), gradient(fx - 1, fz, 1, 0), fade(fx)),
    mix(gradient(fx, fz - 1, 0, 1), gradient(fx - 1, fz - 1, 1, 1), fade(fx)),
    fade(fz),
  );
}
function fractalNoise(x, z, scale, seed, octaves = 4) {
  let value = 0,
    amplitude = 1,
    total = 0;
  for (let octave = 0; octave < octaves; octave++) {
    value += gradientNoise(x, z, scale, seed + octave * 7919) * amplitude;
    total += amplitude;
    scale *= 0.49;
    amplitude *= 0.5;
  }
  return value / total;
}
const RIVER_LEVEL = WORLD_Y_OFFSET + 4;
function riverColumn(x, z) {
  const bend = 70 + Math.sin(z / 83) * 23 + gradientNoise(z, 17, 125, 0x481a) * 32;
  const main = Math.abs(((((x - bend + 160) % 320) + 320) % 320) - 160);
  const branch = Math.abs(z - (145 + Math.sin(x / 97) * 26 + gradientNoise(x, 39, 160, 0x394a) * 24));
  const width = 11 + 5 * (0.5 + 0.5 * gradientNoise(x, z, 100, 0x171a));
  return { distance: Math.min(main, branch), width };
}
function terrainHeight(x, z) {
  if (sceneVoid()) return sceneHeight(x, z);
  const wx = x + gradientNoise(x + 913, z - 247, 190, 0x154a) * 45;
  const wz = z + gradientNoise(x - 531, z + 821, 190, 0x648e) * 45;
  const continents = fractalNoise(wx, wz, 330, 0x51f15e, 3);
  const mountainRegion = smoothRange(0.4, 0.71, 0.5 + 0.5 * gradientNoise(wx + 177, wz - 263, 240, 0x912fe));
  const ridge = 1 - Math.abs(fractalNoise(wx - 311, wz + 167, 98, 0x1977a5, 4) * 1.65);
  const erosion = 0.68 + 0.32 * (0.5 + 0.5 * fractalNoise(wx, wz, 55, 0x64e8, 3));
  const mountains = mountainRegion * (30 + 92 * Math.pow(Math.max(0, ridge), 2.5)) * erosion;
  const foothills = fractalNoise(wx, wz, 72, 0x5148, 4) * 13;
  const natural =
    WORLD_Y_OFFSET + 9 + continents * 25 + foothills + mountains + gradientNoise(x, z, 12, 0x6d2b79) * 1.8;
  const river = riverColumn(x, z),
    bed = RIVER_LEVEL - 6 + 7 * smoothRange(0, river.width + 2, river.distance);
  const bank = smoothRange(river.width + 2, river.width + 42, river.distance);
  return Math.floor(bed * (1 - bank) + natural * bank);
}
function biomeAt(x, z) {
  const away = smoothRange(300, 560, Math.hypot(x - SPAWN_X, z - SPAWN_Z));
  if (away <= 0) return 0;
  const t = (fractalNoise(x + 2711, z - 1913, 1400, 0x3b10e, 2) + gradientNoise(x, z, 19, 0x5e3a) * 0.05) * away;
  return t > 0.17 ? 1 : t < -0.17 ? 2 : 0;
}
function terrainColumn(x, z, height = terrainHeight(x, z), slope = 0) {
  if (sceneVoid())
    return {
      height,
      slope,
      forest: 0,
      surface: height > SCENE_VOID_HEIGHT ? 'grass' : 'void',
      water: false,
      alpine: false,
      scene: true,
      dirtDepth: sceneWorldNow()?.dirtDepth ?? 3,
    };
  const forest = smoothRange(-0.25, 0.4, fractalNoise(x + 600, z - 120, 95, 0x294df, 3)),
    found = biomeAt(x, z),
    biome = found === 1 && height > 92 + gradientNoise(x, z, 34, 0x41d7) * 8 ? 0 : found;
  const snowLine = 142 + gradientNoise(x, z, 42, 0x2857) * 12;
  const exposed = height > 112 && (slope >= 3 || height > 132 + gradientNoise(x, z, 28, 0x72f1) * 10);
  const river = riverColumn(x, z),
    water = height < RIVER_LEVEL && river.distance < river.width + 2;
  const shore = river.distance < river.width + 3;
  const surface = shore
    ? fractalNoise(x, z, 14, 0x28a, 2) > 0.06
      ? 'gravel'
      : 'sand'
    : biome === 1
      ? exposed
        ? 'sandstone'
        : 'sand'
      : height > snowLine && slope < 6
        ? 'snow'
        : exposed
          ? 'stone'
          : biome === 2
            ? 'snowy_grass'
            : 'grass';
  return { height, slope, forest, surface, water, ice: water && biome === 2, biome, alpine: height > 106 };
}
function buildTreeBlocks(centerChunkX, centerChunkZ, radius = 1, columnAt) {
  const blocks = new Map(),
    key = (x, y, z) => `${x},${y},${z}`;
  const putLeaf = (x, y, z, type) => {
    const k = key(x, y, z);
    if (!blocks.has(k)) blocks.set(k, type);
  };
  for (let cz = centerChunkZ - radius; cz <= centerChunkZ + radius; cz++)
    for (let cx = centerChunkX - radius; cx <= centerChunkX + radius; cx++)
      for (let slot = 0; slot < 4; slot++) {
        const x = cx * CHUNK_SIZE + (slot % 2) * 8 + 2 + Math.floor(hashNoise(cx, cz, 0x7135 + slot) * 4);
        const z = cz * CHUNK_SIZE + Math.floor(slot / 2) * 8 + 2 + Math.floor(hashNoise(cz, cx, 0x291d + slot) * 4);
        const col = columnAt(x, z);
        if (col.biome === 1 && col.surface === 'sand' && !col.scene && col.slope <= 1) {
          if (hashNoise(x, z, 0x4f1bb) > 0.24 || Math.hypot(x - SPAWN_X, z - SPAWN_Z) < 4) continue;
          const tall = 1 + Math.floor(hashNoise(x, z, 0x93e5) * 3);
          for (let y = 1; y <= tall; y++) blocks.set(key(x, col.height + y, z), 'cactus');
          continue;
        }
        if (
          (col.surface !== 'grass' && col.surface !== 'snowy_grass') ||
          col.scene ||
          col.height > 133 ||
          col.slope > 3 ||
          hashNoise(x, z, 0x4f1bb) > 0.08 + col.forest * 0.6
        )
          continue;
        if (Math.hypot(x - SPAWN_X, z - SPAWN_Z) < 4) continue;
        const species = col.alpine || col.biome === 2 ? 'spruce' : hashNoise(x, z, 0x73ed) < 0.23 ? 'birch' : 'oak';
        const trunkHeight =
          (species === 'spruce' ? 8 : species === 'birch' ? 6 : 4) + Math.floor(hashNoise(x, z, 0x93e5) * 3);
        const base = col.height + 1,
          crown = base + trunkHeight,
          leaf = species + '_leaves';
        if (species === 'spruce') {
          for (let y = base + 3; y <= crown + 1; y++) {
            const fromTop = crown + 1 - y,
              r = fromTop === 0 ? 0 : Math.min(3, Math.floor(fromTop * 0.42) + (fromTop % 2));
            for (let dz = -r; dz <= r; dz++)
              for (let dx = -r; dx <= r; dx++)
                if (Math.abs(dx) + Math.abs(dz) <= r + Math.max(0, r - 1)) putLeaf(x + dx, y, z + dz, leaf);
          }
        } else {
          for (let dy = -2; dy <= 1; dy++) {
            const r = dy >= 0 ? 1 : 2;
            for (let dz = -r; dz <= r; dz++)
              for (let dx = -r; dx <= r; dx++) {
                if (
                  Math.abs(dx) === r &&
                  Math.abs(dz) === r &&
                  (dy === 1 || hashNoise(x + dx, z + dz, dy + 531) > 0.45)
                )
                  continue;
                putLeaf(x + dx, crown + dy, z + dz, leaf);
              }
          }
        }
        for (let y = 0; y < trunkHeight; y++) blocks.set(key(x, base + y, z), species + '_log');
      }
  for (const position of blocks.keys()) if (removedBlocks.has(position)) blocks.delete(position);
  return blocks;
}
const AO_LEVELS = [1, 0.8, 0.6, 0.4];
const FACE_SLOTS = { top: 0, bottom: 1, north: 2, south: 3, west: 4, east: 5 };
const worldHeightCache = new Map(),
  worldColumnCache = new Map();
function createChunkMesh(chunkX, chunkZ) {
  const steps = createChunkMeshSteps(chunkX, chunkZ);
  let step;
  do {
    step = steps.next();
  } while (!step.done);
  return step.value;
}
function* createChunkMeshSteps(chunkX, chunkZ) {
  if (GB.state.active) return yield* GB.hooks.meshSteps(chunkX, chunkZ);
  if (!(window.wgpuDimension === 'overworld')) return yield* createNetherChunkMeshSteps(chunkX, chunkZ);
  return uploadChunkMeshData(yield* createChunkMeshDataSteps(chunkX, chunkZ));
}
function* createChunkMeshDataSteps(chunkX, chunkZ) {
  let vertices = new Float32Array(35 * 4096),
    vertexFloats = 0;
  const indices = [],
    cutoutIndices = [],
    plantIndices = [],
    stride = 35,
    key = (x, y, z) => `${x},${y},${z}`,
    emittedFaces = new Set(),
    plants = new Set();
  const minX = chunkX * CHUNK_SIZE,
    maxX = minX + CHUNK_SIZE - 1,
    minZ = chunkZ * CHUNK_SIZE,
    maxZ = minZ + CHUNK_SIZE - 1;
  if (worldHeightCache.size > 200000) {
    worldHeightCache.clear();
    worldColumnCache.clear();
  }
  const heights = worldHeightCache,
    columns = worldColumnCache,
    lighting = new Map();
  // string keys were most of the meshing time, everything near this chunk gets a number key instead
  const localKey = (x, y, z) => {
    const lx = x - minX + 16,
      lz = z - minZ + 16;
    return lx >= 0 && lx < 48 && lz >= 0 && lz < 48 && y >= -512 && y < 512
      ? (lx * 48 + lz) * 1024 + y + 512
      : key(x, y, z);
  };
  const localColumn = (x, z) => {
    const lx = x - minX + 16,
      lz = z - minZ + 16;
    return lx >= 0 && lx < 48 && lz >= 0 && lz < 48 ? lx * 48 + lz : -1;
  };
  const localHeights = new Float64Array(48 * 48).fill(NaN),
    localColumns = new Array(48 * 48);
  const heightAt = (x, z) => {
    const slot = localColumn(x, z);
    if (slot >= 0 && localHeights[slot] === localHeights[slot]) return localHeights[slot];
    const k = x + ',' + z;
    let height = heights.get(k);
    if (height === undefined) heights.set(k, (height = terrainHeight(x, z)));
    if (slot >= 0) localHeights[slot] = height;
    return height;
  };
  const columnAt = (x, z) => {
    const slot = localColumn(x, z);
    if (slot >= 0 && localColumns[slot]) return localColumns[slot];
    const column = globalColumnAt(x, z);
    if (slot >= 0) localColumns[slot] = column;
    return column;
  };
  const globalColumnAt = (x, z) => {
    const k = x + ',' + z;
    if (!columns.has(k)) {
      const height = heightAt(x, z),
        slope = Math.max(
          ...[
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ].map(([dx, dz]) => Math.abs(height - heightAt(x + dx, z + dz))),
        );
      columns.set(k, terrainColumn(x, z, height, slope));
    }
    return columns.get(k);
  };
  const treeBlocks = buildTreeBlocks(chunkX, chunkZ, 1, columnAt),
    treeColumns = new Map(),
    nearBlockLight = blockLightNearChunk(chunkX, chunkZ),
    nearSkyEdit = skyRegionNearChunk(chunkX, chunkZ);
  const treeLocal = new Map(),
    placedLocal = new Map(),
    removedLocal = new Set();
  const parseKey = position => position.split(',').map(Number);
  for (let cz = chunkZ - 1; cz <= chunkZ + 1; cz++)
    for (let cx = chunkX - 1; cx <= chunkX + 1; cx++) {
      for (const position of placedByChunk.get(cx + ',' + cz) || []) {
        const type = placedBlocks.get(position);
        if (type) placedLocal.set(localKey(...parseKey(position)), type);
      }
      for (const position of removedByChunk.get(cx + ',' + cz) || [])
        if (removedBlocks.has(position)) removedLocal.add(localKey(...parseKey(position)));
    }
  const endFrames = window.wgpuEndFrames?.size ? window.wgpuEndFrames : null,
    endLocal = new Set();
  if (endFrames) for (const frameKey of endFrames.keys()) endLocal.add(localKey(...parseKey(frameKey)));
  for (const [position, type] of treeBlocks) {
    treeLocal.set(localKey(...parseKey(position)), type);
    const first = position.indexOf(','),
      last = position.lastIndexOf(','),
      column = position.slice(0, first) + position.slice(last),
      list = treeColumns.get(column);
    const entry = [+position.slice(first + 1, last), type.endsWith('_leaves') ? 1 : 2];
    if (list) list.push(entry);
    else treeColumns.set(column, [entry]);
  }
  yield;
  const atlas = (name, u, v) => {
    const [column, row] = ATLAS_SLOTS[name];
    return [
      (column * ATLAS_CELL + ATLAS_PADDING + u * 16) / ATLAS_WIDTH,
      (row * ATLAS_CELL + ATLAS_PADDING + (1 - v) * 16) / ATLAS_HEIGHT,
    ];
  };
  const atlasMid = name => atlas(name, 0.5, 0.5);
  const grassTint = [145 / 255, 189 / 255, 89 / 255, 1],
    oakTint = [119 / 255, 171 / 255, 47 / 255, 1],
    birchTint = [128 / 255, 167 / 255, 85 / 255, 1],
    spruceTint = [97 / 255, 153 / 255, 97 / 255, 1],
    white = [1, 1, 1, 1];
  const faceInfo = (type, face) => {
    if (type === 'obsidian') return ['obsidian', netherMaterial('obsidian'), white];
    if (type === 'grass')
      return face === 'top'
        ? ['grass_top', packBlockId('grass', 10132), grassTint]
        : face === 'bottom'
          ? ['dirt', packBlockId('dirt', 10128), white]
          : ['grass_side', packBlockId('grass', 10132), white];
    if (type === 'snowy_grass')
      return face === 'top'
        ? ['snow', packBlockId('snowy_grass', 10380), white]
        : face === 'bottom'
          ? ['dirt', packBlockId('dirt', 10128), white]
          : ['grass_block_snow', packBlockId('snowy_grass', 10380), white];
    if (type === 'sandstone' || type === 'cactus')
      return [
        face === 'top'
          ? type + '_top'
          : face === 'bottom'
            ? type + '_bottom'
            : type === 'cactus'
              ? 'cactus_side'
              : type,
        packBlockId(type, type === 'cactus' ? 10009 : 10232),
        white,
      ];
    if (type === 'ice') return ['ice', packBlockId('ice', 10080), white];
    if (type === 'dirt') return ['dirt', packBlockId('dirt', 10128), white];
    if (type === 'stone') return ['stone', packBlockId('stone', 10080), white];
    if (type === 'sand') return [type, packBlockId('sand', 10232), white];
    if (type === 'gravel') return [type, packBlockId('gravel', 10724), white];
    if (type === 'snow') return ['snow', packBlockId('snow', 10380), white];
    if (type === 'white_concrete') return ['white_concrete', packBlockId('white_concrete', 10460), white];
    if (type === 'glowstone') return ['glowstone', packBlockId('glowstone', 10412), white];
    if (type === 'sea_lantern') return ['sea_lantern', packBlockId('sea_lantern', 10448), white];
    if (type === 'gold_block') return ['gold_block', packBlockId('gold_block', 10312), white];
    if (type.endsWith('_log'))
      return [
        face === 'top' || face === 'bottom' ? type + '_top' : type,
        packBlockId(type, type === 'spruce_log' ? 10168 : type === 'birch_log' ? 10176 : 10160),
        white,
      ];
    return [
      type,
      packBlockId(type, 10009),
      type === 'spruce_leaves' ? spruceTint : type === 'birch_leaves' ? birchTint : oakTint,
    ];
  };
  const terrainType = (x, y, z) => {
    const col = columnAt(x, z);
    if (y > col.height) return null;
    if (y === col.height) return col.surface;
    const depth = col.height - y;
    if (col.surface === 'grass' || col.surface === 'snowy_grass')
      return depth <= (col.dirtDepth ?? 3) ? 'dirt' : 'stone';
    if (col.biome === 1 && (col.surface === 'sand' || col.surface === 'sandstone'))
      return depth <= 3 && col.surface === 'sand' ? 'sand' : depth <= 8 ? 'sandstone' : 'stone';
    return 'stone';
  };
  const blockTypes = new Map();
  const blockTypeAt = (x, y, z) => {
    const k = localKey(x, y, z);
    let type = blockTypes.get(k);
    if (type === undefined) {
      type = placedLocal.get(k) || (removedLocal.has(k) ? null : treeLocal.get(k) || terrainType(x, y, z));
      blockTypes.set(k, type);
    }
    return type;
  };
  const isLeaf = type => type && type.endsWith('_leaves');
  const isAoOccluder = (x, y, z) => {
    const type = blockTypeAt(x, y, z);
    return type !== null && !isLeaf(type);
  };
  const vertexAo = (x, y, z, n, p) => {
    const ox = x + n[0],
      oy = y + n[1],
      oz = z + n[2];
    let first = -1,
      second = -1;
    for (let axis = 0; axis < 3; axis++)
      if (n[axis] === 0) {
        if (first < 0) first = axis;
        else second = axis;
      }
    const along = axis => (p[axis] < (axis === 0 ? x : axis === 1 ? y : z) + 0.5 ? -1 : 1);
    const a = along(first),
      b = second < 0 ? 0 : along(second);
    const ax = first === 0 ? a : 0,
      ay = first === 1 ? a : 0,
      az = first === 2 ? a : 0,
      bx = second === 0 ? b : 0,
      by = second === 1 ? b : 0,
      bz = second === 2 ? b : 0;
    const sideA = isAoOccluder(ox + ax, oy + ay, oz + az),
      sideB = isAoOccluder(ox + bx, oy + by, oz + bz);
    if (sideA && sideB) return 0.4;
    const corner = isAoOccluder(ox + ax + bx, oy + ay + by, oz + az + bz);
    return AO_LEVELS[Number(sideA) + Number(sideB) + Number(corner)];
  };
  const skylight = (x, y, z) => {
    const k = localKey(x, y, z);
    if (lighting.has(k)) return lighting.get(k);
    let level = 15;
    const trees = treeColumns.get(x + ',' + z);
    if (trees) for (const [treeY, weight] of trees) if (treeY >= y && treeY <= y + 12) level -= weight;
    level = Math.max(9, level);
    if (columnAt(x, z).water && y <= RIVER_LEVEL) level = Math.max(0, Math.min(level, 15 - (RIVER_LEVEL - y)));
    const value = level * 16 + 8;
    lighting.set(k, value);
    return value;
  };
  const smoothBlockLight = (p, n, material, center) => {
    if (isEmissiveMaterial(material)) return 248;
    if (!engineBlockLight || !nearBlockLight) return 8;
    const axis = n.findIndex(value => Math.abs(value) > 0.99);
    if (axis < 0) {
      const base = p.map(value => Math.floor(value - 0.5)),
        f = p.map((value, i) => value - 0.5 - base[i]);
      let value = 0;
      for (let x = 0; x < 2; x++)
        for (let y = 0; y < 2; y++)
          for (let z = 0; z < 2; z++)
            value +=
              (blockLightLevels.get(key(base[0] + x, base[1] + y, base[2] + z)) || 0) *
              (x ? f[0] : 1 - f[0]) *
              (y ? f[1] : 1 - f[1]) *
              (z ? f[2] : 1 - f[2]);
      return 8 + 16 * value;
    }
    const tangent = [0, 1, 2].filter(i => i !== axis),
      cell = p.map(Math.floor);
    cell[axis] = Math.floor(p[axis] + n[axis] * 0.01);
    const levels = [];
    for (let a = 0; a < 2; a++)
      for (let b = 0; b < 2; b++) {
        const sample = [...cell];
        sample[tangent[0]] -= a;
        sample[tangent[1]] -= b;
        levels.push(blockLightLevels.get(key(...sample)) || 0);
      }
    const fill = Math.max(...levels);
    return 8 + 4 * levels.reduce((sum, level) => sum + (level || fill), 0);
  };
  const localSkyLightAt = (x, y, z) => {
    const k = localKey(x, y, z),
      column = columnAt(x, z);
    if (endLocal.has(k) || placedLocal.has(k) || (!removedLocal.has(k) && (y <= column.height || treeLocal.has(k))))
      return null;
    return Math.min(
      column.water && y <= RIVER_LEVEL ? Math.max(0, 15 - (RIVER_LEVEL - y)) : 15,
      y > column.height ? 15 : 0,
    );
  };
  const regionSkyLightAt = (x, y, z) => {
    const local = localSkyLightAt(x, y, z);
    if (local === null || !skyRegion.has(skyCellKey(x, y, z))) return local;
    const column = columnAt(x, z);
    return Math.min(
      column.water && y <= RIVER_LEVEL ? Math.max(0, 15 - (RIVER_LEVEL - y)) : 15,
      y >= skyColumnOpen(x, z) ? 15 : skyLightLevels.get(key(x, y, z)) || 0,
    );
  };
  const smoothSkyLight = (p, n, fallback, center) => {
    if (!skyRegion.size) return fallback;
    const lookup = nearSkyEdit ? regionSkyLightAt : localSkyLightAt;
    const axis = Math.abs(n[0]) > 0.99 ? 0 : Math.abs(n[1]) > 0.99 ? 1 : Math.abs(n[2]) > 0.99 ? 2 : -1;
    if (axis < 0) {
      const level = lookup(Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2]));
      return level === null ? fallback : Math.min(fallback, 8 + 16 * level);
    }
    const t0 = axis === 0 ? 1 : 0,
      t1 = axis === 2 ? 1 : 2;
    const cell = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
    cell[axis] = Math.floor(p[axis] + n[axis] * 0.01);
    const keep0 = Math.abs(p[t0] - Math.round(p[t0])) > 0.001,
      keep1 = Math.abs(p[t1] - Math.round(p[t1])) > 0.001;
    let l00 = 0,
      l01 = 0,
      l10 = 0,
      l11 = 0;
    for (let a = 0; a < 2; a++)
      for (let b = 0; b < 2; b++) {
        const sample0 = keep0 ? cell[t0] : cell[t0] - a,
          sample1 = keep1 ? cell[t1] : cell[t1] - b;
        const sx = axis === 0 ? cell[0] : t0 === 0 ? sample0 : sample1,
          sy = axis === 1 ? cell[1] : t0 === 1 ? sample0 : sample1,
          sz = axis === 2 ? cell[2] : sample1;
        const level = lookup(sx, sy, sz) ?? 0;
        if (a) b ? (l11 = level) : (l10 = level);
        else b ? (l01 = level) : (l00 = level);
      }
    const fill = Math.max(l00, l01, l10, l11);
    const level = ((l00 || fill) + (l01 || fill) + (l10 || fill) + (l11 || fill)) / 4;
    return Math.min(fallback, 8 + 16 * level);
  };
  let vertexRenderType = -1;
  const pushVertex = (p, n, uv, mid, material, color, tangent, center, light) => {
    if (vertexFloats + stride > vertices.length) {
      const grown = new Float32Array(vertices.length * 2);
      grown.set(vertices);
      vertices = grown;
    }
    const v = vertices,
      o = vertexFloats;
    vertexFloats += stride;
    v[o] = p[0];
    v[o + 1] = p[1];
    v[o + 2] = p[2];
    v[o + 3] = 1;
    v[o + 4] = n[0];
    v[o + 5] = n[1];
    v[o + 6] = n[2];
    v[o + 7] = uv[0];
    v[o + 8] = uv[1];
    v[o + 9] = 0;
    v[o + 10] = 1;
    v[o + 11] = smoothBlockLight(p, n, material, center);
    v[o + 12] = smoothSkyLight(p, n, light, center);
    v[o + 13] = 0;
    v[o + 14] = 1;
    v[o + 15] = color[0];
    v[o + 16] = color[1];
    v[o + 17] = color[2];
    v[o + 18] = color[3];
    v[o + 19] = material;
    v[o + 20] = vertexRenderType;
    v[o + 21] = 0;
    v[o + 22] = 1;
    v[o + 23] = mid[0];
    v[o + 24] = mid[1];
    v[o + 25] = 0;
    v[o + 26] = 1;
    v[o + 27] = tangent[0];
    v[o + 28] = tangent[1];
    v[o + 29] = tangent[2];
    v[o + 30] = tangent[3];
    v[o + 31] = (center[0] - p[0]) * 64;
    v[o + 32] = (center[1] - p[1]) * 64;
    v[o + 33] = (center[2] - p[2]) * 64;
    v[o + 34] = isEmissiveMaterial(material) ? 15 : 0;
  };
  const quad = (a, b, c, d, n, texture, material, color, center, block, plant = false, uvs = null) => {
    const U = uvs || [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const faceIndices = plant
      ? plantIndices
      : texture.endsWith('_leaves') || texture.startsWith('cactus')
        ? cutoutIndices
        : indices;
    vertexRenderType = texture === 'water_still' ? 1 : -1;
    const base = vertexFloats / stride,
      mid = atlasMid(texture),
      tx = b[0] - a[0],
      ty = b[1] - a[1],
      tz = b[2] - a[2],
      length = Math.hypot(tx, ty, tz) || 1,
      tangent = [tx / length, ty / length, tz / length, 1];
    const axis = n.findIndex(value => Math.abs(value) > 0.99);
    const tangentAxes = axis < 0 ? null : [0, 1, 2].filter(i => i !== axis);
    const light =
      axis < 0
        ? () => skylight(...block)
        : p => {
            const cell = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
            cell[axis] = Math.floor(p[axis] + n[axis] * 0.01);
            const t0 = tangentAxes[0],
              t1 = tangentAxes[1];
            let sum = 0;
            for (let first = 0; first < 2; first++)
              for (let second = 0; second < 2; second++) {
                const c0 = cell[t0] - first,
                  c1 = cell[t1] - second;
                sum += skylight(
                  t0 === 0 ? c0 : cell[0],
                  t0 === 1 ? c0 : t1 === 1 ? c1 : cell[1],
                  t1 === 2 ? c1 : cell[2],
                );
              }
            return sum / 4;
          };
    const shaded = p => {
      const ao = plant || texture === 'water_still' ? 1 : color[3] * vertexAo(...block, n, p);
      return activePackProperties.separateAo === 'true'
        ? [color[0], color[1], color[2], ao]
        : [color[0] * ao, color[1] * ao, color[2] * ao, 1];
    };
    pushVertex(a, n, atlas(texture, U[0][0], U[0][1]), mid, material, shaded(a), tangent, center, light(a));
    pushVertex(b, n, atlas(texture, U[1][0], U[1][1]), mid, material, shaded(b), tangent, center, light(b));
    pushVertex(c, n, atlas(texture, U[2][0], U[2][1]), mid, material, shaded(c), tangent, center, light(c));
    pushVertex(d, n, atlas(texture, U[3][0], U[3][1]), mid, material, shaded(d), tangent, center, light(d));
    faceIndices.push(base, base + 1, base + 2, base + 2, base + 3, base);
    if (plant) {
      const back = vertexFloats / stride,
        backNormal = n.map(value => -value),
        backTangent = [...tangent.slice(0, 3), -1];
      for (const [p, u, v] of [
        [c, 1, 1],
        [b, 1, 0],
        [a, 0, 0],
        [d, 0, 1],
      ])
        pushVertex(p, backNormal, atlas(texture, u, v), mid, material, shaded(p), backTangent, center, light(p));
      faceIndices.push(back, back + 1, back + 2, back + 2, back + 3, back);
    }
  };
  const emitFace = (x, y, z, type, face, n) => {
    const blockKey = localKey(x, y, z),
      faceKey = typeof blockKey === 'number' ? blockKey * 8 + FACE_SLOTS[face] : blockKey + ':' + face,
      placed = placedLocal.get(blockKey);
    type = placed || type;
    if (!type || (removedLocal.has(blockKey) && !placed) || emittedFaces.has(faceKey)) return;
    emittedFaces.add(faceKey);
    const inset = type === 'cactus' ? 1 / 16 : 0;
    const x1 = x + 1,
      y1 = y + 1,
      z1 = z + 1,
      [texture, material, color] = faceInfo(type, face),
      center = [x + 0.5, y + 0.5, z + 0.5],
      block = [x, y, z];
    if (face === 'top')
      quad([x, y1, z], [x, y1, z1], [x1, y1, z1], [x1, y1, z], n, texture, material, color, center, block);
    else if (face === 'bottom')
      quad([x, y, z], [x1, y, z], [x1, y, z1], [x, y, z1], n, texture, material, color, center, block);
    else if (face === 'north') {
      const zn = z + inset;
      quad([x1, y, zn], [x, y, zn], [x, y1, zn], [x1, y1, zn], n, texture, material, color, center, block);
    } else if (face === 'south') {
      const zs = z1 - inset;
      quad([x, y, zs], [x1, y, zs], [x1, y1, zs], [x, y1, zs], n, texture, material, color, center, block);
    } else if (face === 'west') {
      const xw = x + inset;
      quad([xw, y, z], [xw, y, z1], [xw, y1, z1], [xw, y1, z], n, texture, material, color, center, block);
    } else {
      const xe = x1 - inset;
      quad([xe, y, z1], [xe, y, z], [xe, y1, z], [xe, y1, z1], n, texture, material, color, center, block);
    }
  };
  const plant = (x, y, z, texture, material, tint) => {
    if (
      removedBlocks.has(key(x, y, z)) ||
      removedBlocks.has(key(x, heightAt(x, z), z)) ||
      placedBlocks.has(key(x, y, z)) ||
      (texture === 'tall_grass_top' && placedBlocks.has(key(x, y - 1, z))) ||
      (texture === 'tall_grass_bottom' && placedBlocks.has(key(x, y + 1, z)))
    )
      return;
    plants.add(key(x, y, z));
    const ox = (hashNoise(x, z, 0x39a) - 0.5) * 0.35,
      oz = (hashNoise(x, z, 0x52a) - 0.5) * 0.35;
    const a = x + 0.08 + ox,
      b = x + 0.92 + ox,
      c = z + 0.08 + oz,
      d = z + 0.92 + oz,
      center = [x + 0.5, y + 0.5, z + 0.5],
      block = [x, y, z];
    quad(
      [a, y, c],
      [b, y, d],
      [b, y + 1, d],
      [a, y + 1, c],
      [-0.7071, 0, 0.7071],
      texture,
      material,
      tint,
      center,
      block,
      true,
    );
    quad(
      [b, y, c],
      [a, y, d],
      [a, y + 1, d],
      [b, y + 1, c],
      [-0.7071, 0, -0.7071],
      texture,
      material,
      tint,
      center,
      block,
      true,
    );
  };
  const sides = [
    ['north', 0, 0, -1],
    ['south', 0, 0, 1],
    ['west', -1, 0, 0],
    ['east', 1, 0, 0],
  ];
  let minY = Infinity,
    maxY = -Infinity,
    plantCount = 0;
  for (let z = minZ; z <= maxZ; z++) {
    yield;
    for (let x = minX; x <= maxX; x++) {
      const col = columnAt(x, z),
        height = col.height;
      if (col.surface === 'void') continue;
      minY = Math.min(minY, height);
      maxY = Math.max(maxY, height + 2);
      const above = treeLocal.get(localKey(x, height + 1, z));
      if (!above || above === 'cactus') emitFace(x, height, z, col.surface, 'top', [0, 1, 0]);
      for (const [face, dx, dy, dz] of sides) {
        const neighborHeight = heightAt(x + dx, z + dz);
        minY = Math.min(minY, neighborHeight);
        for (let y = neighborHeight + 1; y <= height; y++)
          if (!treeLocal.has(localKey(x + dx, y, z + dz))) emitFace(x, y, z, terrainType(x, y, z), face, [dx, dy, dz]);
      }
      if (col.biome === 1 && col.surface === 'sand' && !col.scene && !above && hashNoise(x, z, 0x958c) < 0.014) {
        plant(x, height + 1, z, 'dead_bush', packBlockId('dead_bush', 10005), white);
        plantCount++;
        continue;
      }
      if (col.surface !== 'grass' || col.scene || above) continue;
      const coverage = 0.3 + 0.28 * (0.5 + gradientNoise(x, z, 26, 0x4392)),
        chance = hashNoise(x, z, 0x958c);
      if (chance > coverage) continue;
      const kind = hashNoise(x, z, 0x115e),
        y = height + 1;
      if (kind < 0.055) {
        const flowers = ['poppy', 'dandelion', 'oxeye_daisy', 'cornflower'];
        const flower = flowers[Math.floor(hashNoise(x, z, 0x715a) * flowers.length)];
        plant(x, y, z, flower, packBlockId(flower, 10005), white);
      } else if (kind < 0.19 && !treeLocal.has(localKey(x, y + 1, z))) {
        plant(x, y, z, 'tall_grass_bottom', packBlockId('tall_grass_bottom', 10005), grassTint);
        plant(x, y + 1, z, 'tall_grass_top', packBlockId('tall_grass_top', 10021), grassTint);
      } else {
        const small = col.forest > 0.5 && kind > 0.65 ? 'fern' : 'short_grass';
        plant(x, y, z, small, packBlockId(small, 10005), grassTint);
      }
      plantCount++;
    }
  }
  yield;
  const treeFaces = [['top', 0, 1, 0], ['bottom', 0, -1, 0], ...sides];
  for (const [position, type] of treeBlocks) {
    const [x, y, z] = position.split(',').map(Number);
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    maxY = Math.max(maxY, y + 1);
    for (const [face, dx, dy, dz] of treeFaces) {
      const neighbor = blockTypeAt(x + dx, y + dy, z + dz);
      if (!neighbor || isLeaf(neighbor)) emitFace(x, y, z, type, face, [dx, dy, dz]);
    }
  }
  for (const position of placedByChunk.get(chunkX + ',' + chunkZ) || []) {
    const type = placedBlocks.get(position);
    if (!type) continue;
    const [x, y, z] = position.split(',').map(Number);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y + 1);
    for (const [face, dx, dy, dz] of treeFaces) {
      const neighbor = blockTypeAt(x + dx, y + dy, z + dz);
      if (!neighbor || isLeaf(neighbor)) emitFace(x, y, z, type, face, [dx, dy, dz]);
    }
  }
  yield;
  for (let cz = chunkZ - 1; cz <= chunkZ + 1; cz++)
    for (let cx = chunkX - 1; cx <= chunkX + 1; cx++)
      for (const position of removedByChunk.get(cx + ',' + cz) || []) {
        const [rx, ry, rz] = position.split(',').map(Number);
        for (const [face, dx, dy, dz] of treeFaces) {
          const x = rx - dx,
            y = ry - dy,
            z = rz - dz;
          if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
          const type = blockTypeAt(x, y, z);
          if (!type) continue;
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y + 1);
          emitFace(x, y, z, type, face, [dx, dy, dz]);
        }
      }
  for (const [frameKey, facing] of window.wgpuEndFrames || []) {
    const [fx, fy, fz] = frameKey.split(',').map(Number);
    if (fx < minX || fx > maxX || fz < minZ || fz > maxZ) continue;
    minY = Math.min(minY, fy);
    maxY = Math.max(maxY, fy + 1);
    const material = netherMaterial('end_portal_frame'),
      center = [fx + 0.5, fy + 0.5, fz + 0.5],
      block = [fx, fy, fz];
    for (const f of endFrameFaces(fx, fy, fz, facing))
      quad(f.a, f.b, f.c, f.d, f.n, f.texture, material, white, center, block, false, f.uvs);
  }
  {
    const remap = new Int32Array(vertexFloats / stride).fill(-1),
      order = [];
    for (const list of [indices, cutoutIndices, plantIndices])
      for (const v of list)
        if (remap[v] < 0) {
          remap[v] = order.length;
          order.push(v);
        }
    for (let v = 0; v < remap.length; v++)
      if (remap[v] < 0) {
        remap[v] = order.length;
        order.push(v);
      }
    const old = vertices.slice(0, vertexFloats);
    for (let i = 0; i < order.length; i++) {
      const from = order[i] * stride,
        to = i * stride;
      for (let k = 0; k < stride; k++) vertices[to + k] = old[from + k];
    }
    for (const list of [indices, cutoutIndices, plantIndices])
      for (let i = 0; i < list.length; i++) list[i] = remap[list[i]];
  }
  const solidIndexCount = indices.length,
    cutoutIndexCount = cutoutIndices.length;
  for (const index of cutoutIndices) indices.push(index);
  const plantIndexOffset = indices.length,
    plantIndexCount = plantIndices.length;
  for (const index of plantIndices) indices.push(index);
  const opaqueIndexCount = indices.length;
  for (let z = minZ; z <= maxZ; z++) {
    yield;
    for (let x = minX; x <= maxX; x++) {
      const col = columnAt(x, z);
      if (!col.water) continue;
      if (col.ice) {
        const y0 = RIVER_LEVEL,
          y1 = RIVER_LEVEL + 1,
          material = packBlockId('ice', 10080),
          center = [x + 0.5, y0 + 0.5, z + 0.5],
          block = [x, y0, z],
          open = (dx, dz) => {
            const next = columnAt(x + dx, z + dz);
            return !next.ice && next.height < y0;
          };
        maxY = Math.max(maxY, y1);
        quad(
          [x, y1, z],
          [x, y1, z + 1],
          [x + 1, y1, z + 1],
          [x + 1, y1, z],
          [0, 1, 0],
          'ice',
          material,
          white,
          center,
          block,
        );
        quad(
          [x, y0, z],
          [x + 1, y0, z],
          [x + 1, y0, z + 1],
          [x, y0, z + 1],
          [0, -1, 0],
          'ice',
          material,
          white,
          center,
          block,
        );
        if (open(0, -1))
          quad(
            [x + 1, y0, z],
            [x, y0, z],
            [x, y1, z],
            [x + 1, y1, z],
            [0, 0, -1],
            'ice',
            material,
            white,
            center,
            block,
          );
        if (open(0, 1))
          quad(
            [x, y0, z + 1],
            [x + 1, y0, z + 1],
            [x + 1, y1, z + 1],
            [x, y1, z + 1],
            [0, 0, 1],
            'ice',
            material,
            white,
            center,
            block,
          );
        if (open(-1, 0))
          quad(
            [x, y0, z],
            [x, y0, z + 1],
            [x, y1, z + 1],
            [x, y1, z],
            [-1, 0, 0],
            'ice',
            material,
            white,
            center,
            block,
          );
        if (open(1, 0))
          quad(
            [x + 1, y0, z + 1],
            [x + 1, y0, z],
            [x + 1, y1, z],
            [x + 1, y1, z + 1],
            [1, 0, 0],
            'ice',
            material,
            white,
            center,
            block,
          );
        continue;
      }
      const y = RIVER_LEVEL + 0.875;
      maxY = Math.max(maxY, y);
      quad(
        [x, y, z],
        [x, y, z + 1],
        [x + 1, y, z + 1],
        [x + 1, y, z],
        [0, 1, 0],
        'water_still',
        packBlockId('water', 32000),
        [0.247, 0.463, 0.894, 1],
        [x + 0.5, y - 0.375, z + 0.5],
        [x, RIVER_LEVEL, z],
      );
      quad(
        [x, y, z],
        [x + 1, y, z],
        [x + 1, y, z + 1],
        [x, y, z + 1],
        [0, -1, 0],
        'water_still',
        packBlockId('water', 32000),
        [0.247, 0.463, 0.894, 1],
        [x + 0.5, y - 0.375, z + 0.5],
        [x, RIVER_LEVEL, z],
      );
    }
  }
  // water a host placed (a bucket in an animation): flat cells with the minecraft heights, sides where it is open
  for (const cellKey of sceneWaterByChunk.get(chunkX + ',' + chunkZ) || []) {
    const [x, y, z] = cellKey.split(',').map(Number),
      covered = sceneWater.has(key(x, y + 1, z)),
      tint = [0.247, 0.463, 0.894, 1],
      material = packBlockId('water', 32000),
      center = [x + 0.5, y + 0.5, z + 0.5],
      block = [x, y, z];
    const open = (dx, dy, dz) => !sceneWater.has(key(x + dx, y + dy, z + dz)) && !blockTypeAt(x + dx, y + dy, z + dz);
    const both = (a, b, c, d, n) => {
      quad(a, b, c, d, n, 'water_still', material, tint, center, block);
      quad(
        a,
        d,
        c,
        b,
        n.map(v => -v),
        'water_still',
        material,
        tint,
        center,
        block,
      );
    };
    // corner heights like minecraft: the cells around a corner averaged, sources count ten times, air pulls it down
    const surface = (wx, wz) => {
      const k = key(wx, y, wz);
      if (sceneWater.has(k)) return sceneWater.has(key(wx, y + 1, wz)) ? 1 : (8 - Math.min(7, sceneWater.get(k))) / 9;
      return blockTypeAt(wx, y, wz) ? null : 0;
    };
    const corner = (cx, cz) => {
      if (covered) return y + 1;
      let sum = 0,
        weight = 0;
      for (const [dx, dz] of [
        [-1, -1],
        [-1, 0],
        [0, -1],
        [0, 0],
      ]) {
        const h = surface(x + cx + dx, z + cz + dz);
        if (h === 1) return y + 1;
        if (h === null) continue;
        const w = h >= 0.8 ? 10 : 1;
        sum += h * w;
        weight += w;
      }
      return y + (weight ? sum / weight : 0);
    };
    const h00 = corner(0, 0),
      h01 = corner(0, 1),
      h11 = corner(1, 1),
      h10 = corner(1, 0);
    maxY = Math.max(maxY, h00, h01, h11, h10);
    if (!covered) both([x, h00, z], [x, h01, z + 1], [x + 1, h11, z + 1], [x + 1, h10, z], [0, 1, 0]);
    if (open(0, -1, 0)) both([x, y, z], [x + 1, y, z], [x + 1, y, z + 1], [x, y, z + 1], [0, -1, 0]);
    if (open(0, 0, -1)) both([x, y, z], [x, h00, z], [x + 1, h10, z], [x + 1, y, z], [0, 0, -1]);
    if (open(0, 0, 1)) both([x + 1, y, z + 1], [x + 1, h11, z + 1], [x, h01, z + 1], [x, y, z + 1], [0, 0, 1]);
    if (open(-1, 0, 0)) both([x, y, z + 1], [x, h01, z + 1], [x, h00, z], [x, y, z], [-1, 0, 0]);
    if (open(1, 0, 0)) both([x + 1, y, z], [x + 1, h10, z], [x + 1, h11, z + 1], [x + 1, y, z + 1], [1, 0, 0]);
  }
  for (const portalKey of window.wgpuPortals?.overworld || []) {
    const [px, py, pz] = portalKey.split(',').map(Number);
    if (px < minX || px > maxX || pz < minZ || pz > maxZ) continue;
    maxY = Math.max(maxY, py + 1);
    const material = netherMaterial('nether_portal'),
      a = px + 0.375,
      b = px + 0.625,
      center = [px + 0.5, py + 0.5, pz + 0.5],
      block = [px, py, pz];
    quad(
      [a, py, pz],
      [a, py, pz + 1],
      [a, py + 1, pz + 1],
      [a, py + 1, pz],
      [-1, 0, 0],
      'nether_portal',
      material,
      white,
      center,
      block,
    );
    quad(
      [b, py, pz + 1],
      [b, py, pz],
      [b, py + 1, pz],
      [b, py + 1, pz + 1],
      [1, 0, 0],
      'nether_portal',
      material,
      white,
      center,
      block,
    );
  }
  const waterIndexCount = indices.length - opaqueIndexCount;
  const wide = vertexFloats / stride > 65535;
  return {
    vertices: vertices.slice(0, vertexFloats),
    indices: wide ? new Uint32Array(indices) : new Uint16Array(indices),
    wide,
    opaqueIndexCount,
    solidIndexCount,
    cutoutIndexCount,
    plantIndexOffset,
    plantIndexCount,
    waterIndexCount,
    chunkX,
    chunkZ,
    minY,
    maxY,
    plantCount,
    plants,
  };
}
function uploadChunkMeshData(data) {
  const stride = 35,
    wide = data.wide,
    vao = gl.createVertexArray(),
    vertexBuffer = gl.createBuffer(),
    indexBuffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  for (const [loc, size, offset] of [
    [0, 4, 0],
    [1, 3, 4],
    [2, 4, 7],
    [3, 4, 11],
    [4, 4, 15],
    [5, 4, 19],
    [6, 4, 23],
    [7, 4, 27],
    [9, 4, 31],
  ]) {
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, offset * 4);
  }
  gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.STATIC_DRAW);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return {
    vao,
    vertexBuffer,
    indexBuffer,
    indexCount: data.opaqueIndexCount,
    solidIndexCount: data.solidIndexCount,
    cutoutIndexCount: data.cutoutIndexCount,
    plantIndexOffset: data.plantIndexOffset,
    plantIndexCount: data.plantIndexCount,
    waterIndexCount: data.waterIndexCount,
    waterIndexOffset: data.opaqueIndexCount * (wide ? 4 : 2),
    indexType: wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
    chunkX: data.chunkX,
    chunkZ: data.chunkZ,
    minY: data.minY,
    maxY: data.maxY,
    plantCount: data.plantCount,
    plants: data.plants,
  };
}
