# Geospatial Data Provenance

## Purpose

This document records the sources, retrieval metadata, processing methods, licences, and limitations of the Dharavi pilot dataset. No dataset should be described as observed until it has actually been retrieved and inspected.


## Official geographic study-area reference (provisional)

The Dharavi Redevelopment Project / Slum Rehabilitation Authority states that the Dharavi Notified Area (DNA) covers approximately 178.30 hectares and describes its outer limits using named roads, creeks, and railway tracks:

- Official DRP/SRA page: https://drpmumbai.maharashtra.gov.in/en/Master-Plan/Sanctioned-planning-proposals-for-DNA
- The page cites notification TPB 4304/322/CR56/04/UD-11 dated 09.03.2005.

A Maharashtra Government Gazette notification dated 24 January 2025 describes Sector 2 as bounded by:

- North: Sant Rohidas Marg
- North-East: LBS Marg / Sant Rohidas Marg junction
- East and South-East: Central Railway tracks
- South and South-West: 60 Feet Road
- West and North-West: 90 Feet Road

Official Gazette PDF: https://cdnbbsr.s3waas.gov.in/s30bf727e907c5fc9d5356f11e4c45d613/uploads/2025/05/202505011610970184.pdf

Sector 2 is the **provisional pilot candidate**, subject to a GIS boundary being digitized from an authoritative georeferenced plan or reconstructed from verified road/rail geometry and checked against the official plan. The Gazette's textual road descriptions are not polygon coordinates. Do not create a rectangle from a rough map viewport and call it the legal Sector 2 boundary.

This administrative/planning reference does not make every parcel available for redevelopment. Until independently confirmed and explicitly approved as a scenario assumption, parcels must remain `candidate` or `unknown`; no land-ownership, statutory permission, or legal approval is inferred from a map layer.

## Satellite imagery

- Provider/catalog: Element 84 Earth Search STAC API
- Endpoint: https://earth-search.aws.element84.com/v1
- Collection: `sentinel-2-l2a`
- Product: Sentinel-2 Level-2A surface reflectance
- RGB bands: B04 (red), B03 (green), B02 (blue)
- Published scene: `S2C_43QBB_20261112_0_L2A`, acquired 12 November 2026
- The 282 × 285 RGBA map image covers the study bounding box and 900 metres of surrounding terrain. WGS84 corners, asset URLs, scaling, and attribution are in [the raster sidecar](../data/processed/dharavi/satellite_rgb.metadata.json).
- The scene classification layer detected 0% cloud and 0% shadow over valid pixels inside the study polygon.
- Copernicus legal notice: https://cds.climate.copernicus.eu/licences/ec-sentinel
- Derived PNG attribution: `Contains modified Copernicus Sentinel data [Year]`
- Scene-level cloud percentage is only a coarse filter; cloud contamination must be checked over the actual study area
- Sentinel-2 is neighbourhood-scale context and must not be used to identify individual households

## Building footprints

### Preferred source: Google Open Buildings V3

- Dataset: Google Research Open Buildings V3
- Source: https://sites.research.google/open-buildings/
- Public data root: https://storage.googleapis.com/open-buildings-data/v3
- Tile index: `score_thresholds_s2_level_4.csv`
- Polygon shards: `polygons_s2_level_4_gzip/{s2_token}_buildings.csv.gz`
- Format: gzip-compressed CSV with polygon WKT, centroid latitude/longitude, source polygon area, confidence score, and full Plus Code
- Version/inference date: V3, inference carried out in May 2023
- Licence selected for this project: CC BY 4.0
- Attribution: Google Research, Open Buildings V3

Only intersecting S2 level-4 shards should be downloaded. Use the cell-specific confidence threshold table when selecting an estimated 80%, 85%, or 90% precision threshold. These thresholds are model-derived estimates, not a guarantee of local precision. Retain confidence scores and threshold provenance.

The processing pipeline clips the downloaded polygons to the pilot boundary and computes clipped footprint area in EPSG:32643. The source footprint area remains a separate attribute. A footprint detection must never be interpreted as one household, one occupied dwelling, a cadastral parcel, or legal redevelopment availability.

