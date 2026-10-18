#!/bin/bash
# Proto Generation Script
# Generates gRPC code from .proto files for TypeScript, Python, and Go
#
# Usage:
#   ./scripts/proto-gen.sh              # Generate all (skips if up-to-date)
#   ./scripts/proto-gen.sh ts           # Generate TypeScript only
#   ./scripts/proto-gen.sh python       # Generate Python only
#   ./scripts/proto-gen.sh go           # Generate Go only
#   ./scripts/proto-gen.sh --force      # Force regeneration (ignore hash cache)
#   ./scripts/proto-gen.sh --check      # Verify generated code matches .proto files (CI mode)
#   ./scripts/proto-gen.sh --force ts   # Force regenerate TypeScript only

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PROTO_DIR="$ROOT_DIR/proto"
GENERATED_DIR="$ROOT_DIR/generated"
HASH_FILE="$GENERATED_DIR/.proto-hash"
# npm installs a .cmd shim on Windows; protoc cannot run the bare script.
TS_PROTO_PLUGIN="$ROOT_DIR/api-gateway/node_modules/.bin/protoc-gen-ts_proto"
[ -f "$TS_PROTO_PLUGIN.cmd" ] && TS_PROTO_PLUGIN="$TS_PROTO_PLUGIN.cmd"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Parse flags
FORCE=false
CHECK=false
TARGET="all"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force|-f)
      FORCE=true
      shift
      ;;
    --check|-c)
      CHECK=true
      shift
      ;;
    ts|typescript|py|python|go|golang|all)
      TARGET="$1"
      shift
      ;;
    *)
      log_error "Unknown argument: $1"
      echo "Usage: $0 [--force|--check] [ts|python|go|all]"
      exit 1
      ;;
  esac
done

# Find all .proto files
PROTO_FILES=$(find "$PROTO_DIR" -name "*.proto" -type f | sort)

if [ -z "$PROTO_FILES" ]; then
  log_error "No .proto files found in $PROTO_DIR"
  exit 1
fi

# Compute hash of all .proto files (content-based change detection)
compute_proto_hash() {
  # Hash the contents of all proto files plus the generation script itself
  # This ensures regeneration if either protos or generation logic changes
  # CRs are stripped so the hash matches on autocrlf Windows checkouts.
  (cat $PROTO_FILES; cat "$SCRIPT_DIR/proto-gen.sh") | tr -d '\r' | sha256sum | awk '{print $1}'
}

# Read stored hash
read_stored_hash() {
  if [ -f "$HASH_FILE" ]; then
    cat "$HASH_FILE"
  else
    echo ""
  fi
}

# Store hash after successful generation
store_hash() {
  local hash="$1"
  echo "$hash" > "$HASH_FILE"
}

# Check if regeneration is needed based on hash comparison
check_needs_regeneration() {
  local current_hash
  current_hash=$(compute_proto_hash)
  local stored_hash
  stored_hash=$(read_stored_hash)

  if [ "$current_hash" = "$stored_hash" ]; then
    return 1  # No regeneration needed
  else
    return 0  # Regeneration needed
  fi
}

