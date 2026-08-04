# IT Keyword Taxonomy — ATS matching *practices* for HR CV briefing RAG

> **Synonym / alias SSOT:** canonical skill names and aliases live only in
> `cv_analysis/skill_graph/data/it_skills.json` (`SkillNormalizer` → Postgres).
> Do **not** maintain parallel synonym lists in this file. Add aliases to the
> skill graph (then re-import), not here.
>
> This document grounds LLM prompts on **how ATS matching works** and which
> **categories** matter for IT roles — category coverage uses canonical names
> only (no `foo / foobar / FOO` alias piles).

## Programming Languages

### High-demand coverage (canonical)
Python, JavaScript, TypeScript, Go, Rust, Java, C#, C++, Kotlin, Swift, Ruby, PHP, Scala, Dart, SQL, Bash

### ATS matching practices
- Prefer the skill-graph canonical display name on first mention (e.g. JavaScript, not only JS).
- Add a version only when the JD requires it (Java 17, Python 3.11).
- ATS matchers are usually case-insensitive; spelling and separators still matter (Node.js vs Nodejs).

## Web frameworks & runtimes

### Backend (canonical)
Node.js, Express.js, NestJS, Django, Flask, FastAPI, Spring Boot, ASP.NET, Ruby on Rails, Laravel, Gin, Phoenix

### Frontend (canonical)
React.js, Next.js, Vue.js, Nuxt.js, Angular, Svelte, Tailwind CSS, Redux, Zustand

### ATS matching practices
- Runtime vs framework: Node.js is not Express/NestJS — list what was actually used.
- Meta-frameworks (Next.js, Nuxt) are distinct from the UI library (React, Vue).
- Resolve aliases via the skill graph before judging “missing keyword”.

## Databases & storage

### Coverage (canonical)
PostgreSQL, MySQL, MongoDB, Redis, Elasticsearch, DynamoDB, Cassandra, SQL Server, SQLite, Neo4j

### Data platforms (canonical)
Snowflake, BigQuery, Redshift, Databricks, ClickHouse

### ATS matching practices
- Prefer official product names (PostgreSQL over vague “SQL database”).
- Redis may appear as cache, broker, or store — judge from JD context, not category alone.
- Cloud-managed variants (RDS, Cloud SQL) still imply the engine skill when evidence is clear.

## Cloud platforms

### Providers (canonical)
AWS, GCP, Azure

### Practice
- Prefer provider + concrete services when the JD lists them (EC2, S3, Lambda, GKE, AKS).
- Vague “cloud computing” without provider/service is weak evidence.
- Certifications support credibility but are not a substitute for project evidence.

## DevOps & infrastructure

### Coverage (canonical)
Docker, Kubernetes, Terraform, Ansible, GitHub Actions, GitLab CI, Jenkins, ArgoCD, Prometheus, Grafana, OpenTelemetry

### ATS matching practices
- Prefer full product names alongside common short forms only when both appear in the JD.
- Pair CI/CD with the tool actually used (GitHub Actions, GitLab CI).
- IaC should name the tool (Terraform, CloudFormation), not only “IaC”.

## Data engineering & ML

### Coverage (canonical)
Apache Spark, Apache Kafka, Apache Airflow, PyTorch, TensorFlow, scikit-learn, MLflow, Hugging Face Transformers

### GenAI themes (concepts — still normalize via skill graph when a skill id exists)
Large Language Models, RAG, fine-tuning / LoRA, vector search, prompt engineering, LangChain

### ATS matching practices
- Prefer framework-specific evidence (PyTorch, Kafka) over umbrella labels alone (ML, Big Data).
- Expand acronyms on first mention in recruiter-facing prose when helpful (LLM → Large Language Models).

## Methodologies, testing & security

### Practices (canonical / concept)
Agile, Scrum, TDD, BDD, Domain-Driven Design, Microservices, Event-Driven Architecture, CQRS

### Testing themes
Unit testing, integration testing, E2E testing, performance testing

### Security themes
OAuth 2.0, OpenID Connect, JWT, RBAC, OWASP Top 10, SAST/DAST, Zero Trust

### ATS matching practices
- Soft/methodology terms are weak alone — pair with concrete delivery evidence.
- Security: acronym + full name helps ATS and human readers.

## Soft skills (phrasing for evidence — not skill-graph nodes)

Do not treat generic labels (communication, leadership, problem-solving) as technical keywords.
For HR briefing, prefer demonstrated behaviors:

- Presented architecture to non-technical stakeholders / wrote RFCs / authored onboarding docs
- Led a migration, mentored juniors, established review standards
- Debugged production incidents with measurable impact

## How this file relates to the skill graph

| Concern | Source of truth |
|---------|-----------------|
| Alias / synonym / canonicalize | Skill graph (`it_skills.json`) |
| Parent / child implication | Skill graph relations |
| ATS matching *advice* for LLM prompts | This markdown (RAG) |
| Role expectations / rubrics / mistakes | Sibling RAG markdown files |
