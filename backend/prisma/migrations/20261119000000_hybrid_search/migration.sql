-- Full-text index for the keyword half of hybrid search (see rag.service.ts).
-- Expression index, so no new column; queries must use the identical
-- to_tsvector('english', "chunkText") expression to hit it.
CREATE INDEX IF NOT EXISTS "MeetingEmbedding_chunkText_fts_idx"
ON "MeetingEmbedding" USING gin (to_tsvector('english', "chunkText"));
