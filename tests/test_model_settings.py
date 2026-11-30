"""Groq model ids come from settings, so a retired model is swapped from .env."""

from __future__ import annotations

import pytest

from agents.evaluator import CandidateEvaluator
from agents.learning_path import LearningPathGenerator
from config.settings import get_settings
from ingestion.parsers.jd_parser import JDParser


@pytest.mark.parametrize("cls", [CandidateEvaluator, LearningPathGenerator, JDParser])
def test_default_model_is_the_settings_fast_model(cls: type, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "groq_fast_model", "swapped-from-env")

    instance = cls(api_key="test-key")

    assert instance._model == "swapped-from-env"


@pytest.mark.parametrize("cls", [CandidateEvaluator, LearningPathGenerator, JDParser])
def test_an_explicit_model_still_wins(cls: type) -> None:
    instance = cls(api_key="test-key", model="chosen-by-caller")

    assert instance._model == "chosen-by-caller"
