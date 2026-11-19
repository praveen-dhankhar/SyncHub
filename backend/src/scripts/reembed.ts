/**
 * One-off: re-embed every meeting transcript with the current embedding model.
 * Needed after switching models (text-embedding-004 -> nvidia/nemotron-3.5-embed-8b):
 * old and new vectors live in different spaces, so search is garbage until
 * this runs. Uses DATABASE_URL.   npm run reembed
 */
import { prisma } from "../lib/prisma.js";
import { replaceRoomEmbeddings } from "../ai/embeddings.js";

const rooms = await prisma.room.findMany({
  where: { isActive: false, transcript: { not: null } },
  select: { id: true, transcript: true, summary: true },
});

let failed = 0;
for (const [index, room] of rooms.entries()) {
  try {
    const chunks = await replaceRoomEmbeddings(room.id, room.transcript!, room.summary);
    await prisma.room.update({ where: { id: room.id }, data: { embeddingStatus: "completed" } });
    console.log(`[${index + 1}/${rooms.length}] ${room.id}: ${chunks} chunks`);
  } catch (error: any) {
    failed++;
    console.error(`[${index + 1}/${rooms.length}] ${room.id} failed: ${error.message}`);
    await prisma.room.update({ where: { id: room.id }, data: { embeddingStatus: "failed" } });
  }
}

await prisma.$disconnect();
console.log(`Done. ${rooms.length - failed} re-embedded, ${failed} failed.`);
process.exit(failed ? 1 : 0);
