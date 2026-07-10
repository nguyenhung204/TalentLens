# Common CV Mistakes in IT Industry

## Structural Mistakes

### 1. Using Two-Column Layouts
- Problem: ATS reads left-to-right, line-by-line. Two columns cause text mixing.
- Impact: Skills from left column merge with experience dates from right column.
- Fix: Use single-column layout. Put skills section above or below experience.

### 2. Graphics-Heavy Templates (Canva, Novoresume creative templates)
- Problem: Skill bars, progress circles, icons are ignored by ATS.
- Impact: A skill rated 90% visually registers as 0% to ATS.
- Fix: List skills as plain text. Use categories and bullet points.

### 3. Information in Headers/Footers
- Problem: Many ATS systems (Workday, Taleo) skip header/footer content entirely.
- Impact: Contact info placed in header means recruiter never gets your phone/email.
- Fix: Place all contact information in the main body of the document.

### 4. Tables for Formatting
- Problem: ATS extracts table cells in unpredictable order (varies by system).
- Impact: "Python | 5 years" might be read as "5 years Python" or separately.
- Fix: Use plain text with consistent punctuation/spacing instead of tables.

## Content Mistakes

### 5. Listing Skills Without Evidence (IT-specific)
- Problem: "Skills: Docker, Kubernetes, AWS" with no mention in experience/projects.
- Impact: ATS keyword match is superficial, but recruiter review catches the gap.
- ATS Impact: Still gets keyword match (good) but fails human review (bad).
- Fix: Every skill in Skills section should appear in at least one experience bullet.

### 6. No Quantifiable Metrics
- Problem: "Improved system performance" without numbers.
- IT Standard: At least 50% of bullets should have metrics.
- Good: "Reduced API latency from 800ms to 120ms (85% improvement) by implementing Redis caching"
- Bad: "Worked on improving API performance"
- Types of metrics for IT:
  - Latency/speed: ms, seconds, percentage improvement
  - Scale: users, requests/second, data volume
  - Reliability: uptime percentage, error rate reduction
  - Efficiency: time saved, cost reduced, automation percentage
  - Quality: bug reduction, test coverage increase

### 7. Vague Project Descriptions
- Problem: "Built a web application using React" — tells nothing unique.
- Fix: Include what it does, who uses it, scale, and your specific contribution.
- Good: "Built real-time collaborative document editor (like Google Docs) using React, Socket.IO, and CRDT for conflict resolution. Used by 500+ team members with <100ms sync latency."

### 8. Outdated Technology Stack Without Context
- Problem: Listing jQuery, PHP 5, AngularJS (v1) without modern alternatives.
- Impact: Signals outdated skills. ATS may match JD keywords for legacy maintenance roles only.
- Fix: If legacy experience, frame it as migration: "Migrated AngularJS application to React 18, reducing bundle size by 60% and improving Lighthouse score from 45 to 92"

### 9. "Responsible For" Syndrome
- Problem: "Responsible for maintaining CI/CD pipelines" — passive, no action.
- Impact: Weaker keyword match, no demonstrated achievement.
- Fix: "Maintained and optimized CI/CD pipelines using GitHub Actions, reducing average build time from 25min to 7min and achieving 99.8% pipeline success rate"

### 10. Listing Every Technology Ever Touched
- Problem: 50+ skills listed including contradictory/incompatible ones.
- Impact: No focus. Recruiter cannot determine your specialty. ATS keyword stuffing detection.
- Fix: 15-25 relevant skills organized by category. Match to target role. Remove basics for senior roles.

## Career Progression Mistakes

### 11. No Career Progression Shown
- Problem: 3 roles all listed as "Software Developer" with same responsibilities.
- Impact: No evidence of growth. Questions about stagnation.
- Fix: Show progression in title AND in scope of responsibilities:
  - Junior: individual features, bug fixes, tests
  - Mid: feature ownership, system design, code reviews
  - Senior: architecture decisions, mentoring, cross-team leadership

### 12. Employment Gaps Without Explanation
- Problem: Gap of 6+ months with no explanation.
- Impact: ATS doesn't care, but recruiter will flag.
- Fix: Brief note if gap > 6 months: "Career Break — Completed AWS Solutions Architect certification and contributed to open-source projects (3 merged PRs to kubernetes/kubernetes)"

### 13. Irrelevant Work Experience for Career Changers
- Problem: 3 pages of non-tech experience with 1 bootcamp project.
- Fix: Lead with skills and projects. Minimize non-tech roles to 1-2 lines each. Highlight transferable aspects: "Led team of 10 baristas (leadership) while completing full-stack bootcamp at night"

## Formatting Mistakes

### 14. Inconsistent Date Formats
- Problem: "Jan 2022 - Present", "2021-03 to 2022-01", "Summer 2020"
- Impact: ATS date parser fails, cannot calculate tenure.
- Fix: Pick one format (MM/YYYY recommended) and use it everywhere.

### 15. Resume Too Long
- Guidelines by experience level:
  - 0-5 years: 1 page strongly preferred
  - 5-10 years: 1-2 pages acceptable
  - 10+ years: 2 pages maximum (focus on last 10 years)
- Problem: 4-page resume for 3 years of experience.
- Fix: Remove older/irrelevant experience. Consolidate similar roles. Cut weaker bullets.

### 16. Missing or Unprofessional Contact Info
- Problem: "coolgamer2005@hotmail.com" or no email at all.
- Impact: ATS cannot route application. Unprofessional impression.
- Fix: firstname.lastname@gmail.com, include LinkedIn URL, GitHub for developers.

## IT-Specific Red Flags

### 17. Claiming Expert-Level in Too Many Technologies
- Problem: "Expert in React, Angular, Vue, Svelte, Python, Go, Rust, Java, C++, Kubernetes, Terraform"
- Impact: Not credible. 10 years = deep expertise in 2-3 ecosystems maximum.
- Fix: Be honest about proficiency levels. Use "Proficient in X, Y. Familiar with Z."

### 18. No Open Source or Side Projects (for Junior/Mid)
- Problem: Only listing work experience with no evidence of passion or self-driven learning.
- Impact: Harder to differentiate from other candidates at same level.
- Fix: Include 1-2 notable side projects with live links. Open source contributions with PR references.

### 19. Certification Inflation
- Problem: Listing 15 Udemy certificates or expired certifications.
- Impact: Diminishes the value of legitimate certifications.
- Fix: List only industry-recognized certifications: AWS SAA/SAP, CKA/CKAD, GCP Professional, Azure certifications. Remove expired ones unless actively renewing.

### 20. Copy-Pasting Job Description as Experience
- Problem: Experience bullets read exactly like a JD posting.
- Impact: No differentiation, no evidence of actual achievement.
- Fix: Transform requirements into achievements: 
  - JD says: "Design and implement microservices"
  - Resume says: "Designed and implemented 8 microservices in Go, reducing deployment time by 70% and enabling independent scaling per service"