# --check mode: verify generated code is up-to-date
if [ "$CHECK" = true ]; then
  log_info "Checking if generated proto code is up-to-date..."

  current_hash=$(compute_proto_hash)
  stored_hash=$(read_stored_hash)

  if [ "$current_hash" != "$stored_hash" ]; then
    log_error "Generated proto code is OUT OF DATE!"
    log_error "The .proto files have changed since the last generation."
    log_error "Run './scripts/proto-gen.sh --force' or 'make proto-force' and commit the updated generated code."
    echo ""
    echo "Proto hash mismatch:"
    echo "  Current: $current_hash"
    echo "  Stored:  $stored_hash"
    exit 1
  fi

  # Additionally verify via git diff if in a git repo
  if command -v git &>/dev/null && git rev-parse --git-dir &>/dev/null; then
    # Regenerate to a temp location and compare
    TEMP_DIR=$(mktemp -d)
    trap "rm -rf $TEMP_DIR" EXIT

    # Copy current generated to temp for comparison
    cp -r "$GENERATED_DIR" "$TEMP_DIR/generated_backup"

    # Force regenerate
    FORCE=true
    CHECK=false
    generate_all_quiet=true

    # Run generation
    generate_ts_quiet() {
      local TS_OUT="$GENERATED_DIR/ts"
      mkdir -p "$TS_OUT"
      find "$TS_OUT" -name "*.ts" -type f -delete 2>/dev/null || true
      for proto_file in $PROTO_FILES; do
        protoc \
          --plugin=protoc-gen-ts_proto="$TS_PROTO_PLUGIN" \
          --ts_proto_out="$TS_OUT" \
          --ts_proto_opt=nestJs=true \
          --ts_proto_opt=addGrpcMetadata=true \
          --ts_proto_opt=addNestjsRestParameter=true \
          --ts_proto_opt=outputServices=grpc-js \
          --ts_proto_opt=esModuleInterop=true \
          --ts_proto_opt=env=node \
          --ts_proto_opt=useOptionals=messages \
          --ts_proto_opt=exportCommonSymbols=false \
          --ts_proto_opt=snakeToCamel=true \
          --proto_path="$PROTO_DIR" \
          "$proto_file" 2>/dev/null || true
      done
    }

    generate_python_quiet() {
      local PY_OUT="$GENERATED_DIR/python"
      mkdir -p "$PY_OUT"
      find "$PY_OUT" -name "*_pb2*.py" -o -name "*_pb2*.pyi" | xargs rm -f 2>/dev/null || true
      python -m grpc_tools.protoc \
        --python_out="$PY_OUT" \
        --grpc_python_out="$PY_OUT" \
        --pyi_out="$PY_OUT" \
        --proto_path="$PROTO_DIR" \
        $PROTO_FILES 2>/dev/null || true
      echo '"""Auto-generated gRPC/Protobuf code for the AI Interview Platform."""' > "$PY_OUT/__init__.py"
    }

    generate_go_quiet() {
      local GO_OUT="$GENERATED_DIR/go"
      mkdir -p "$GO_OUT"
      find "$GO_OUT" -name "*.pb.go" -type f -delete 2>/dev/null || true
      for proto_file in $PROTO_FILES; do
        protoc \
          --go_out="$GO_OUT" \
          --go_opt=paths=source_relative \
          --go-grpc_out="$GO_OUT" \
          --go-grpc_opt=paths=source_relative \
          --proto_path="$PROTO_DIR" \
          "$proto_file" 2>/dev/null || true
      done
    }

    generate_ts_quiet
    generate_python_quiet
    generate_go_quiet

    # Compare regenerated output with what was committed
    if ! diff -qr --strip-trailing-cr "$TEMP_DIR/generated_backup/ts" "$GENERATED_DIR/ts" &>/dev/null || \
       ! diff -qr --strip-trailing-cr "$TEMP_DIR/generated_backup/python" "$GENERATED_DIR/python" &>/dev/null || \
       ! diff -qr --strip-trailing-cr "$TEMP_DIR/generated_backup/go" "$GENERATED_DIR/go" &>/dev/null; then
      # Restore backup
      rm -rf "$GENERATED_DIR/ts" "$GENERATED_DIR/python" "$GENERATED_DIR/go"
      cp -r "$TEMP_DIR/generated_backup/ts" "$GENERATED_DIR/ts"
      cp -r "$TEMP_DIR/generated_backup/python" "$GENERATED_DIR/python"
      cp -r "$TEMP_DIR/generated_backup/go" "$GENERATED_DIR/go"
      log_error "Generated code CONTENT mismatch detected!"
      log_error "The committed generated code does not match what the proto files produce."
      log_error "Run './scripts/proto-gen.sh --force' and commit the changes."
      exit 1
    fi

    # Restore backup (in case any files were regenerated)
    rm -rf "$GENERATED_DIR/ts" "$GENERATED_DIR/python" "$GENERATED_DIR/go"
    cp -r "$TEMP_DIR/generated_backup/ts" "$GENERATED_DIR/ts"
    cp -r "$TEMP_DIR/generated_backup/python" "$GENERATED_DIR/python"
    cp -r "$TEMP_DIR/generated_backup/go" "$GENERATED_DIR/go"
  fi

  log_info "Generated proto code is up-to-date. ✓"
  exit 0
