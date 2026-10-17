# IT Skill Graph

Canonical ontology for CV skill normalization (`SkillNormalizer`).

| Source | Path |
|--------|------|
| JSON (authoritative seed) | `data/it_skills.json` |
| Postgres tables | `skills`, `skill_synonyms`, `skill_relations`, `job_roles` |
| Schema | `docker/init-db/14-skill-graph.sql` |
| Import | `ai-service/scripts/import_skill_graph.py` |

`SkillNormalizer` loads from Postgres when `skills` has rows; otherwise falls back to the JSON file.

## Consumers

| API | Use |
|-----|-----|
| `normalize` / `extract_skills` | CV analysis, rule-based matching |
| `normalize` / `search_terms(skill)` | Exact synonym, parenthetical (`(AWS)`), compact (`Node JS`), then longest whole-token synonym in a phrase (`Microservices architecture`). **SSOT** for JD-match enrichment needles. Related/parent/child are never search needles. |
| `SkillLookup` protocol | Inject fake lookups in tests; production uses `SkillNormalizer` |

Do **not** hardcode skill aliases in enrichment, RAG markdown, or analyzers — add synonyms to the graph (JSON → import) instead.

RAG `keyword_taxonomy.md` is **not** a synonym list: it only holds ATS matching practices for LLM grounding. Alias SSOT remains this skill graph.

## Apply / re-seed

**Fresh compose** (empty `postgres_data` volume): init scripts run automatically, then import:

```powershell
python ai-service/scripts/import_skill_graph.py
```

**Existing volume** (init-db already ran once):

```powershell
Get-Content docker/init-db/14-skill-graph.sql | docker exec -i interview-postgres psql -U interview -d interview_platform
python ai-service/scripts/import_skill_graph.py
```

Connection: `DATABASE_URL`, else `DB_HOST`/`DB_PORT`/`DB_NAME`/`DB_USER` (defaults `localhost:5432`, `interview_platform`, `interview`) plus `DB_PASSWORD`, which is required (no default; use your `POSTGRES_PASSWORD`). Import is idempotent (upsert + replace synonyms/relations per skill).

## Maintain

When editing `data/it_skills.json` or regenerating via `data/_generate.py`, every `parent_skills` / `child_skills` / `related_skills` (and job `required_skills` / `preferred_skills`) entry must reference an existing skill id.

If a relation is real but the target skill is missing, **add the skill node** (with synonyms/domain/category) — do not delete the edge. Only drop a relation when it is wrong. Alias duplicates of an existing skill (e.g. `golang` → `go`) should be remapped to the canonical id, not duplicated.
