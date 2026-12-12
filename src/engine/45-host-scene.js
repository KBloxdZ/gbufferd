// a host can bring its own small world and posed models with a skin, a voxel animation for example.
// sceneWorld() gives the blocks, sceneModels() the models of this frame. gbufferds own terrain, trees,
// plants, portal, sign and player shadow stay away as long as a host world is there
const SCENE_VOID_HEIGHT = -512;
const sceneVoid = () => GB.hooks.sceneWorld !== GB.defaults.sceneWorld;
// hosts like iris_bloxd hand over finished chunk meshes, a host with sceneWorld lets gbufferd mesh the blocks
const hostMeshes = () => GB.hosted && !sceneVoid();
let sceneChunkRadius = null,
  sceneWorldRevision = null,
  sceneWaterRevision = null,
  sceneWorldData = null;
const sceneWater = new Map(),
  sceneWaterByChunk = new Map();
const sceneWorldNow = () => (sceneVoid() ? (sceneWorldData ??= GB.hooks.sceneWorld()) : null);
// height(x, z) gives a heightmap world (grass on top, dirtDepth dirt, stone below), without it there is only blocks
function sceneHeight(x, z) {
  const height = sceneWorldNow()?.height;
  return height ? Math.floor(height(x, z)) : SCENE_VOID_HEIGHT;
}
const sceneChunkKey = (x, z) => Math.floor(x / CHUNK_SIZE) + ',' + Math.floor(z / CHUNK_SIZE);
function setSceneWater(cells) {
  const touched = new Set();
  const touch = (x, z) => {
    for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) touched.add(sceneChunkKey(x + dx, z + dz));
  };
  for (const k of sceneWater.keys()) {
    const [x, , z] = k.split(',').map(Number);
    touch(x, z);
  }
  sceneWater.clear();
  sceneWaterByChunk.clear();
  for (const [x, y, z, level = 0] of cells || []) {
    const k = x + ',' + y + ',' + z,
      chunk = sceneChunkKey(x, z);
    sceneWater.set(k, level);
    if (!sceneWaterByChunk.has(chunk)) sceneWaterByChunk.set(chunk, new Set());
    sceneWaterByChunk.get(chunk).add(k);
    touch(x, z);
  }
  return touched;
}

function applySceneWorld() {
  if (!sceneVoid()) return;
  const world = GB.hooks.sceneWorld();
  if (!world) return;
  sceneWorldData = world;
  const revision = world.revision ?? 0,
    waterRevision = world.waterRevision ?? 0;
  if (revision === sceneWorldRevision) {
    // only the water moved: rebuild the chunks around the old and new cells
    if (waterRevision === sceneWaterRevision) return;
    sceneWaterRevision = waterRevision;
    for (const key of setSceneWater(world.water)) if (worldChunks.has(key)) rebuildChunkNow(key);
    refreshVisibleChunkMeshes();
    return;
  }
  sceneWorldRevision = revision;
  sceneWaterRevision = waterRevision;
  // the host knows how far its world is meant to be seen, no need to mesh past that
  sceneChunkRadius ??= RENDER_CHUNK_RADIUS;
  RENDER_CHUNK_RADIUS = world.viewDistance
    ? Math.max(2, Math.min(sceneChunkRadius, Math.ceil(world.viewDistance / CHUNK_SIZE)))
    : sceneChunkRadius;
  setSceneWater(world.water);
  for (const set of Object.values(window.wgpuPortals || {})) set?.clear?.();
  placedBlocks.clear();
  placedByChunk.clear();
  removedBlocks.clear();
  removedByChunk.clear();
  for (const [x, y, z, type] of world.blocks || []) {
    if (!type) continue;
    const k = x + ',' + y + ',' + z,
      chunk = sceneChunkKey(x, z);
    placedBlocks.set(k, type);
    if (!placedByChunk.has(chunk)) placedByChunk.set(chunk, new Set());
    placedByChunk.get(chunk).add(k);
  }
  worldHeightCache.clear();
  worldColumnCache.clear();
  collisionTrees.clear();
  treeTops.clear();
  blockLightLevels = new Map();
  skyRegion = new Set();
  skyLightLevels = new Map();
  skyOpenFrom = new Map();
  rebuildBlockLighting();
  rebuildSkyLighting();
  meshJob = null;
  pendingChunkKeys = [];
  if (typeof pendingChunkRebuilds !== 'undefined') pendingChunkRebuilds.clear();
  for (const mesh of worldChunks.values()) destroyChunkMesh(mesh);
  worldChunks.clear();
  resetChunkWorkers();
  visibleChunkMeshes = [];
  ensureWorldGeometry(true);
}

