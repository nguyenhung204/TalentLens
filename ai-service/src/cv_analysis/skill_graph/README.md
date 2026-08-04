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

Do **not** hardcode skill aliases in enrichment or other analyzers — add synonyms to the graph (JSON → import) instead.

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

Defaults: `localhost:5432`, db `interview_platform`, user `interview`, password `interview_secret` (override with `DB_*` env vars). Import is idempotent (upsert + replace synonyms/relations per skill).
