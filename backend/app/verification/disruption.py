"""Cost policies for independent replay of construction commitments."""

from app.schemas import CostIncreaseDisruption


def expenditure_at(
    original_cost: int, start_period: int, disruption: CostIncreaseDisruption | None
) -> int:
    if disruption is None or start_period < disruption.effective_period:
        return original_cost
    shocked_cost = original_cost * (10_000 + disruption.increase_basis_points)
    return (shocked_cost + 9_999) // 10_000
