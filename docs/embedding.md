# Embedding GBufferd

GBufferd runs in an iframe on your page. `gbufferd-embed.js` creates that iframe and gives you a small promise
based API to drive it: load packs, set time and weather, move the camera, take screenshots, listen to status.

## Quick start

Put `gbufferd-webgpu.html` and `gbufferd-embed.js` next to your page (both are in `dist/` in the repository, or
build them with `node build.mjs`).

```html
<div id="viewer" style="width: 960px; height: 540px"></div>

<script src="gbufferd-embed.js"></script>
<script>
  const viewer = GBufferd.embed('#viewer', {
    src: 'gbufferd-webgpu.html',
    pack: 'packs/MyShaders.zip',
    ui: false,
  });

  viewer.on('status', status => console.log(status.message));
</script>
```

That's all. The viewer fills the element you give it, so size the element.

A complete page with buttons for every call is in [`examples/embed.html`](../examples/embed.html).

## Options

`GBufferd.embed(target, options)` takes an element or a CSS selector and returns a viewer.

| Option | Default | |
|---|---|---|
| `src` | `'gbufferd-webgpu.html'` | where the GBufferd page is, relative to your page or absolute |
| `pack` | none | a pack to load right away: URL, `File`, `Blob` or `ArrayBuffer`. `'builtin'` loads the built-in pack, if the build has one |
| `modrinth` | none | a shaderpack from Modrinth to load right away, by slug or project id, for example `'bsl-shaders'` |
| `ui` | `true` | `false` hides the toolbar, the hotbar and the crosshair |
| `dimension` | `'overworld'` | `'overworld'`, `'nether'` or `'end'` |
| `time` | | world time in ticks at the start (0 = sunrise, 6000 = noon, 12000 = sunset, 18000 = midnight) |
| `weather` | `'clear'` | `'clear'`, `'rain'` or `'thunder'` |
| `yaw`, `pitch` | | start direction of the camera, in radians |
| `title` | `'GBufferd'` | title of the iframe, for screen readers |
| `distantHorizons` | last setting | `true` turns on the LOD terrain far past the normal chunks (out to 900 chunks), `false` turns it off. Only packs with `dh_terrain` draw it |

Without `pack` or `modrinth` the viewer starts with the vanilla look and waits.

## Methods

Every method returns a promise. Calls made before the viewer is ready wait for it.

| Method | Result | |
|---|---|---|
| `loadPack(source, label?)` | load result | `source` is a URL, `File`, `Blob`, `ArrayBuffer` or `Uint8Array`. URLs are fetched by your page, so packs from other servers work as long as they send CORS headers. The result has `ok`, `programs` and `failures` |
| `loadBuiltin()` | load result | loads the built-in pack; fails when the build has none |
| `loadModrinth(project)` | load result | loads the newest release of a Modrinth shaderpack (slug or project id) that Iris can run. The result also has `modrinth: {slug, title, version}` |
| `searchModrinth(query, {offset, limit}?)` | `{total, hits}` | searches Modrinth shaderpacks; every hit has `id`, `slug`, `title`, `author`, `description`, `downloads`, `icon`. An empty query lists the most downloaded packs |
| `setTime(ticks)` | ticks | world time, 0 to 23999 |
| `setWeather(kind)` | kind | `'clear'`, `'rain'`, `'thunder'`; rain fades in like in the game |
| `travel(dimension)` | dimension | `'overworld'`, `'nether'`, `'end'` |
| `getCamera()` | `{x, y, z, yaw, pitch}` | |
| `setCamera({x, y, z, yaw, pitch})` | camera | every field is optional; the camera switches to flying so it stays where you put it |
| `screenshot(type?)` | `Blob` | waits until the pack's pipelines are built, then returns a PNG (or `'image/jpeg'`, `'image/webp'`) |
| `showUI(show)` | `show` | toolbar, hotbar and crosshair on or off |
| `openSettings(open?)` | `open` | the pack's settings screen |
| `setDistantHorizons(on)` | `on` | LOD terrain on or off; reloads the pack, because packs compile differently with it. Returns `false` when the pack has no `dh_terrain` |
| `getState()` | state | see below |
| `destroy()` | | removes the iframe and rejects calls that are still running |

The state looks like this:

```js
{
  ready: true,
  busy: false,                 // a pack is loading
  pack: 'MyShaders.zip',
  status: { type: 'loaded', pack: 'MyShaders.zip', profile: 'HIGH', programs: 31, compute: 0, message: '...', kind: 'good' },
  programs: { ready: 31, total: 31, compute: 0, summary: '31/31 shader programs compiled', list: [{ name: 'gbuffers_terrain', state: 'ready' }, ...] },
  dimension: 'overworld',
  hasBuiltin: false,
  distantHorizons: { supported: true, enabled: true, ready: 1052, total: 1052 }, // ready/total count LOD tiles
}
```

