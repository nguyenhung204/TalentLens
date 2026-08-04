from google.protobuf.internal import containers as _containers
from google.protobuf.internal import enum_type_wrapper as _enum_type_wrapper
from google.protobuf import descriptor as _descriptor
from google.protobuf import message as _message
from collections.abc import Iterable as _Iterable, Mapping as _Mapping
from typing import ClassVar as _ClassVar, Optional as _Optional, Union as _Union

DESCRIPTOR: _descriptor.FileDescriptor

class FlowSignalType(int, metaclass=_enum_type_wrapper.EnumTypeWrapper):
    __slots__ = ()
    FLOW_SIGNAL_TYPE_UNSPECIFIED: _ClassVar[FlowSignalType]
    READY: _ClassVar[FlowSignalType]
    WAIT: _ClassVar[FlowSignalType]
FLOW_SIGNAL_TYPE_UNSPECIFIED: FlowSignalType
READY: FlowSignalType
WAIT: FlowSignalType

class QuestionRequest(_message.Message):
    __slots__ = ("session_id", "job_description_text", "competencies", "cv_data", "question_index", "is_greeting", "prescribed_question_text", "expected_answer", "question_source")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    JOB_DESCRIPTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    COMPETENCIES_FIELD_NUMBER: _ClassVar[int]
    CV_DATA_FIELD_NUMBER: _ClassVar[int]
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    IS_GREETING_FIELD_NUMBER: _ClassVar[int]
    PRESCRIBED_QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_ANSWER_FIELD_NUMBER: _ClassVar[int]
    QUESTION_SOURCE_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    job_description_text: str
    competencies: _containers.RepeatedScalarFieldContainer[str]
    cv_data: CVData
    question_index: int
    is_greeting: bool
    prescribed_question_text: str
    expected_answer: str
    question_source: str
    def __init__(self, session_id: _Optional[str] = ..., job_description_text: _Optional[str] = ..., competencies: _Optional[_Iterable[str]] = ..., cv_data: _Optional[_Union[CVData, _Mapping]] = ..., question_index: _Optional[int] = ..., is_greeting: _Optional[bool] = ..., prescribed_question_text: _Optional[str] = ..., expected_answer: _Optional[str] = ..., question_source: _Optional[str] = ...) -> None: ...

class CVData(_message.Message):
    __slots__ = ("skills", "experience", "education", "raw_text")
    SKILLS_FIELD_NUMBER: _ClassVar[int]
    EXPERIENCE_FIELD_NUMBER: _ClassVar[int]
    EDUCATION_FIELD_NUMBER: _ClassVar[int]
    RAW_TEXT_FIELD_NUMBER: _ClassVar[int]
    skills: _containers.RepeatedScalarFieldContainer[str]
    experience: _containers.RepeatedScalarFieldContainer[str]
    education: _containers.RepeatedScalarFieldContainer[str]
    raw_text: str
    def __init__(self, skills: _Optional[_Iterable[str]] = ..., experience: _Optional[_Iterable[str]] = ..., education: _Optional[_Iterable[str]] = ..., raw_text: _Optional[str] = ...) -> None: ...

class QuestionResponse(_message.Message):
    __slots__ = ("question_id", "question_text", "topic", "difficulty_level", "expected_concepts")
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    TOPIC_FIELD_NUMBER: _ClassVar[int]
    DIFFICULTY_LEVEL_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    question_id: str
    question_text: str
    topic: str
    difficulty_level: str
    expected_concepts: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, question_id: _Optional[str] = ..., question_text: _Optional[str] = ..., topic: _Optional[str] = ..., difficulty_level: _Optional[str] = ..., expected_concepts: _Optional[_Iterable[str]] = ...) -> None: ...

class EvaluationRequest(_message.Message):
    __slots__ = ("question_id", "session_id", "question_text", "answer_text", "job_description_text", "competencies")
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    ANSWER_TEXT_FIELD_NUMBER: _ClassVar[int]
    JOB_DESCRIPTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    COMPETENCIES_FIELD_NUMBER: _ClassVar[int]
    question_id: str
    session_id: str
    question_text: str
    answer_text: str
    job_description_text: str
    competencies: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, question_id: _Optional[str] = ..., session_id: _Optional[str] = ..., question_text: _Optional[str] = ..., answer_text: _Optional[str] = ..., job_description_text: _Optional[str] = ..., competencies: _Optional[_Iterable[str]] = ...) -> None: ...

class SemanticMatch(_message.Message):
    __slots__ = ("matched_concepts", "missing_concepts", "hr_notes")
    MATCHED_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    MISSING_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    HR_NOTES_FIELD_NUMBER: _ClassVar[int]
    matched_concepts: _containers.RepeatedScalarFieldContainer[str]
    missing_concepts: _containers.RepeatedScalarFieldContainer[str]
    hr_notes: str
    def __init__(self, matched_concepts: _Optional[_Iterable[str]] = ..., missing_concepts: _Optional[_Iterable[str]] = ..., hr_notes: _Optional[str] = ...) -> None: ...

