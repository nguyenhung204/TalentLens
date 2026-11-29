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

class InvitationEmailDraftRequest(_message.Message):
    __slots__ = ("invite_id", "candidate_name", "candidate_email", "job_title", "organization_name", "interview_url", "expires_at", "recruiter_name", "language")
    INVITE_ID_FIELD_NUMBER: _ClassVar[int]
    CANDIDATE_NAME_FIELD_NUMBER: _ClassVar[int]
    CANDIDATE_EMAIL_FIELD_NUMBER: _ClassVar[int]
    JOB_TITLE_FIELD_NUMBER: _ClassVar[int]
    ORGANIZATION_NAME_FIELD_NUMBER: _ClassVar[int]
    INTERVIEW_URL_FIELD_NUMBER: _ClassVar[int]
    EXPIRES_AT_FIELD_NUMBER: _ClassVar[int]
    RECRUITER_NAME_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    invite_id: str
    candidate_name: str
    candidate_email: str
    job_title: str
    organization_name: str
    interview_url: str
    expires_at: str
    recruiter_name: str
    language: str
    def __init__(self, invite_id: _Optional[str] = ..., candidate_name: _Optional[str] = ..., candidate_email: _Optional[str] = ..., job_title: _Optional[str] = ..., organization_name: _Optional[str] = ..., interview_url: _Optional[str] = ..., expires_at: _Optional[str] = ..., recruiter_name: _Optional[str] = ..., language: _Optional[str] = ...) -> None: ...

class InvitationEmailDraft(_message.Message):
    __slots__ = ("subject", "body")
    SUBJECT_FIELD_NUMBER: _ClassVar[int]
    BODY_FIELD_NUMBER: _ClassVar[int]
    subject: str
    body: str
    def __init__(self, subject: _Optional[str] = ..., body: _Optional[str] = ...) -> None: ...

class InvitationEmailDraftResponse(_message.Message):
    __slots__ = ("drafts",)
    DRAFTS_FIELD_NUMBER: _ClassVar[int]
    drafts: _containers.RepeatedCompositeFieldContainer[InvitationEmailDraft]
    def __init__(self, drafts: _Optional[_Iterable[_Union[InvitationEmailDraft, _Mapping]]] = ...) -> None: ...

class MailContentRequest(_message.Message):
    __slots__ = ("action", "instruction", "subject", "body", "language", "campaign_context")
    ACTION_FIELD_NUMBER: _ClassVar[int]
    INSTRUCTION_FIELD_NUMBER: _ClassVar[int]
    SUBJECT_FIELD_NUMBER: _ClassVar[int]
    BODY_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    CAMPAIGN_CONTEXT_FIELD_NUMBER: _ClassVar[int]
    action: str
    instruction: str
    subject: str
    body: str
    language: str
    campaign_context: str
    def __init__(self, action: _Optional[str] = ..., instruction: _Optional[str] = ..., subject: _Optional[str] = ..., body: _Optional[str] = ..., language: _Optional[str] = ..., campaign_context: _Optional[str] = ...) -> None: ...

class MailContentResponse(_message.Message):
    __slots__ = ("subject", "body")
    SUBJECT_FIELD_NUMBER: _ClassVar[int]
    BODY_FIELD_NUMBER: _ClassVar[int]
    subject: str
    body: str
    def __init__(self, subject: _Optional[str] = ..., body: _Optional[str] = ...) -> None: ...

class MailDesignRequest(_message.Message):
    __slots__ = ("prompt", "language")
    PROMPT_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    prompt: str
    language: str
    def __init__(self, prompt: _Optional[str] = ..., language: _Optional[str] = ...) -> None: ...

class MailDesignResponse(_message.Message):
    __slots__ = ("html", "style")
    HTML_FIELD_NUMBER: _ClassVar[int]
    STYLE_FIELD_NUMBER: _ClassVar[int]
    html: str
    style: str
    def __init__(self, html: _Optional[str] = ..., style: _Optional[str] = ...) -> None: ...

