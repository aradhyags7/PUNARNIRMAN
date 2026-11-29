"""End-to-end Playwright verification against the live local PUNARNIRMAN stack."""

from __future__ import annotations

import json
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

CHROME_PATH = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "outputs"


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    console_errors: list[str] = []
    page_errors: list[str] = []
    failed_requests: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            executable_path=CHROME_PATH,
            headless=True,
            args=[
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
            ],
        )
        context = browser.new_context(viewport={"width": 1366, "height": 768})
        page = context.new_page()
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on(
            "response",
            lambda res: failed_requests.append(f"{res.status} {res.url}")
            if res.status >= 400
            else None,
        )

        t0 = time.perf_counter()
        page.goto("http://127.0.0.1:5173/?profile=1", wait_until="networkidle")
        page.get_by_text("Ready to optimize").wait_for(timeout=15_000)
        page.wait_for_selector("canvas.maplibregl-canvas", timeout=15_000)
        page.wait_for_timeout(1500)
        load_ms = round((time.perf_counter() - t0) * 1000, 1)

        # Verify context buildings loaded in right rail
        ctx_text = page.locator(".right-rail").inner_text()
        assert "OSM context buildings" in ctx_text, "Expected OSM context buildings row"

        page.screenshot(path=str(OUT_DIR / "e2e-existing-1366.jpg"), type="jpeg", quality=88)

        # 1. Generate plan on DHARAVI_SPATIAL_DEMO
        t_opt = time.perf_counter()
        page.get_by_role("button", name="Generate plan").click()
        page.locator(".header-status").get_by_text("independently verified").wait_for(timeout=30_000)
        opt_ms = round((time.perf_counter() - t_opt) * 1000, 1)

        # Switch to Construction mode and step timeline forward & backward
        page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Construction").click()
        page.wait_for_timeout(400)
        for _ in range(3):
            page.get_by_role("button", name="Next").click()
            page.wait_for_timeout(450)
        page.get_by_role("button", name="Previous").click()
        page.wait_for_timeout(450)
        page.get_by_role("button", name="Next").click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(OUT_DIR / "e2e-construction-1366.jpg"), type="jpeg", quality=88)

        # Check Satellite mode works without errors
        sat_btn = page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Satellite")
        if sat_btn.is_enabled():
            sat_btn.click()
            page.wait_for_timeout(500)
        page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Massing").click()
        page.wait_for_timeout(500)

        # 2. Switch to 1920x1080 and test synchronized Before | After split comparison
        page.set_viewport_size({"width": 1920, "height": 1080})
        page.wait_for_timeout(500)
        page.get_by_role("button", name="Before | After").click()
        page.wait_for_timeout(1500)
        assert page.locator(".map-split-overlay canvas.maplibregl-canvas").count() == 1
        page.screenshot(path=str(OUT_DIR / "e2e-split-compare-1920.jpg"), type="jpeg", quality=88)
        page.get_by_role("button", name="Before | After").click()
        page.wait_for_timeout(400)

        # Capture profiler output
        perf_raw = page.locator('[data-testid="map-performance"]').text_content()
        perf_json = json.loads(perf_raw) if perf_raw else {}

        # 3. Trigger +25% cost shock replanning -> inspect Compare view
        page.get_by_role("button", name="Replan with +25% cost").click()
        page.get_by_role("heading", name="Financial Intelligence & Scenario Comparison").wait_for(timeout=30_000)
        page.wait_for_timeout(600)
        compare_text = page.locator(".analysis-view").inner_text()
        assert "Construction cost shock" in compare_text
        assert "Financial deadlock benchmark" in compare_text
        page.screenshot(path=str(OUT_DIR / "e2e-compare-1920.jpg"), type="jpeg", quality=88)

        # 4. Inspect Report view (4 categories + Unmodelled + Solver telemetry)
        page.get_by_role("navigation", name="Planning workspace").get_by_role("button", name="Report").click()
        page.get_by_role("heading", name="Computational Feasibility Report").wait_for(timeout=10_000)
        report_text = page.locator(".analysis-view").inner_text()
        for heading in (
            "Solver telemetry",
            "Housing & Rehabilitation",
            "Financial Feasibility",
            "Construction & Scheduling",
            "Geographic & Scenario Constraints",
            "Unmodelled Real-World Factors",
        ):
            assert heading in report_text, f"Missing report section: {heading}"
        page.screenshot(path=str(OUT_DIR / "e2e-report-1920.jpg"), type="jpeg", quality=88)

        # 5. Test Infeasible scenario (initial_capital = 1000000)
        page.get_by_role("navigation", name="Planning workspace").get_by_role("button", name="Workspace").click()
        cap_input = page.get_by_label("Initial capital")
        cap_input.fill("1000000")
        page.get_by_role("button", name="Generate plan").click()
        page.locator(".header-status").get_by_text("Infeasible").wait_for(timeout=20_000)
        page.get_by_role("button", name="View report").click()
        page.get_by_text("Solver resource diagnostics").wait_for(timeout=10_000)

        # 6. Test DHARAVI_PARAMETRIC_CPWD_V1 scenario
        page.get_by_role("navigation", name="Planning workspace").get_by_role("button", name="Workspace").click()
        page.get_by_label("Study scenario").select_option("DHARAVI_PARAMETRIC_CPWD_V1")
        page.wait_for_timeout(400)
        page.get_by_role("button", name="Generate plan").click()
        page.locator(".header-status").get_by_text("independently verified").wait_for(timeout=30_000)
        page.get_by_role("button", name="Final").click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(OUT_DIR / "e2e-parametric-1920.jpg"), type="jpeg", quality=88)

        browser.close()

    summary = {
        "initial_load_ms": load_ms,
        "dharavi_optimize_roundtrip_ms": opt_ms,
        "map_performance": perf_json,
        "console_errors": console_errors,
        "page_errors": page_errors,
        "failed_requests": failed_requests,
    }
    (OUT_DIR / "e2e-verification-summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    if console_errors or page_errors or failed_requests:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
