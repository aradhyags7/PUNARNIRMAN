# Data directory

- `raw/`: bounded source extracts and acquisition metadata; do not commit large archives or restricted data.
- `processed/dharavi/`: reproducible, bounded outputs used by the application.
- `synthetic/`: clearly labelled synthetic fixtures only.

Every processed asset must have provenance and licensing information in `docs/DATA_PROVENANCE.md` and the corresponding manifest. No real data has been acquired yet.