class QuestionRequest(_message.Message):
    __slots__ = ("session_id", "job_description_text", "competencies", "cv_data", "question_index", "is_greeting", "prescribed_question_text", "expected_answer", "question_source", "company_name", "position_title")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    JOB_DESCRIPTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    COMPETENCIES_FIELD_NUMBER: _ClassVar[int]
    CV_DATA_FIELD_NUMBER: _ClassVar[int]
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    IS_GREETING_FIELD_NUMBER: _ClassVar[int]
    PRESCRIBED_QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_ANSWER_FIELD_NUMBER: _ClassVar[int]
    QUESTION_SOURCE_FIELD_NUMBER: _ClassVar[int]
    COMPANY_NAME_FIELD_NUMBER: _ClassVar[int]
    POSITION_TITLE_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    job_description_text: str
    competencies: _containers.RepeatedScalarFieldContainer[str]
    cv_data: CVData
    question_index: int
    is_greeting: bool
    prescribed_question_text: str
    expected_answer: str
    question_source: str
    company_name: str
    position_title: str
    def __init__(self, session_id: _Optional[str] = ..., job_description_text: _Optional[str] = ..., competencies: _Optional[_Iterable[str]] = ..., cv_data: _Optional[_Union[CVData, _Mapping]] = ..., question_index: _Optional[int] = ..., is_greeting: _Optional[bool] = ..., prescribed_question_text: _Optional[str] = ..., expected_answer: _Optional[str] = ..., question_source: _Optional[str] = ..., company_name: _Optional[str] = ..., position_title: _Optional[str] = ...) -> None: ...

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
    __slots__ = ("role", "text", "source", "confidence")
    ROLE_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    SOURCE_FIELD_NUMBER: _ClassVar[int]
    CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
    role: str
    text: str
    source: str
    confidence: float
    def __init__(self, role: _Optional[str] = ..., text: _Optional[str] = ..., source: _Optional[str] = ..., confidence: _Optional[float] = ...) -> None: ...

class PreviousTopic(_message.Message):
    __slots__ = ("question_index", "question_text", "expected_concepts", "answer_so_far")
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    ANSWER_SO_FAR_FIELD_NUMBER: _ClassVar[int]
    question_index: int
    question_text: str
    expected_concepts: _containers.RepeatedScalarFieldContainer[str]
    answer_so_far: str
    def __init__(self, question_index: _Optional[int] = ..., question_text: _Optional[str] = ..., expected_concepts: _Optional[_Iterable[str]] = ..., answer_so_far: _Optional[str] = ...) -> None: ...

class OverlapHit(_message.Message):
    __slots__ = ("question_index", "excerpt", "confidence", "evidence", "is_explicit")
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    EXCERPT_FIELD_NUMBER: _ClassVar[int]
    CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
    EVIDENCE_FIELD_NUMBER: _ClassVar[int]
    IS_EXPLICIT_FIELD_NUMBER: _ClassVar[int]
    question_index: int
    excerpt: str
    confidence: float
    evidence: str
    is_explicit: bool
    def __init__(self, question_index: _Optional[int] = ..., excerpt: _Optional[str] = ..., confidence: _Optional[float] = ..., evidence: _Optional[str] = ..., is_explicit: _Optional[bool] = ...) -> None: ...

class TopicCandidate(_message.Message):
    __slots__ = ("topic", "confidence", "evidence", "is_explicit", "source", "value")
    TOPIC_FIELD_NUMBER: _ClassVar[int]
    CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
    EVIDENCE_FIELD_NUMBER: _ClassVar[int]
    IS_EXPLICIT_FIELD_NUMBER: _ClassVar[int]
    SOURCE_FIELD_NUMBER: _ClassVar[int]
    VALUE_FIELD_NUMBER: _ClassVar[int]
    topic: str
    confidence: float
    evidence: str
    is_explicit: bool
    source: str
    value: str
    def __init__(self, topic: _Optional[str] = ..., confidence: _Optional[float] = ..., evidence: _Optional[str] = ..., is_explicit: _Optional[bool] = ..., source: _Optional[str] = ..., value: _Optional[str] = ...) -> None: ...

