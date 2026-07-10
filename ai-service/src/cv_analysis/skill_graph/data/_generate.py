"""One-time script to generate it_skills.json for the Skill Graph."""
import json
from pathlib import Path

data = {"skills": {}, "jobs": {}}

# ===== LANGUAGES =====
langs = [
    ("python", "Python", ["python", "python3", "py"], "Backend", [], ["django", "flask", "fastapi"], ["django", "flask", "fastapi", "pytest"], "language"),
    ("javascript", "JavaScript", ["javascript", "js", "ecmascript", "es6", "es2015"], "Frontend", [], ["typescript", "react", "node.js"], ["typescript", "react", "node.js", "html", "css"], "language"),
    ("typescript", "TypeScript", ["typescript", "ts"], "Frontend", ["javascript"], [], ["react", "angular", "node.js", "nestjs"], "language"),
    ("java", "Java", ["java", "jdk", "jvm"], "Backend", [], ["spring-boot"], ["spring-boot", "maven", "gradle", "kotlin"], "language"),
    ("go", "Go", ["go", "golang"], "Backend", [], [], ["docker", "kubernetes", "microservices", "grpc"], "language"),
    ("rust", "Rust", ["rust", "rustlang"], "Backend", [], [], ["cpp", "systems-programming", "webassembly"], "language"),
    ("csharp", "C#", ["c#", "csharp", "c sharp", ".net", "dotnet"], "Backend", [], ["asp.net"], ["asp.net", "azure", "sql-server"], "language"),
    ("cpp", "C++", ["c++", "cpp", "cplusplus"], "Backend", [], [], ["rust", "systems-programming", "linux"], "language"),
    ("php", "PHP", ["php", "php8", "php7"], "Backend", [], ["laravel"], ["laravel", "mysql", "nginx"], "language"),
    ("ruby", "Ruby", ["ruby", "rb"], "Backend", [], ["rails"], ["rails", "postgresql", "redis"], "language"),
    ("swift", "Swift", ["swift", "swiftui"], "Mobile", [], [], ["ios", "xcode", "mobile"], "language"),
    ("kotlin", "Kotlin", ["kotlin", "kt"], "Mobile", ["java"], [], ["android", "spring-boot", "mobile"], "language"),
    ("dart", "Dart", ["dart"], "Mobile", [], ["flutter"], ["flutter", "mobile"], "language"),
    ("sql", "SQL", ["sql", "structured query language"], "Backend", [], ["postgresql", "mysql"], ["postgresql", "mysql", "database"], "language"),
    ("bash", "Bash", ["bash", "shell", "sh", "shell scripting", "zsh"], "DevOps", ["linux"], [], ["linux", "docker", "ci-cd"], "language"),
    ("scala", "Scala", ["scala"], "Backend", ["java"], [], ["spark", "akka", "kafka"], "language"),
    ("elixir", "Elixir", ["elixir"], "Backend", [], ["phoenix"], ["phoenix", "erlang", "distributed-systems"], "language"),
    ("r-lang", "R", ["r", "r-lang", "rlang"], "Data", [], [], ["data-science", "statistics", "machine-learning"], "language"),
]

for s in langs:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== FRONTEND FRAMEWORKS =====
fe = [
    ("react", "React.js", ["react", "react.js", "reactjs", "react js"], "Frontend", ["javascript"], ["next.js", "react-native"], ["typescript", "redux", "zustand", "tailwind", "next.js"], "framework"),
    ("angular", "Angular", ["angular", "angular.js", "angularjs", "ng"], "Frontend", ["typescript"], [], ["typescript", "rxjs", "ngrx"], "framework"),
    ("vue", "Vue.js", ["vue", "vue.js", "vuejs", "vue js"], "Frontend", ["javascript"], ["nuxt"], ["typescript", "pinia", "vuex", "nuxt"], "framework"),
    ("svelte", "Svelte", ["svelte", "sveltekit"], "Frontend", ["javascript"], [], ["typescript", "tailwind"], "framework"),
    ("next.js", "Next.js", ["next.js", "nextjs", "next"], "Frontend", ["react", "javascript"], [], ["react", "typescript", "vercel", "tailwind"], "framework"),
    ("nuxt", "Nuxt.js", ["nuxt", "nuxt.js", "nuxtjs"], "Frontend", ["vue", "javascript"], [], ["vue", "typescript"], "framework"),
    ("tailwind", "Tailwind CSS", ["tailwind", "tailwind css", "tailwindcss"], "Frontend", ["css"], [], ["react", "next.js", "vue"], "framework"),
    ("bootstrap", "Bootstrap", ["bootstrap", "bootstrap 5", "bootstrap5"], "Frontend", ["css"], [], ["html", "css", "jquery"], "framework"),
    ("sass", "Sass/SCSS", ["sass", "scss"], "Frontend", ["css"], [], ["css", "tailwind", "bootstrap"], "tool"),
    ("redux", "Redux", ["redux", "react-redux", "redux toolkit", "rtk"], "Frontend", ["react"], [], ["react", "typescript", "zustand"], "framework"),
    ("zustand", "Zustand", ["zustand"], "Frontend", ["react"], [], ["react", "typescript", "redux"], "framework"),
    ("rxjs", "RxJS", ["rxjs", "reactive extensions"], "Frontend", ["typescript"], [], ["angular", "typescript"], "framework"),
]

for s in fe:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

print(f"Skills so far: {len(data['skills'])}")

