from __future__ import annotations

from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]


def pytest_configure(config: pytest.Config) -> None:
    # Keep pytest's temp folders inside the (gitignored) backend/data folder: on the dev machine the
    # shared %TEMP%\pytest-of-<user> folder was not accessible (WinError 5), and this also keeps the
    # suite inside the repo.
    if not config.option.basetemp:
        config.option.basetemp = str(BACKEND / "data" / "pytest-tmp")
