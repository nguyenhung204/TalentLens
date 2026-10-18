from google.protobuf.internal import containers as _containers
from google.protobuf.internal import enum_type_wrapper as _enum_type_wrapper
from google.protobuf import descriptor as _descriptor
from google.protobuf import message as _message
from collections.abc import Iterable as _Iterable
from typing import ClassVar as _ClassVar, Optional as _Optional, Union as _Union

DESCRIPTOR: _descriptor.FileDescriptor

class Granularity(int, metaclass=_enum_type_wrapper.EnumTypeWrapper):
    __slots__ = ()
    GRANULARITY_UNSPECIFIED: _ClassVar[Granularity]
    DAILY: _ClassVar[Granularity]
    WEEKLY: _ClassVar[Granularity]
    MONTHLY: _ClassVar[Granularity]
GRANULARITY_UNSPECIFIED: Granularity
DAILY: Granularity
WEEKLY: Granularity
MONTHLY: Granularity

class ConversationEntry(_message.Message):
    __slots__ = ("role", "text")
    ROLE_FIELD_NUMBER: _ClassVar[int]
    TEXT_FIELD_NUMBER: _ClassVar[int]
    role: str
    text: str
    def __init__(self, role: _Optional[str] = ..., text: _Optional[str] = ...) -> None: ...

class WorkflowInitRequest(_message.Message):
    __slots__ = ("session_id", "user_id", "jd_id", "cv_id", "language_preference", "has_cv")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    USER_ID_FIELD_NUMBER: _ClassVar[int]
    JD_ID_FIELD_NUMBER: _ClassVar[int]
    CV_ID_FIELD_NUMBER: _ClassVar[int]
    LANGUAGE_PREFERENCE_FIELD_NUMBER: _ClassVar[int]
    HAS_CV_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    user_id: str
    jd_id: str
    cv_id: str
    language_preference: str
    has_cv: bool
    def __init__(self, session_id: _Optional[str] = ..., user_id: _Optional[str] = ..., jd_id: _Optional[str] = ..., cv_id: _Optional[str] = ..., language_preference: _Optional[str] = ..., has_cv: _Optional[bool] = ...) -> None: ...

class WorkflowInitResponse(_message.Message):
    __slots__ = ("workflow_id", "status")
    WORKFLOW_ID_FIELD_NUMBER: _ClassVar[int]
    STATUS_FIELD_NUMBER: _ClassVar[int]
    workflow_id: str
    status: str
    def __init__(self, workflow_id: _Optional[str] = ..., status: _Optional[str] = ...) -> None: ...

class AnswerSubmission(_message.Message):
    __slots__ = ("session_id", "question_id", "answer_text", "answer_audio_path", "answer_duration_ms", "submission_id", "conversational_context", "context_source", "context_confidence", "turn_id")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    QUESTION_ID_FIELD_NUMBER: _ClassVar[int]
    ANSWER_TEXT_FIELD_NUMBER: _ClassVar[int]
    ANSWER_AUDIO_PATH_FIELD_NUMBER: _ClassVar[int]
    ANSWER_DURATION_MS_FIELD_NUMBER: _ClassVar[int]
    SUBMISSION_ID_FIELD_NUMBER: _ClassVar[int]
    CONVERSATIONAL_CONTEXT_FIELD_NUMBER: _ClassVar[int]
    CONTEXT_SOURCE_FIELD_NUMBER: _ClassVar[int]
    CONTEXT_CONFIDENCE_FIELD_NUMBER: _ClassVar[int]
    TURN_ID_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    question_id: str
    answer_text: str
    answer_audio_path: str
    answer_duration_ms: int
    submission_id: str
    conversational_context: str
    context_source: str
    context_confidence: float
    turn_id: str
    def __init__(self, session_id: _Optional[str] = ..., question_id: _Optional[str] = ..., answer_text: _Optional[str] = ..., answer_audio_path: _Optional[str] = ..., answer_duration_ms: _Optional[int] = ..., submission_id: _Optional[str] = ..., conversational_context: _Optional[str] = ..., context_source: _Optional[str] = ..., context_confidence: _Optional[float] = ..., turn_id: _Optional[str] = ...) -> None: ...

