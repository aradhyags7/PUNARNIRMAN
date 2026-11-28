"""Contract test configuration.

Makes ``app.schemas`` (backend/app on sys.path via pytest.ini ``pythonpath``)
and the vendored fixture module importable from any test in this directory.
"""

from __future__ import annotations

import sys
from pathlib import Path

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
if str(FIXTURES_DIR) not in sys.path:
    sys.path.insert(0, str(FIXTURES_DIR))
