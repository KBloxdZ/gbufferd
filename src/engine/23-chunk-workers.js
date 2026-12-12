// chunks get meshed in workers now becuz the main thread choked on evrything at once, it only uploads the arrays
let chunkWorkerEpoch = 0;
const chunkWorkers = { pool: undefined, jobs: new Map(), done: [], config: null, configEpoch: -1, nextId: 0 };

function chunkWorkerSource() {
  return [
    `const CHUNK_SIZE = 16, WORLD_Y_OFFSET = ${WORLD_Y_OFFSET}, RIVER_LEVEL = ${RIVER_LEVEL}, SPAWN_X = ${SPAWN_X}, SPAWN_Z = ${SPAWN_Z};`,
    `const ATLAS_SLOTS = ${JSON.stringify(ATLAS_SLOTS)}, ATLAS_CELL = ${ATLAS_CELL}, ATLAS_PADDING = ${ATLAS_PADDING}, ATLAS_WIDTH = ${ATLAS_WIDTH}, ATLAS_HEIGHT = ${ATLAS_HEIGHT};`,
    `const AO_LEVELS = ${JSON.stringify(AO_LEVELS)}, FACE_SLOTS = ${JSON.stringify(FACE_SLOTS)}, NETHER_FALLBACK_IDS = ${JSON.stringify(NETHER_FALLBACK_IDS)};`,
    'const GB = { state: { active: false } };',
    "const window = { wgpuDimension: 'overworld', wgpuEndFrames: new Map(), wgpuPortals: { overworld: new Set() } };",
    'const sceneVoid = () => false, sceneWaterByChunk = new Map(), sceneWater = new Map();',
    'const worldHeightCache = new Map(), worldColumnCache = new Map();',
    'let placedBlocks = new Map(), placedByChunk = new Map(), removedBlocks = new Set(), removedByChunk = new Map();',
    'let blockLightLevels = new Map(), engineBlockLight = true, nearBlockLight = false, skyRegion = { size: 0 };',
    'let packIds = null, emissive = new Set(), activePackProperties = {};',
    'const blockLightNearChunk = () => nearBlockLight, skyRegionNearChunk = () => false, skyLightAt = () => 15;',
    'const packBlockId = (type, fallback) => (packIds ? packIds[type] ?? 0 : fallback);',
    'const isEmissiveMaterial = material => emissive.has(material);',
    `const smoothRange = ${smoothRange};`,
    `const netherMaterial = ${netherMaterial};`,
    ...[
      hashNoise,
      valueNoise,
      gradientNoise,
      fractalNoise,
      riverColumn,
      terrainHeight,
      biomeAt,
      terrainColumn,
      buildTreeBlocks,
      endFrameFaces,
      createChunkMeshDataSteps,
    ].map(String),
    `onmessage = ({ data: job }) => {
  if (job.config) {
    packIds = job.config.packIds;
    emissive = new Set(job.config.emissive);
    activePackProperties = job.config.properties;
    engineBlockLight = job.config.engineBlockLight;
  }
  placedBlocks = new Map(job.placed);
  removedBlocks = new Set(job.removed);
  placedByChunk = new Map();
  removedByChunk = new Map();
  const chunkOf = position => {
    const parts = position.split(',');
    return Math.floor(+parts[0] / CHUNK_SIZE) + ',' + Math.floor(+parts[2] / CHUNK_SIZE);
  };
  for (const [position] of job.placed) {
    const k = chunkOf(position);
    if (!placedByChunk.has(k)) placedByChunk.set(k, new Set());
    placedByChunk.get(k).add(position);
  }
  for (const position of job.removed) {
    const k = chunkOf(position);
    if (!removedByChunk.has(k)) removedByChunk.set(k, new Set());
    removedByChunk.get(k).add(position);
  }
  blockLightLevels = new Map(job.blockLight);
  nearBlockLight = job.nearBlockLight;
  skyRegion = { size: job.skyRegionSize };
  window.wgpuEndFrames = new Map(job.endFrames);
  window.wgpuPortals = { overworld: new Set(job.portals) };
  if (worldHeightCache.size > 200000) {
    worldHeightCache.clear();
    worldColumnCache.clear();
  }
  try {
    const steps = createChunkMeshDataSteps(job.chunkX, job.chunkZ);
    let step;
    do step = steps.next();
    while (!step.done);
    const data = step.value;
    postMessage({ id: job.id, data }, [data.vertices.buffer, data.indices.buffer]);
  } catch (error) {
    postMessage({ id: job.id, error: String(error && error.stack || error) });
  }
};`,
  ].join('\n');
}

