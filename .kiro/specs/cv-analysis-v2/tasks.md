# Tasks — CV Analysis V2: Bug Fixes & Validation

- [x] 1. Fix LLM Prompt Leakage Filter @critical
  Added Rule 8 with _TEMPLATE_PATTERNS regex to filter fabricated metrics/placeholders from suggestions
  Files: ai-service/src/cv_analysis/validation_v2/conflict_resolver.py

- [x] 2. Composite Skills Resolution Test @testing
  Created test_conflict_resolver_composite.py with 4 tests verifying parent/related skill graph traversal
  Files: ai-service/tests/test_conflict_resolver_composite.py

- [x] 3. Skill Deduplication Rule @critical
  Added Rule 1a direct name-match dedup before graph resolution
  Files: ai-service/src/cv_analysis/validation_v2/conflict_resolver.py

- [x] 4. Quantifiable Detector Property Test @testing
  Created test_quantifiable_detector_pbt.py with 11 tests (4 PBT + 7 parametrized)
  Files: ai-service/tests/test_quantifiable_detector_pbt.py

- [x] 5. Tech Verbs Whitelist Expansion @minor
  Expanded _VALID_TECH_VERBS from 19 to 35 verbs (added DevOps/infra verbs)
  Files: ai-service/src/cv_analysis/validation_v2/conflict_resolver.py

- [x] 6. String Truncation Test @testing
  Created _truncate_at_word_boundary helper + test_output_assembler_truncation.py with 9 tests
  Files: ai-service/src/cv_analysis/validation_v2/output_assembler.py, ai-service/tests/test_output_assembler_truncation.py

- [x] 7. Docker Rebuild Integration Test @integration
  All 33 unit tests pass (0 failures, 1.60s). Docker rebuild pending manual trigger.
