import "dotenv/config";
import { Request, Response } from "express";
import { prisma } from "../lib/prisma.js";
import { extractActionItems } from "../ai/action-items.js";
import { runAskAgent } from "../ai/agent.js";
import { chatJson, isLlmConfigured } from "../ai/llm.js";
import { generateMeetingSummaryData } from "../ai/summary.js";
import { sanitizeHistory } from "../ai/validation.js";
import { findAccessibleRoom } from "../services/room-access.service.js";
import { broadcastActionItemsUpdate } from "../realtime/services/live-room.service.js";
import { replaceActionItems } from "../services/action-items.service.js";

const MAX_TRANSCRIPT_CHARS = 200_000;
const MAX_QUERY_CHARS = 1_000;

/**
 * POST /ai/suggest
 * Takes recent transcript and returns 3 smart reply suggestions.
 */
export async function getSmartReplies(req: Request, res: Response) {
    try {
        const { transcript, lastSpeaker } = req.body;

        if (!transcript || transcript.length === 0) {
            return res.json({ suggestions: ["Got it!", "I agree", "Can you elaborate?"] });
        }

        if (!isLlmConfigured()) {
            return res.json({ suggestions: ["Sure, sounds good!", "I'll look into that", "Can you explain more?"] });
        }

        const prompt = `You are a meeting assistant. Based on the following meeting transcript, suggest exactly 3 short, natural reply options that the user could say next. The replies should be contextually relevant, professional, and conversational.

Recent transcript:
${transcript}

Last speaker: ${lastSpeaker || "Unknown"}

Rules:
- Return ONLY a JSON array of exactly 3 strings
- Each reply should be 3-12 words max
- Make them diverse: one agreeing, one asking for clarification, one adding a point
- No quotes around the array items in the response, just the JSON array
- Example format: ["I agree with that approach", "What about the timeline?", "We should also consider testing"]`;

        const suggestions = await chatJson(prompt);
        if (Array.isArray(suggestions)) {
            const clean = suggestions.filter((item): item is string => typeof item === "string");
            if (clean.length > 0) return res.json({ suggestions: clean.slice(0, 3) });
        }

        return res.json({ suggestions: ["Got it!", "I agree", "Can you tell me more?"] });
    } catch (error: any) {
        console.error("AI suggest error:", error.message);
        return res.json({ suggestions: ["Sounds good!", "I understand", "Let's discuss further"] });
    }
}

/**
 * POST /ai/summary
 * Takes full meeting transcript and returns structured summary.
 */
export async function getMeetingSummary(req: Request, res: Response) {
    try {
        const { transcript, duration, participantCount } = req.body;

        if (typeof transcript !== "string" || transcript.length > MAX_TRANSCRIPT_CHARS) {
            return res.status(400).json({ message: "Invalid transcript" });
        }

        const data = await generateMeetingSummaryData(transcript, duration, participantCount);
        return res.json(data);
    } catch (error: any) {
        console.error("AI summary error:", error.message);
        return res.status(500).json({
            summary: "Failed to generate summary. Please try again.",
            keyPoints: [],
            actionItems: [],
            decisions: [],
        });
    }
}

/**
 * POST /ai/action-items
 * Extracts live or final structured action items from a room transcript.
 */
export async function getActionItems(req: Request, res: Response) {
    const userId = req.userId;
    const { roomId, transcript, isFinal } = req.body;

    if (!userId) return res.status(401).json({ message: "Not authenticated" });
    if (typeof roomId !== "string" || !roomId) return res.status(400).json({ message: "roomId is required" });
    if (typeof transcript !== "string" || transcript.length > MAX_TRANSCRIPT_CHARS) {
        return res.status(400).json({ message: "Invalid transcript" });
    }

    try {
        const room = await findAccessibleRoom(roomId, userId);
        if (!room) return res.status(404).json({ message: "Room not found" });
        if (!isFinal && !room.isActive) return res.status(400).json({ message: "This meeting has ended" });

        const trimmedTranscript = transcript.trim();
        if (!trimmedTranscript) return res.json({ items: [] });

        const liveItems = isFinal
            ? await prisma.actionItem.findMany({ where: { roomId, extractionPass: 1 }, orderBy: { createdAt: "asc" } })
            : [];

        const extracted = await extractActionItems({
            transcript: trimmedTranscript,
            existingItems: liveItems.map((item) => item.text),
            isFinal: Boolean(isFinal),
        });

        const items = await replaceActionItems(roomId, Boolean(isFinal) ? 2 : 1, extracted);
        broadcastActionItemsUpdate(roomId, items);

        return res.json({ items });
    } catch (error: any) {
        console.error("AI action-items error:", error.message);
        return res.status(503).json({ message: "Action item extraction is unavailable right now." });
    }
}

/**
 * POST /ai/ask
 * Body: { query, history?: [{ role: "user" | "model", text }] }
 * Tool-using LLM agent over the authenticated user's meetings. The client
 * keeps the conversation and sends recent turns back so follow-ups work.
 */
export async function askSyncHub(req: Request, res: Response) {
    const userId = req.userId;
    const query = typeof req.body?.query === "string" ? req.body.query.trim() : "";

    if (!userId) return res.status(401).json({ message: "Not authenticated" });
    if (!query) return res.status(400).json({ message: "Query is required" });
    if (query.length > MAX_QUERY_CHARS) return res.status(400).json({ message: "Query is too long" });

    if (!isLlmConfigured()) {
        return res.status(503).json({
            answer: "Ask SyncHub is unavailable until NVIDIA_API_KEY is configured.",
            citations: [],
        });
    }

    try {
        const { answer, citations } = await runAskAgent(userId, query, sanitizeHistory(req.body?.history));
        return res.json({ answer, citations });
    } catch (error: any) {
        console.error("Ask SyncHub agent error:", error.message);
        return res.status(503).json({
            answer: "I couldn't search your meetings right now. Please try again in a moment.",
            citations: [],
        });
    }
}
