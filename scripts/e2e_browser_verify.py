"""End-to-end hardware-GPU Playwright verification against the live local PUNARNIRMAN stack."""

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
                "--headless=new",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
                "--use-gl=angle",
                "--use-angle=d3d11",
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
        page.wait_for_timeout(1200)
        load_ms = round((time.perf_counter() - t0) * 1000, 1)

        # Verify OSM context loaded
        ctx_text = page.locator(".right-rail").inner_text()
        assert "OSM context buildings" in ctx_text, "Expected OSM context buildings row"

        # Verify Satellite mode imagery alignment & attribution
        sat_btn = page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Satellite")
        assert sat_btn.is_enabled(), "Expected bundled Sentinel-2 satellite mode enabled"
        sat_btn.click()
        page.wait_for_timeout(600)
        sat_source_text = page.locator(".map-source").inner_text()
        assert "Copernicus Sentinel-2" in sat_source_text, f"Unexpected satellite attribution: {sat_source_text}"
        page.screenshot(path=str(OUT_DIR / "rc-satellite-1366.jpg"), type="jpeg", quality=88)

        # Switch back to Massing and capture 1366x768 baseline
        page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Massing").click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(OUT_DIR / "rc-existing-1366.jpg"), type="jpeg", quality=88)

        # 1. Generate plan on DHARAVI_SPATIAL_DEMO
        t_opt = time.perf_counter()
        page.get_by_role("button", name="Generate plan").click()
        page.locator(".header-status").get_by_text("independently verified").wait_for(timeout=30_000)
        opt_ms = round((time.perf_counter() - t_opt) * 1000, 1)

        # 2. Switch to Construction mode and exercise Play / Pause / Restart / Scrub / Reverse
        page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Construction").click()
        page.wait_for_timeout(300)
        page.get_by_role("button", name="Play").click()
        page.wait_for_timeout(2400)
        page.get_by_role("button", name="Pause").click()
        page.get_by_role("button", name="Restart").click()
        page.wait_for_timeout(300)
        page.get_by_role("button", name="Play").click()
        page.wait_for_timeout(1800)
        page.get_by_role("button", name="Pause").click()
        page.get_by_role("button", name="Previous").click()
        page.wait_for_timeout(450)
        page.get_by_role("button", name="Next").click()
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT_DIR / "rc-construction-1366.jpg"), type="jpeg", quality=88)

        # Exercise camera zoom/pan/rotate
        canvas = page.locator("canvas.maplibregl-canvas").first
        box = canvas.bounding_box()
        assert box is not None
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(cx, cy)
        page.mouse.wheel(0, -180)
        page.wait_for_timeout(250)
        page.mouse.down()
        page.mouse.move(cx + 80, cy + 40, steps=6)
        page.mouse.up()
        page.wait_for_timeout(300)
        page.get_by_role("button", name="Fit study area").click()
        page.wait_for_timeout(500)

        # 3. 1920x1080 synchronized Before | After split comparison
        page.set_viewport_size({"width": 1920, "height": 1080})
        page.get_by_role("group", name="Rendering mode").get_by_role("button", name="Massing").click()
        page.wait_for_timeout(400)
        page.get_by_role("button", name="Before | After").click()
        page.wait_for_timeout(1400)
        assert page.locator(".map-split-overlay canvas.maplibregl-canvas").count() == 1
        split_slider = page.get_by_label("Before and after split divider")
        split_slider.fill("62")
        page.wait_for_timeout(400)
        page.screenshot(path=str(OUT_DIR / "rc-split-compare-1920.jpg"), type="jpeg", quality=88)
        page.get_by_role("button", name="Before | After").click()
        page.wait_for_timeout(400)

        perf_raw = page.locator('[data-testid="map-performance"]').text_content()
        perf_json = json.loads(perf_raw) if perf_raw else {}

        # 4. +25% Cost Shock Replanning -> Compare View
        page.get_by_role("button", name="Replan with +25% cost").click()
        page.get_by_role("heading", name="Financial Intelligence & Scenario Comparison").wait_for(timeout=30_000)
        page.wait_for_timeout(500)
        page.screenshot(path=str(OUT_DIR / "rc-compare-1920.jpg"), type="jpeg", quality=88)

        # 5. Report View
        page.get_by_role("navigation", name="Planning workspace").get_by_role("button", name="Report").click()
        page.get_by_role("heading", name="Computational Feasibility Report").wait_for(timeout=10_000)
        page.screenshot(path=str(OUT_DIR / "rc-report-1920.jpg"), type="jpeg", quality=88)

        # 6. Parametric CPWD Scenario live solve & verify
        page.get_by_role("navigation", name="Planning workspace").get_by_role("button", name="Workspace").click()
        page.get_by_label("Study scenario").select_option("DHARAVI_PARAMETRIC_CPWD_V2")
        page.wait_for_timeout(400)
        page.get_by_role("button", name="Generate plan").click()
        page.locator(".header-status").get_by_text("independently verified").wait_for(timeout=30_000)
        page.get_by_role("button", name="Final").click()
        page.wait_for_timeout(600)
        page.screenshot(path=str(OUT_DIR / "rc-parametric-1920.jpg"), type="jpeg", quality=88)

        # 7. Test offline cached verified snapshot fallback when API returns 503/unreachable
        offline_ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        off_page = offline_ctx.new_page()
        off_page.route("**/api/v1/**", lambda route: route.abort())
        off_page.goto("http://127.0.0.1:5173/", wait_until="domcontentloaded")
        off_page.get_by_role("button", name="Load cached verified demo").wait_for(timeout=15_000)
        off_page.get_by_role("button", name="Load cached verified demo").click()
        off_page.locator(".header-status").get_by_text("Cached verified snapshot").wait_for(timeout=10_000)
        off_page.wait_for_timeout(600)
        off_page.screenshot(path=str(OUT_DIR / "rc-offline-snapshot-1366.jpg"), type="jpeg", quality=88)
        offline_ctx.close()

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
