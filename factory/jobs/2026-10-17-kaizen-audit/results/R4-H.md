STATUS: DONE

# R4-H — cơ chế chấm điểm & viết báo cáo

Branch: `kaizen/r4-h-eval` (nền `kaizen/2026-10-17` @ 0e10670), worktree `D:\ai-interview\.claude\worktrees\agent-a1fe1b50b73472cbf`.

| Commit | Tiêu đề |
|---|---|
| 5893cef | feat(proto): carry dialogue, low-confidence spans and correction flag per evaluation turn |
| 05dffcf | fix(ai-eval): formula-scored, quote-verified, bilingual holistic evaluation |
| 705f09c | fix(workflow-eval): evaluate every asked question with its follow-up dialogue |
| 9865f42 | fix(reports): re-evaluate with the same input as interview closeout |
| (commit này) | docs(factory): R4-H result + env-requests |

## Kết quả từng mục

| # | Mục | Trạng thái | File chính | Test chứng minh |
|---|---|---|---|---|
| 1 | Bao quát cả phiên: chấm theo mọi bằng chứng, ghi "Bổ sung ở câu N"; câu hỏi phụ + câu trả lời theo thứ tự; câu bỏ qua có mặt, được 0 nếu không trả lời ở chỗ khác | FIXED | `interview_answer.go` (`recordPendingAnswer`, `trackSoftPrompt`), `interview_state.go` (`appendExchanges`, `buildEvaluationTurns`), `interview_evaluation.go`, ai `session_prompts.py` (`format_transcript`), `session_verify.py` | `TestRecordPendingAnswer_TagsSoftTurnPrompt`, `TestBuildEvaluationTurns_IncludesSkippedQuestionsInOrder`, `test_vietnamese_answer_completed_later_is_credited_with_source`, `test_skipped_question_is_listed_and_scores_zero`, `test_skipped_question_answered_elsewhere_keeps_credit`, `test_follow_up_prompts_reach_the_evaluator_in_order` |
| 2 | Điểm tổng theo công thức; per-question pydantic + clamp; 0 giữ là 0 (bug `or 5.0`); band hằng chung; summary khớp điểm | FIXED | `models.py` (`PerQuestionDraftModel`, `clamp_score`, `RATING_BANDS`/`rating_for_score`), `session_verify.py` (`overall_from`, `summary_contradicts`), `session.py` (`_consistent_summary`), fallback `answer_evaluation.py` (`formula_overall`) | `test_english_session_overall_is_mean_and_rating_is_band`, `test_llm_overall_and_rating_are_ignored`, `test_zero_score_stays_zero_and_invalid_score_needs_review`, `test_scores_are_clamped`, `test_contradicting_summary_is_rewritten_from_computed_scores`, `test_summary_rewrite_failure_falls_back_to_template`, `test_llm_service.py::TestGenerateSessionSummary::*` |
| 3 | Kiểm chứng tất định: ≥1 trích dẫn/điểm>0, fuzzy với transcript (difflib), quote bịa bị loại + `needs_human_review`; covered không quote → vague | FIXED | `quote_alignment.py` (`quote_found_in`, `normalize_quote`), `session_verify.py` | `test_invented_quote_is_dropped_and_sent_to_review`, `test_covered_concept_without_valid_quote_becomes_vague`, `test_question_missing_from_model_output_is_flagged` |
| 4 | Song ngữ công bằng; quote nguyên văn (miễn luật "không dùng tiếng Anh"); nhận xét HR theo ngôn ngữ phiên, chuyên nghiệp; few-shot VI ≥3 | FIXED | `session_prompts.py` (`EVALUATION_LANGUAGE_INSTRUCTIONS`, khối FAIRNESS/HR STYLE), `prompts.py` (đường per-answer dùng cùng luật), `evaluation_fewshot.py` (`SESSION_FEWSHOT_BLOCK`: 1 EN + 3 VI tốt/trung bình/bổ sung ở câu sau; +2 VI cho per-answer) | `test_mixed_vietnamese_english_quote_is_valid`, `test_vietnamese_answer_completed_later_is_credited_with_source`, `test_bilingual_llm_service.py` (cập nhật kỳ vọng) |
| 5 | Transcript kém tin cậy → "[nghe không rõ: …]", không trừ điểm, nội dung then chốt trong đoạn không rõ → review có lý do; bản đã sửa dùng bản sửa | FIXED | proto `low_confidence_segments`/`answer_corrected`; builder Go/TS; `session_prompts.mark_unclear`; `session_verify._overlaps_unclear` | `test_low_confidence_span_is_marked_and_decisive_quote_needs_review`, `test_low_confidence_outside_evidence_does_not_flag`, `test_offline_transcript_wins_over_stale_live_replies`, golden (Q2 đã sửa → không có span) |
| 6 | Nhất quán: temperature 0 (cả critic/fallback); re-evaluate dùng CÙNG input closeout; max_tokens theo số câu; JSON cụt → thử lại 1 lần rồi fallback per-question; expected answer đầy đủ cạnh concepts | FIXED (seed → env-request) | `session.py` (`max_tokens_for`, `_generate_draft`), `evaluate_session_activity.go` (`mergeEvaluationRows`, `persistEvaluationInput`, `buildSessionEvaluationTurns`), `api-gateway/src/reports/evaluation-input.builder.ts`, `report-reevaluation.service.ts` | `test_truncated_json_retries_once_with_larger_budget`, `test_second_unusable_draft_raises_for_per_question_fallback`, `test_transport_error_is_not_retried`, `test_expected_answer_is_not_truncated_and_kept_with_concepts`, `TestEvaluationInputGolden_RowsToTurns` + `evaluation-input.builder.spec.ts` (cùng fixture golden), `TestEvaluationInput_CloseoutEqualsReEvaluation`, spec gateway "sends the closeout input" |
| 7 | Test fixture LLM giả tất định | DONE | `ai-service/tests/test_session_eval_r4h.py` (23 test), Go `evaluation_input_test.go`, TS `evaluation-input.builder.spec.ts` | — |

