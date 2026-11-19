import { randomUUID } from "crypto";
import { prisma } from "../lib/prisma.js";
import { chunkTranscript, type TranscriptChunk } from "./chunker.js";
import { EMBEDDING_DIMENSIONS, embed } from "./llm.js";
import { formatPgVector, validateEmbeddingVector } from "./validation.js";

// ~300 words stays under ~600 embedding tokens once timestamps are stripped.
// The hosted nemotron-3.5-embed-8b intermittently returns HTTP 500 above
// ~650 tokens (measured 2026-11-19), so chunks stay below that.
const CHUNK_WORDS = 300;
const OVERLAP_WORDS = 40;

export async function embedTexts(texts: string[], kind: "query" | "document"): Promise<number[][]> {
  const cleanTexts = texts.map((text) => text.trim()).filter(Boolean);
  if (cleanTexts.length === 0) return [];
  const vectors = await embed(cleanTexts, kind === "query" ? "query" : "passage");
  return vectors.map((vector) => validateEmbeddingVector(vector, EMBEDDING_DIMENSIONS));
}

export async function embedQuery(query: string): Promise<number[]> {
  const embeddings = await embedTexts([query], "query");
  const embedding = embeddings[0];
  if (!embedding) throw new Error("Failed to generate query embedding");
  return embedding;
}

export async function replaceRoomEmbeddings(roomId: string, transcript: string, summary?: string | null) {
  const chunks = buildMeetingChunks(transcript, summary);
  if (chunks.length === 0) {
    await prisma.meetingEmbedding.deleteMany({ where: { roomId } });
    return 0;
  }

  const embeddings = await embedTexts(chunks.map((chunk) => textForEmbedding(chunk.chunkText)), "document");
  if (embeddings.length !== chunks.length) {
    throw new Error("Embedding count mismatch");
  }

  await prisma.$transaction(async (tx) => {
    await tx.meetingEmbedding.deleteMany({ where: { roomId } });

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const vector = formatPgVector(embeddings[i]);
      const id = randomUUID();
      await tx.$executeRaw`
        INSERT INTO "MeetingEmbedding"
          ("id", "roomId", "chunkText", "chunkStartMs", "chunkEndMs", "primarySpeaker", "embedding", "createdAt")
        VALUES
          (${id}, ${roomId}, ${chunk.chunkText}, ${chunk.chunkStartMs}, ${chunk.chunkEndMs}, ${chunk.primarySpeaker}, ${vector}::vector, CURRENT_TIMESTAMP)
      `;
    }
  });

  return chunks.length;
}

export function buildMeetingChunks(transcript: string, summary?: string | null): TranscriptChunk[] {
  const parts: string[] = [];
  if (summary?.trim()) parts.push(`[0:00] Summary: ${summary.trim()}`);
  if (transcript.trim()) parts.push(transcript.trim());
  return chunkTranscript(parts.join("\n"), CHUNK_WORDS, OVERLAP_WORDS);
}

/**
 * "[1:20-1:40] Aarav: ..." -> "Aarav: ...". Timestamps carry no meaning for
 * semantic search but cost ~35% of tokens. The stored chunk keeps them (FTS,
 * citations, agent context); only the embedding input drops them.
 */
export function textForEmbedding(chunkText: string) {
  return chunkText.replace(/^\[[^\]]*\]\s*/gm, "");
}
