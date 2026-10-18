# AI service source map

Code is grouped by business capability. Start from the domain that owns the
behavior; entrypoints and compatibility modules should contain no business
logic.

## Where to make a change

| Change | Canonical location |
| --- | --- |
| Live microphone transcription and stream policy | `audio/transcription/` |
| Whisper/stub provider implementations | `audio/transcription/engines/` |
| Voice-activity detection | `audio/transcription/vad/` |
| TTS routing and text normalization | `audio/synthesis/` |
| Piper/VieNeu provider implementations | `audio/synthesis/engines/` |
| Recorded-answer stream and assembly | `audio/recording/` |
| Interview use-case orchestration | `interview/application/` |
| Answer scoring and final session evaluation | `interview/evaluation/` |
| Interview prompts, policies, and flow state | `interview/` |
| Decide the next live interview turn | `interview/turn_routing/` |
| CV extraction from PDF | `extraction/` |
| CV use-case orchestration | `cv_analysis/application/` |
| CV scoring, validation, and JD matching | `cv_analysis/` |
| Voice/vision integrity report | `audit/integrity/` |
| PiP rendering, chapters, offline transcript | `audit/rich_media/` |
| Objective proctoring signals (integrity, second voice) | `audit/integrity/` |
| Kafka transport and event handlers | `messaging/` |
| Settings, observability, persistence, and service wiring | `infrastructure/` |
| gRPC transport adapter | `ai_servicer.py` |
| Process composition and startup | `server.py` |

## Dependency direction

Domain code may depend on small infrastructure ports and generated contracts.
Transport entrypoints compose domains; domain modules must not import the
server. Provider adapters stay behind application services.

```text
server / workers
    -> application services
        -> domain policy and pure transformations
            -> provider adapters / repositories
```

## Main processing flows

```text
Answer evaluation
ai_servicer.py
    -> interview/application/service.py
        -> interview/evaluation/critic.py
        -> interview/evaluation/models.py

Final session evaluation
interview/application/service.py
    -> interview/evaluation/session.py
        -> interview/evaluation/quote_alignment.py

Recorded answer audio
ai_servicer.py
    -> audio/recording/stream.py
        -> audio/recording/assembler.py
            -> MinIO + audio.assembled

Post-interview PiP
audit/rich_media/jobs.py
    -> audit/rich_media/worker.py
        -> stitching.py + chapters.py + timeline.py
        -> repository.py
```

## Compatibility modules

Several old paths remain temporarily as aliases, for example `tts_service.py`,
`vieneu_tts.py`, `audio/assembler.py`, `stream_audio_handler.py`,
`audit/rich_media_worker.py`, `audit/tts_persist.py`, `interview/routing.py`,
and the former `interview/eval_*.py` modules.
They preserve existing imports while callers migrate to canonical packages.
Do not add logic to these aliases. They can be removed after all external
consumers use the new paths.

## Module rules

- A worker owns polling, retries, signals, and shutdown; it does not own DSP or
  SQL policy.
- A repository owns SQL; it does not decide interview or scoring policy.
- Provider adapters translate third-party APIs; orchestration stays in a
  provider-neutral service.
- Pure normalization, scoring, timeline, and waveform functions live in their
  own modules and have model-free unit tests.
- Configuration is read at the application boundary and passed down whenever
  practical. New leaf utilities should not read environment variables.
