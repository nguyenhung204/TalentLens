# ATS (Applicant Tracking System) Standards for IT Resumes

## How ATS Systems Parse Resumes

ATS software used by major companies (Workday, Greenhouse, Lever, Taleo, iCIMS, BambooHR) parses resumes by:
- Extracting text from PDF or DOCX files using OCR or direct text parsing
- Identifying section headers through pattern matching (Education, Experience, Skills)
- Matching keywords from job descriptions against resume content
- Ranking candidates by keyword density and relevance score
- Filtering out resumes that score below a configurable threshold (typically 60-75%)

## Section Requirements for ATS Compliance

### Contact Information (Required)
- Full name at the top
- Phone number in standard format: +1 (XXX) XXX-XXXX or XXX-XXX-XXXX
- Professional email address (avoid nicknames)
- LinkedIn URL (linkedin.com/in/username)
- GitHub/portfolio URL for developers
- City and State (full street address no longer required)
- Do NOT put contact info in headers/footers — many ATS cannot read header/footer content

### Professional Summary (Strongly Recommended)
- 2-4 sentences maximum
- Include target job title explicitly
- Include years of experience as a number
- Mention 3-5 core technologies or skills
- Example: "Senior Backend Engineer with 6+ years building distributed systems in Go and Python. Specialized in microservices architecture, event-driven systems with Kafka, and cloud-native deployments on AWS/GCP."

### Technical Skills Section (Required for IT)
- Use a dedicated "Technical Skills" or "Skills" section
- Organize by category: Languages, Frameworks, Databases, Cloud/DevOps, Tools
- List specific versions when relevant (Python 3.11, Java 17, Node.js 20)
- Match exact keyword phrasing from job descriptions
- Include both acronyms and full names: "Amazon Web Services (AWS)"
- Do NOT use skill bars, charts, or percentage ratings — ATS cannot parse graphics

### Work Experience (Required)
- Format: Job Title | Company Name | Location | MM/YYYY – MM/YYYY
- Use reverse chronological order
- 3-6 bullet points per role
- Start each bullet with a strong action verb in past tense
- Include quantifiable metrics in at least 50% of bullets
- Show technology stack used in each role
- ATS keyword density: repeat key skills 2-3 times naturally across bullets

### Education (Required)
- Degree Type | Major | University Name | Graduation Year
- Include GPA only if > 3.5/4.0 or for entry-level candidates
- List relevant coursework only for students/new graduates
- Include certifications inline or in separate section

### Projects (Recommended for IT)
- Project Name | Technologies Used | Date Range
- 2-3 bullet points describing what you built and the impact
- Include links to GitHub repos or live demos
- Especially important for candidates with < 3 years experience

## Formatting Rules for ATS

### File Format
- PDF is universally accepted (use standard PDF, not scanned images)
- DOCX is preferred by some older ATS (Taleo, SuccessFactors)
- Avoid: .pages, .odt, image-only PDFs, password-protected files

### Layout
- Use single-column layout — multi-column layouts break ATS parsing
- Standard margins: 0.5" to 1" on all sides
- Font size: 10-12pt for body, 14-16pt for name
- Use standard fonts: Arial, Calibri, Cambria, Garamond, Helvetica, Times New Roman
- Do NOT use tables for layout — ATS reads table cells out of order
- Do NOT use text boxes — content inside text boxes is often skipped
- Do NOT use images, icons, or logos — ATS cannot interpret them

### Section Headers
- Use standard header names that ATS recognizes:
  - "Experience" or "Work Experience" or "Professional Experience"
  - "Education" or "Academic Background"
  - "Skills" or "Technical Skills" or "Core Competencies"
  - "Projects" or "Personal Projects" or "Technical Projects"
  - "Certifications" or "Licenses & Certifications"
- Avoid creative headers like "What I've Built" or "My Journey"

### Date Formatting
- Use consistent format throughout: MM/YYYY or Month YYYY
- Use "Present" or "Current" for ongoing positions
- ATS parses dates to calculate tenure — inconsistent formats cause errors
- Do NOT use seasons (Summer 2023) or quarters (Q3 2022)

## Keyword Optimization

### How ATS Matches Keywords
- Exact match: "React.js" in JD matches "React.js" in resume
- Partial match (some systems): "React" matches "React.js" and "ReactJS"
- Acronym expansion: better to include both "CI/CD" and "Continuous Integration/Continuous Deployment"
- Skills context: some advanced ATS check if skill appears near relevant experience

### Common Keyword Mistakes in IT Resumes
- Writing "JS" instead of "JavaScript"
- Writing "k8s" instead of "Kubernetes"
- Writing "Postgres" without also mentioning "PostgreSQL"
- Using "ML" without "Machine Learning"
- Writing "AWS" without specifying services (EC2, S3, Lambda, ECS, RDS)
- Using "frontend" without "front-end" (both variants should appear)

### Keyword Density Best Practices
- Primary skills (from JD title): appear 3-5 times across resume
- Secondary skills: appear 2-3 times
- Tertiary skills: appear at least once
- Never keyword-stuff — ATS can detect and penalize hidden text or white text