class RouteNextTurnRequest(_message.Message):
    __slots__ = ("session_id", "language_preference", "current_question_text", "answer_text", "conversation_history", "job_description_text", "cv_summary", "encourage_count", "clarify_count", "consecutive_redirect_count", "expected_concepts", "previous_topics", "follow_up_depth", "max_follow_up_depth", "explored_topics", "concepts_covered", "pending_confirm_topic", "conversational_context", "context_source", "context_confidence")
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
    PREVIOUS_TOPICS_FIELD_NUMBER: _ClassVar[int]
    FOLLOW_UP_DEPTH_FIELD_NUMBER: _ClassVar[int]
    MAX_FOLLOW_UP_DEPTH_FIELD_NUMBER: _ClassVar[int]
    EXPLORED_TOPICS_FIELD_NUMBER: _ClassVar[int]
    CONCEPTS_COVERED_FIELD_NUMBER: _ClassVar[int]
    PENDING_CONFIRM_TOPIC_FIELD_NUMBER: _ClassVar[int]
    CONVERSATIONAL_CONTEXT_FIELD_NUMBER: _ClassVar[int]
    CONTEXT_SOURCE_FIELD_NUMBER: _ClassVar[int]
    CONTEXT_CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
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
    previous_topics: _containers.RepeatedCompositeFieldContainer[PreviousTopic]
    follow_up_depth: int
    max_follow_up_depth: int
    explored_topics: _containers.RepeatedScalarFieldContainer[str]
    concepts_covered: _containers.RepeatedScalarFieldContainer[str]
    pending_confirm_topic: str
    conversational_context: str
    context_source: str
    context_confidence: float
    def __init__(self, session_id: _Optional[str] = ..., language_preference: _Optional[str] = ..., current_question_text: _Optional[str] = ..., answer_text: _Optional[str] = ..., conversation_history: _Optional[_Iterable[_Union[ConversationTurn, _Mapping]]] = ..., job_description_text: _Optional[str] = ..., cv_summary: _Optional[str] = ..., encourage_count: _Optional[int] = ..., clarify_count: _Optional[int] = ..., consecutive_redirect_count: _Optional[int] = ..., expected_concepts: _Optional[_Iterable[str]] = ..., previous_topics: _Optional[_Iterable[_Union[PreviousTopic, _Mapping]]] = ..., follow_up_depth: _Optional[int] = ..., max_follow_up_depth: _Optional[int] = ..., explored_topics: _Optional[_Iterable[str]] = ..., concepts_covered: _Optional[_Iterable[str]] = ..., pending_confirm_topic: _Optional[str] = ..., conversational_context: _Optional[str] = ..., context_source: _Optional[str] = ..., context_confidence: _Optional[float] = ...) -> None: ...

class RouteNextTurnResponse(_message.Message):
    __slots__ = ("action", "spoken_text", "reason", "overlap_hits", "follow_up", "concepts_covered_delta", "relevance", "missing_concepts")
    ACTION_FIELD_NUMBER: _ClassVar[int]
    SPOKEN_TEXT_FIELD_NUMBER: _ClassVar[int]
    REASON_FIELD_NUMBER: _ClassVar[int]
    OVERLAP_HITS_FIELD_NUMBER: _ClassVar[int]
    FOLLOW_UP_FIELD_NUMBER: _ClassVar[int]
    CONCEPTS_COVERED_DELTA_FIELD_NUMBER: _ClassVar[int]
    RELEVANCE_FIELD_NUMBER: _ClassVar[int]
    MISSING_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    action: str
    spoken_text: str
    reason: str
    overlap_hits: _containers.RepeatedCompositeFieldContainer[OverlapHit]
    follow_up: TopicCandidate
    concepts_covered_delta: _containers.RepeatedScalarFieldContainer[str]
    relevance: float
    missing_concepts: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, action: _Optional[str] = ..., spoken_text: _Optional[str] = ..., reason: _Optional[str] = ..., overlap_hits: _Optional[_Iterable[_Union[OverlapHit, _Mapping]]] = ..., follow_up: _Optional[_Union[TopicCandidate, _Mapping]] = ..., concepts_covered_delta: _Optional[_Iterable[str]] = ..., relevance: _Optional[float] = ..., missing_concepts: _Optional[_Iterable[str]] = ...) -> None: ...

