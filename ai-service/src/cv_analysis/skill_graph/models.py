"""Data models for the IT Skill Graph."""

from dataclasses import dataclass, field


@dataclass
class Skill:
    """A single skill node in the graph."""

    id: str                          # e.g., "react", "postgresql"
    name: str                        # Display name: "React.js"
    synonyms: list[str]              # ["react", "react.js", "reactjs"]
    domain: str                      # "Frontend", "Backend", "DevOps", etc.
    parent_skills: list[str]         # ["javascript", "frontend"] — IDs
    child_skills: list[str]          # ["next.js", "react-native"] — IDs
    related_skills: list[str]        # Co-occurrence: ["typescript", "redux"]
    category: str                    # "language", "framework", "tool", "concept", "platform"


@dataclass
class Job:
    """A job role with required and preferred skills."""

    id: str                          # e.g., "backend-developer"
    name: str                        # "Backend Developer"
    required_skills: list[str]       # Skill IDs with high weight
    preferred_skills: list[str]      # Nice-to-have skill IDs
    domain: str                      # Primary domain
    keywords: list[str] = field(default_factory=list)   # Keywords for role detection from text
    focus_areas: str = ""            # Prompt instruction for technical reviewer


@dataclass
class SkillGraphData:
    """In-memory representation of the entire skill graph."""

    skills: dict[str, Skill] = field(default_factory=dict)       # skill_id → Skill
    jobs: dict[str, Job] = field(default_factory=dict)           # job_id → Job
    synonym_index: dict[str, str] = field(default_factory=dict)  # lowercase synonym → canonical ID