# ===== BACKEND FRAMEWORKS =====
be = [
    ("node.js", "Node.js", ["node.js", "nodejs", "node"], "Backend", ["javascript"], ["nestjs", "express"], ["express", "nestjs", "typescript", "npm"], "platform"),
    ("nestjs", "NestJS", ["nestjs", "nest.js", "nest"], "Backend", ["node.js", "typescript"], [], ["typescript", "node.js", "postgresql", "graphql"], "framework"),
    ("express", "Express.js", ["express", "express.js", "expressjs"], "Backend", ["node.js"], [], ["node.js", "mongodb", "rest"], "framework"),
    ("django", "Django", ["django", "django rest framework", "drf"], "Backend", ["python"], [], ["python", "postgresql", "rest", "celery"], "framework"),
    ("flask", "Flask", ["flask"], "Backend", ["python"], [], ["python", "rest", "sqlalchemy"], "framework"),
    ("fastapi", "FastAPI", ["fastapi", "fast api"], "Backend", ["python"], [], ["python", "pydantic", "async", "rest"], "framework"),
    ("spring-boot", "Spring Boot", ["spring boot", "spring", "spring-boot", "springboot"], "Backend", ["java"], [], ["java", "maven", "microservices", "kafka"], "framework"),
    ("rails", "Ruby on Rails", ["rails", "ruby on rails", "ror"], "Backend", ["ruby"], [], ["ruby", "postgresql", "redis"], "framework"),
    ("laravel", "Laravel", ["laravel"], "Backend", ["php"], [], ["php", "mysql", "redis", "nginx"], "framework"),
    ("asp.net", "ASP.NET", ["asp.net", "aspnet", "asp.net core", ".net core", "dotnet core"], "Backend", ["csharp"], [], ["csharp", "azure", "sql-server"], "framework"),
    ("gin", "Gin", ["gin", "gin-gonic"], "Backend", ["go"], [], ["go", "rest", "microservices"], "framework"),
    ("phoenix", "Phoenix", ["phoenix", "phoenix framework"], "Backend", ["elixir"], [], ["elixir", "postgresql", "websocket"], "framework"),
]

for s in be:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== DATABASES =====
dbs = [
    ("postgresql", "PostgreSQL", ["postgresql", "postgres", "pg", "psql"], "Backend", ["sql", "database"], [], ["sql", "django", "node.js", "redis"], "tool"),
    ("mysql", "MySQL", ["mysql", "mariadb"], "Backend", ["sql", "database"], [], ["sql", "php", "laravel"], "tool"),
    ("mongodb", "MongoDB", ["mongodb", "mongo", "mongoose"], "Backend", ["nosql", "database"], [], ["node.js", "express", "nosql"], "tool"),
    ("redis", "Redis", ["redis", "redis cache"], "Backend", ["nosql", "caching"], [], ["node.js", "python", "caching", "kafka"], "tool"),
    ("elasticsearch", "Elasticsearch", ["elasticsearch", "elastic", "es", "elk"], "Backend", ["nosql", "database"], [], ["kibana", "logstash", "full-text-search"], "tool"),
    ("dynamodb", "DynamoDB", ["dynamodb", "dynamo", "dynamo db"], "Cloud", ["nosql", "database", "aws"], [], ["aws", "serverless", "lambda"], "tool"),
    ("cassandra", "Cassandra", ["cassandra", "apache cassandra"], "Backend", ["nosql", "database"], [], ["distributed-systems", "kafka", "big-data"], "tool"),
    ("neo4j", "Neo4j", ["neo4j", "graph database", "graphdb"], "Backend", ["nosql", "database"], [], ["graph-database", "cypher"], "tool"),
    ("sql-server", "SQL Server", ["sql server", "mssql", "ms sql", "microsoft sql server"], "Backend", ["sql", "database"], [], ["csharp", "asp.net", "azure"], "tool"),
    ("sqlite", "SQLite", ["sqlite", "sqlite3"], "Backend", ["sql", "database"], [], ["python", "mobile", "testing"], "tool"),
    ("database", "Database", ["database", "db", "rdbms", "relational database"], "Backend", [], ["postgresql", "mysql", "mongodb"], ["sql", "nosql", "postgresql"], "concept"),
    ("nosql", "NoSQL", ["nosql", "no-sql"], "Backend", ["database"], ["mongodb", "redis", "dynamodb"], ["mongodb", "redis", "cassandra"], "concept"),
    ("caching", "Caching", ["caching", "cache", "in-memory cache"], "Backend", [], [], ["redis", "memcached", "cdn"], "concept"),
]

for s in dbs:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

print(f"Skills so far: {len(data['skills'])}")