### Fallback: OpenStreetMap

OpenStreetMap building polygons are a documented fallback if the Open Buildings shard is missing or unsuitable. OSM attribution and ODbL obligations must be followed. The source and completeness limitations must be stated separately. OSM data is not silently mixed into Google Open Buildings output.

The published layer has 1,785 detections clipped to the pilot boundary. The underlying Open Buildings shard was retrieved on 28 November 2026. The [footprint sidecar](../data/processed/dharavi/buildings_published_min.provenance.json) records the shard ID, the published minimum confidence of 0.65 and the clipping method.

## Study boundary

The current pilot is the historical Kumbhar Wada cluster union documented below. The WGS84 publication is [boundary.geojson](../data/processed/dharavi/boundary.geojson).

## Processing conventions

- Interchange and web map geometries: EPSG:4326
- Metric area calculations: verified projected CRS suitable for Mumbai (initial candidate EPSG:32643)
- Repair invalid geometries and record counts before/after repair
- Clip source features to the selected pilot boundary
- Deduplicate only when source identifiers or defensible spatial criteria establish duplicates
- Aggregate buildings into non-overlapping computational redevelopment blocks
- Never equate footprint count with household count

## Assumptions

Household counts, eligibility categories, FSI, height limits, construction costs, and revenue assumptions must be explicitly labelled `estimated`, `synthetic`, or `user_provided` as applicable. Satellite imagery and footprints cannot establish household identity, tenure, eligibility, income, structural safety, or legal developability.

## Retrieval log

The checked-in Sentinel-2 image, 1,785 Google Open Buildings detections and 20 OpenStreetMap road features are usable without network access at runtime. The [road sidecar](../data/processed/dharavi/roads.provenance.json) records the 28 November 2026 query, OSM identifiers, licensing, and extent.


## Redevelopment block partition

The initial block generator uses a bounded grid clipped to the approved study-area geometry. The generated polygons are computational units for modelling only, not official land parcels, cadastral boundaries, or statutory redevelopment blocks. The grid selection, geometry hashes, coverage, and area checks are written to a block manifest. Each building-footprint feature is assigned to one block using maximum intersection area with a deterministic block-ID tie-break. Footprint area is unioned inside each block to avoid double-counting overlapping detections.

All blocks default to `land_status=unknown`. No visually vacant-looking or merely included parcel is promoted to `scenario_approved`. That status requires an explicit, separately justified scenario authorization from the project team.

The published set contains 15 computational blocks. The [Dharavi spatial demonstration](../data/synthetic/dharavi_spatial_demo.json) links eight blocks by their stable GeoJSON IDs. The demonstration assumes eligibility for these eight blocks within the model only. Household counts, starter homes, construction configurations, crews, costs and revenue are synthetic. Starter housing has no published location. The published GIS retains its recorded land status.

The [digital twin notes](DIGITAL_TWIN.md) document the 4 m existing-building height assumption, proposed envelope generation and validation, and local browser measurements.


## Roads and street network

- Source: OpenStreetMap highway ways via Overpass API
- Endpoint used by default: https://overpass-api.de/api/interpreter
- Licence: Open Database License (ODbL) 1.0
- Attribution: © OpenStreetMap contributors
- Query: highway-tagged ways intersecting the selected boundary's WGS84 bounding box, subsequently clipped to the exact study-area polygon
- Retrieval time, returned OSM way IDs, endpoint, output feature count and query extent are recorded in the road provenance sidecar.

OSM road coverage and positional accuracy vary by area. A mapped road is not evidence of an approved right-of-way, land access, or a redevelopment parcel boundary. OSM features are not silently merged with official planning geometries.


## Provisional pilot boundary: Kumbhar Wada (historical SRA clusters)

A bounded candidate pilot polygon has been selected from three features in the third-party republished SRA slum-cluster dataset dated 2016:

