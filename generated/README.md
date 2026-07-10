# Generated Protobuf Code

This directory contains auto-generated code from the `.proto` files in `proto/`.

**DO NOT edit files in this directory manually.** They will be overwritten on the next generation run.

## Structure

```
generated/
├── ts/           # TypeScript (used by api-gateway via @generated/* path alias)
├── python/       # Python (used by ai-service via generated_imports.py)
├── go/           # Go (used by workflow-service via go.mod replace directive)
├── .proto-hash   # SHA-256 hash of proto files for change detection
└── README.md     # This file
```

## Change Detection

The generation scripts use SHA-256 hashing of all `.proto` file contents (plus the generation script itself) to detect changes. The computed hash is stored in `.proto-hash` after each successful generation.

- If proto files haven't changed since last generation, code generation is **skipped**
- Use `--force` flag to regenerate regardless of hash state
- The `--check` / `proto-check` command verifies the hash matches (fails CI if stale)

## Regenerating

```bash
# Generate (only if .proto files changed — hash-based detection)
make proto
# or
./scripts/proto-gen.sh

# Force regeneration (ignores hash cache)
make proto-force
# or
./scripts/proto-gen.sh --force

# Verify generated code matches .proto files (CI mode — exits 1 if stale)
make proto-check
# or
./scripts/proto-gen.sh --check

# Clean all generated code and hash
make proto-clean

# Generate single language only
make proto-ts
make proto-python
make proto-go
# or
./scripts/proto-gen.sh ts
./scripts/proto-gen.sh python
./scripts/proto-gen.sh go
```

### PowerShell (Windows)

```powershell
.\scripts\proto-gen.ps1              # Generate all (skips if up-to-date)
.\scripts\proto-gen.ps1 -Force       # Force regeneration
.\scripts\proto-gen.ps1 -Check       # Verify generated code is up-to-date
.\scripts\proto-gen.ps1 -Force ts    # Force regenerate TypeScript only
```

## Importing in Services

### API Gateway (TypeScript/NestJS)

```typescript
// tsconfig.json path alias: "@generated/*" → "../generated/ts/*"
import { QuestionRequest, QuestionResponse } from '@generated/ai_service';
import { WorkflowInitRequest } from '@generated/workflow_service';
```

### AI Service (Python)

```python
# generated_imports.py adds generated/python to sys.path
import generated_imports  # noqa: F401
from ai_service_pb2 import QuestionRequest, QuestionResponse
from ai_service_pb2_grpc import AIServiceServicer, add_AIServiceServicer_to_server
```

### Workflow Service (Go)

```go
// go.mod: replace github.com/ai-interview/generated => ../generated/go
import (
    aipb "github.com/ai-interview/generated/ai_service"
    wfpb "github.com/ai-interview/generated/workflow_service"
)
```

## CI Pipeline

The GitHub Actions workflow (`.github/workflows/proto-check.yml`) runs on every PR that modifies `proto/**/*.proto` and verifies:

1. **Hash check**: Proto file hash matches stored hash (fast fail for missing regeneration)
2. **Content check**: Regenerates code and verifies output matches committed files (catches tooling version drift)
3. **Import check**: Verifies each service imports from `generated/` directory rather than local copies