# ===== DEVOPS / CLOUD =====
devops = [
    ("docker", "Docker", ["docker", "dockerfile", "docker-compose", "docker compose", "containerization", "containerized"], "DevOps", [], [], ["kubernetes", "ci-cd", "linux", "microservices"], "tool"),
    ("kubernetes", "Kubernetes", ["kubernetes", "k8s", "kube"], "DevOps", ["docker"], ["helm"], ["docker", "helm", "argocd", "terraform"], "platform"),
    ("terraform", "Terraform", ["terraform", "tf", "hcl"], "DevOps", [], [], ["aws", "azure", "gcp", "infrastructure-as-code"], "tool"),
    ("ansible", "Ansible", ["ansible", "ansible playbook"], "DevOps", [], [], ["terraform", "linux", "automation"], "tool"),
    ("aws", "AWS", ["aws", "amazon web services", "ec2", "s3", "lambda", "ecs", "eks", "rds"], "Cloud", [], ["dynamodb", "lambda"], ["terraform", "docker", "kubernetes", "serverless"], "platform"),
    ("azure", "Azure", ["azure", "microsoft azure", "az"], "Cloud", [], [], ["csharp", "asp.net", "terraform", "kubernetes"], "platform"),
    ("gcp", "GCP", ["gcp", "google cloud", "google cloud platform", "gke", "cloud run"], "Cloud", [], [], ["kubernetes", "terraform", "bigquery"], "platform"),
    ("ci-cd", "CI/CD", ["ci/cd", "cicd", "ci cd", "continuous integration", "continuous delivery", "continuous deployment"], "DevOps", [], ["jenkins", "gitlab-ci", "github-actions"], ["docker", "kubernetes", "git", "argocd"], "concept"),
    ("jenkins", "Jenkins", ["jenkins"], "DevOps", ["ci-cd"], [], ["ci-cd", "docker", "groovy"], "tool"),
    ("gitlab-ci", "GitLab CI", ["gitlab ci", "gitlab-ci", "gitlab ci/cd", "gitlab pipeline"], "DevOps", ["ci-cd"], [], ["ci-cd", "docker", "kubernetes", "argocd"], "tool"),
    ("github-actions", "GitHub Actions", ["github actions", "gh actions", "gha"], "DevOps", ["ci-cd"], [], ["ci-cd", "docker", "git"], "tool"),
    ("argocd", "ArgoCD", ["argocd", "argo cd", "argo"], "DevOps", ["ci-cd", "kubernetes"], [], ["kubernetes", "helm", "gitops", "gitlab-ci"], "tool"),
    ("helm", "Helm", ["helm", "helm charts", "helm chart"], "DevOps", ["kubernetes"], [], ["kubernetes", "argocd", "docker"], "tool"),
    ("nginx", "Nginx", ["nginx", "nginx proxy"], "DevOps", ["linux"], [], ["linux", "docker", "load-balancing", "reverse-proxy"], "tool"),
    ("linux", "Linux", ["linux", "ubuntu", "centos", "debian", "rhel", "unix"], "DevOps", [], [], ["bash", "docker", "nginx", "ssh"], "platform"),
    ("infrastructure-as-code", "Infrastructure as Code", ["infrastructure as code", "iac"], "DevOps", [], ["terraform", "ansible"], ["terraform", "ansible", "aws", "azure"], "concept"),
    ("serverless", "Serverless", ["serverless", "faas", "function as a service"], "Cloud", ["cloud"], [], ["aws", "lambda", "azure", "gcp"], "concept"),
    ("lambda", "AWS Lambda", ["lambda", "aws lambda"], "Cloud", ["aws", "serverless"], [], ["aws", "serverless", "dynamodb", "api-gateway"], "platform"),
]

for s in devops:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== MESSAGING =====
msg = [
    ("kafka", "Apache Kafka", ["kafka", "apache kafka", "kafka streams"], "Backend", ["messaging"], [], ["event-driven", "microservices", "redis", "rabbitmq"], "tool"),
    ("rabbitmq", "RabbitMQ", ["rabbitmq", "rabbit mq", "amqp"], "Backend", ["messaging"], [], ["messaging", "microservices", "event-driven"], "tool"),
    ("nats", "NATS", ["nats", "nats.io"], "Backend", ["messaging"], [], ["microservices", "go", "event-driven"], "tool"),
    ("messaging", "Messaging", ["messaging", "message queue", "message broker", "pub/sub", "pubsub"], "Backend", [], ["kafka", "rabbitmq", "nats"], ["kafka", "rabbitmq", "microservices", "event-driven"], "concept"),
]

for s in msg:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

print(f"Skills so far: {len(data['skills'])}")

# ===== CONCEPTS / ARCHITECTURE =====
concepts = [
    ("microservices", "Microservices", ["microservices", "microservice", "micro-services", "micro-service architecture"], "Backend", [], [], ["docker", "kubernetes", "kafka", "event-driven", "rest", "grpc"], "concept"),
    ("event-driven", "Event-Driven Architecture", ["event-driven", "event driven", "event-driven architecture", "eda"], "Backend", [], [], ["kafka", "rabbitmq", "microservices", "cqrs"], "concept"),
    ("cqrs", "CQRS", ["cqrs", "command query responsibility segregation"], "Backend", [], [], ["event-driven", "microservices", "ddd"], "concept"),
    ("rest", "REST API", ["rest", "restful", "restful api", "restful apis", "rest api", "rest apis"], "Backend", [], [], ["http", "json", "openapi", "swagger"], "concept"),
    ("graphql", "GraphQL", ["graphql", "gql", "graph ql"], "Backend", [], [], ["apollo", "react", "node.js", "typescript"], "concept"),
    ("grpc", "gRPC", ["grpc", "g-rpc", "protocol buffers", "protobuf"], "Backend", [], [], ["microservices", "go", "kubernetes"], "concept"),
    ("websocket", "WebSocket", ["websocket", "websockets", "ws", "socket.io", "socketio", "real-time"], "Backend", [], [], ["node.js", "socket.io", "redis", "real-time"], "concept"),
    ("oop", "OOP", ["oop", "object-oriented", "object oriented", "object-oriented programming"], "General", [], [], ["design-patterns", "solid", "java", "csharp"], "concept"),
    ("solid", "SOLID Principles", ["solid", "solid principles"], "General", ["oop"], [], ["oop", "design-patterns", "clean-code"], "concept"),
    ("design-patterns", "Design Patterns", ["design patterns", "design pattern", "gang of four", "gof"], "General", ["oop"], [], ["solid", "oop", "clean-code"], "concept"),
    ("dsa", "Data Structures & Algorithms", ["data structures", "algorithms", "dsa", "data structures and algorithms", "leetcode"], "General", [], [], ["python", "java", "cpp"], "concept"),
    ("ddd", "Domain-Driven Design", ["ddd", "domain-driven design", "domain driven design"], "Backend", [], [], ["microservices", "cqrs", "event-driven"], "concept"),
    ("clean-architecture", "Clean Architecture", ["clean architecture", "hexagonal architecture", "onion architecture", "ports and adapters"], "Backend", [], [], ["solid", "design-patterns", "ddd"], "concept"),
    ("distributed-systems", "Distributed Systems", ["distributed systems", "distributed computing"], "Backend", [], [], ["microservices", "kafka", "consensus", "cap-theorem"], "concept"),
    ("api-gateway", "API Gateway", ["api gateway", "api-gateway", "kong", "ambassador"], "Backend", [], [], ["microservices", "rest", "nginx", "kubernetes"], "concept"),
    ("systems-programming", "Systems Programming", ["systems programming", "system programming"], "Backend", [], [], ["rust", "cpp", "linux", "os"], "concept"),
]

