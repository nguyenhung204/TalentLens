# Makefile for AI Interview Platform - Proto Generation & CI
# Usage:
#   make proto          - Generate all proto code (skips if .proto unchanged)
#   make proto-force    - Force regenerate all proto code (ignore hash cache)
#   make proto-ts       - Generate TypeScript only
#   make proto-python   - Generate Python only
#   make proto-go       - Generate Go only
#   make proto-check    - Verify generated code is up-to-date (CI mode)
#   make proto-clean    - Remove all generated code

PROTO_DIR := proto
GENERATED_DIR := generated
PROTO_FILES := $(wildcard $(PROTO_DIR)/*.proto)
HASH_FILE := $(GENERATED_DIR)/.proto-hash

# Compute current hash of all proto files
PROTO_HASH := $(shell cat $(PROTO_FILES) scripts/proto-gen.sh 2>/dev/null | sha256sum | awk '{print $$1}')
STORED_HASH := $(shell cat $(HASH_FILE) 2>/dev/null)

.PHONY: proto proto-force proto-ts proto-python proto-go proto-check proto-clean

# Generate all languages (skips if proto files haven't changed)
proto:
ifeq ($(PROTO_HASH),$(STORED_HASH))
	@echo "[INFO] Proto files unchanged (hash match). Skipping code generation."
	@echo "[INFO] Use 'make proto-force' to regenerate anyway."
else
	@$(MAKE) --no-print-directory proto-force
endif

# Force generate all languages (ignores hash cache)
proto-force: proto-ts proto-python proto-go
	@echo "$(PROTO_HASH)" > $(HASH_FILE)
	@echo "[INFO] Proto hash stored: $(shell echo $(PROTO_HASH) | cut -c1-16)..."
	@echo "[INFO] Proto generation complete!"

# Generate TypeScript gRPC code using ts-proto
proto-ts:
	@echo "[INFO] Generating TypeScript code..."
	@mkdir -p $(GENERATED_DIR)/ts
	@find $(GENERATED_DIR)/ts -name "*.ts" -type f -delete 2>/dev/null || true
	@for proto_file in $(PROTO_FILES); do \
		protoc \
			--plugin=protoc-gen-ts_proto=./api-gateway/node_modules/.bin/protoc-gen-ts_proto \
			--ts_proto_out=$(GENERATED_DIR)/ts \
			--ts_proto_opt=nestJs=true \
			--ts_proto_opt=addGrpcMetadata=true \
			--ts_proto_opt=addNestjsRestParameter=true \
			--ts_proto_opt=outputServices=grpc-js \
			--ts_proto_opt=esModuleInterop=true \
			--ts_proto_opt=env=node \
			--ts_proto_opt=useOptionals=messages \
			--ts_proto_opt=exportCommonSymbols=false \
			--ts_proto_opt=snakeToCamel=true \
			--proto_path=$(PROTO_DIR) \
			$$proto_file; \
	done
	@echo "[INFO] TypeScript generation complete."

# Generate Python gRPC code using grpcio-tools
proto-python:
	@echo "[INFO] Generating Python code..."
	@mkdir -p $(GENERATED_DIR)/python
	@find $(GENERATED_DIR)/python -name "*_pb2*" -type f -delete 2>/dev/null || true
	python -m grpc_tools.protoc \
		--python_out=$(GENERATED_DIR)/python \
		--grpc_python_out=$(GENERATED_DIR)/python \
		--pyi_out=$(GENERATED_DIR)/python \
		--proto_path=$(PROTO_DIR) \
		$(PROTO_FILES)
	@echo '"""Auto-generated gRPC/Protobuf code for the AI Interview Platform."""' > $(GENERATED_DIR)/python/__init__.py
	@echo "[INFO] Python generation complete."

# Generate Go gRPC code using protoc-gen-go and protoc-gen-go-grpc
proto-go:
	@echo "[INFO] Generating Go code..."
	@mkdir -p $(GENERATED_DIR)/go
	@find $(GENERATED_DIR)/go -name "*.pb.go" -type f -delete 2>/dev/null || true
	@for proto_file in $(PROTO_FILES); do \
		protoc \
			--go_out=$(GENERATED_DIR)/go \
			--go_opt=paths=source_relative \
			--go-grpc_out=$(GENERATED_DIR)/go \
			--go-grpc_opt=paths=source_relative \
			--proto_path=$(PROTO_DIR) \
			$$proto_file; \
	done
	@echo "[INFO] Go generation complete."

# Verify generated code is up-to-date (for CI)
# Fails if:
#   1. The proto hash doesn't match (someone changed .proto without regenerating)
#   2. The generated code content differs from what proto files would produce
proto-check:
	@echo "[INFO] Checking if generated proto code is up-to-date..."
	@if [ "$(PROTO_HASH)" != "$(STORED_HASH)" ]; then \
		echo "[ERROR] Generated proto code is OUT OF DATE!"; \
		echo "[ERROR] Proto file hash mismatch:"; \
		echo "  Current: $(PROTO_HASH)"; \
		echo "  Stored:  $(STORED_HASH)"; \
		echo ""; \
		echo "Run 'make proto-force' and commit the updated generated code."; \
		exit 1; \
	fi
	@echo "[INFO] Proto hash matches. Verifying content..."
	@# Backup generated code, regenerate, compare, restore
	@cp -r $(GENERATED_DIR) $(GENERATED_DIR)_backup
	@$(MAKE) --no-print-directory proto-force 2>/dev/null || { \
		rm -rf $(GENERATED_DIR); \
		mv $(GENERATED_DIR)_backup $(GENERATED_DIR); \
		echo "[ERROR] Proto generation failed during check."; \
		exit 1; \
	}
	@if diff -qr $(GENERATED_DIR)_backup/ts $(GENERATED_DIR)/ts >/dev/null 2>&1 && \
	    diff -qr $(GENERATED_DIR)_backup/python $(GENERATED_DIR)/python >/dev/null 2>&1 && \
	    diff -qr $(GENERATED_DIR)_backup/go $(GENERATED_DIR)/go >/dev/null 2>&1; then \
		rm -rf $(GENERATED_DIR)_backup; \
		echo "[INFO] Generated proto code is up-to-date. ✓"; \
	else \
		echo "[ERROR] Generated code CONTENT mismatch!"; \
		echo "[ERROR] The committed generated code does not match what the proto files produce."; \
		diff -r $(GENERATED_DIR)_backup/ts $(GENERATED_DIR)/ts 2>/dev/null || true; \
		diff -r $(GENERATED_DIR)_backup/python $(GENERATED_DIR)/python 2>/dev/null || true; \
		diff -r $(GENERATED_DIR)_backup/go $(GENERATED_DIR)/go 2>/dev/null || true; \
		rm -rf $(GENERATED_DIR); \
		mv $(GENERATED_DIR)_backup $(GENERATED_DIR); \
		echo ""; \
		echo "Run 'make proto-force' and commit the changes."; \
		exit 1; \
	fi

# Clean all generated code
proto-clean:
	@echo "[INFO] Cleaning generated proto code..."
	@find $(GENERATED_DIR)/ts -name "*.ts" -type f -delete 2>/dev/null || true
	@find $(GENERATED_DIR)/python -name "*_pb2*" -type f -delete 2>/dev/null || true
	@find $(GENERATED_DIR)/go -name "*.pb.go" -type f -delete 2>/dev/null || true
	@rm -f $(HASH_FILE)
	@echo "[INFO] Clean complete."

# ── RAG FAISS index (ai-service) ─────────────────────────────────────────────
.PHONY: rag-index rag-index-check

# Rebuild FAISS from ai-service/src/cv_analysis/rag/data/*.md (commit the output).
rag-index:
	@echo "[INFO] Building RAG FAISS index..."
	cd ai-service && PYTHONPATH=src python -m cv_analysis.rag.build_index
	@echo "[INFO] Done. Commit faiss_index/ including .rag-content-hash."

# CI / local: fail if markdown corpus changed without rebuilding the index.
rag-index-check:
	@echo "[INFO] Checking RAG FAISS index is in sync with markdown..."
	cd ai-service && PYTHONPATH=scripts python scripts/check_rag_index.py

# -- Architecture guardrails (job 001-clean-architecture-all; ratchet mode) --------------------
.PHONY: arch-check arch-lint

# Fast structural checks: file length (500), allowlist ratchet, frozen contract names,
# Python ast architecture test, Go archtest, api-gateway route/HTTP-error contract.
arch-check:
	node scripts/arch/check-file-length.mjs
	node scripts/arch/check-allowlist-ratchet.mjs
	node scripts/arch/contract.mjs
	cd ai-service && python -m pytest tests/test_architecture.py -q -p no:cacheprovider
	cd workflow-service && go test ./internal/archtest/... -count=1
	cd api-gateway && npx jest --config test/contract/jest-contract.json

# Lint-based layering rules (ESLint no-restricted-imports/-syntax) + go vet.
arch-lint:
	cd api-gateway && npm run lint
	cd frontend && npx eslint .
	cd workflow-service && go vet ./...
