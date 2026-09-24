# STT/TTS Device Allocation & Consent Persistence Fixes

## Summary

Two critical issues were identified and fixed:

1. **Consent Persistence on Resume**: Consent was not persisted across session resumptions, causing candidates to re-consent unnecessarily
2. **STT/TTS Device Allocation**: Device selection (CPU/GPU) lacked proper logging and controlled fallback mechanisms

---

## Issue 1: Consent Persistence on Resume

### Root Cause

Consent was stored only in React frontend state, not persisted to the database. When a session was paused and resumed, the frontend state was lost, requiring re-consent even though the user had previously consented.

### Trace Flow (Before Fix)

```
Initial consent → Frontend React state only
→ Pause/disconnect
→ Session restored from database (no consent flag)
→ Frontend shows consent UI (user already consented)
```

### Fix Applied

**Backend Changes:**

1. **`api-gateway/src/database/repositories/interview-lifecycle.repository.ts`**
   - Added `hasValidConsent()` method to query the `consents` table
   - Checks all four consent flags: `mic`, `camera`, `screen`, `llm_processing`

2. **`api-gateway/src/interviews/interview-proctoring.service.ts`**
   - Updated `resumeSession()` to check consent before allowing resume
   - Throws `ForbiddenException` if consent not valid

3. **`api-gateway/src/interviews/interview.service.ts`**
   - Updated `startInterview()` to check and return consent info
   - Updated `getCheckpoint()` to return consent status

4. **`api-gateway/src/invites/invites.service.ts`**
   - Updated `claim()` to check and return consent status
   - Returns `has_consent` and `consent_accepted_at` to frontend

**Frontend Changes:**

1. **`frontend/app/i/[token]/page.tsx`**
   - Updated `handleClaim()` to skip consent step if `has_consent` is true
   - Auto-sets consent flags when resuming with existing consent

2. **`frontend/features/invites/types.ts`**
   - Added `has_consent?: boolean` to `ClaimResult` interface

3. **`frontend/features/interviews/types.ts`**
   - Added `has_consent` field to `InterviewSessionCheckpoint` interface

4. **`frontend/lib/i18n/en.json` and `vi.json`**
   - Added translation keys for consent persistence notices

### Test Changes

**`api-gateway/src/interviews/interview-proctoring.spec.ts`**
- Added `lifecycle.hasValidConsent.mockResolvedValue({ valid: true, acceptedAt: new Date() })` to all test cases

**`api-gateway/src/interviews/interview.service.spec.ts`**
- Added `lifecycle` mock with `hasValidConsent` for all `startInterview` tests

---

## Issue 2: STT/TTS Device Allocation

### Root Cause

1. **Device Selection**: No logging of device selection decisions (CPU vs GPU)
2. **Controlled Fallback**: GPU errors didn't include helpful fallback guidance
3. **Offline vs Realtime**: No distinction in device handling between offline transcription and realtime STT

### Fix Applied

**Device Detection (`ai-service/src/audio/transcription/device.py`):**

1. **`resolve_device_and_compute_type()`** - Added comprehensive logging:
   - Logs when explicit device is requested but GPU unavailable
   - Logs when CUDA auto-detected and enabled
   - Logs CPU fallback decisions

**Model Loader (`ai-service/src/audio/transcription/engines/model_loader.py`):**

1. **`WhisperModelLoader.load()`** - Improved error handling:
   - Clear error message when CUDA required but GPU unavailable
   - Added `exc_info=True` for full stack traces
   - Suggests `WHISPER_MODEL_DEVICE=cpu` for CPU fallback mode

**Offline Transcription (`ai-service/src/audit/rich_media/chapters.py`):**

1. **`get_offline_whisper_backend()`** - Uses `resolve_device_and_compute_type()`:
   - Properly logs device selection for offline workloads
   - Uses `RICH_MEDIA_WHISPER_DEVICE` environment variable

### TTS Device Configuration

**Current State:**

| Engine | Backend | GPU Support | Default |
|--------|---------|-------------|---------|
| VieNeu-TTS | ONNX | Via onnxruntime-gpu | CPU |
| Piper-TTS | ONNX | Via onnxruntime-gpu | CPU |

**Key Points:**
- TTS uses ONNX Runtime, not PyTorch
- GPU support requires `onnxruntime-gpu` package (not installed by default)
- Device selection is handled by ONNX Runtime automatically
- Both engines default to CPU when no GPU package installed

### Test Coverage

**`ai-service/tests/test_device_selection.py`** (15 tests):
- CUDA availability detection (5 tests)
- Device and compute type resolution (6 tests)
- Device selection logging (3 tests)
- Offline transcription device config (1 test)

