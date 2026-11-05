"""ModelHealthRegistry and lane-semaphore unit tests (split from test_openai_chat_client)."""

from __future__ import annotations

from cv_analysis.llm_client import ModelHealthRegistry


class TestHealthRegistry:
    """Tests for ModelHealthRegistry thread-safety and behavior."""

    def test_reset_clears_all_state(self) -> None:
        registry = ModelHealthRegistry()

        # Mark a model unavailable
        registry.mark_unavailable("broken-model", "test")
        assert not registry.is_available("broken-model")

        # Set a cooldown
        registry.record_429("cooling-model", 5.0)
        is_cooling, _ = registry.is_in_cooldown("cooling-model")
        assert is_cooling

        # Reset
        registry.reset()

        # Verify all state cleared
        assert registry.is_available("broken-model")
        is_cooling, _ = registry.is_in_cooldown("cooling-model")
        assert not is_cooling

    def test_filter_active_chain_excludes_unavailable(self) -> None:
        registry = ModelHealthRegistry()
        registry.mark_unavailable("unavailable-model", "test")

        models = ["available-model", "unavailable-model", "another-available"]
        filtered = registry.filter_active_chain(models)

        assert "available-model" in filtered
        assert "unavailable-model" not in filtered
        assert "another-available" in filtered


class TestConcurrentRequests:
    """Tests for concurrent request handling (TPM exhaustion prevention)."""

    def test_concurrent_calls_respect_semaphore(self) -> None:
        """Each (provider endpoint, lane) owns a bounded semaphore sized from env."""
        from cv_analysis.llm_client.lanes import (
            LANE_BATCH,
            LaneRegistry,
            LaneSpec,
            provider_endpoint_key,
        )

        registry = LaneRegistry({LANE_BATCH: LaneSpec(max_concurrent=2, acquire_timeout=1.0)})
        endpoint = provider_endpoint_key("https://llm-proxy.example.com/v1")
        semaphore = registry.semaphore(endpoint, LANE_BATCH)

        assert semaphore is registry.semaphore(endpoint, LANE_BATCH)
        assert semaphore._value == 2
        assert registry.semaphore("https://api.openai.com/v1", LANE_BATCH) is not semaphore
