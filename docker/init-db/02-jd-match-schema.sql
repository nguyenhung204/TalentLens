-- CV Structured Data (cached from cv.processed for JD match analysis)
CREATE TABLE IF NOT EXISTS cv_structured_data (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id UUID NOT NULL UNIQUE,
    user_id UUID NOT NULL,
    structured_data JSONB NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cv_structured_data_file_id ON cv_structured_data(file_id);

-- CV JD Match Results (from JD matching analysis)
CREATE TABLE IF NOT EXISTS cv_jd_match_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    file_id UUID NOT NULL,
    mode VARCHAR(20) NOT NULL,  -- 'by_title' or 'by_jd_text'
    match_result JSONB NOT NULL,
    language VARCHAR(2) NOT NULL DEFAULT 'en',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(file_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_cv_jd_match_file_user ON cv_jd_match_results(file_id, user_id);