class SessionEvaluationTurn(_message.Message):
    __slots__ = ("question_index", "question_id", "question_text", "answer_text", "expected_concepts", "expected_answer", "exchanges", "low_confidence_segments", "answer_corrected")
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    ANSWER_TEXT_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_CONCEPTS_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_ANSWER_FIELD_NUMBER: _ClassVar[int]
    EXCHANGES_FIELD_NUMBER: _ClassVar[int]
    LOW_CONFIDENCE_SEGMENTS_FIELD_NUMBER: _ClassVar[int]
    ANSWER_CORRECTED_FIELD_NUMBER: _ClassVar[int]
    question_index: int
    question_id: str
    question_text: str
    answer_text: str
    expected_concepts: _containers.RepeatedScalarFieldContainer[str]
    expected_answer: str
    exchanges: _containers.RepeatedCompositeFieldContainer[SessionEvaluationExchange]
    low_confidence_segments: _containers.RepeatedScalarFieldContainer[str]
    answer_corrected: bool
    def __init__(self, question_index: _Optional[int] = ..., question_id: _Optional[str] = ..., question_text: _Optional[str] = ..., answer_text: _Optional[str] = ..., expected_concepts: _Optional[_Iterable[str]] = ..., expected_answer: _Optional[str] = ..., exchanges: _Optional[_Iterable[_Union[SessionEvaluationExchange, _Mapping]]] = ..., low_confidence_segments: _Optional[_Iterable[str]] = ..., answer_corrected: _Optional[bool] = ...) -> None: ...

class SessionEvaluationExchange(_message.Message):
    __slots__ = ("kind", "prompt", "answer")
    KIND_FIELD_NUMBER: _ClassVar[int]
    PROMPT_FIELD_NUMBER: _ClassVar[int]
    ANSWER_FIELD_NUMBER: _ClassVar[int]
    kind: str
    prompt: str
    answer: str
    def __init__(self, kind: _Optional[str] = ..., prompt: _Optional[str] = ..., answer: _Optional[str] = ...) -> None: ...

class SessionEvaluationRequest(_message.Message):
    __slots__ = ("session_id", "job_description_text", "competencies", "turns", "language_preference")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    JOB_DESCRIPTION_TEXT_FIELD_NUMBER: _ClassVar[int]
    COMPETENCIES_FIELD_NUMBER: _ClassVar[int]
    TURNS_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_PREFERENCE_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    job_description_text: str
    competencies: _containers.RepeatedScalarFieldContainer[str]
    turns: _containers.RepeatedCompositeFieldContainer[SessionEvaluationTurn]
    language_preference: str
    def __init__(self, session_id: _Optional[str] = ..., job_description_text: _Optional[str] = ..., competencies: _Optional[_Iterable[str]] = ..., turns: _Optional[_Iterable[_Union[SessionEvaluationTurn, _Mapping]]] = ..., language_preference: _Optional[str] = ...) -> None: ...

class CoverageItem(_message.Message):
    __slots__ = ("concept", "status", "quote", "source_question_index", "assigned_question_index", "start_ms", "end_ms")
    CONCEPT_FIELD_NUMBER: _ClassVar[int]
    STATUS_FIELD_NUMBER: _ClassVar[int]
    QUOTE_FIELD_NUMBER: _ClassVar[int]
    SOURCE_QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    ASSIGNED_QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    START_MS_FIELD_NUMBER: _ClassVar[int]
    END_MS_FIELD_NUMBER: _ClassVar[int]
    concept: str
    status: str
    quote: str
    source_question_index: int
    assigned_question_index: int
    start_ms: int
    end_ms: int
    def __init__(self, concept: _Optional[str] = ..., status: _Optional[str] = ..., quote: _Optional[str] = ..., source_question_index: _Optional[int] = ..., assigned_question_index: _Optional[int] = ..., start_ms: _Optional[int] = ..., end_ms: _Optional[int] = ...) -> None: ...