for s in concepts:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== TOOLS =====
tools = [
    ("git", "Git", ["git", "github", "gitlab", "bitbucket", "version control", "vcs"], "General", [], [], ["ci-cd", "linux", "github-actions"], "tool"),
    ("docker-compose", "Docker Compose", ["docker compose", "docker-compose", "compose"], "DevOps", ["docker"], [], ["docker", "microservices", "local-dev"], "tool"),
    ("prometheus", "Prometheus", ["prometheus", "prom"], "DevOps", [], [], ["grafana", "kubernetes", "monitoring", "alerting"], "tool"),
    ("grafana", "Grafana", ["grafana"], "DevOps", [], [], ["prometheus", "monitoring", "elk-stack", "dashboards"], "tool"),
    ("elk-stack", "ELK Stack", ["elk", "elk stack", "elastic stack", "elasticsearch logstash kibana"], "DevOps", [], [], ["elasticsearch", "logging", "monitoring", "kibana"], "tool"),
    ("jira", "Jira", ["jira", "atlassian jira"], "Management", [], [], ["agile", "scrum", "confluence"], "tool"),
    ("webpack", "Webpack", ["webpack", "webpack5"], "Frontend", [], [], ["javascript", "react", "babel", "bundler"], "tool"),
    ("vite", "Vite", ["vite", "vitejs"], "Frontend", [], [], ["react", "vue", "typescript", "bundler"], "tool"),
    ("maven", "Maven", ["maven", "mvn", "apache maven"], "Backend", ["java"], [], ["java", "spring-boot", "gradle"], "tool"),
    ("gradle", "Gradle", ["gradle"], "Backend", ["java"], [], ["java", "kotlin", "spring-boot", "maven"], "tool"),
    ("npm", "npm", ["npm", "node package manager"], "Frontend", ["node.js"], [], ["node.js", "javascript", "yarn"], "tool"),
    ("postman", "Postman", ["postman", "api testing"], "General", [], [], ["rest", "graphql", "api-gateway"], "tool"),
    ("swagger", "Swagger/OpenAPI", ["swagger", "openapi", "open api", "swagger ui"], "Backend", [], [], ["rest", "api-gateway", "documentation"], "tool"),
    ("datadog", "Datadog", ["datadog", "dd"], "DevOps", [], [], ["monitoring", "prometheus", "grafana", "apm"], "tool"),
    ("splunk", "Splunk", ["splunk"], "DevOps", [], [], ["logging", "monitoring", "elk-stack", "siem"], "tool"),
]

for s in tools:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

print(f"Skills so far: {len(data['skills'])}")

# ===== SECURITY =====
sec = [
    ("oauth", "OAuth 2.0", ["oauth", "oauth2", "oauth 2.0", "google oauth", "oauth2.0"], "Security", [], [], ["jwt", "keycloak", "iam", "authentication"], "concept"),
    ("jwt", "JWT", ["jwt", "json web token", "json web tokens", "jws"], "Security", [], [], ["oauth", "authentication", "rest"], "concept"),
    ("ssl-tls", "SSL/TLS", ["ssl", "tls", "ssl/tls", "https", "certificate"], "Security", [], [], ["nginx", "security", "networking"], "concept"),
    ("iam", "IAM", ["iam", "identity and access management", "identity management"], "Security", [], [], ["oauth", "rbac", "aws", "keycloak"], "concept"),
    ("rbac", "RBAC", ["rbac", "role-based access control", "role based access control", "access control"], "Security", [], [], ["iam", "oauth", "authorization"], "concept"),
    ("keycloak", "Keycloak", ["keycloak", "keycloak iam"], "Security", ["oauth", "iam"], [], ["oauth", "jwt", "iam", "sso"], "tool"),
    ("security", "Security", ["security", "cybersecurity", "infosec", "application security", "appsec"], "Security", [], ["oauth", "jwt", "ssl-tls"], ["oauth", "jwt", "iam", "penetration-testing"], "concept"),
    ("penetration-testing", "Penetration Testing", ["penetration testing", "pentest", "pen test", "ethical hacking"], "Security", ["security"], [], ["security", "owasp", "vulnerability-assessment"], "methodology"),
    ("owasp", "OWASP", ["owasp", "owasp top 10"], "Security", ["security"], [], ["security", "penetration-testing", "web-security"], "concept"),
    ("sso", "Single Sign-On", ["sso", "single sign-on", "single sign on"], "Security", ["authentication"], [], ["oauth", "keycloak", "saml"], "concept"),
]

