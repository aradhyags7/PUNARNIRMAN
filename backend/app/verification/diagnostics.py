"""Step 5 of verification: human-readable failure diagnostics.

Every explanation uses ACTUAL scenario/schedule values (block ids, periods,
counts, INR amounts) so a non-technical judge can read exactly what went
wrong and why, e.g.:

    "Block B3 cannot begin displacement in period 2 because the required
    compatible housing capacity is not available until period 3."

``explain_report`` renders the whole report as plain sentences: one per
failed check plus a closing summary line.
"""

from __future__ import annotations

from app.schemas import HousingCounts

CATEGORY_LABELS: dict[str, str] = {
    "standard": "standard",
    "accessible": "accessible",
    "livelihood": "livelihood",
}


def format_housing(housing: HousingCounts) -> str:
    """Human-readable category counts: '10 standard, 2 accessible, 3 livelihood'."""
    parts = [
        f"{getattr(housing, q)} {CATEGORY_LABELS[q]}"
        for q in ("standard", "accessible", "livelihood")
    ]
    return ", ".join(parts)


def explain_housing_shortage(
    period: int,
    category: str,
    demand: int,
    available: int,
    block_ids: list[str],
) -> str:
    """Explanation for a §4.2 housing-cascade violation."""
    blocks = ", ".join(sorted(set(block_ids))) if block_ids else "the scheduled block"
    return (
        f"Block {blocks} cannot begin displacement in period {period} because "
        f"the required {CATEGORY_LABELS[category]} housing capacity is not "
        f"available: {demand} {CATEGORY_LABELS[category]} households are "
        f"displaced but only {available} compatible vacant units exist at "
        f"that point."
    )


def explain_compatibility_violation(
    period: int,
    category: str,
    demand: int,
    available: int,
    block_ids: list[str],
) -> str:
    """Explanation for a §5 step-6 compatibility (simultaneous allocation) violation."""
    blocks = ", ".join(sorted(set(block_ids))) if block_ids else "the scheduled block"
    return (
        f"Block {blocks} cannot begin displacement in period {period} because "
        f"it requires {demand} compatible {CATEGORY_LABELS[category]} vacant "
        f"units but only {available} are available for simultaneous "
        f"allocation at that period."
    )


def explain_cash_violation(period: int, balance: int) -> str:
    """Explanation for a §4.4 non-negative cash violation."""
    return (
        f"The cash balance falls to {balance:,} INR at the end of period "
        f"{period}, violating the approved minimum of 0 INR (§4.4)."
    )


def explain_crew_violation(period: int, active: int, capacity: int) -> str:
    """Explanation for a §4.3 crew-capacity violation."""
    return (
        f"{active} construction crews are active in period {period}, but the "
        f"scenario allows at most {capacity} parallel crews."
    )


def explain_revenue_timing(
    block_id: str | None,
    credited_period: int,
    approved_period: int,
) -> str:
    """Explanation for a revenue-credited-too-early violation."""
    block = block_id or "a block"
    return (
        f"Revenue for {block} is credited in period {credited_period}, before "
        f"its approved receipt period {approved_period} (completion plus the "
        f"sale revenue lag)."
    )


def explain_report(report) -> list[str]:
    """Render a VerificationReport as plain sentences for a judge.

    ACCEPTED reports produce one summary sentence; REJECTED reports produce
    one sentence per failed check plus a closing summary.
    """
    failed = [check for check in report.checks if not check.passed]
    if not failed:
        return [
            f"Schedule '{report.plan_id}' for scenario '{report.scenario_id}' "
            f"passed all {len(report.checks)} independent checks."
        ]
    sentences = [
        check.explanation or check.message or f"Check {check.check_id} failed."
        for check in failed
    ]
    sentences.append(
        f"Schedule '{report.plan_id}' for scenario '{report.scenario_id}' is "
        f"REJECTED: {len(failed)} of {len(report.checks)} checks failed."
    )
    return sentences
