"""Shared foundations for the canonical contract schemas (Shrikar-owned).

Every shared contract model rejects unknown fields (``extra="forbid"``),
matching the frozen optimizer contract (Aradhya's
``app/optimizer/contracts.py``, schema 1.0). Changing the canonical version
requires team approval; see docs/CONTRACT_CHANGE_POLICY.md.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict

SCHEMA_VERSION: str = "1.0"
"""Canonical wire-contract version shared by every payload schema.

Bumping this value is a breaking change requiring team approval per
docs/CONTRACT_CHANGE_POLICY.md. The optimizer's frozen contract is pinned to
"1.0"; any change must be coordinated with Aradhya first.
"""


class BaseContractModel(BaseModel):
    """Base class for every shared contract model: strict unknown-field rejection."""

    model_config = ConfigDict(extra="forbid")


def coerce(model_cls: type[BaseContractModel], value: Any) -> BaseContractModel:
    """Validate or adapt an external Pydantic model or dict into ``model_cls``.

    Mirrors the ``coerce_*`` helpers of the optimizer contract so that models
    owned by other modules (which may carry their own Pydantic classes) can be
    consumed without schema drift: ``model_dump()`` is validated against the
    canonical schema, and unknown fields are rejected.
    """
    if isinstance(value, model_cls):
        return value
    if hasattr(value, "model_dump"):
        return model_cls.model_validate(value.model_dump())
    return model_cls.model_validate(value)
