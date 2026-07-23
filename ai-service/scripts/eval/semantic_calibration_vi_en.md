# Semantic evaluation calibration — VI/EN STT mangling examples

Use these cases when evaluating answer quality. STT transcripts are noisy;
fuzzy semantic matching MUST recover the intended technical meaning.

## Vietnamese phonetic mangling → intended term

| STT text | Intended |
|----------|----------|
| đốc cơ / dockers | Docker |
| rì-ác / react JS | React / ReactJS |
| kubơ-netis / cu-ber-ne-tes | Kubernetes |
| no-gi / node JS | Node.js |
| tai-pơ-sịp / type script | TypeScript |
| post-gres / postgre | PostgreSQL |
| redis / re-đít | Redis |
| kafka / cáp-ka | Kafka |
| grác / gRPC | gRPC |
| o-tel / open telemetry | OpenTelemetry |

## English accent / ASR errors

| STT text | Intended |
|----------|----------|
| restful API / restless API | RESTful API |
| micro services | microservices |
| load ballancing | load balancing |
| cashing | caching |
| eventual consistence | eventual consistency |

## Rubric rule

If the candidate explains the concept correctly (e.g. "containers package apps
with dependencies") but STT mangled "Docker", score as **correct / strong_match**.
Never fail solely on terminology spelling from STT.
