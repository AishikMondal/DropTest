"""The operator token check, shared by the API modules."""

from __future__ import annotations

import os
import secrets


def is_operator(token: str | None) -> bool:
    expected = os.getenv("OPERATOR_TOKEN", "")
    return bool(expected and token and secrets.compare_digest(token, expected))