Thiết kế "cùng input": activity `EvaluateSession` đọc `interview_qa`, gộp với turn của workflow, **ghi lại** `feedback.evaluation_input = {questionId, exchanges}` + một dòng cho mỗi câu đã hỏi, rồi build request bằng `buildSessionEvaluationTurns`. Gateway re-evaluate đọc đúng các dòng đó, build bằng bản TS `buildEvaluationTurnsFromRows`; expected answer lấy như `HydrateSessionContext` (snapshot invite, else campaign_questions theo vị trí). Fixture `workflow-service/internal/workflow/testdata/evaluation_input_golden.json` được cả Go và Jest assert.

Cờ review dùng cơ chế UI sẵn có: marker `[needs_human_review]` trong `answer_summary` (từng câu) và `summary_text` (phiên), lý do trong `semantic_match.hr_notes` (UI `readAnswerDetail.reviewReason`). Không đổi proto output.

Trọng số câu hỏi: schema/bank không có trọng số → trung bình đều (`DEFAULT_QUESTION_WEIGHT`, đổi một chỗ nếu sau này có).

## Kiểm chứng
- ai-service: `DB_HOST=db.invalid python -m pytest -q tests` → **1336 passed, 13 skipped**.
- workflow-service: `go vet ./...` sạch; `go test ./... -count=1` → mọi package ok (gồm replay tests).
- api-gateway: `tsc --noEmit` sạch; eslint file đã sửa 0 error (6 warning `require-await` kiểu mock có sẵn); prettier đã format; `npx jest` → **112 suites / 1012 tests passed**.
- frontend: không chạm.

## Checklist rules.md
- Kiến trúc/ranh giới: PASS — vẫn qua `EvaluateSession` gRPC; logic tin cậy (điểm, quote, cờ) tất định trong ai-service; không viết đường đánh giá song song.
- Đúng scope: PASS — vùng R4-H + proto/generated (additive, ghi env-requests). Không sửa `ai_servicer.py`, `question_gen.py`, `grpc-client/*`.
- Domain + edge case: PASS — câu bỏ qua, trả lời ở chỗ khác, quote bịa, model bỏ sót câu, điểm không hợp lệ/âm/>10, JSON cụt, summary mâu thuẫn, transcript sửa/offline thay live, low-confidence.
- Tách file > 500 dòng: PASS — `EvaluateSession` tách khỏi `interview_activities.go` (1146 → 1059) sang `evaluate_session_activity.go` (339); ai-service tách `session_prompts.py`/`session_verify.py`; file mới đều < 400 dòng.
- Temporal determinism: PASS — không thêm/bớt command; chỉ đổi input activity + field state; replay tests pass, không cần GetVersion.
- Không thêm dependency: PASS.

## Rủi ro còn lại
- `seed` chưa truyền được (client LLM chung không có tham số) — env-requests.
- Stub `EvaluateSession` khi không có LLM (`ai_servicer.py`, vùng R4-I) vẫn trả 5.0 tiếng Anh — env-requests.
- `feedback.stt.segments` là STT live; khi offline STT thay text, span có thể không định vị được (evaluator vẫn nhận danh sách, không đánh dấu tại chỗ).
- Ghi DB của closeout là best-effort: nếu lỗi, re-evaluate có thể thiếu exchanges/câu bỏ qua so với closeout (có log).
- Phiên cũ không có `feedback.evaluation_input`: re-evaluate dùng `hr-q-N`, không có câu hỏi phụ — như trước, không tệ hơn.
- Chi phí: tối đa +1 lượt LLM (viết lại summary khi mâu thuẫn) và +1 retry khi JSON cụt.
- `generated/ts/ai_service.ts` regenerate đầy đủ (trước đó thiếu message mail/AI authoring) — diff lớn nhưng chỉ bổ sung.
- Fallback per-answer (khi holistic lỗi) vẫn chỉ chấm câu đã trả lời (giữ nguyên số activity để không phá determinism); overall ở đó = trung bình các câu đã chấm.