class EvaluationResponse(_message.Message):
    __slots__ = ("score", "strengths", "weaknesses", "improvement_suggestions", "follow_up_suggestion", "answer_summary", "expected_answer_fit", "semantic_match")
    SCORE_FIELD_NUMBER: _ClassVar[int]
    STRENGTHS_FIELD_NUMBER: _ClassVar[int]
    WEAKNESSES_FIELD_NUMBER: _ClassVar[int]
    IMPROVEMENT_SUGGESTIONS_FIELD_NUMBER: _ClassVar[int]
    FOLLOW_UP_SUGGESTION_FIELD_NUMBER: _ClassVar[int]
    ANSWER_SUMMARY_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_ANSWER_FIT_FIELD_NUMBER: _ClassVar[int]
    SEMANTIC_MATCH_FIELD_NUMBER: _ClassVar[int]
    score: float
    strengths: _containers.RepeatedScalarFieldContainer[str]
    weaknesses: _containers.RepeatedScalarFieldContainer[str]
    improvement_suggestions: _containers.RepeatedScalarFieldContainer[str]
    follow_up_suggestion: str
    answer_summary: str
    expected_answer_fit: str
    semantic_match: SemanticMatch
    def __init__(self, score: _Optional[float] = ..., strengths: _Optional[_Iterable[str]] = ..., weaknesses: _Optional[_Iterable[str]] = ..., improvement_suggestions: _Optional[_Iterable[str]] = ..., follow_up_suggestion: _Optional[str] = ..., answer_summary: _Optional[str] = ..., expected_answer_fit: _Optional[str] = ..., semantic_match: _Optional[_Union[SemanticMatch, _Mapping]] = ...) -> None: ...

class AudioChunk(_message.Message):
    __slots__ = ("data", "session_id", "sequence_number", "is_final")
    DATA_FIELD_NUMBER: _ClassVar[int]
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    SEQUENCE_NUMBER_FIELD_NUMBER: _ClassVar[int]
    IS_FINAL_FIELD_NUMBER: _ClassVar[int]
    data: bytes
    session_id: str
    sequence_number: int
    is_final: bool
    def __init__(self, data: _Optional[bytes] = ..., session_id: _Optional[str] = ..., sequence_number: _Optional[int] = ..., is_final: _Optional[bool] = ...) -> None: ...

class AudioResult(_message.Message):
    __slots__ = ("transcription", "flow_control", "assembly")
    TRANSCRIPTION_FIELD_NUMBER: _ClassVar[int]
    FLOW_CONTROL_FIELD_NUMBER: _ClassVar[int]
    ASSEMBLY_FIELD_NUMBER: _ClassVar[int]
    transcription: TranscriptionResult
    flow_control: FlowControlSignal
    assembly: AudioAssemblyResult
    def __init__(self, transcription: _Optional[_Union[TranscriptionResult, _Mapping]] = ..., flow_control: _Optional[_Union[FlowControlSignal, _Mapping]] = ..., assembly: _Optional[_Union[AudioAssemblyResult, _Mapping]] = ...) -> None: ...

class TranscriptionResult(_message.Message):
    __slots__ = ("text", "is_final", "detected_language")
    TEXT_FIELD_NUMBER: _ClassVar[int]
    IS_FINAL_FIELD_NUMBER: _ClassVar[int]
    DETECTED_LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    text: str
    is_final: bool
    detected_language: str
    def __init__(self, text: _Optional[str] = ..., is_final: _Optional[bool] = ..., detected_language: _Optional[str] = ...) -> None: ...

class FlowControlSignal(_message.Message):
    __slots__ = ("signal",)
    SIGNAL_FIELD_NUMBER: _ClassVar[int]
    signal: FlowSignalType
    def __init__(self, signal: _Optional[_Union[FlowSignalType, str]] = ...) -> None: ...

class AudioAssemblyResult(_message.Message):
    __slots__ = ("session_id", "question_id", "minio_path", "duration_ms", "file_size_bytes")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    MINIO_PATH_FIELD_NUMBER: _ClassVar[int]
    DURATION_MS_FIELD_NUMBER: _ClassVar[int]
    FILE_SIZE_BYTES_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    question_id: str
    minio_path: str
    duration_ms: int
    file_size_bytes: int
    def __init__(self, session_id: _Optional[str] = ..., question_id: _Optional[str] = ..., minio_path: _Optional[str] = ..., duration_ms: _Optional[int] = ..., file_size_bytes: _Optional[int] = ...) -> None: ...

class TTSRequest(_message.Message):
    __slots__ = ("text", "voice_id", "session_id", "question_id", "tts_start_ms")
    TEXT_FIELD_NUMBER: _ClassVar[int]
    VOICE_ID_FIELD_NUMBER: _ClassVar[int]
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    TTS_START_MS_FIELD_NUMBER: _ClassVar[int]
    text: str
    voice_id: str
    session_id: str
    question_id: str
    tts_start_ms: int
    def __init__(self, text: _Optional[str] = ..., voice_id: _Optional[str] = ..., session_id: _Optional[str] = ..., question_id: _Optional[str] = ..., tts_start_ms: _Optional[int] = ...) -> None: ...