- `GN_074A` (source objectid 1235), Kumbhar Wada
- `GN_074B` (source objectid 1245), Kumbhar Wada
- `GN_074C` (source objectid 2133), Kumbhar Wada

The source attributes report a combined feature area of approximately 141,437 m². The source features are preserved without coordinate edits in `data/raw/dharavi_sra_2016_kumbhar_wada.geojson`; their retrieval source, original blob SHA, author attribution, CC BY 4.0 licence and limitations are in the adjacent provenance JSON.

An independent current attribute cross-check is available in the Slum Rehabilitation Authority, BrihanMumbai's **Slum Cluster List 2024**, page 9. It lists all three IDs under Ward G/N, Village Division DHARAVI, Taluka MUMBAI CITY, with the Kumbhar Wada name and shape areas 66,090.26 m², 40,230.34 m² and 35,116.65 m² respectively:

https://media.sra.gov.in/sra-automation/sra-website/content/1731566774802_3204_Slum%20Cluster%202024.pdf

This official list confirms current cluster IDs and tabular area attributes, but does not supply polygon coordinates. The checked-in GeoJSON geometry still comes from the 2016 third-party republished spatial layer. Do not represent the polygon coordinates as an official 2024 survey boundary.

Original dataset repository: https://github.com/sanjanakrishnan/mumbai_spatial_data

Original dataset file: https://github.com/sanjanakrishnan/mumbai_spatial_data/blob/main/SRA_2000_2012_2016/SRAslums_2016.geojson

Repository README and stated CC BY 4.0 attribution: https://github.com/sanjanakrishnan/mumbai_spatial_data/blob/main/README.md

**Status: provisional historical study-area candidate only.** These are SRA slum-cluster polygons from a 2016 republished dataset, not a current official DNA boundary, not official sector boundaries, not cadastral parcels, and not proof of current ownership, consent or legal redevelopment permission. The source's `fstatus` field is retained as source metadata only; it is not interpreted as a current legal approval. The pilot must be reconciled with current official planning material and reviewed by the team before being described as an authoritative redevelopment boundary.

---

## Surrounding Geographic Context (OpenStreetMap ODbL 1.0)

- **Source:** OpenStreetMap via Overpass API (`© OpenStreetMap contributors`, ODbL 1.0)
- **Files:** `data/processed/dharavi/context_buildings.geojson` (`2,020` buildings), `context_roads.geojson` (`680` road segments), `context_railways.geojson` (`12` railway track segments), `context.provenance.json`
- **Spatial Separation:** Context building polygons are clipped strictly outside the Kumbhar Wada `boundary.geojson` (`EPSG:32643`, `< 0.05 m²` intersection tolerance) and remain unchanged throughout all optimization and timeline simulations.
- **Height Hierarchy:** `62` surrounding OSM buildings carry source-derived `height` or `building:levels` (`3 m/floor`) tags; untagged buildings and all `1,785` Kumbhar Wada study footprints (where `0` OSM height tags overlapped) retain the documented `Illustrative 4 m assumption`.

## Satellite Imagery Provider Configuration

By default (zero credentials required), the frontend renders bundled **10 m Copernicus Sentinel-2 Level-2A** (`S2C_43QBB_20261112_0_L2A`) for neighbourhood-level geographic context.

To enable sub-metre licensed satellite tiles in MapLibre (`frontend/.env.local`), configure one of:
- **MapTiler Satellite v2:** `VITE_SATELLITE_PROVIDER=maptiler` and `VITE_MAPTILER_KEY=<api_key>`
- **Mapbox Satellite:** `VITE_SATELLITE_PROVIDER=mapbox` and `VITE_MAPBOX_TOKEN=<public_token>`
- **Custom Licensed XYZ Tile Server:** `VITE_SATELLITE_PROVIDER=custom`, `VITE_SATELLITE_TILE_URL=<url>`, and `VITE_SATELLITE_ATTRIBUTION=<attribution>`

If a configured high-resolution tile request fails or credentials are absent, the map falls back cleanly to bundled Sentinel-2 or Architectural Massing mode without blocking the workflow.

