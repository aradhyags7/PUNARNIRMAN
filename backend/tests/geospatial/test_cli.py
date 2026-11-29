from pathlib import Path
import subprocess
import sys


REPOSITORY_ROOT = Path(__file__).resolve().parents[3]


def test_preparation_cli_exposes_all_geospatial_stages():
    result = subprocess.run(
        [sys.executable, "scripts/prepare_dharavi.py", "--help"],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    for command in (
        "prepare-boundary",
        "search-imagery",
        "download-rgb",
        "download-buildings",
        "download-roads",
        "generate-blocks",
    ):
        assert command in result.stdout