class SessionSummaryRequest(_message.Message):
    __slots__ = ("session_id", "questions_and_answers")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTIONS_AND_ANSWERS_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    questions_and_answers: _containers.RepeatedCompositeFieldContainer[QuestionAndAnswer]
    def __init__(self, session_id: _Optional[str] = ..., questions_and_answers: _Optional[_Iterable[_Union[QuestionAndAnswer, _Mapping]]] = ...) -> None: ...

class QuestionAndAnswer(_message.Message):
    __slots__ = ("question_id", "question_text", "answer_text", "score")
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    ANSWER_TEXT_FIELD_NUMBER: _ClassVar[int]
    SCORE_FIELD_NUMBER: _ClassVar[int]
    question_id: str
    question_text: str
    answer_text: str
    score: float
    def __init__(self, question_id: _Optional[str] = ..., question_text: _Optional[str] = ..., answer_text: _Optional[str] = ..., score: _Optional[float] = ...) -> None: ...

class SessionSummaryResponse(_message.Message):
    __slots__ = ("session_id", "overall_score", "performance_rating", "summary_text", "strengths", "areas_for_improvement", "recommendations")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    OVERALL_SCORE_FIELD_NUMBER: _ClassVar[int]
    PERFORMANCE_RATING_FIELD_NUMBER: _ClassVar[int]
    SUMMARY_TEXT_FIELD_NUMBER: _ClassVar[int]
    STRENGTHS_FIELD_NUMBER: _ClassVar[int]
    AREAS_FOR_IMPROVEMENT_FIELD_NUMBER: _ClassVar[int]
    RECOMMENDATIONS_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    overall_score: float
    performance_rating: str
    summary_text: str
    strengths: _containers.RepeatedScalarFieldContainer[str]
    areas_for_improvement: _containers.RepeatedScalarFieldContainer[str]
    recommendations: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, session_id: _Optional[str] = ..., overall_score: _Optional[float] = ..., performance_rating: _Optional[str] = ..., summary_text: _Optional[str] = ..., strengths: _Optional[_Iterable[str]] = ..., areas_for_improvement: _Optional[_Iterable[str]] = ..., recommendations: _Optional[_Iterable[str]] = ...) -> None: ...

class ConversationTurn(_message.Message):
    __slots__ = ("role", "text")
    ROLE_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    role: str
    text: str
    def __init__(self, role: _Optional[str] = ..., text: _Optional[str] = ...) -> None: ...

class RouteNextTurnRequest(_message.Message):
    __slots__ = ("session_id", "language_preference", "current_question_text", "answer_text", "conversation_history", "job_description_text", "cv_summary", "encourage_count", "clarify_count", "consecutive_redirect_count", "expected_concepts")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_PREFERENCE_FIELD_NUMBER: _ClassVar[int]
    CURRENT_QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    ANSWER_TEXT_FIELD_NUMBER: _ClassVar[int]
    CONVERSATION_HISTORY_FIELD_NUMBER: _ClassVar[int]
    JOB_DESCRIPTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    CV_SUMMARY_FIELD_NUMBER: _ClassVar[int]
    ENCOURAGE_COUNT_FIELD_NUMBER: _ClassVar[int]
    CLARIFY_COUNT_FIELD_NUMBER: _ClassVar[int]
    CONSECUTIVE_REDIRECT_COUNT_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    language_preference: str
    current_question_text: str
    answer_text: str
    conversation_history: _containers.RepeatedCompositeFieldContainer[ConversationTurn]
    job_description_text: str
    cv_summary: str
    encourage_count: int
    clarify_count: int
    consecutive_redirect_count: int
    expected_concepts: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, session_id: _Optional[str] = ..., language_preference: _Optional[str] = ..., current_question_text: _Optional[str] = ..., answer_text: _Optional[str] = ..., conversation_history: _Optional[_Iterable[_Union[ConversationTurn, _Mapping]]] = ..., job_description_text: _Optional[str] = ..., cv_summary: _Optional[str] = ..., encourage_count: _Optional[int] = ..., clarify_count: _Optional[int] = ..., consecutive_redirect_count: _Optional[int] = ..., expected_concepts: _Optional[_Iterable[str]] = ...) -> None: ...

class RouteNextTurnResponse(_message.Message):
    __slots__ = ("action", "spoken_text", "reason")
    ACTION_FIELD_NUMBER: _ClassVar[int]
    SPOKEN_TEXT_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    action: str
    spoken_text: str
    reason: str
    def __init__(self, action: _Optional[str] = ..., spoken_text: _Optional[str] = ..., reason: _Optional[str] = ...) -> None: ...
