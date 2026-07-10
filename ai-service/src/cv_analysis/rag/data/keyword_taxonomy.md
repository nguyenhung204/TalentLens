# IT Keyword Taxonomy for ATS Matching

## Programming Languages

### Tier 1 (High Demand 2024-2025)
- Python: python, python3, python 3.x, CPython
- JavaScript: javascript, JS, ES6, ES2020, ECMAScript
- TypeScript: typescript, TS
- Go: golang, go language
- Rust: rust-lang
- Java: java, JDK, JVM, java 17, java 21
- C#: csharp, c-sharp, .NET, dotnet

### Tier 2 (Stable Demand)
- C++: cpp, c plus plus
- Kotlin: kotlin, KMM (Kotlin Multiplatform Mobile)
- Swift: swift, SwiftUI
- Ruby: ruby, ruby on rails (often combined)
- PHP: php, php 8.x
- Scala: scala, play framework (often combined)
- Dart: dart, flutter (often combined)

### ATS Matching Notes
- Always list full name: "JavaScript" not just "JS"
- Include version if role requires it: "Java 17" "Python 3.11"
- ATS typically matches case-insensitively but exact spelling matters

## Web Frameworks

### Backend
- Node.js / Express.js / NestJS / Fastify
- Django / Flask / FastAPI (Python)
- Spring Boot / Spring Cloud (Java)
- ASP.NET Core / Blazor (.NET)
- Ruby on Rails
- Laravel / Symfony (PHP)
- Gin / Echo / Fiber (Go)
- Actix-web / Axum (Rust)

### Frontend
- React / React.js / ReactJS (all same, list "React" primarily)
- Next.js (React meta-framework, SSR/SSG)
- Vue.js / Nuxt.js
- Angular (not AngularJS — these are different)
- Svelte / SvelteKit
- Remix
- Astro

### ATS Matching Notes
- "React" and "React.js" are usually matched. Include both on first mention.
- "Next.js" is distinct from "React" — list separately if used.
- "Node.js" is a runtime, not a framework — distinguish from Express/NestJS.

## Databases

### Relational (SQL)
- PostgreSQL / Postgres / psql
- MySQL / MariaDB
- Microsoft SQL Server / MSSQL
- Oracle Database / Oracle DB
- SQLite

### NoSQL
- MongoDB / Mongo
- Redis (also listed under caching)
- DynamoDB (AWS)
- Cassandra / Apache Cassandra
- CouchDB
- Neo4j (graph database)
- Elasticsearch / OpenSearch (search engine)

### Data Warehouses
- Snowflake
- Google BigQuery
- Amazon Redshift
- Databricks / Delta Lake
- ClickHouse

### ATS Matching Notes
- "PostgreSQL" is the official name; also list "Postgres" for matching
- "Redis" spans categories: database, cache, message broker
- Always specify: "DynamoDB" not just "NoSQL database"

## Cloud Platforms

### Amazon Web Services (AWS)
- Compute: EC2, ECS, EKS, Lambda, Fargate
- Storage: S3, EBS, EFS, Glacier
- Database: RDS, DynamoDB, ElastiCache, Aurora
- Networking: VPC, Route 53, CloudFront, ALB/NLB, API Gateway
- Integration: SQS, SNS, EventBridge, Step Functions
- ML: SageMaker, Bedrock, Comprehend
- DevOps: CodePipeline, CodeBuild, CloudFormation, CDK

### Google Cloud Platform (GCP)
- Compute: Compute Engine, GKE, Cloud Run, Cloud Functions
- Storage: Cloud Storage, Filestore
- Database: Cloud SQL, Firestore, BigTable, Spanner
- Data: BigQuery, Dataflow, Pub/Sub, Dataproc
- ML: Vertex AI, AutoML
- DevOps: Cloud Build, Artifact Registry

### Microsoft Azure
- Compute: Virtual Machines, AKS, Azure Functions, App Service
- Storage: Blob Storage, Azure Files
- Database: Azure SQL, Cosmos DB, Azure Cache for Redis
- Integration: Service Bus, Event Grid, Logic Apps
- DevOps: Azure DevOps, Azure Pipelines

### ATS Matching Notes
- List cloud platform + specific services: "AWS (EC2, S3, Lambda, ECS)"
- "Cloud computing" alone is too vague — always specify provider and services
- Certifications add credibility: "AWS Solutions Architect Associate"

