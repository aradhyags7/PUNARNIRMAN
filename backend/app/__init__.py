"""PUNARNIRMAN backend application package (namespace root).

Subpackages are owned per module:
- ``schemas``      (Shrikar)  canonical shared contracts
- ``api``          (Shrikar)  FastAPI layer
- ``services``     (Shrikar)  orchestration
- ``storage``      (Shrikar)  persistence
- ``workers``      (Shrikar)  queue + optimization workers
- ``verification`` (Shrikar)  independent event-replay verification
- ``finance``      (Shrikar)  financial calculations
- ``optimizer``    (Aradhya)  CP-SAT optimization engine
- ``geospatial``   (Harsh)    preprocessing pipeline
"""