fi

# Check if regeneration is needed (unless --force)
if [ "$FORCE" = false ]; then
  if ! check_needs_regeneration; then
    log_info "Proto files unchanged (hash match). Skipping code generation."
    log_info "Use --force to regenerate anyway."
    exit 0
  fi
  log_info "Proto files changed. Regenerating code..."
fi

log_info "Found proto files:"
echo "$PROTO_FILES" | while read -r f; do echo "  - $(basename "$f")"; done

# Generate TypeScript code using ts-proto
generate_ts() {
  log_info "Generating TypeScript code..."
  local TS_OUT="$GENERATED_DIR/ts"
  mkdir -p "$TS_OUT"

  # Clean previous generated files (keep index.ts template if unchanged)
  find "$TS_OUT" -name "*.ts" -type f -delete 2>/dev/null || true

  for proto_file in $PROTO_FILES; do
    protoc \
      --plugin=protoc-gen-ts_proto="$TS_PROTO_PLUGIN" \
      --ts_proto_out="$TS_OUT" \
      --ts_proto_opt=nestJs=true \
      --ts_proto_opt=addGrpcMetadata=true \
      --ts_proto_opt=addNestjsRestParameter=true \
      --ts_proto_opt=outputServices=grpc-js \
      --ts_proto_opt=esModuleInterop=true \
      --ts_proto_opt=env=node \
      --ts_proto_opt=useOptionals=messages \
      --ts_proto_opt=exportCommonSymbols=false \
      --ts_proto_opt=snakeToCamel=true \
      --proto_path="$PROTO_DIR" \
      "$proto_file"
  done

  log_info "TypeScript generation complete: $TS_OUT"
}

# Generate Python code using grpcio-tools
generate_python() {
  log_info "Generating Python code..."
  local PY_OUT="$GENERATED_DIR/python"
  mkdir -p "$PY_OUT"

  # Clean previous generated files
  find "$PY_OUT" -name "*_pb2*.py" -o -name "*_pb2*.pyi" | xargs rm -f 2>/dev/null || true

  python -m grpc_tools.protoc \
    --python_out="$PY_OUT" \
    --grpc_python_out="$PY_OUT" \
    --pyi_out="$PY_OUT" \
    --proto_path="$PROTO_DIR" \
    $PROTO_FILES

  # Create __init__.py for proper Python package imports
  cat > "$PY_OUT/__init__.py" << 'EOF'
"""Auto-generated gRPC/Protobuf code for the AI Interview Platform."""
EOF

  log_info "Python generation complete: $PY_OUT"
}

# Generate Go code using protoc-gen-go and protoc-gen-go-grpc
generate_go() {
  log_info "Generating Go code..."
  local GO_OUT="$GENERATED_DIR/go"
  mkdir -p "$GO_OUT"

  # Clean previous generated files
  find "$GO_OUT" -name "*.pb.go" -type f -delete 2>/dev/null || true

  for proto_file in $PROTO_FILES; do
    protoc \
      --go_out="$GO_OUT" \
      --go_opt=paths=source_relative \
      --go-grpc_out="$GO_OUT" \
      --go-grpc_opt=paths=source_relative \
      --proto_path="$PROTO_DIR" \
      "$proto_file"
  done

  log_info "Go generation complete: $GO_OUT"
}

# Main execution
case "$TARGET" in
  ts|typescript)
    generate_ts
    ;;
  py|python)
    generate_python
    ;;
  go|golang)
    generate_go
    ;;
  all)
    generate_ts
    generate_python
    generate_go
    ;;
esac

# Store hash after successful generation
CURRENT_HASH=$(compute_proto_hash)
store_hash "$CURRENT_HASH"
log_info "Proto hash stored: ${CURRENT_HASH:0:16}..."

log_info "Proto generation complete!"
