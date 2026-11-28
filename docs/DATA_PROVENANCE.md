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
