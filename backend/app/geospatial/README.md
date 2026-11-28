# Geospatial module

Current implementation milestone: Sentinel-2 L2A STAC scene discovery by an explicit EPSG:4326 bounding box and timezone-aware date interval.

The search function returns metadata only. It does not download imagery, calculate AOI cloud fraction, or choose a scene automatically. Do not treat the scene-level cloud percentage as sufficient for final scene selection.

Next stages: verified pilot boundary, STAC scene inspection, B04/B03/B02 raster acquisition and clipping, AOI cloud assessment, building footprint acquisition/cleaning, road-aware or grid block aggregation, and standardized scenario construction.