for s in sec:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== TESTING =====
testing = [
    ("jest", "Jest", ["jest", "jest testing"], "QA", ["unit-testing"], [], ["react", "typescript", "javascript", "testing-library"], "tool"),
    ("pytest", "Pytest", ["pytest", "py.test"], "QA", ["unit-testing", "python"], [], ["python", "unit-testing", "tdd"], "tool"),
    ("unit-testing", "Unit Testing", ["unit testing", "unit test", "unit tests"], "QA", ["testing"], [], ["jest", "pytest", "tdd", "mocking"], "methodology"),
    ("integration-testing", "Integration Testing", ["integration testing", "integration test", "integration tests", "e2e", "end-to-end"], "QA", ["testing"], [], ["unit-testing", "ci-cd", "docker"], "methodology"),
    ("tdd", "TDD", ["tdd", "test-driven development", "test driven development"], "QA", ["testing"], [], ["unit-testing", "bdd", "clean-code"], "methodology"),
    ("bdd", "BDD", ["bdd", "behavior-driven development", "behavior driven development", "cucumber", "gherkin"], "QA", ["testing"], [], ["tdd", "cucumber", "acceptance-testing"], "methodology"),
    ("testing", "Testing", ["testing", "qa", "quality assurance", "test automation"], "QA", [], ["unit-testing", "integration-testing", "tdd", "bdd"], ["ci-cd", "jest", "pytest"], "concept"),
    ("cypress", "Cypress", ["cypress", "cypress.io"], "QA", ["integration-testing"], [], ["javascript", "react", "testing"], "tool"),
    ("playwright", "Playwright", ["playwright"], "QA", ["integration-testing"], [], ["typescript", "testing", "ci-cd"], "tool"),
    ("selenium", "Selenium", ["selenium", "selenium webdriver"], "QA", ["integration-testing"], [], ["java", "python", "testing"], "tool"),
    ("testing-library", "Testing Library", ["testing library", "react testing library", "rtl"], "QA", ["unit-testing", "react"], [], ["jest", "react", "typescript"], "tool"),
    ("load-testing", "Load Testing", ["load testing", "performance testing", "stress testing", "k6", "jmeter", "gatling"], "QA", ["testing"], [], ["api-gateway", "microservices", "monitoring"], "methodology"),
]

for s in testing:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== MOBILE =====
mobile = [
    ("react-native", "React Native", ["react native", "react-native", "rn"], "Mobile", ["react", "javascript"], [], ["react", "typescript", "mobile", "ios", "android"], "framework"),
    ("flutter", "Flutter", ["flutter"], "Mobile", ["dart"], [], ["dart", "mobile", "ios", "android"], "framework"),
    ("ios", "iOS Development", ["ios", "iphone", "ipad", "ios development"], "Mobile", ["swift"], [], ["swift", "xcode", "mobile"], "platform"),
    ("android", "Android Development", ["android", "android development"], "Mobile", ["kotlin"], [], ["kotlin", "java", "mobile", "gradle"], "platform"),
    ("mobile", "Mobile Development", ["mobile", "mobile development", "mobile app", "mobile application"], "Mobile", [], ["react-native", "flutter", "ios", "android"], ["react-native", "flutter", "ios", "android"], "concept"),
    ("xcode", "Xcode", ["xcode"], "Mobile", ["ios"], [], ["swift", "ios", "cocoapods"], "tool"),
]

for s in mobile:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

print(f"Skills so far: {len(data['skills'])}")

# ===== DATA / ML =====
data_ml = [
    ("machine-learning", "Machine Learning", ["machine learning", "ml", "deep learning", "dl", "ai"], "ML", [], ["tensorflow", "pytorch"], ["python", "tensorflow", "pytorch", "data-science"], "concept"),
    ("tensorflow", "TensorFlow", ["tensorflow", "tf", "keras"], "ML", ["machine-learning", "python"], [], ["python", "machine-learning", "pytorch", "deep-learning"], "framework"),
    ("pytorch", "PyTorch", ["pytorch", "torch"], "ML", ["machine-learning", "python"], [], ["python", "machine-learning", "tensorflow", "deep-learning"], "framework"),
    ("data-science", "Data Science", ["data science", "data analysis", "data analytics"], "Data", [], [], ["python", "r-lang", "machine-learning", "statistics"], "concept"),
    ("spark", "Apache Spark", ["spark", "apache spark", "pyspark"], "Data", [], [], ["python", "scala", "big-data", "data-engineering"], "tool"),
    ("data-engineering", "Data Engineering", ["data engineering", "etl", "data pipeline", "data pipelines"], "Data", [], [], ["spark", "kafka", "airflow", "python", "sql"], "concept"),
    ("airflow", "Apache Airflow", ["airflow", "apache airflow"], "Data", ["python"], [], ["python", "data-engineering", "spark", "etl"], "tool"),
    ("bigquery", "BigQuery", ["bigquery", "big query", "google bigquery"], "Data", ["sql", "gcp"], [], ["gcp", "sql", "data-engineering"], "tool"),
    ("pandas", "Pandas", ["pandas", "pd"], "Data", ["python"], [], ["python", "numpy", "data-science"], "framework"),
    ("numpy", "NumPy", ["numpy", "np"], "Data", ["python"], [], ["python", "pandas", "data-science", "machine-learning"], "framework"),
    ("nlp", "NLP", ["nlp", "natural language processing", "text mining"], "ML", ["machine-learning"], [], ["python", "transformers", "bert", "gpt"], "concept"),
    ("computer-vision", "Computer Vision", ["computer vision", "cv", "image recognition", "object detection"], "ML", ["machine-learning"], [], ["python", "tensorflow", "pytorch", "opencv"], "concept"),
    ("mlops", "MLOps", ["mlops", "ml ops", "ml operations"], "ML", ["machine-learning", "devops"], [], ["docker", "kubernetes", "machine-learning", "ci-cd"], "concept"),
    ("llm", "Large Language Models", ["llm", "large language model", "gpt", "chatgpt", "langchain"], "ML", ["machine-learning", "nlp"], [], ["python", "nlp", "transformers", "rag"], "concept"),
]