class AnswerAcknowledgement(_message.Message):
    __slots__ = ("acknowledged", "next_action")
    ACKNOWLEDGED_FIELD_NUMBER: _ClassVar[int]
    NEXT_ACTION_FIELD_NUMBER: _ClassVar[int]
    acknowledged: bool
    next_action: str
    def __init__(self, acknowledged: _Optional[bool] = ..., next_action: _Optional[str] = ...) -> None: ...

class CandidateEventRequest(_message.Message):
    __slots__ = ("session_id", "event_type")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    EVENT_TYPE_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    event_type: str
    def __init__(self, session_id: _Optional[str] = ..., event_type: _Optional[str] = ...) -> None: ...

class CandidateEventAck(_message.Message):
    __slots__ = ("acknowledged",)
    ACKNOWLEDGED_FIELD_NUMBER: _ClassVar[int]
    acknowledged: bool
    def __init__(self, acknowledged: _Optional[bool] = ...) -> None: ...

class SessionForfeitedRequest(_message.Message):
    __slots__ = ("session_id", "attempt_count", "reasons")
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    ATTEMPT_COUNT_FIELD_NUMBER: _ClassVar[int]
    REASONS_FIELD_NUMBER: _ClassVar[int]
    session_id: str
    attempt_count: int
    reasons: _containers.RepeatedScalarFieldContainer[str]
    def __init__(self, session_id: _Optional[str] = ..., attempt_count: _Optional[int] = ..., reasons: _Optional[_Iterable[str]] = ...) -> None: ...

class SessionForfeitedAck(_message.Message):
    __slots__ = ("acknowledged",)
    ACKNOWLEDGED_FIELD_NUMBER: _ClassVar[int]
    acknowledged: bool
    def __init__(self, acknowledged: _Optional[bool] = ...) -> None: ...

class AnalyticsQuery(_message.Message):
    __slots__ = ("period_start", "period_end", "granularity")
    PERIOD_START_FIELD_NUMBER: _ClassVar[int]
    PERIOD_END_FIELD_NUMBER: _ClassVar[int]
    GRANULARITY_FIELD_NUMBER: _ClassVar[int]
    period_start: str
    period_end: str
    granularity: Granularity
    def __init__(self, period_start: _Optional[str] = ..., period_end: _Optional[str] = ..., granularity: _Optional[_Union[Granularity, str]] = ...) -> None: ...

class AnalyticsResponse(_message.Message):
    __slots__ = ("total_sessions", "completed_sessions", "average_duration", "average_score")
    TOTAL_SESSIONS_FIELD_NUMBER: _ClassVar[int]
    COMPLETED_SESSIONS_FIELD_NUMBER: _ClassVar[int]
    AVERAGE_DURATION_FIELD_NUMBER: _ClassVar[int]
    AVERAGE_SCORE_FIELD_NUMBER: _ClassVar[int]
    total_sessions: int
    completed_sessions: int
    average_duration: float
    average_score: float
    def __init__(self, total_sessions: _Optional[int] = ..., completed_sessions: _Optional[int] = ..., average_duration: _Optional[float] = ..., average_score: _Optional[float] = ...) -> None: ...

class WorkflowStatusRequest(_message.Message):
    __slots__ = ("workflow_id", "session_id")
    WORKFLOW_ID_FIELD_NUMBER: _ClassVar[int]
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    workflow_id: str
    session_id: str
    def __init__(self, workflow_id: _Optional[str] = ..., session_id: _Optional[str] = ...) -> None: ...

class WorkflowStatusResponse(_message.Message):
    __slots__ = ("workflow_id", "session_id", "status", "current_phase", "question_index")
    WORKFLOW_ID_FIELD_NUMBER: _ClassVar[int]
    SESSION_ID_FIELD_NUMBER: _ClassVar[int]
    STATUS_FIELD_NUMBER: _ClassVar[int]
    CURRENT_PHASE_FIELD_NUMBER: _ClassVar[int]
    QUESTION_INDEX_FIELD_NUMBER: _ClassVar[int]
    workflow_id: str
    session_id: str
    status: str
    current_phase: str
    question_index: int
    def __init__(self, workflow_id: _Optional[str] = ..., session_id: _Optional[str] = ..., status: _Optional[str] = ..., current_phase: _Optional[str] = ..., question_index: _Optional[int] = ...) -> None: ...