class PerQuestionEval(_message.Message):
    __slots__ = ("question_index", "question_id", "score", "answer_summary", "expected_answer_fit", "semantic_match", "strengths", "weaknesses", "improvement_suggestions")
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    SCORE_FIELD_NUMBER: _ClassVar[int]
    ANSWER_SUMMARY_FIELD_NUMBER: _ClassVar[int]
    EXPECTED_ANSWER_FIT_FIELD_NUMBER: _ClassVar[int]
    SEMANTIC_MATCH_FIELD_NUMBER: _ClassVar[int]
    STRENGTHS_FIELD_NUMBER: _ClassVar[int]
    WEAKNESSES_FIELD_NUMBER: _ClassVar[int]
    IMPROVEMENT_SUGGESTIONS_FIELD_NUMBER: _ClassVar[int]
    question_index: int
    question_id: str
    score: float
    answer_summary: str
    expected_answer_fit: str
    semantic_match: SemanticMatch
    strengths: _containers.RepeatedScalarFieldContainer[str]
    weaknesses: _containers.RepeatedScalarFieldContainer[str]
    improvement_suggestions: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, question_index: _Optional[int] = ..., question_id: _Optional[str] = ..., score: _Optional[float] = ..., answer_summary: _Optional[str] = ..., expected_answer_fit: _Optional[str] = ..., semantic_match: _Optional[_Union[SemanticMatch, _Mapping]] = ..., strengths: _Optional[_Iterable[str]] = ..., weaknesses: _Optional[_Iterable[str]] = ..., improvement_suggestions: _Optional[_Iterable[str]] = ...) -> None: ...

class SessionEvaluationResponse(_message.Message):
    __slots__ = ("overall_score", "performance_rating", "summary_text", "strengths", "areas_for_improvement", "recommendations", "coverage", "per_question")
    OVERALL_SCORE_FIELD_NUMBER: _ClassVar[int]
    PERFORMANCE_RATING_FIELD_NUMBER: _ClassVar[int]
    SUMMARY_TEXT_FIELD_NUMBER: _ClassVar[int]
    STRENGTHS_FIELD_NUMBER: _ClassVar[int]
    AREAS_FOR_IMPROVEMENT_FIELD_NUMBER: _ClassVar[int]
    RECOMMENDATIONS_FIELD_NUMBER: _ClassVar[int]
    COVERAGE_FIELD_NUMBER: _ClassVar[int]
    PER_QUESTION_FIELD_NUMBER: _ClassVar[int]
    overall_score: float
    performance_rating: str
    summary_text: str
    strengths: _containers.RepeatedScalarFieldContainer[str]
    areas_for_improvement: _containers.RepeatedScalarFieldContainer[str]
    recommendations: _containers.RepeatedScalarFieldContainer[str]
    coverage: _containers.RepeatedCompositeFieldContainer[CoverageItem]
    per_question: _containers.RepeatedCompositeFieldContainer[PerQuestionEval]
    def __init__(self, overall_score: _Optional[float] = ..., performance_rating: _Optional[str] = ..., summary_text: _Optional[str] = ..., strengths: _Optional[_Iterable[str]] = ..., areas_for_improvement: _Optional[_Iterable[str]] = ..., recommendations: _Optional[_Iterable[str]] = ..., coverage: _Optional[_Iterable[_Union[CoverageItem, _Mapping]]] = ..., per_question: _Optional[_Iterable[_Union[PerQuestionEval, _Mapping]]] = ...) -> None: ...

class TranslateTextsRequest(_message.Message):
    __slots__ = ("target_language", "texts")
    TARGET_LANGUAGE_FIELD_NUMBER: _ClassVar[int]
    TEXTS_FIELD_NUMBER: _ClassVar[int]
    target_language: str
    texts: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, target_language: _Optional[str] = ..., texts: _Optional[_Iterable[str]] = ...) -> None: ...

class TranslateTextsResponse(_message.Message):
    __slots__ = ("texts",)
    TEXTS_FIELD_NUMBER: _ClassVar[int]
    texts: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, texts: _Optional[_Iterable[str]] = ...) -> None: ...