for s in data_ml:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== MANAGEMENT / METHODOLOGY =====
mgmt = [
    ("agile", "Agile", ["agile", "agile methodology", "agile development"], "Management", [], ["scrum", "kanban"], ["scrum", "jira", "kanban"], "methodology"),
    ("scrum", "Scrum", ["scrum", "scrum master", "sprint"], "Management", ["agile"], [], ["agile", "jira", "kanban"], "methodology"),
    ("kanban", "Kanban", ["kanban"], "Management", ["agile"], [], ["agile", "jira", "scrum"], "methodology"),
    ("devops-culture", "DevOps Culture", ["devops", "devops culture", "devops practices"], "DevOps", [], [], ["ci-cd", "docker", "kubernetes", "monitoring"], "methodology"),
    ("gitops", "GitOps", ["gitops", "git ops"], "DevOps", ["ci-cd"], [], ["argocd", "kubernetes", "ci-cd", "helm"], "methodology"),
    ("monitoring", "Monitoring & Observability", ["monitoring", "observability", "apm", "tracing", "distributed tracing"], "DevOps", [], ["prometheus", "grafana", "datadog"], ["prometheus", "grafana", "elk-stack", "datadog"], "concept"),
    ("logging", "Logging", ["logging", "log management", "structured logging"], "DevOps", ["monitoring"], [], ["elk-stack", "splunk", "monitoring"], "concept"),
    ("documentation", "Documentation", ["documentation", "docs", "technical writing", "api documentation"], "General", [], [], ["swagger", "confluence", "markdown"], "concept"),
]

for s in mgmt:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

# ===== EXTRA SKILLS TO REACH 150+ =====
extra = [
    ("html", "HTML", ["html", "html5"], "Frontend", [], [], ["css", "javascript", "react"], "language"),
    ("css", "CSS", ["css", "css3", "cascading style sheets"], "Frontend", [], ["sass", "tailwind"], ["html", "javascript", "tailwind", "sass"], "language"),
    ("webassembly", "WebAssembly", ["webassembly", "wasm", "web assembly"], "Frontend", [], [], ["rust", "cpp", "javascript"], "concept"),
    ("pwa", "Progressive Web App", ["pwa", "progressive web app", "service worker"], "Frontend", [], [], ["javascript", "react", "offline-first"], "concept"),
    ("responsive-design", "Responsive Design", ["responsive design", "responsive", "mobile-first", "media queries"], "Frontend", ["css"], [], ["css", "tailwind", "bootstrap", "html"], "concept"),
    ("apollo", "Apollo GraphQL", ["apollo", "apollo client", "apollo server"], "Backend", ["graphql"], [], ["graphql", "react", "node.js"], "framework"),
    ("prisma", "Prisma", ["prisma", "prisma orm"], "Backend", ["node.js"], [], ["typescript", "node.js", "postgresql"], "tool"),
    ("sqlalchemy", "SQLAlchemy", ["sqlalchemy", "sql alchemy"], "Backend", ["python", "sql"], [], ["python", "flask", "postgresql"], "tool"),
    ("celery", "Celery", ["celery", "celery task queue"], "Backend", ["python"], [], ["python", "redis", "rabbitmq", "django"], "tool"),
    ("socket.io", "Socket.IO", ["socket.io", "socketio", "socket io"], "Backend", ["websocket", "node.js"], [], ["node.js", "websocket", "real-time", "redis"], "framework"),
    ("livekit", "LiveKit", ["livekit", "live kit"], "Backend", ["websocket"], [], ["webrtc", "real-time", "video", "node.js"], "tool"),
    ("webrtc", "WebRTC", ["webrtc", "web rtc"], "Backend", [], [], ["livekit", "websocket", "real-time", "video"], "concept"),
    ("redis-pubsub", "Redis Pub/Sub", ["redis pub/sub", "redis pubsub", "redis pub sub"], "Backend", ["redis", "messaging"], [], ["redis", "messaging", "event-driven"], "tool"),
    ("pydantic", "Pydantic", ["pydantic"], "Backend", ["python"], [], ["python", "fastapi", "data-validation"], "framework"),
    ("authentication", "Authentication", ["authentication", "auth", "authn"], "Security", [], ["oauth", "jwt", "keycloak"], ["oauth", "jwt", "keycloak", "sso"], "concept"),
    ("authorization", "Authorization", ["authorization", "authz"], "Security", [], ["rbac", "iam"], ["rbac", "iam", "oauth"], "concept"),
    ("cloud", "Cloud Computing", ["cloud", "cloud computing", "cloud-native", "cloud native"], "Cloud", [], ["aws", "azure", "gcp"], ["aws", "azure", "gcp", "serverless"], "concept"),
    ("vercel", "Vercel", ["vercel", "zeit"], "Cloud", [], [], ["next.js", "react", "serverless"], "platform"),
    ("digitalocean", "DigitalOcean", ["digitalocean", "digital ocean", "do"], "Cloud", [], [], ["linux", "docker", "kubernetes", "nginx"], "platform"),
    ("heroku", "Heroku", ["heroku"], "Cloud", [], [], ["node.js", "python", "rails", "postgresql"], "platform"),
    ("confluence", "Confluence", ["confluence", "atlassian confluence"], "Management", [], [], ["jira", "documentation", "agile"], "tool"),
    ("figma", "Figma", ["figma"], "Frontend", [], [], ["ui-ux", "responsive-design", "css"], "tool"),
    ("storybook", "Storybook", ["storybook"], "Frontend", ["react"], [], ["react", "vue", "angular", "component-library"], "tool"),
]

