import fitz

text = """Nguyen Van A
Email: nguyenvana@testmail.dev
Phone: +84 912 345 678

SUMMARY
Fullstack developer with 4 years of experience building web platforms.

SKILLS
JavaScript, TypeScript, React, NodeJS, PostgreSQL, Docker

EXPERIENCE
FPT Software | Fullstack Developer | 2021-2025
Built microservices and React frontends for enterprise clients.

EDUCATION
Hanoi University of Science and Technology, BSc Computer Science, 2017-2021

PROJECTS
AI Interview Platform | 2024: Built CV screening pipeline with Kafka and MinIO.
"""

doc = fitz.open()
page = doc.new_page()
page.insert_text((72, 72), text, fontsize=11)
doc.save("/tmp/sample-cv.pdf")
print("created")
