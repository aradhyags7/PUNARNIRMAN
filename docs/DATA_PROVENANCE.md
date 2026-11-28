# Geospatial Data Provenance

## Purpose

This document records the sources, retrieval metadata, processing methods, licences, and limitations of the Dharavi pilot dataset. No dataset should be described as observed until it has actually been retrieved and inspected.

## Satellite imagery

- Provider/catalog: Element 84 Earth Search STAC API
- Endpoint: https://earth-search.aws.element84.com/v1
- Collection: `sentinel-2-l2a`
- Product: Sentinel-2 Level-2A surface reflectance
- Bands planned for RGB: B04 (red), B03 (green), B02 (blue)
- Scene ID, acquisition datetime, asset hrefs, and processing metadata: to be populated from the selected STAC item
- Scene-level cloud percentage is only a coarse filter; cloud contamination must be checked over the actual study area
- Sentinel-2 is neighbourhood-scale context and must not be used to identify individual households

## Building footprints

Candidate sources under evaluation:

1. Google Open Buildings (verify the exact release, India coverage, format, licence, and attribution terms before download)
2. OpenStreetMap building polygons (ODbL; preserve attribution and comply with share-alike obligations)

Selected source, dataset version, retrieval time, licence, source feature identifiers, and completeness limitations: pending acquisition and inspection.

## Study boundary

The pilot boundary must be selected from an inspectable geographic source and documented with its source, retrieval date, selection rationale, and limitations. It must not be invented or described as representing all of Dharavi.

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

No external geospatial dataset has yet been downloaded into the repository. Add a dated entry for each actual acquisition, including source URL, acquisition/retrieval date, exact dataset/item ID, licence, processing steps, and known limitations.
