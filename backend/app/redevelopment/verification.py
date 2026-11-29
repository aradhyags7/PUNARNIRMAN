"""Independent event replay. The verifier does not import the solver."""
from __future__ import annotations

from collections import defaultdict

from .contracts import CATEGORIES, Ledger, Movement, PeriodState, Scenario, Schedule, Shock, Units, Verification


def verify(inputs: Scenario, candidate: Schedule, *, parent: Schedule | None = None, shock: Shock | None = None) -> Verification:
    failures: dict[str, list[str]] = defaultdict(list)
    checks = {
        "scope": "passed", "site_and_configurations": "passed", "readiness_and_return": "passed",
        "transit_compatibility": "passed", "household_conservation": "passed", "crews": "passed",
        "finances": "passed", "commitments": "passed" if shock else "not_assessed",
        "legal_and_structural_approval": "not_assessed",
    }
    rows = {row.id: row for row in candidate.blocks}
    blocks = {block.id: block for block in inputs.blocks}
    facility = candidate.facility
    site = next((site for site in inputs.sites if site.id == facility.id and site.eligible), None)
    transit = next((cfg for cfg in site.configurations if cfg.id == facility.configuration and cfg.geometry_validated), None) if site else None
    if len(rows) != len(candidate.blocks) or rows.keys() != blocks.keys():
        failures["scope"].append("Required block identifiers must occur exactly once.")
    if transit is None:
        failures["site_and_configurations"].append("The selected facility or configuration is ineligible.")
    elif (facility.finish != facility.start + transit.duration or facility.operational != facility.finish + transit.readiness
          or facility.operational > inputs.horizon):
        failures["readiness_and_return"].append("Facility construction, readiness or horizon differs from its configuration.")
    chosen = {}
    for block_id, row in rows.items():
        block = blocks.get(block_id)
        cfg = next((cfg for cfg in block.configurations if cfg.id == row.configuration and cfg.geometry_validated), None) if block and block.eligible else None
        if cfg is None or block is None or not cfg.capacity.covers(block.households):
            failures["site_and_configurations"].append(f"{block_id}: ineligible development or insufficient compatible permanent housing.")
            continue
        chosen[block_id] = cfg
        if (row.move_in != row.start - inputs.move_in_periods or row.move_in < facility.operational
            or row.finish != row.start + cfg.duration or row.returned != row.finish + cfg.readiness + inputs.return_periods
            or row.returned > inputs.horizon):
            failures["readiness_and_return"].append(f"{block_id}: move, construction, return or horizon violates the configured sequence.")
    if (parent is None) != (shock is None):
        failures["commitments"].append("Prior schedule and cost shock must be provided together.")
    if parent and shock:
        if shock.effective_period >= inputs.horizon:
            failures["commitments"].append("The cost shock period must be within the construction horizon.")
        if (parent.facility.start < shock.effective_period or facility.start < shock.effective_period) and parent.facility != facility:
            failures["commitments"].append("The selected transit facility changes a historical commitment.")
        frozen = {row.id: row for row in parent.blocks if row.move_in < shock.effective_period}
        revised = {row.id: row for row in candidate.blocks if row.move_in < shock.effective_period}
        if frozen != revised:
            failures["commitments"].append("At least one historical relocation or construction commitment changed.")

    def report(**result) -> Verification:
        return Verification(
            accepted=not failures, failures=[line for messages in failures.values() for line in messages],
            checks={name: "failed" if name in failures else status for name, status in checks.items()}, **result,
        )

    if failures:
        for name in ("transit_compatibility", "household_conservation", "crews", "finances"):
            checks[name] = "not_assessed"
        return report(periods=[])

    def charge(ledger, cfg, period: int, category: str):
        bps = shock.increase_bps if shock and period >= shock.effective_period else 0
        whole, fraction = divmod(cfg.construction_inr * (10_000 + bps), 10_000)
        setattr(ledger, category, getattr(ledger, category) + whole + int(fraction > 0))
        for field in ("demolition", "infrastructure", "overhead", "land"):
            setattr(ledger, field, getattr(ledger, field) + getattr(cfg, field + "_inr"))

    assert site is not None and transit is not None
    periods = []
    cash = inputs.capital_inr
    complete_at = max(row.returned for row in rows.values())
    occupancy_months = 0
    peak = 0
    moves_distance = 0 if all(key in site.distance_m for key in rows) else None
    if moves_distance is not None:
        moves_distance = 2 * sum(blocks[key].households.total() * site.distance_m[key] for key in rows)
    locations = {key: "original" for key in rows}
    homes = Units(**{q: sum(getattr(block.households, q) for block in blocks.values()) for q in CATEGORIES})
    for p in range(inputs.horizon + 1):
        ledger = Ledger()
        crews = transit.crews if facility.start <= p < facility.finish else 0
        cash_at_open = cash
        if p == facility.start:
            charge(ledger, transit, p, "transit_construction")
        capacity = transit.capacity if facility.operational <= p < complete_at else Units()
        if facility.operational <= p < complete_at:
            ledger.transit_operation = site.operating_inr_per_period
        if p == complete_at:
            ledger.disposition = site.disposition_inr
        returned = []
        departures = []
        active = []
        completed = []
        revenue = 0
        # Place every eligible return before counting new occupants in this period.
        for key, row in rows.items():
            if row.returned == p:
                if locations[key] != "transit" or row.finish > p:
                    failures["household_conservation"].append(f"{key}: invalid permanent return in period {p}.")
                locations[key] = "permanent"
                returned.append(Movement(block_id=key, site_id=site.id, households=blocks[key].households,
                                         distance_m=site.distance_m.get(key)))
        for key, row in rows.items():
            cfg = chosen[key]
            if row.move_in == p:
                if locations[key] != "original":
                    failures["household_conservation"].append(f"{key}: original housing was unavailable before its move.")
                locations[key] = "transit"
                departures.append(Movement(block_id=key, site_id=site.id, households=blocks[key].households,
                                           distance_m=site.distance_m.get(key)))
            if row.start == p:
                if locations[key] != "transit":
                    failures["readiness_and_return"].append(f"{key}: housing remained occupied at demolition.")
                charge(ledger, cfg, p, "redevelopment_construction")
            if row.start <= p < row.finish:
                crews += cfg.crews
                active.append(key)
            if row.finish == p:
                completed.append(key)
            if row.finish + cfg.revenue_lag == p:
                revenue += cfg.sale_revenue_inr
        ledger.relocation = inputs.relocation_inr_per_household * sum(
            move.households.total() for move in departures + returned
        )
        totals = {
            place: Units(**{q: sum(getattr(blocks[key].households, q) for key in rows if locations[key] == place) for q in CATEGORIES})
            for place in ("original", "transit", "permanent")
        }
        for q in CATEGORIES:
            if sum(getattr(value, q) for value in totals.values()) != getattr(homes, q):
                failures["household_conservation"].append(f"Household conservation failed for {q} in period {p}.")
            if getattr(totals["transit"], q) > getattr(capacity, q):
                failures["transit_compatibility"].append(f"Transit capacity exceeded for {q} in period {p}.")
        if crews > inputs.crews:
            failures["crews"].append(f"Crew capacity exceeded in period {p}.")
        cash += revenue - ledger.sum()
        if cash < 0:
            failures["finances"].append(f"Cash fell below zero in period {p}.")
        occupancy_months += totals["transit"].total() * inputs.period_months
        peak = max(peak, totals["transit"].total())
        facility_state = ("scheduled" if p < facility.start else "construction" if p < facility.finish else
                          "readiness" if p < facility.operational else "operational" if p < complete_at else site.disposition)
        periods.append(PeriodState(
            period=p, original_households=totals["original"], transit_households=totals["transit"],
            permanent_households=totals["permanent"], transit_capacity=capacity,
            transit_occupants={key: blocks[key].households for key in rows if locations[key] == "transit"},
            active_blocks=active, completed_blocks=completed, active_crews=crews,
            relocations=departures, returns=returned, facility_state=facility_state,
            opening_cash_inr=cash_at_open, cash_inr=cash, revenue_inr=revenue, expenditure=ledger,
        ))
    if periods[-1].permanent_households != homes:
        failures["household_conservation"].append("Permanent housing does not account for the full modelled population.")
    return report(
        periods=periods, completion_period=complete_at, peak_transit=peak,
        household_months=occupancy_months, total_expenditure_inr=sum(row.expenditure.sum() for row in periods),
        minimum_cash_inr=min([inputs.capital_inr, *(row.cash_inr for row in periods)]),
        realized_revenue_inr=sum(row.revenue_inr for row in periods),
        pending_revenue_inr=sum(chosen[key].sale_revenue_inr for key, row in rows.items()
                               if row.finish + chosen[key].revenue_lag > inputs.horizon),
        crew_utilization_percent=round(100 * sum(row.active_crews for row in periods) / (complete_at * inputs.crews), 2) if complete_at else 0,
        weighted_relocation_metres=moves_distance,
    )