**`ai-service/tests/test_tts_device.py`** (5 tests):
- VieNeu-TTS ONNX backend usage
- Piper-TTS ONNX model loading
- TTS CPU mode as default
- TTS GPU capability via onnxruntime-gpu

---

## Files Changed

### Backend (API Gateway)
| File | Change Type |
|------|-------------|
| `api-gateway/src/database/repositories/interview-lifecycle.repository.ts` | Added `hasValidConsent()` |
| `api-gateway/src/interviews/interview-proctoring.service.ts` | Updated `resumeSession()` |
| `api-gateway/src/interviews/interview.service.ts` | Added consent check |
| `api-gateway/src/interviews/interview-proctoring.spec.ts` | Added mock |
| `api-gateway/src/interviews/interview.service.spec.ts` | Added mock |
| `api-gateway/src/invites/invites.service.ts` | Added consent check |

### Frontend
| File | Change Type |
|------|-------------|
| `frontend/app/i/[token]/page.tsx` | Skip consent if has_consent |
| `frontend/features/invites/types.ts` | Added has_consent to ClaimResult |
| `frontend/features/interviews/types.ts` | Added has_consent to InterviewSessionCheckpoint |
| `frontend/lib/i18n/en.json` | Added consent persistence keys |
| `frontend/lib/i18n/vi.json` | Added consent persistence keys |

### AI Service
| File | Change Type |
|------|-------------|
| `ai-service/src/audio/transcription/device.py` | Added logging to `resolve_device_and_compute_type()` |
| `ai-service/src/audio/transcription/engines/model_loader.py` | Improved error handling |
| `ai-service/src/audit/rich_media/chapters.py` | Added device selection logging |

### Tests
| File | Change Type |
|------|-------------|
| `ai-service/tests/test_device_selection.py` | New: 15 tests for device selection |
| `ai-service/tests/test_tts_device.py` | New: 5 tests for TTS device config |

---

## Test Results

### Backend (API Gateway)
```
Test Suites: 79 passed, 79 total
Tests:       643 passed, 643 total
```

### AI Service (Python)
```
test_device_selection.py    15 passed
test_tts_device.py           5 passed
test_whisper_cpp_backend.py 10 passed
test_whisper_policy.py       7 passed
```

---

## Runtime Verification

### Device Selection Logging

When the AI service starts with GPU available:
```
[INFO] Device selection: CUDA auto-detected and enabled
[INFO] whisper.cpp model 'large-v3-turbo-q5_0' loaded successfully (device=cuda, path=...)
```

When GPU unavailable but requested:
```
[ERROR] CUDA requested for live STT but no GPU is visible. Set WHISPER_MODEL_DEVICE=cpu in environment for CPU fallback.
[WARNING] Device selection: requested CUDA but GPU not available, falling back to CPU
```

When CPU mode explicitly set:
```
[INFO] Device selection: CPU explicitly requested
```

### Consent Resume Flow (Frontend)

When user has existing consent:
```
[INFO] Skipping consent UI - user already consented at 2026-09-19T10:30:00Z
[INFO] Setting consent flags from persisted state
```

When user needs to consent:
```
[INFO] Showing consent UI - no existing consent found
```

---

## Environment Variables

### STT Device Configuration
| Variable | Default | Description |
|----------|---------|-------------|
| `WHISPER_MODEL` | `large-v3-turbo-q5_0` | Whisper model alias |
| `WHISPER_MODEL_DEVICE` | `auto` | `cuda`, `cpu`, or `auto` |
| `WHISPER_MODEL_DIR` | `./data/whisper-ggml` | Model file directory |
| `NVIDIA_VISIBLE_DEVICES` | `all` | Docker GPU visibility |
| `CUDA_VISIBLE_DEVICES` | (unset) | CUDA device visibility |

### Offline Transcription
| Variable | Default | Description |
|----------|---------|-------------|
| `RICH_MEDIA_WHISPER_DEVICE` | `auto` | Device for offline STT |

---

## Known Limitations

1. **Realtime STT requires CUDA**: If GPU unavailable, STT fails with clear error (intentional - silent fallback would cause latency issues)
2. **TTS GPU requires onnxruntime-gpu**: Not installed by default; users must explicitly install
3. **Device selection happens at load time**: Cannot dynamically switch devices after model loaded

---

## Recommendations

1. **Monitor GPU utilization**: Add metrics for device selection and fallback events
2. **Add health check endpoint**: Report GPU availability and STT/TTS status
3. **Consider adaptive model selection**: Use smaller models when CPU fallback required
4. **Add circuit breaker**: Prevent GPU OOM from cascading failures
