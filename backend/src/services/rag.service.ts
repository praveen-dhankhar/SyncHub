import prismaPkg from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { embedQuery } from "../ai/embeddings.js";
import { reciprocalRankFusion } from "../ai/rank.js";
import { formatPgVector, type RetrievedChunk } from "../ai/validation.js";

const CANDIDATES_PER_RETRIEVER = 20;

// Shared access scope: completed meetings the user hosted or joined.
function accessibleRooms(userId: string) {
  return prismaPkg.Prisma.sql`
    r."embeddingStatus" = 'completed'
    AND (
      r."hostId" = ${userId}
      OR EXISTS (
        SELECT 1 FROM "RoomParticipant" rp
        WHERE rp."roomId" = r."id" AND rp."userId" = ${userId}
      )
    )`;
}

export async function vectorSearch(queryEmbedding: number[], userId: string, limit = CANDIDATES_PER_RETRIEVER) {
  const vectorLiteral = formatPgVector(queryEmbedding);
  return prisma.$queryRaw<RetrievedChunk[]>`
    SELECT
      me."id", me."roomId", r."name" AS "roomName", me."chunkText",
      me."chunkStartMs", me."chunkEndMs", me."primarySpeaker",
      COALESCE(r."endedAt", r."createdAt") AS "meetingDate",
      me."embedding" <=> ${vectorLiteral}::vector AS "distance"
    FROM "MeetingEmbedding" me
    JOIN "Room" r ON r."id" = me."roomId"
    WHERE ${accessibleRooms(userId)}
    ORDER BY me."embedding" <=> ${vectorLiteral}::vector ASC
    LIMIT ${limit}
  `;
}

// Terms are OR-ed (plainto_tsquery ANDs them), so a natural-language question
// still matches chunks that contain only some of its words; ts_rank_cd ranks
// chunks matching more / closer terms higher.
export async function keywordSearch(query: string, userId: string, limit = CANDIDATES_PER_RETRIEVER) {
  return prisma.$queryRaw<RetrievedChunk[]>`
    SELECT
      me."id", me."roomId", r."name" AS "roomName", me."chunkText",
      me."chunkStartMs", me."chunkEndMs", me."primarySpeaker",
      COALESCE(r."endedAt", r."createdAt") AS "meetingDate",
      ts_rank_cd(to_tsvector('english', me."chunkText"), q.query) AS "score"
    FROM "MeetingEmbedding" me
    JOIN "Room" r ON r."id" = me."roomId"
    CROSS JOIN to_tsquery('english', replace(plainto_tsquery('english', ${query})::text, ' & ', ' | ')) AS q(query)
    WHERE ${accessibleRooms(userId)}
      AND to_tsvector('english', me."chunkText") @@ q.query
    ORDER BY "score" DESC
    LIMIT ${limit}
  `;
}

/**
 * Production retrieval: vector + full-text fused with RRF. LLM re-ranking was
 * measured and left out: on the eval set it dropped Recall@1 from 81% to 39%
 * with reasoning off, and took 40s+ per query with reasoning on.
 */
export async function searchMeetings(query: string, userId: string, topK = 8): Promise<RetrievedChunk[]> {
  const embedding = await embedQuery(query);
  const [vector, keyword] = await Promise.all([
    vectorSearch(embedding, userId),
    keywordSearch(query, userId),
  ]);
  return reciprocalRankFusion([vector, keyword], (chunk) => chunk.id).slice(0, topK);
}
