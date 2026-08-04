-- =============================================================================
-- 14 — IT skill graph (skills, synonyms, relations)
-- Canonical source: ai-service/.../skill_graph/data/it_skills.json
-- Seed via: python ai-service/scripts/import_skill_graph.py
--
-- NOTE: docker/init-db only runs on an empty Postgres volume. Existing
-- environments must apply this file manually (psql), then run the import.
-- job_roles (01-schema.sql) is upserted by the same import script.
-- =============================================================================

CREATE TABLE IF NOT EXISTS skills (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    domain TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_skills_domain ON skills(domain);
CREATE INDEX IF NOT EXISTS idx_skills_category ON skills(category);

CREATE TABLE IF NOT EXISTS skill_synonyms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    synonym TEXT NOT NULL,
    UNIQUE (skill_id, synonym)
);

CREATE INDEX IF NOT EXISTS idx_skill_synonyms_lower
    ON skill_synonyms (LOWER(synonym));

CREATE TABLE IF NOT EXISTS skill_relations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    related_skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    relation_type TEXT NOT NULL
        CHECK (relation_type IN ('parent', 'child', 'related')),
    UNIQUE (skill_id, related_skill_id, relation_type),
    CHECK (skill_id <> related_skill_id)
);

CREATE INDEX IF NOT EXISTS idx_skill_relations_skill
    ON skill_relations(skill_id);
CREATE INDEX IF NOT EXISTS idx_skill_relations_related
    ON skill_relations(related_skill_id);
CREATE INDEX IF NOT EXISTS idx_skill_relations_type
    ON skill_relations(relation_type);
