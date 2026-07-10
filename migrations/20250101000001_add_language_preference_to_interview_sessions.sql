-- Migration: Add language_preference column to interview_sessions table
-- Requirement: 2.3 - Persist language preference as part of session configuration
-- Description: Adds a language_preference column to support bilingual (Vietnamese/English) interviews

ALTER TABLE interview_sessions
ADD COLUMN language_preference VARCHAR(2) NOT NULL DEFAULT 'en'
    CHECK (language_preference IN ('en', 'vi'));