function chunkWorkerPool() {
  if (chunkWorkers.pool !== undefined) return chunkWorkers.pool;
  chunkWorkers.pool = null;
  try {
    const url = URL.createObjectURL(new Blob([chunkWorkerSource()], { type: 'text/javascript' })),
      count = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
    chunkWorkers.pool = Array.from({ length: count }, () => {
      const entry = { worker: new Worker(url), busy: 0, configEpoch: -1 };
      entry.worker.onmessage = ({ data }) => {
        entry.busy--;
        const job = chunkWorkers.jobs.get(data.id);
        chunkWorkers.jobs.delete(data.id);
        if (!job) return;
        if (data.error) {
          console.warn('Chunk worker failed, meshing on the main thread', data.error);
          chunkWorkers.failed = true;
          return;
        }
        if (job.epoch !== chunkWorkerEpoch) return;
        const comma = job.key.indexOf(',');
        if (job.edits !== chunkEditStamp(+job.key.slice(0, comma), +job.key.slice(comma + 1))) {
          if (!pendingChunkKeys.includes(job.key)) pendingChunkKeys.unshift(job.key);
          return;
        }
        chunkWorkers.done.push({ key: job.key, data: data.data });
      };
      entry.worker.onerror = error => {
        console.warn('Chunk worker crashed', error.message);
        chunkWorkers.failed = true;
      };
      return entry;
    });
  } catch {
    chunkWorkers.pool = null;
  }
  return chunkWorkers.pool;
}

function chunkWorkerConfig() {
  if (chunkWorkers.configEpoch === chunkWorkerEpoch && chunkWorkers.config) return chunkWorkers.config;
  const packIds = packBlockIds ? {} : null;
  if (packIds) {
    for (const type of Object.keys(PACK_BLOCK_CANDIDATES)) packIds[type] = packBlockId(type, 0);
    for (const type of Object.keys(NETHER_FALLBACK_IDS)) if (!(type in packIds)) packIds[type] = packBlockId(type, 0);
  }
  chunkWorkers.config = {
    packIds,
    emissive: [...emissiveMaterials],
    properties: { separateAo: activePackProperties.separateAo },
    engineBlockLight,
  };
  chunkWorkers.configEpoch = chunkWorkerEpoch;
  return chunkWorkers.config;
}

function chunkWorkerEligible(chunkX, chunkZ) {
  return (
    !chunkWorkers.failed &&
    !GB.state.active &&
    window.wgpuDimension === 'overworld' &&
    CHUNK_SIZE === 16 &&
    !sceneVoid() &&
    !sceneWaterByChunk.has(chunkX + ',' + chunkZ) &&
    !skyRegionNearChunk(chunkX, chunkZ)
  );
}

function chunkWorkerSend(key, chunkX, chunkZ) {
  const pool = chunkWorkerPool();
  if (!pool) return false;
  const target = pool.reduce((a, b) => (b.busy < a.busy ? b : a));
  if (target.busy >= 2) return false;
  const placed = [],
    removed = [];
  for (let cz = chunkZ - 2; cz <= chunkZ + 2; cz++)
    for (let cx = chunkX - 2; cx <= chunkX + 2; cx++) {
      for (const position of placedByChunk.get(cx + ',' + cz) || [])
        placed.push([position, placedBlocks.get(position)]);
      for (const position of removedByChunk.get(cx + ',' + cz) || [])
        if (removedBlocks.has(position)) removed.push(position);
    }
  const nearBlockLight = blockLightNearChunk(chunkX, chunkZ),
    id = ++chunkWorkers.nextId;
  chunkWorkers.jobs.set(id, { key, epoch: chunkWorkerEpoch, edits: chunkEditStamp(chunkX, chunkZ) });
  target.busy++;
  target.worker.postMessage({
    id,
    chunkX,
    chunkZ,
    placed,
    removed,
    nearBlockLight,
    blockLight: nearBlockLight ? [...blockLightLevels] : [],
    skyRegionSize: skyRegion.size,
    endFrames: [...(window.wgpuEndFrames || [])],
    portals: [...(window.wgpuPortals?.overworld || [])],
    config: target.configEpoch === chunkWorkerEpoch ? null : chunkWorkerConfig(),
  });
  target.configEpoch = chunkWorkerEpoch;
  return true;
}

function chunkWorkerInFlight(key) {
  for (const job of chunkWorkers.jobs.values()) if (job.key === key && job.epoch === chunkWorkerEpoch) return true;
  return false;
}

const chunkEdits = new Map();
function chunkEditStamp(chunkX, chunkZ) {
  let sum = 0;
  for (let dz = -1; dz <= 1; dz++)
    for (let dx = -1; dx <= 1; dx++) sum += chunkEdits.get(chunkX + dx + ',' + (chunkZ + dz)) || 0;
  return sum;
}
function noteChunkEdit(key) {
  chunkEdits.set(key, (chunkEdits.get(key) || 0) + 1);
}
function resetChunkWorkers() {
  chunkWorkerEpoch++;
  chunkWorkers.done = [];
}
