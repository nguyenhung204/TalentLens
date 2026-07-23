-- Track the presigned file id separately from the FK to cv_documents,
-- because the cv_documents row is only created at confirm time.
ALTER TABLE cv_import_items
    ADD COLUMN IF NOT EXISTS file_id UUID;

CREATE INDEX IF NOT EXISTS idx_cv_import_items_file_id
    ON cv_import_items(file_id);