// models come as triangles in world space, 8 floats a vertex: position, normal, uv (0..1 on the skin)
const sceneModelTextures = new WeakMap(),
  sceneModelMeshes = new Map();
let sceneModelFrame = null,
  sceneModelList = [];
function sceneModelTexture(image) {
  let texture = sceneModelTextures.get(image);
  if (!texture) {
    texture = textureFromImage(image, gl.RGBA8, gl.RGBA, gl.NEAREST, gl.NEAREST);
    sceneModelTextures.set(image, texture);
  }
  return texture;
}
function sceneModelsForFrame(now) {
  if (sceneModelFrame === now) return sceneModelList;
  sceneModelFrame = now;
  sceneModelList = [];
  const models = GB.hooks.sceneModels() || [];
  for (const model of models) {
    const data = model.vertices;
    if (!data?.length || !model.texture) continue;
    const v = [],
      idx = [];
    let cx = 0,
      cy = 0,
      cz = 0;
    for (let i = 0; i < data.length; i += 8) {
      cx += data[i];
      cy += data[i + 1];
      cz += data[i + 2];
    }
    const count = data.length / 8,
      sky = skyLightAt(Math.floor(cx / count), Math.floor(cy / count + 0.5), Math.floor(cz / count)) ?? 15,
      light = [model.blockLight ?? 0, model.skyLight ?? sky].map(level => level * 16 + 8);
    for (let i = 0; i + 24 <= data.length; i += 24) {
      const p = [0, 8, 16].map(o => [data[i + o], data[i + o + 1], data[i + o + 2]]),
        uv = [0, 8, 16].map(o => [data[i + o + 6], data[i + o + 7]]);
      dragonQuad(v, idx, p, [data[i + 3], data[i + 4], data[i + 5]], uv, [[1, 1, 1, 1]], light);
    }
    const id = model.id ?? 'model' + sceneModelList.length;
    sceneModelMeshes.set(id, uploadVanillaSkyMesh(v, idx, sceneModelMeshes.get(id)));
    sceneModelList.push({ mesh: sceneModelMeshes.get(id), model });
  }
  return sceneModelList;
}
function renderSceneModels(eye, now) {
  if (GB.state.active) return;
  const vanilla = window.wgpuPackBlockProgram === false;
  for (const { mesh, model } of sceneModelsForFrame(now))
    dragonDraw(
      {
        vanilla,
        name: 'gbuffers_entities',
        mode: 6,
        mesh,
        texture: sceneModelTexture(model.texture),
        entityId: packEntityId(model.entity || 'player'),
      },
      eye,
      now,
    );
}
function renderSceneModelShadows(baseProgram, eye, now) {
  if (GB.state.active) return;
  if (
    String(activePackProperties.shadowEntities ?? 'true')
      .trim()
      .toLowerCase() === 'false'
  )
    return;
  const models = sceneModelsForFrame(now);
  if (!models.length) return;
  const program = pipelinePrograms.get('shadow_entities') || baseProgram;
  if (!program) return;
  const targets = activePassTargets[programNames.get(program)] || [0];
  attachShadowTargets(targets, shadowColorTextures, true);
  gl.viewport(0, 0, SHADOW_RESOLUTION, SHADOW_RESOLUTION);
  gl.drawBuffers(targets.map((_, index) => gl.COLOR_ATTACHMENT0 + index));
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.disable(gl.CULL_FACE);
  gl.useProgram(program);
  for (const { mesh, model } of models) {
    skyTextureOverride = sceneModelTexture(model.texture);
    setUniforms(program, shadowGeometryViewMatrix, shadowProjectionMatrix, eye, now);
    u1i(program, 'renderStage', 11);
    u1i(program, 'entityId', packEntityId(model.entity || 'player'));
    gl.depthFunc(515);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
  }
  gl.depthFunc(513);
  skyTextureOverride = null;
  u1i(program, 'entityId', 0);
}

// a host that records video waits for this to grow before it reads the canvas
GB.renderedFrames = () => renderedFrameCounter;

// chunks near the camera that are not meshed yet, a host waits for 0 before it shows the picture
GB.sceneMissingChunks = (radius = 3) => {
  const cx = Math.floor(cameraPosition[0] / CHUNK_SIZE),
    cz = Math.floor(cameraPosition[2] / CHUNK_SIZE);
  let missing = 0;
  for (let dz = -radius; dz <= radius; dz++)
    for (let dx = -radius; dx <= radius; dx++) {
      const key = cx + dx + ',' + (cz + dz);
      if (!worldChunks.has(key) && (!sceneVoid() || sceneWorldNow()?.height || placedByChunk.has(key))) missing++;
    }
  return missing;
};
