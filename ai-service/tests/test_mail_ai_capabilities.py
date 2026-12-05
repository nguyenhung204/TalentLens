import pytest

from mail_ai.capabilities import MailAICapabilities


class Provider:
    def __init__(self, payload):
        self.payload = payload

    def generate_json(self, **kwargs):
        return self.payload


def test_content_generation_preserves_required_variables():
    capability = MailAICapabilities(Provider({"subject": "Hello", "body": "Welcome"}))

    with pytest.raises(ValueError, match="required variable"):
        capability.generate_content(
            action="rewrite",
            instruction="Make it warmer",
            subject="Hello {{candidate_name}}",
            body="Welcome {{candidate_name}}",
            language="en",
        )


def test_design_generation_rejects_external_resources():
    capability = MailAICapabilities(
        Provider(
            {
                "html": '<a href="https://example.com">{{content_body}}</a>',
                "style": "custom",
            }
        )
    )

    with pytest.raises(ValueError, match="External mail resources"):
        capability.generate_design(prompt="A clean layout", language="en")


def test_content_generation_fallback_respects_language():
    # When no provider is present, language switching must return language-appropriate content
    capability = MailAICapabilities(None)
    vi_result = capability.generate_content(
        action="generate",
        instruction="Generate invitation",
        subject="Interview invitation for {{campaign_title}}",
        body="Hello {{candidate_name}}...\n{{interview_url}}",
        language="vi",
    )
    assert "Thư mời phỏng vấn" in vi_result.subject
    assert "Chào {{candidate_name}}" in vi_result.body

    en_result = capability.generate_content(
        action="generate",
        instruction="Generate invitation",
        subject="Thư mời phỏng vấn {{campaign_title}}",
        body="Chào {{candidate_name}}...\n{{interview_url}}",
        language="en",
    )
    assert "Interview invitation" in en_result.subject
    assert "Hello {{candidate_name}}" in en_result.body

class SequenceProvider:
    def __init__(self, payloads):
        self.payloads = list(payloads)
        self.prompts = []

    def generate_json(self, **kwargs):
        self.prompts.append(kwargs["user_prompt"])
        return self.payloads.pop(0)


def test_content_generation_retries_once_when_a_required_variable_is_dropped():
    provider = SequenceProvider(
        [
            {"subject": "Invite", "body": "Hi {{candidate_name}}, join us as Fullstack Developer"},
            {"subject": "Invite", "body": "Hi {{candidate_name}}, join us as {{campaign_title}}"},
        ]
    )
    result = MailAICapabilities(provider).generate_content(
        action="custom",
        instruction="Make it warmer",
        subject="Invite",
        body="Hello {{candidate_name}}, role {{campaign_title}}",
        language="en",
    )

    assert "{{campaign_title}}" in result.body
    assert len(provider.prompts) == 2
    assert "{{campaign_title}}" in provider.prompts[1]
    assert "removed these required placeholders" in provider.prompts[1]


def test_content_generation_does_not_retry_a_valid_draft():
    provider = SequenceProvider([{"subject": "Invite", "body": "Hi {{candidate_name}}"}])
    MailAICapabilities(provider).generate_content(
        action="rewrite",
        instruction="Make it warmer",
        subject="Invite",
        body="Hello {{candidate_name}}",
        language="en",
    )
    assert len(provider.prompts) == 1
