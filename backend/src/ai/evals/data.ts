import { readFileSync } from "node:fs";

export type EvalMeeting = {
  id: string;
  name: string;
  date: string;
  lines: string[];
  /** Hand-labeled gold action items; present only on the action-item set. */
  actionItems?: { text: string; owner: string | null }[];
};

export type EvalQuestion = {
  id: string;
  question: string;
  answer: string;
  /** Empty = unanswerable from the corpus; the agent should say so. */
  evidence: { meeting: string; quote: string }[];
};

const load = <T>(file: string): T =>
  JSON.parse(readFileSync(new URL(`./data/${file}`, import.meta.url), "utf8"));

export const meetings = load<EvalMeeting[]>("meetings.json");
export const questions = load<EvalQuestion[]>("questions.json");

export const roomIdFor = (meetingId: string) => `eval-${meetingId}`;

/** Same "[m:ss] Speaker: text" shape the live transcript produces, one turn per 20s. */
export function formatTranscript(lines: string[]): string {
  return lines.map((line, index) => {
    const seconds = index * 20;
    return `[${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}] ${line}`;
  }).join("\n");
}