for s in extra:
    data["skills"][s[0]] = {"id": s[0], "name": s[1], "synonyms": s[2], "domain": s[3], "parent_skills": s[4], "child_skills": s[5], "related_skills": s[6], "category": s[7]}

print(f"Total skills: {len(data['skills'])}")

# ===== JOBS (30+) =====
jobs = {
    "backend-developer": {
        "id": "backend-developer", "name": "Backend Developer",
        "required_skills": ["python", "node.js", "sql", "rest", "git", "docker", "postgresql", "linux"],
        "preferred_skills": ["kafka", "redis", "kubernetes", "microservices", "ci-cd", "graphql"],
        "domain": "Backend"
    },
    "frontend-developer": {
        "id": "frontend-developer", "name": "Frontend Developer",
        "required_skills": ["javascript", "typescript", "react", "html", "css", "git", "rest", "responsive-design"],
        "preferred_skills": ["next.js", "tailwind", "redux", "jest", "webpack", "figma", "storybook"],
        "domain": "Frontend"
    },
    "fullstack-developer": {
        "id": "fullstack-developer", "name": "Fullstack Developer",
        "required_skills": ["javascript", "typescript", "react", "node.js", "sql", "rest", "git", "docker", "html", "css"],
        "preferred_skills": ["next.js", "postgresql", "redis", "ci-cd", "kubernetes", "graphql", "tailwind"],
        "domain": "Backend"
    },
    "devops-engineer": {
        "id": "devops-engineer", "name": "DevOps Engineer",
        "required_skills": ["docker", "kubernetes", "ci-cd", "linux", "terraform", "git", "bash", "monitoring"],
        "preferred_skills": ["aws", "helm", "argocd", "ansible", "prometheus", "grafana", "python", "gitops"],
        "domain": "DevOps"
    },
    "sre": {
        "id": "sre", "name": "Site Reliability Engineer",
        "required_skills": ["linux", "docker", "kubernetes", "monitoring", "ci-cd", "python", "bash", "networking"],
        "preferred_skills": ["terraform", "prometheus", "grafana", "elk-stack", "aws", "incident-management", "load-testing"],
        "domain": "DevOps"
    },
    "cloud-engineer": {
        "id": "cloud-engineer", "name": "Cloud Engineer",
        "required_skills": ["aws", "terraform", "docker", "kubernetes", "linux", "ci-cd", "networking", "security"],
        "preferred_skills": ["azure", "gcp", "serverless", "ansible", "python", "monitoring", "infrastructure-as-code"],
        "domain": "Cloud"
    },
    "data-engineer": {
        "id": "data-engineer", "name": "Data Engineer",
        "required_skills": ["python", "sql", "spark", "kafka", "data-engineering", "airflow", "git", "docker"],
        "preferred_skills": ["aws", "bigquery", "postgresql", "mongodb", "redis", "kubernetes", "scala"],
        "domain": "Data"
    },
    "ml-engineer": {
        "id": "ml-engineer", "name": "Machine Learning Engineer",
        "required_skills": ["python", "machine-learning", "tensorflow", "pytorch", "sql", "git", "docker", "pandas"],
        "preferred_skills": ["mlops", "kubernetes", "spark", "aws", "nlp", "computer-vision", "numpy"],
        "domain": "ML"
    },
    "data-scientist": {
        "id": "data-scientist", "name": "Data Scientist",
        "required_skills": ["python", "machine-learning", "sql", "pandas", "numpy", "data-science", "statistics"],
        "preferred_skills": ["tensorflow", "pytorch", "spark", "r-lang", "nlp", "computer-vision", "bigquery"],
        "domain": "Data"
    },
    "mobile-developer": {
        "id": "mobile-developer", "name": "Mobile Developer",
        "required_skills": ["mobile", "git", "rest", "javascript", "react-native"],
        "preferred_skills": ["typescript", "flutter", "ios", "android", "ci-cd", "firebase"],
        "domain": "Mobile"
    },
    "ios-developer": {
        "id": "ios-developer", "name": "iOS Developer",
        "required_skills": ["swift", "ios", "xcode", "git", "rest", "mobile"],
        "preferred_skills": ["swiftui", "core-data", "ci-cd", "unit-testing", "cocoapods"],
        "domain": "Mobile"
    },
    "android-developer": {
        "id": "android-developer", "name": "Android Developer",
        "required_skills": ["kotlin", "android", "git", "rest", "mobile", "gradle"],
        "preferred_skills": ["java", "jetpack-compose", "ci-cd", "unit-testing", "firebase"],
        "domain": "Mobile"
    },
    "security-engineer": {
        "id": "security-engineer", "name": "Security Engineer",
        "required_skills": ["security", "linux", "networking", "oauth", "iam", "ssl-tls", "python", "bash"],
        "preferred_skills": ["penetration-testing", "owasp", "rbac", "aws", "docker", "kubernetes", "siem"],
        "domain": "Security"
    },
    "qa-engineer": {
        "id": "qa-engineer", "name": "QA Engineer",
        "required_skills": ["testing", "unit-testing", "integration-testing", "git", "ci-cd", "python"],
        "preferred_skills": ["selenium", "cypress", "playwright", "load-testing", "tdd", "bdd", "docker"],
        "domain": "QA"
    },
    "qa-automation-engineer": {
        "id": "qa-automation-engineer", "name": "QA Automation Engineer",
        "required_skills": ["testing", "selenium", "python", "ci-cd", "git", "integration-testing", "javascript"],
        "preferred_skills": ["cypress", "playwright", "docker", "load-testing", "tdd", "rest", "postman"],
        "domain": "QA"
    },
}

data["jobs"].update(jobs)

