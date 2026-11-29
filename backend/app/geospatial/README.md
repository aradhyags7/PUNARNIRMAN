# Geospatial module

Python baseline: 3.11. Install the preprocessing dependencies from the repository root:

```bash
python -m pip install -r backend/requirements-geo.txt
```

Python baseline: 3.11. Install the isolated preprocessing dependencies from the repository root:

```bash
python -m pip install -r backend/requirements-geo.txt
python -m pip install pytest==9.0.2
```

## Current interfaces

- `prepare_study_area(boundary_path, output_dir)`: validates a supplied source polygon, repairs invalid geometry, dissolves overlaps, writes EPSG:4326 `boundary.geojson`, calculates area in EPSG:32643, and writes a deterministic manifest.
- `search_sentinel2_scenes(bbox, start, end, ...)`: searches the Element 84 Earth Search `sentinel-2-l2a` collection and returns bounded scene metadata with the full STAC asset metadata.
- `download_sentinel2_rgb(scene, boundary_path, output_path, ...)`: downloads B04/B03/B02 COG assets, clips to the supplied polygon, applies published raster scale/offset values, generates an RGB PNG, and writes a metadata sidecar. SCL is used for AOI cloud fraction when present.
- `download_google_open_buildings(boundary_path, output_path, ...)`: selects only intersecting Google Open Buildings V3 S2 level-4 shards, applies cell-specific score thresholds, clips building polygons, and writes a provenance sidecar.
- `download_osm_roads(boundary_path, output_path, ...)`: queries bounded OpenStreetMap highway ways, clips them to the exact boundary, and writes ODbL attribution and provenance.

- `generate_redevelopment_blocks(boundary_path, buildings_path, output_path, ...)`: builds a stable 10–25 block computational grid clipped to the study area. Each source footprint is assigned to one block, and overlapping footprint areas are unioned when calculating block coverage. Every block remains `land_status=unknown`.

## CLI

Run commands from the repository root.

```bash
# 1. Validate the provisional, source-documented Kumbhar Wada boundary.
python scripts/prepare_dharavi.py prepare-boundary --input data/raw/dharavi_sra_2016_kumbhar_wada.geojson --output-dir data/processed/dharavi

# 2. Search Sentinel-2 scenes (replace bbox with the actual boundary extent).
python scripts/prepare_dharavi.py search-imagery --bbox WEST SOUTH EAST NORTH --start 2026-01-01T00:00:00+00:00 --end 2026-12-31T23:59:59+00:00

# 3. Download the selected scene from the generated catalog.
python scripts/prepare_dharavi.py download-rgb --scene-catalog data/raw/sentinel2_scene_catalog.json --scene-id SCENE_ID --boundary data/processed/dharavi/boundary.geojson

# 4. Download and clip the Google Open Buildings shards intersecting the boundary.
python scripts/prepare_dharavi.py download-buildings --boundary data/processed/dharavi/boundary.geojson --precision-target 90 --max-total-download-mb 1000

# 5. Download and clip OpenStreetMap road geometry.
python scripts/prepare_dharavi.py download-roads --boundary data/processed/dharavi/boundary.geojson

# 6. Aggregate the real boundary and building footprints into 10–25 grid blocks.
python scripts/prepare_dharavi.py generate-blocks --boundary data/processed/dharavi/boundary.geojson --buildings data/processed/dharavi/buildings.geojson --target-blocks 15
```

The currently checked-in pilot candidate is the 2016 SRA Kumbhar Wada cluster extract. It is a historical third-party republished boundary, not a current statutory sector boundary or proof that the parcels are legally redevelopable. Review `docs/DATA_PROVENANCE.md` and the adjacent raw-data provenance JSON before using or presenting it.

Block generation is a computational partition, not a cadastral parcel layer or statutory approval. Block IDs are geometry-derived for deterministic reruns with unchanged inputs and grid parameters. Building feature counts are not household counts.

## Validation

```bash
python -m pytest backend/tests/geospatial -q
python -m compileall -q backend/app/geospatial scripts/prepare_dharavi.py
```

Scene-level cloud cover is not an AOI-specific cloud assessment. RGB generation uses SCL classes 8/9/10 to compute a cloud fraction when an SCL asset exists; otherwise the sidecar reports that AOI cloud assessment is unavailable.

All household counts, eligibility categories, occupancy, FSI, height, cost, and revenue values are external scenario assumptions. Satellite imagery and building polygons do not supply them.
