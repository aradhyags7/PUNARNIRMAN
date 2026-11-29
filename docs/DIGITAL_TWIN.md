# Dharavi digital twin

## Run the model

Start the local API, worker and frontend using the [local development setup](AWS_BUILD_SUMMARY.md#local-development). Open the Dharavi spatial demonstration and use **Generate plan**. **Massing**, **Satellite** and **Construction** share the same scene. **Existing**, **Timeline** and **Final** change the development state at the current camera position. The **Demo guide** walks through the actual solve, playback, masterplan, cost shock and report. The map works locally with the published geographic assets and needs no imagery key.

## Scene and source data

MapLibre GL JS 6.4.1 renders the raster, roads, blocks and building extrusions on one WebGL canvas. Its built-in lighting shades the roof and vertical faces. Native camera controls handle pitch, rotation, zoom, fit and block focus. Start and completion periods come from the independently verified result. Height interpolation and site clearance provide the visual transition. Capacity and cash use the discrete replayed period exactly. The worker-tiled existing source stays in place during playback. Feature state updates the heights of changing proposed envelopes. The animation callback is cancelled on interruption and disposal. [MapLibre buildings example](https://maplibre.org/maplibre-gl-js/docs/examples/display-buildings-in-3d/) · [Style specification](https://maplibre.org/maplibre-style-spec/layers/) · [GeoJSON performance guidance](https://maplibre.org/maplibre-gl-js/docs/guides/large-data/)

The pilot includes 1,785 building detections, 20 mapped road features and 15 computational redevelopment blocks. Eight of those blocks are linked to the synthetic scenario covering 356 modelled households. Each detected footprint has one block owner based on the largest intersection area. Structures in unscheduled blocks stay in the scene. The footprint file has no measured heights, floor counts or building-level height estimates. Every existing extrusion in this demo uses a uniform illustrative height of 4 m. Google’s 2.5D product estimates height on a raster and recommends masking by detection confidence. Its estimates have not been joined to the individual footprints. [Published data provenance](DATA_PROVENANCE.md) · [Google Open Buildings 2.5D](https://sites.research.google/gr/open-buildings/temporal)

## Concept geometry

The demo adds explicit synthetic height and gross-floor-area inputs to the existing solver configurations. It assumes 52 m² gross floor area per rehabilitation unit and a 3.2 m floor-to-floor height. The verified plan carries the chosen configuration dimensions from its immutable scenario snapshot. The browser uses a precomputed catalogue and checks its block ID, configuration ID, dimensions, capacity and provenance against that snapshot. It attaches verified start and completion periods to the display GeoJSON. A missing or rejected layout shows an explanation in the block inspector. The optimizer, financial replay and block-level housing capacities use the original mathematical model.

The generator projects the published block and road geometry to UTM Zone 43N (EPSG:32643). It packs oriented building envelopes inside a 2.5 m internal setback, outside a 3 m buffer around mapped road centre lines, with at least 5 m of spacing and a 45% maximum ground coverage. An irregular plot can use one clipped envelope where rectangles do not fit. After WGS84 export, the generator reprojects and rechecks geometry validity, containment, overlap, spacing, road clearance and floor area. The numeric setback and spacing tolerance is 0.01 m and the gross floor area tolerance is 0.1%. The catalogue records a hash of the normalized source text so Windows and Linux checkouts use the same identifiers.

All 16 demo configurations passed, yielding 34 envelopes across alternatives. The largest absolute gross-floor-area variance was 0.014 m². The original verified demo selected 18 envelopes over eight blocks, with 27,248 m² of configured gross floor area and 524 modelled rehabilitation units. Concept rules and dimensions are scenario assumptions. Ground coverage indicates the proposed envelope footprints only. Unmapped roads, legal setbacks, detailed building design, commercial allocations and individual household destinations require separate source data.

To regenerate the catalogue after changing the demo assumptions or published layers, run from the repository root with the geospatial development requirements installed.

```powershell
.\.venv\Scripts\python.exe scripts/build_dharavi_demo.py
.\.venv\Scripts\python.exe scripts/build_dharavi_twin.py
```

## Imagery

Satellite mode uses the bundled 10 m Sentinel-2 crop. MapTiler advertises approximately 1 m imagery across much of populated India. Exact imagery resolution and capture date over the Kumbhar Wada block have not been verified. A commercial integration would require a provider account, a public browser credential restricted to the app origin, attribution, usage appropriate to the account quota, and terms that cover the intended presentation. The current build uses the local raster and architectural basemap. [MapTiler Satellite coverage](https://docs.maptiler.com/schema-raster/satellite/) · [API key and quotas](https://docs.maptiler.com/guides/developer/credentials/api-key/) · [MapTiler Cloud terms](https://www.maptiler.com/terms/cloud/) · [Mapbox Satellite](https://docs.mapbox.com/data/tilesets/reference/mapbox-satellite/) · [Mapbox access tokens](https://docs.mapbox.com/accounts/guides/tokens/)

## Local browser measurements

These runs used the production Vite build in the ChatGPT in-app Chromium 158 browser on Windows, Intel Core 5 210H with 12 logical processors, and NVIDIA GeForce RTX 3050 6 GB Laptop GPU via ANGLE D3D11. First map idle is elapsed time from navigation after local asset delivery. Frame cadence measures MapLibre render events during camera movement and construction transitions. Timeline latency measures from a period change request to the next map render. The heap values are Chromium’s reported JavaScript heap samples. They exclude GPU memory and worker heaps.

| Viewport | First map idle | Camera FPS · p95 frame | Construction FPS · p95 frame | p95 period-to-render | Peak JS heap |
|---|---:|---:|---:|---:|---:|
| 1366 × 768 | 1.13 s | 144 · 7.9 ms | 145 · 7.6 ms | 8.5 ms | 69.5 MiB |
| 1920 × 1080 | 1.15 s | 144 · 7.8 ms | 145 · 7.6 ms | 8.1 ms | 66.8 MiB |

The 1366 × 768 run included three full 4× playback cycles. Sampled heap moved from 35.2 MiB immediately before those cycles to 40.3 MiB afterward. This short run records allocation and collection behaviour on one device. Long-duration retained-memory testing and other GPU configurations remain outside the measured sample. Append `?profile=1` to the local frontend URL to reproduce the measurements.

## Three.js 3D scene upgrade

When `USE_THREE_BUILDINGS = true` (`frontend/src/workspace/three/config.ts`), `TwinLayers.ts` lazy-loads `BuildingsLayer.ts` (`three`) in a dedicated code-split chunk after MapLibre emits `idle`, pre-compiles WebGL shaders once loaded (`renderer.compile`), and reveals the 3D scene with a ~400 ms fade.

- **Per-block existing architecture:** `buildingGeometry.ts` builds pure, deterministic per-block merged buffer meshes from `buildings.geojson` (2 degenerate polygons skipped), assigning procedural 1–3 storey heights, pitched/hipped/flat roofs, dual-mode vertex palettes (`Massing` vs `Construction`/`Satellite`), wall UVs (`v` above ground), procedural window/door shaders (`facadeShader.ts`), and instanced rooftop props (`roofProps.ts`) culled by distance.
- **Proposed concept towers:** `towerGeometry.ts` extrudes vertical concept envelopes straight upward (`height_m` matches configured height exactly with a stepped upper body above the 2-floor podium), renders slab lips and parapet rings, animates progressive timeline growth/scaffolding via `glazingShader.ts`, and paints cleared-block paver aprons (`#d4923a` active / `#62a796` complete with smooth transitions), tower plaza aprons, and instanced trees/shrubs (`blockGround.ts`). Uncovered ground inside unscheduled/existing blocks is styled distinctly and documented as areas without detected building footprints.
- **Ground, roads & shadows:** `roadRibbons.ts` extrudes 20 OSM road centerlines into flat ribbons with lane markings; `groundAo.ts` bakes contact ambient occlusion around remaining footprints; `shadowFrustum.ts` fits a `PCFShadowMap` directional frustum (default `2048`, opt-in `4096`) controlled by a Mumbai solar-angle slider (`06:00–18:00`, default `15:00`). In `Satellite` mode, the 10 m raster smoothly desaturates and fades above `25°` tilt so 3D shading and textures stay clear.
- **Controls, URL params & quality scaling:** Map camera is bounded (`minZoom: 13.5`, `maxZoom: 19.0`, `maxPitch: 65`) with `Overview`, `Aerial`, `Street level`, and looping `Fly-through`/`Stop` presets. Individual detail toggles persist in the URL (`?shadows=0`, `?facade=0`, `?props=0`, `?trees=0`, `?ground=0`), alongside `?quality=low` (disables shadows/procedural shaders/props/AO) and `?shadowsize=4096`. If no explicit `?quality=` param is set and the first 3 seconds (or post-resize window) exceed a `24 ms` p95 frame budget, auto-quality steps down (`high_4096 -> balanced_2048 -> no_shadows -> minimal`) with a non-blocking banner. If WebGL initialization or rendering throws, `BuildingsLayer` logs once, removes itself, and falls back automatically to MapLibre fill-extrusions.
- **Provenance boundary:** Check the **About the 3D model** table in the right rail for the split between published/surveyed inputs (footprints, OSM roads, block geometry, 10 m imagery, solver schedule/floor area) and deterministic procedural visuals (storeys, roofs, facades, rooftop props, tower setbacks/glazing/trees, ground textures).
