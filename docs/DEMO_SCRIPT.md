# PUNARNIRMAN — Three-minute demonstration script

Target runtime: 2:50. This is a rehearsal structure, not evidence of a successful live deployment. Replace no placeholders with claims until tested.

## 0:00–0:25 — The human problem

“An occupied neighbourhood cannot simply be demolished and rebuilt. Every construction decision affects families, livelihoods and the capital available for the next phase. PUNARNIRMAN calculates how redevelopment can proceed without leaving modelled households unaccounted for.”

Show the product workspace and Dharavi study-area heading.

## 0:25–0:50 — Geographic grounding

Show the study boundary, cached satellite imagery, building footprints and redevelopment blocks. Explain that geographic layers are source-derived while household, eligibility and financial assumptions are scenario inputs, not census observations.

Before recording, confirm map assets load, attribution is visible and every displayed block ID maps to a solver block.

## 0:50–1:30 — Live optimization

Select the published study scenario, adjust capital, crew capacity and starter housing, then submit the optimization request. Show the actual job ID, QUEUED/RUNNING transitions, terminal solver status and returned plan ID.

Say: “The browser submits a versioned scenario to the backend. Solver state and job execution state are separate; a timeout is never presented as mathematical infeasibility.”

## 1:30–2:10 — Verified plan and timeline

Render returned phase states and financial values only after the independent verification response confirms acceptance. If verification is missing, ambiguous or failed, show the failure state instead.

Say: “The timeline is reconstructed from backend replayed period states. Financial figures are backend-derived; the browser does not invent project economics.”

## 2:10–2:35 — Cost-shock stress test

Submit a 25% construction-cost increase at a selected period using a verified original plan. Show immutable original and revised plan IDs, actual status and verified deltas. Do not claim improvement unless returned data supports it.

## 2:35–2:50 — Close

“PUNARNIRMAN is not an autonomous planning authority. It is a transparent decision-support engine that helps planners compare redevelopment strategies while making assumptions, constraints and trade-offs visible.”

## Recording gates

- [ ] Public HTTPS URL works from a second device/network.
- [ ] API health reports actual queue mode.
- [ ] Geographic assets and attribution are visible.
- [ ] Scenario and provenance labels are accurate.
- [ ] Real backend optimization executes.
- [ ] Job polling reaches a terminal state.
- [ ] Plan is independently verified before timeline rendering.
- [ ] Timeline and finance values are backend-derived.
- [ ] Cost-shock request uses a verified original plan.
- [ ] No console errors; recording is under three minutes.

If the live optimizer fails, do not substitute a scripted successful result. Show the actual failure and disclose it.

## 3D Scene Tour & Interactive Controls (Optional Walkthrough)

1. Open **Map layers** in the left rail to adjust the **Sun time** slider (default `15:00` Mumbai solar azimuth/elevation) from early-morning sunrise shadows (`06:30`) across midday to warm sunset lighting (`17:45`), and toggle individual 3D layers (`Shadows`, `Facade detail`, `Roof props`, `Concept landscaping`, `Ground shading`).
2. Use the top-right camera preset buttons (**Overview**, **Aerial**, **Street level**) to inspect roofscapes, active block clearance (`#d4923a` warm orange pavers under rising podium frames), and completed concept towers (`#62a796` teal pavers with plaza trees), or start the looping **Fly-through** (click **Stop** or drag the map to regain manual control).
3. Switch between **Existing**, **Timeline**, and **Final** across **Massing**, **Construction**, and **Satellite** modes (note how tilted Satellite views soften the 10 m raster cleanly while preserving 0° top-down alignment), and expand **About the 3D model** in the right rail when presenting source provenance.