## Events

`viewer.on(name, listener)` returns a function that removes the listener again (`viewer.off(name, listener)` works
too). Every detail is plain JSON.

| Event | Detail | When |
|---|---|---|
| `ready` | state (see above) | the renderer is up, calls go through from now on |
| `status` | a status object, see below | starting, loading, compiling, loaded, errors, toggled settings |
| `programs` | `{ready, total, compute, summary, list}` | the shader programs of the pack and their state |
| `pack` | label | a pack was loaded |
| `busy` | `true` / `false` | loading starts or ends |
| `error` | `Error` | the `pack` option failed to load |

### Status objects

Every status has `type`, `kind` (`''`, `'good'` or `'bad'`) and `message` (an English line for people). The other
fields depend on `type`:

| `type` | Fields | |
|---|---|---|
| `starting` | `step?` | WebGPU and the shader compiler start; `step: 'world-ready'` when the world is built |
| `idle` | | running, no pack loaded |
| `loading` | `step` | `'modrinth'` (looking the pack up), `'download'`, `'open'`, `'pack-textures'`, `'custom-textures'` |
| `compiling` | `step`, `program`, `detail`, `ready`, `total`, `cached`, `workers`, `maxWorkers` | one update per shader step. `step` is `'start'`, `'cache'`, `'shared'`, `'translate'`, `'compile'` or `'apply'`; `ready`/`total` count the pack's programs; `cached` how many came from the cache |
| `loaded` | `pack`, `profile`, `programs`, `compute` | the pack runs |
| `error` | `pack?`, `dimension?`, `fatal?` | something failed; `fatal: true` means the GPU is gone and the page has to reload |
| `notice` | `setting?`, `on?`, `value?` | a key toggled something (flying, debug view, shadow culling) |

A progress bar from it:

```js
viewer.on('status', status => {
  if (status.type === 'compiling' && status.total) bar.value = status.ready / status.total;
  if (status.type === 'loaded') bar.hidden = true;
  if (status.type === 'error') showError(status.message);
});
```

Program states in `programs.list` are `'waiting'`, `'compiling'`, `'ready'`, `'empty'`, `'skipped'` or `'failed'`.

## Examples

A pack from Modrinth, no download on your side:

```js
const viewer = GBufferd.embed('#viewer', { modrinth: 'complementary-reimagined', ui: false });
```

Load a pack the user picks:

```js
input.addEventListener('change', () => viewer.loadPack(input.files[0]));
```

A sunset screenshot:

```js
await viewer.loadPack('packs/MyShaders.zip');
await viewer.setTime(12000);
await viewer.setCamera({ x: 100, y: 80, z: 60, yaw: 4.7, pitch: -0.2 });
const png = await viewer.screenshot();
image.src = URL.createObjectURL(png);
```

Show loading progress:

```js
viewer.on('busy', busy => spinner.hidden = !busy);
viewer.on('status', status => label.textContent = status.message);
```

## Things to know

- The browser needs WebGPU (Chrome or Edge on desktop). Without it the status says so.
- Open your page over `http://` or `https://`, not as a `file://` page, or the iframe can't load.
- The first pack takes a few seconds: every shader is translated to WGSL in the browser. The same pack loads
  much faster the second time, because compiled shaders are cached.
- Clicking into the viewer captures the mouse (WASD to move, like in the game). Esc releases it.

## Deep integration for games