## DevOps & Infrastructure

### Containerization
- Docker: Dockerfile, Docker Compose, multi-stage builds, container registry
- Podman: alternative to Docker
- Containerd: container runtime

### Orchestration
- Kubernetes / K8s: Pods, Deployments, Services, Ingress, Helm, Operators
- Docker Swarm (less common now)
- Amazon ECS / EKS
- Google GKE
- Azure AKS

### CI/CD
- GitHub Actions
- GitLab CI/CD
- Jenkins
- CircleCI
- ArgoCD (GitOps)
- Tekton
- Azure Pipelines

### Infrastructure as Code (IaC)
- Terraform / OpenTofu
- Pulumi
- AWS CloudFormation / CDK
- Ansible (configuration management)
- Chef / Puppet (legacy)

### Monitoring & Observability
- Prometheus + Grafana
- Datadog
- New Relic
- ELK Stack (Elasticsearch, Logstash, Kibana)
- OpenTelemetry / Jaeger / Zipkin (distributed tracing)
- PagerDuty / Opsgenie (alerting)
- Splunk (log management)

### ATS Matching Notes
- "Kubernetes" preferred over "K8s" for ATS (use both)
- "CI/CD" + specific tool name: "CI/CD using GitHub Actions"
- "IaC" + specific: "Infrastructure as Code with Terraform"

## Data Engineering & ML

### Data Processing
- Apache Spark / PySpark
- Apache Kafka / Kafka Streams / Confluent
- Apache Flink
- Apache Airflow (orchestration)
- dbt (data transformation)
- Pandas / NumPy (Python data libraries)

### Machine Learning
- PyTorch / TensorFlow / Keras
- scikit-learn
- Hugging Face Transformers
- LangChain (LLM applications)
- MLflow / Kubeflow (MLOps)
- ONNX Runtime (model serving)
- TorchServe / TensorFlow Serving

### LLM / GenAI (2024-2025 hot keywords)
- Large Language Models (LLM)
- RAG (Retrieval-Augmented Generation)
- Fine-tuning / LoRA / QLoRA
- Vector databases: Pinecone, Weaviate, Milvus, ChromaDB, FAISS
- Prompt engineering
- LangChain / LlamaIndex
- OpenAI API / Anthropic API / Google Gemini API

### ATS Matching Notes
- "Machine Learning" and "ML" — include both
- "LLM" is new; include full form "Large Language Models"
- Specify framework: "Deep Learning with PyTorch" not just "Deep Learning"

## Methodologies & Practices

### Development Practices
- Agile / Scrum / Kanban
- Test-Driven Development (TDD)
- Behavior-Driven Development (BDD)
- Domain-Driven Design (DDD)
- Microservices Architecture
- Event-Driven Architecture
- CQRS (Command Query Responsibility Segregation)
- Event Sourcing

### Testing
- Unit Testing: Jest, Pytest, JUnit, Go testing
- Integration Testing: Testcontainers, Supertest
- E2E Testing: Cypress, Playwright, Selenium
- Performance Testing: k6, JMeter, Locust
- Property-based Testing: Hypothesis, fast-check

### Security
- OWASP Top 10
- OAuth 2.0 / OpenID Connect
- JWT (JSON Web Tokens)
- RBAC (Role-Based Access Control)
- Zero Trust Architecture
- SAST/DAST (Static/Dynamic Application Security Testing)
- Penetration Testing
- SOC 2 Type II

### ATS Matching Notes
- "Agile" alone is generic — pair with specifics: "Agile (Scrum, 2-week sprints)"
- Security terms: list both acronym and full name
- Methodologies are soft-matched — include if mentioned in JD

## Soft Skills Phrasing for IT

### Instead of listing "Communication", demonstrate it:
- "Presented technical architecture to non-technical stakeholders"
- "Wrote technical RFCs adopted by 3 teams"
- "Authored developer documentation reducing onboarding time by 50%"

### Instead of listing "Leadership", demonstrate it:
- "Led team of 5 engineers through platform migration"
- "Mentored 3 junior developers, all promoted within 18 months"
- "Established code review standards adopted org-wide"

### Instead of listing "Problem-solving":
- "Debugged production memory leak affecting 10K users, resolved in 4 hours"
- "Designed caching strategy resolving recurring timeout issues"
- "Identified and resolved data consistency bug across distributed services"
