package worker

import "testing"

func TestDefaultPoolConfigKeepsDefaultsWithoutEnv(t *testing.T) {
	t.Setenv("TEMPORAL_MAX_CONCURRENT_ACTIVITIES", "")
	t.Setenv("TEMPORAL_ACTIVITY_POLLERS", "")
	t.Setenv("TEMPORAL_WORKFLOW_POLLERS", "")

	cfg := DefaultPoolConfig()

	if cfg.MaxConcurrentActivityExecutions != DefaultMaxConcurrentActivityExecutions {
		t.Fatalf("activities = %d, want %d", cfg.MaxConcurrentActivityExecutions, DefaultMaxConcurrentActivityExecutions)
	}
	if cfg.MaxConcurrentActivityTaskPollers != DefaultMaxConcurrentActivityTaskPollers {
		t.Fatalf("activity pollers = %d", cfg.MaxConcurrentActivityTaskPollers)
	}
	if cfg.MaxConcurrentWorkflowTaskPollers != DefaultMaxConcurrentWorkflowTaskPollers {
		t.Fatalf("workflow pollers = %d", cfg.MaxConcurrentWorkflowTaskPollers)
	}
	if cfg.MaxConcurrentWorkflowExecutions != DefaultMaxConcurrentWorkflowExecutions {
		t.Fatalf("workflows = %d", cfg.MaxConcurrentWorkflowExecutions)
	}
}

func TestDefaultPoolConfigReadsConcurrencyEnv(t *testing.T) {
	t.Setenv("TEMPORAL_MAX_CONCURRENT_ACTIVITIES", "64")
	t.Setenv("TEMPORAL_ACTIVITY_POLLERS", "4")
	t.Setenv("TEMPORAL_WORKFLOW_POLLERS", "4")

	cfg := DefaultPoolConfig()

	if cfg.MaxConcurrentActivityExecutions != 64 || cfg.MaxConcurrentActivityTaskPollers != 4 || cfg.MaxConcurrentWorkflowTaskPollers != 4 {
		t.Fatalf("got activities=%d actPollers=%d wfPollers=%d",
			cfg.MaxConcurrentActivityExecutions, cfg.MaxConcurrentActivityTaskPollers, cfg.MaxConcurrentWorkflowTaskPollers)
	}
}

func TestDefaultPoolConfigRejectsInvalidEnv(t *testing.T) {
	t.Setenv("TEMPORAL_MAX_CONCURRENT_ACTIVITIES", "-3")
	t.Setenv("TEMPORAL_ACTIVITY_POLLERS", "abc")
	t.Setenv("TEMPORAL_WORKFLOW_POLLERS", "0")

	cfg := DefaultPoolConfig()

	if cfg.MaxConcurrentActivityExecutions != DefaultMaxConcurrentActivityExecutions ||
		cfg.MaxConcurrentActivityTaskPollers != DefaultMaxConcurrentActivityTaskPollers ||
		cfg.MaxConcurrentWorkflowTaskPollers != DefaultMaxConcurrentWorkflowTaskPollers {
		t.Fatalf("invalid env must keep defaults: %+v", cfg)
	}
}