`gbufferd-embed.js` is for showing packs. A game that wants GBufferd to render *its own* world (blocks, entities,
camera, light) uses the host hooks in `src/host-api.js` instead: the game page sets `window.gbufferdHost` before the
GBufferd page loads (or the iframe's parent has it), and GBufferd calls the game's functions for geometry, collision,
sky light, fog and so on. Every hook has a default that does nothing, so a host only fills in what it needs. The
full list of hooks is the `defaults` object at the top of `src/host-api.js`.

### Your own small world: scenes and animations

A page that only has a block world and a few models (a voxel animation, a map preview) doesn't need to build meshes.
It hands over blocks and posed models, and GBufferd meshes and lights them itself. GBufferd's own terrain, trees,
plants, portal and sign stay away as soon as `sceneWorld` is set.

```js
window.gbufferdHost = {
  boot(api) {
    api.registerHooks({
      // all blocks once; raise revision when they change
      sceneWorld: () => ({ revision: 1, blocks: [[0, 64, 0, 'grass'], [0, 63, 0, 'dirt'], [3, 65, 2, 'oak_log']] }),
      // posed models of this frame: triangles in world space, 8 floats a vertex (position, normal, uv on the skin)
      sceneModels: () => [{ id: 'steve', texture: skinCanvas, vertices: steveTriangles, entity: 'player' }],
      sceneFov: () => (73 * Math.PI) / 180, // vertical field of view
      sceneClock: () => videoTime, // seconds for frameTimeCounter, null for the real clock
      nativeClockTicks: () => 2300, // world time stays here
      canvasSize: () => [1080, 1920], // render size, null for the iframe size
    });
  },
};
```

A world that is mostly generated terrain doesn't need a block list for it: give `height(x, z)` (the y of the
grass, with `dirtDepth` dirt and stone below) and put only the extra blocks (trees, buildings) in `blocks`.
`viewDistance` limits how far GBufferd meshes. Water goes in `water` as `[x, y, z, level]` (level 0 is a source,
7 the thinnest) with its own `waterRevision`; when only that changes, just the chunks around the water are rebuilt.
`GBufferd.sceneMissingChunks(radius)` tells how many chunks near the camera still have to be meshed.

Move the camera with `GBufferd.embedMethods.setCamera(...)` every frame. `GBufferd.renderedFrames()` counts finished
frames, so a recorder can wait for it to grow and then copy the canvas. Block names are the ones GBufferd knows
(`grass`, `dirt`, `stone`, `sand`, `gravel`, `snow`, `oak_log`, `oak_leaves`, `birch_log`, ...).

### Distant Horizons for your world

With `distantHorizons` on, GBufferd draws LOD terrain past the real chunks, like the Distant Horizons mod. A
`sceneWorld` with `height(x, z)` gets it for free: GBufferd samples the heightmap and draws grass tops with dirt
walls. `distant: false` in the scene world turns that off.

Any other world hands the columns over itself with `distantColumns`. GBufferd asks for one tile at a time:

```js
api.registerHooks({
  // the top block of a column decides its colour, like in Distant Horizons
  distantPalette: () => ['grass', 'stone', 'oak_leaves', 'oak_log', { color: [214, 200, 150], material: 'sand' }],
  distantColumns: ({ x, z, step, side }) => {
    const height = new Int16Array(side * side), block = new Uint8Array(side * side), water = new Float32Array(side * side).fill(NaN);
    const layers = new Array(side * side);
    for (let j = 0; j < side; j++)
      for (let i = 0; i < side; i++) {
        const k = j * side + i, top = myHeight(x + (i + 0.5) * step, z + (j + 0.5) * step);
        height[k] = top;
        block[k] = top > 100 ? 1 : 0;
        if (top < 62) water[k] = 62.875;
        const crown = myTreeCrown(x + (i + 0.5) * step, z + (j + 0.5) * step);
        if (crown) layers[k] = [[crown.bottom, crown.top, 2], [top + 1, crown.bottom - 1, 3]];
      }
    return { height, block, water, layers }; // or a promise of it, or null for an empty tile
  },
  distantRevision: () => worldVersion, // raise it and every tile is built again
});
```

| | |
|---|---|
| request | `x`, `z`: corner of the first column; `step`: width of a column in blocks (1 near the camera, up to 128 far away); `side`: columns per row (`side * side` in total, row by row); `size` and `level` of the tile |
| `height` | y of the top block of every column. For `step` above 1 the highest block in the column looks best |
| `block` | index into `distantPalette()` (0 when left out) |
| `water` | y of the water surface, `NaN` or `null` where there is none |
| `layers` | optional, any number of extra solid spans per column on top of the ground: tree crowns, overhangs, bridges, floating islands, buildings. Either an array with one entry per column, each a list of `[bottom, top, block]` (both y inclusive, `block` is a palette index), or flat arrays `{ start, bottom, top, block }` where the spans of column `k` are `start[k]` to `start[k + 1] - 1`. Faces that touch the ground or another span are left out |
| palette entry | a block name GBufferd knows (`'grass'`, `'stone'`, `'sand'`, `'snow'`, `'oak_leaves'`, ...) or `{ block?, color?, side?, material? }`. `color` and `side` are `[r, g, b]` from 0 to 255 or `0xRRGGBB`; `side` is the colour of the walls; `material` is a block name or a Distant Horizons material id and tells the pack how to shade it (leaves wave, water reflects, ...) |

`distantColumns` runs on your page's main thread, two tiles at a time. Keep it fast or answer with a promise from
a worker. A host that brings its own chunk meshes and moves `renderOrigin` gets the LOD terrain in world space,
GBufferd shifts it along.