jobs2 = {
    "tech-lead": {
        "id": "tech-lead", "name": "Tech Lead",
        "required_skills": ["git", "microservices", "docker", "ci-cd", "rest", "design-patterns", "solid", "agile"],
        "preferred_skills": ["kubernetes", "kafka", "system-design", "mentoring", "clean-architecture", "monitoring"],
        "domain": "Management"
    },
    "solution-architect": {
        "id": "solution-architect", "name": "Solution Architect",
        "required_skills": ["microservices", "cloud", "design-patterns", "rest", "security", "distributed-systems", "docker", "kubernetes"],
        "preferred_skills": ["aws", "terraform", "kafka", "event-driven", "ddd", "clean-architecture", "api-gateway"],
        "domain": "Management"
    },
    "platform-engineer": {
        "id": "platform-engineer", "name": "Platform Engineer",
        "required_skills": ["kubernetes", "docker", "terraform", "ci-cd", "linux", "git", "python", "monitoring"],
        "preferred_skills": ["helm", "argocd", "aws", "gitops", "prometheus", "grafana", "ansible", "golang"],
        "domain": "DevOps"
    },
    "engineering-manager": {
        "id": "engineering-manager", "name": "Engineering Manager",
        "required_skills": ["agile", "scrum", "git", "ci-cd", "microservices", "design-patterns"],
        "preferred_skills": ["kubernetes", "cloud", "monitoring", "documentation", "jira", "mentoring"],
        "domain": "Management"
    },
    "react-developer": {
        "id": "react-developer", "name": "React Developer",
        "required_skills": ["react", "typescript", "javascript", "html", "css", "git", "rest", "redux"],
        "preferred_skills": ["next.js", "tailwind", "jest", "testing-library", "graphql", "storybook", "zustand"],
        "domain": "Frontend"
    },
    "angular-developer": {
        "id": "angular-developer", "name": "Angular Developer",
        "required_skills": ["angular", "typescript", "javascript", "html", "css", "git", "rest", "rxjs"],
        "preferred_skills": ["ngrx", "jest", "tailwind", "graphql", "ci-cd", "docker"],
        "domain": "Frontend"
    },
    "vue-developer": {
        "id": "vue-developer", "name": "Vue.js Developer",
        "required_skills": ["vue", "javascript", "typescript", "html", "css", "git", "rest"],
        "preferred_skills": ["nuxt", "pinia", "tailwind", "jest", "graphql", "docker"],
        "domain": "Frontend"
    },
    "python-developer": {
        "id": "python-developer", "name": "Python Developer",
        "required_skills": ["python", "sql", "git", "rest", "docker", "linux", "pytest"],
        "preferred_skills": ["django", "fastapi", "celery", "redis", "postgresql", "kafka", "ci-cd"],
        "domain": "Backend"
    },
    "java-developer": {
        "id": "java-developer", "name": "Java Developer",
        "required_skills": ["java", "spring-boot", "sql", "git", "rest", "maven", "docker"],
        "preferred_skills": ["kafka", "redis", "kubernetes", "microservices", "postgresql", "ci-cd", "gradle"],
        "domain": "Backend"
    },
    "go-developer": {
        "id": "go-developer", "name": "Go Developer",
        "required_skills": ["go", "docker", "git", "rest", "sql", "linux", "microservices"],
        "preferred_skills": ["kubernetes", "grpc", "kafka", "redis", "ci-cd", "postgresql", "terraform"],
        "domain": "Backend"
    },
    "node-developer": {
        "id": "node-developer", "name": "Node.js Developer",
        "required_skills": ["node.js", "typescript", "javascript", "rest", "git", "docker", "postgresql", "sql"],
        "preferred_skills": ["nestjs", "kafka", "redis", "graphql", "mongodb", "kubernetes", "ci-cd"],
        "domain": "Backend"
    },
    "dotnet-developer": {
        "id": "dotnet-developer", "name": ".NET Developer",
        "required_skills": ["csharp", "asp.net", "sql", "git", "rest", "docker", "sql-server"],
        "preferred_skills": ["azure", "redis", "kafka", "microservices", "kubernetes", "ci-cd", "rabbitmq"],
        "domain": "Backend"
    },
    "blockchain-developer": {
        "id": "blockchain-developer", "name": "Blockchain Developer",
        "required_skills": ["javascript", "typescript", "git", "solidity", "smart-contracts", "web3"],
        "preferred_skills": ["react", "node.js", "docker", "rust", "cryptography", "defi"],
        "domain": "Backend"
    },
    "ai-engineer": {
        "id": "ai-engineer", "name": "AI Engineer",
        "required_skills": ["python", "machine-learning", "llm", "git", "docker", "rest", "nlp"],
        "preferred_skills": ["pytorch", "tensorflow", "kubernetes", "aws", "mlops", "fastapi", "data-engineering"],
        "domain": "ML"
    },
    "database-administrator": {
        "id": "database-administrator", "name": "Database Administrator",
        "required_skills": ["sql", "postgresql", "linux", "bash", "monitoring", "security", "database"],
        "preferred_skills": ["mysql", "mongodb", "redis", "aws", "docker", "python", "elasticsearch"],
        "domain": "Backend"
    },
    "network-engineer": {
        "id": "network-engineer", "name": "Network Engineer",
        "required_skills": ["networking", "linux", "security", "bash", "monitoring", "ssl-tls"],
        "preferred_skills": ["aws", "terraform", "docker", "python", "nginx", "load-balancing"],
        "domain": "DevOps"
    },
}

data["jobs"].update(jobs2)

print(f"Total jobs: {len(data['jobs'])}")
print(f"Total skills: {len(data['skills'])}")

# Write the JSON file
out_path = Path(__file__).parent / "it_skills.json"
out_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
print(f"Written to {out_path}")
