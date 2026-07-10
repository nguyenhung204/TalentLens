# ATS Scoring Rubrics for IT Resumes

## Structure Score (0-100)

### 90-100: Excellent Structure
- All 6 core sections present: Contact, Summary, Skills, Experience, Education, Projects
- Sections in standard order (Contact → Summary → Skills → Experience → Projects → Education)
- Each section clearly labeled with standard headers
- Consistent formatting throughout
- Single-column layout
- No tables, text boxes, or graphics

### 75-89: Good Structure
- 5 of 6 core sections present
- Minor ordering issues (e.g., Education before Experience for experienced candidates)
- Clear section separation but slight inconsistencies
- One minor formatting issue (e.g., inconsistent bullet styles)

### 60-74: Acceptable Structure
- 4 of 6 core sections present
- Missing Summary OR missing Projects section
- Some sections lack clear headers
- Mixed formatting (some bullets, some paragraphs)

### 40-59: Poor Structure
- 3 or fewer core sections
- Missing multiple required sections
- No clear section separation
- Tables used for layout (ATS parsing issues)
- Multi-column layout

### 0-39: ATS-Incompatible
- Resume in image/scan format without OCR text layer
- Heavy graphics-based design (Canva, Figma export)
- No recognizable section structure
- Content in headers/footers only

## Readability Score (0-100)

### 90-100: Highly Readable
- Bullet points starting with action verbs
- Each bullet is 1-2 lines maximum
- Clear hierarchy: role → company → bullets
- Consistent date formatting (MM/YYYY)
- Appropriate whitespace between sections
- Font size 10-12pt, standard typeface

### 75-89: Readable
- Mostly bullet points, occasional paragraph
- Bullets average 2-3 lines
- Clear role/company identification
- Minor date format inconsistency
- Adequate spacing

### 60-74: Moderately Readable
- Mix of bullets and paragraphs
- Some bullets exceed 3 lines (dense)
- Role identification requires parsing
- Inconsistent date formats across entries
- Cramped spacing

### 40-59: Difficult to Read
- Mostly dense paragraphs instead of bullets
- No clear visual hierarchy
- Difficult to identify roles vs descriptions
- Very small font (< 10pt) or very large margins
- Wall of text appearance

### 0-39: Unreadable by ATS
- Entire content in continuous paragraphs
- No structure indicators (bullets, headers, dates)
- Creative layout that breaks linear reading order
- Content split across multiple columns or text boxes

## Keyword Coverage Score (0-100)

### 90-100: Excellent Keyword Coverage
- 15+ relevant technical keywords for the target role
- Keywords appear in both Skills section AND Experience/Projects sections
- Includes both specific tools AND category terms (e.g., "Docker" + "containerization")
- Version numbers where relevant (Python 3.x, Java 17)
- Both acronyms and full names present (AWS + Amazon Web Services)

### 75-89: Good Coverage
- 10-14 relevant keywords
- Keywords appear in at least 2 sections
- Most primary skills from typical JD are covered
- Minor gaps in supporting/related technologies

### 60-74: Moderate Coverage
- 7-9 relevant keywords
- Keywords concentrated in Skills section only (not reinforced in experience)
- Missing some expected keywords for the role level
- Lacks specificity (e.g., "databases" but not which ones)

### 40-59: Weak Coverage
- 4-6 relevant keywords
- Critical skills for target role are missing
- Very generic terms without specifics
- No keyword reinforcement across sections

### 0-39: Insufficient
- Fewer than 4 relevant keywords
- Resume does not match target role
- Outdated technology stack without modern equivalents
- No technical specificity

## Experience Quality Scoring (per entry)

### Strong Entry (4-5 points):
- Starts with strong action verb
- Includes quantifiable metric (number, percentage, time saved)
- Specifies technology used
- Shows business impact or scope
- Example: "Architected event-driven microservices platform using Kafka and Go, processing 2M events/day with 99.99% delivery guarantee, reducing inter-service latency by 65%"

### Adequate Entry (2-3 points):
- Starts with action verb (but may be generic)
- Has some specificity but lacks metrics
- Mentions technology but vague on impact
- Example: "Developed backend services using Node.js and PostgreSQL for the e-commerce platform"

### Weak Entry (0-1 points):
- Starts with weak verb or passive voice ("Responsible for", "Helped with")
- No metrics or quantifiable results
- Vague description without technology specifics
- Example: "Worked on various backend tasks and helped the team with deployments"

## Skills Section Quality

### Optimal Organization (for IT roles):
```
Technical Skills:
- Languages: Python, Go, TypeScript, Java
- Frameworks: Django, FastAPI, NestJS, Spring Boot
- Databases: PostgreSQL, Redis, MongoDB, Elasticsearch
- Cloud & DevOps: AWS (ECS, Lambda, S3, RDS), Docker, Kubernetes, Terraform
- Tools: Git, Jira, DataDog, PagerDuty
```

### Common Mistakes:
- Listing 50+ skills without organization → Shows no focus, overwhelming for ATS
- Including basic skills for senior roles (HTML, CSS for a senior backend engineer)
- Listing tools without context (Excel, PowerPoint — irrelevant for dev roles)
- Using skill ratings (★★★☆☆ or "Intermediate") → subjective and ATS-unfriendly
- Including soft skills in technical section (teamwork, communication)

## Overall ATS Score Calculation

Formula:
```
ATS Score = (Structure × 0.30) + (Readability × 0.25) + (Completeness × 0.25) + (Keyword Coverage × 0.20)
```

Where Completeness = (sections_present / 6) × 100, capped at 100.

### Score Interpretation:
- 85-100: Highly ATS-compatible. Likely to pass automated screening.
- 70-84: Good. May pass most ATS but could miss some keywords.
- 55-69: Needs improvement. Risk of being filtered out by strict ATS.
- Below 55: Poor ATS compatibility. High chance of being filtered.

## Red Flags That Trigger ATS Rejection

1. **No parseable text** — Image-only PDF or scanned document
2. **Missing contact info** — ATS cannot route the application
3. **No relevant keywords** — Zero match with job description
4. **Non-standard file format** — .pages, .odt, corrupted PDF
5. **Excessive length** — More than 3 pages for < 10 years experience
6. **Hidden text** — White text on white background (keyword stuffing)
7. **Headers/Footers only** — Critical info in areas ATS cannot read
8. **Creative section names** — ATS cannot identify "My Superpowers" as Skills
