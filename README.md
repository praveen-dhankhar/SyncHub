<h1 align="center">SyncHub</h1>

<p align="center">
  A full-stack, real-time video conferencing platform built from scratch on native WebRTC and mediasoup —
  no third-party media SDKs.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white" alt="Next.js 16" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white" alt="Express 5" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5" />
  <img src="https://img.shields.io/badge/WebRTC-P2P%20%2B%20SFU-FF6600?logo=webrtc&logoColor=white" alt="WebRTC" />
  <img src="https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white" alt="Prisma 7" />
  <img src="https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white" alt="Docker" />
  <a href="https://github.com/praveen-dhankhar/SyncHub/actions/workflows/ci.yml"><img src="https://github.com/praveen-dhankhar/SyncHub/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/praveen-dhankhar/SyncHub/actions/workflows/evals.yml"><img src="https://github.com/praveen-dhankhar/SyncHub/actions/workflows/evals.yml/badge.svg" alt="LLM evals" /></a>
</p>

---

## Overview

SyncHub is a production-grade video conferencing application with full control over the media
pipeline. One-to-one calls run peer-to-peer over native WebRTC; group calls scale through a
[mediasoup](https://mediasoup.org) Selective Forwarding Unit. Signaling, chat, whiteboard sync,
and E2E key exchange all flow through a custom WebSocket server.

Because the media pipeline is owned end to end, SyncHub supports capabilities that off-the-shelf
SDKs can't:

- **End-to-end encrypted messaging** — ECDH key exchange + AES-256-GCM via the Web Crypto API
- **AI meeting intelligence** — summaries, action items, smart replies, and an agent that answers questions across meeting history with citations, measured by an eval suite that runs in CI
- **Fully local recording** — canvas-composited multi-participant recording that never touches the server, delivered to peers over `RTCDataChannel`
- **Virtual backgrounds** — real-time ML segmentation with MediaPipe, running entirely in the browser

## Features

**Calling**
- 1:1 peer-to-peer calls with STUN/TURN fallback for NAT traversal
- Group calls (10+ participants) via mediasoup SFU
- Screen sharing with live stream switching
- Adaptive quality and ICE candidate pool optimization

**Local recording and P2P transfer**
- All participant streams composited onto a single `<canvas>` grid, audio mixed via `AudioContext`, captured with `MediaRecorder` as one WebM file
- Finished recordings sent directly to peers over `RTCDataChannel` in 64 KB chunks with backpressure handling
- Zero server involvement: no upload endpoints, no cloud storage, no transcoding

**AI meeting intelligence (NVIDIA NIM models)**
- One-click meeting summaries with key points and decisions
- Structured action-item extraction (assignee, due date, confidence)
- Live smart-reply suggestions from the running transcript
- Ask SyncHub: a tool-calling LLM agent (`search_meetings`, `list_meetings`, `get_action_items`, `get_transcript`) that answers questions across meeting history with verified citations and multi-turn follow-ups
- Hybrid retrieval: pgvector similarity + Postgres full-text search, merged with reciprocal rank fusion (LLM re-ranking was evaluated and rejected because it lowered Recall@1)

**Security**
- JWT access/refresh token rotation in httpOnly cookies
- Email/password with bcrypt, plus passwordless sign-in with SMTP one-time codes (hashed, attempt-limited)
- Multi-tier rate limiting (global, auth, AI, room creation) and Helmet security headers

**Collaboration**
- In-call chat with emoji picker and image sharing
- Real-time collaborative whiteboard synced over WebSocket
- Floating emoji reactions broadcast to all participants
- Live captions and full transcripts via the browser-native Web Speech API — no external transcription API

**Product**
- Analytics dashboard: meeting totals, 30-day activity charts, history, and type breakdown
- 11 call themes, dark/light mode, fully responsive UI
- Post-meeting transcript viewer at `/rooms/:id/transcript`

## Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, Radix UI, Framer Motion |
| Media | Native WebRTC (P2P), mediasoup 3 (SFU), mediasoup-client, MediaPipe Selfie Segmentation |
| Backend | Node.js, Express 5, TypeScript, `ws` WebSocket server |
| Database | PostgreSQL (Neon), Prisma 7 |
| AI | NVIDIA API Catalog: `nemotron-3.5-lightning-30b-a3b` (chat, tool calling), `nemotron-3.5-embed-8b` (embeddings); pgvector, Postgres full-text search, Zod |
| Auth | JWT (access + refresh rotation), bcrypt, Nodemailer email OTP |
| Infrastructure | Docker, Docker Compose, Vercel (client), Render (backend), GitHub Actions (CI + LLM evals) |

## Architecture

```
                        ┌────────────────────────────┐
                        │       Next.js Client       │
                        │ React 19 · WebRTC · Canvas │
                        └──────┬──────────────┬──────┘
                        HTTPS  │              │  WSS
                               ▼              ▼
  ┌────────────┐  ┌────────────────┐   ┌────────────────┐
  │ NVIDIA API │◀─│  Express API   │   │  WS Signaling  │
  │ chat/embed │  │  auth · rooms  │   │  P2P + SFU +   │
  └────────────┘  │  AI agent      │   │  collaboration │
                  └───────┬────────┘   └───────┬────────┘
                          │                    │
                          ▼                    ▼
                  ┌────────────────┐   ┌────────────────┐
                  │  PostgreSQL    │   │  mediasoup SFU │
                  │  pgvector+FTS  │   │  RTP media     │
                  └────────────────┘   └────────────────┘
```

- **1:1 calls** — SDP offers/answers and ICE candidates relayed through the WebSocket server; media flows directly between peers.
- **Group calls** — each participant produces media to the SFU and consumes every other participant's streams; the server forwards RTP without transcoding.
- **Meeting memory** — when a meeting ends, its transcript is split into ~300-word chunks, embedded, and stored in pgvector alongside a Postgres full-text index. Action items are extracted as structured JSON.
- **Ask SyncHub** — a tool-calling agent decides whether to search, list recent meetings, or read a transcript. Search runs vector and keyword retrieval in parallel and fuses them with reciprocal rank fusion. The agent may cite only the sources its tools actually returned (`[1]`, `[2]`, …), and every room it opens is re-checked against the user's access. The client sends recent turns back, so follow-up questions work.

## Getting Started

### Prerequisites

- Node.js ≥ 22 and npm ≥ 10
- PostgreSQL — or a free [Neon](https://neon.tech) database
- Python 3 and C++ build tools (`g++`/`make`, or Visual Studio Build Tools on Windows) — required to compile mediasoup

### 1. Clone

```bash
git clone https://github.com/praveen-dhankhar/SyncHub.git
cd SyncHub
```

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env        # fill in your values (see below)
npx prisma generate
npx prisma migrate deploy
npm run dev                 # http://localhost:5001
```

### 3. Frontend

```bash
cd client
npm install
cp .env.example .env
npm run dev                 # http://localhost:3000
```

Open `http://localhost:3000`, create an account (or sign in with an emailed one-time code), and start a meeting.

## Environment Variables

### Backend (`backend/.env`)

| Variable | Description |
|----------|-------------|
| `DATABASE_URL` | PostgreSQL connection string (`?sslmode=require` for Neon) |
| `JWT_SECRET`, `ACCESS_TOKEN_SECRET`, `REFRESH_TOKEN_SECRET` | Strong random strings for token signing |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | SMTP credentials for OTP verification emails |
| `NVIDIA_API_KEY` | NVIDIA API Catalog key — free at [build.nvidia.com](https://build.nvidia.com) |
| `NVIDIA_CHAT_MODEL` | Optional chat model override (default `nvidia/nemotron-3.5-lightning-30b-a3b`); hosted models get retired, so this avoids a code change |
| `CLIENT_URL` / `CLIENT_URLS` | Allowed frontend origin(s) for CORS |
| `PORT` | API port (default `5001`) |
| `MEDIASOUP_ANNOUNCED_ADDRESS` | Public IP/hostname clients can reach (production) |
| `MEDIASOUP_LISTEN_IP` | Interface to bind for RTP (default `0.0.0.0`) |
| `MEDIASOUP_RTC_MIN_PORT` / `MEDIASOUP_RTC_MAX_PORT` | UDP/TCP media port range (default `10000–10100`) |

### Client (`client/.env`)

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_API_URL` | Backend base URL, used by Next.js `/api/*` rewrites |
| `NEXT_PUBLIC_WS_URL` | WebSocket signaling URL used directly by the browser |

Full templates live in [`backend/.env.example`](backend/.env.example) and
[`client/.env.example`](client/.env.example).

## Docker

```bash
docker compose up --build
# Client  → http://localhost:3000
# Backend → http://localhost:5001
```

Both services use multi-stage Dockerfiles; the backend image compiles mediasoup's native worker
during build. For platform deployment (Vercel + Render), see [DEPLOYMENT.md](DEPLOYMENT.md) and
[render.yaml](render.yaml).

### Operations

```bash
cd backend
npx prisma migrate deploy                    # deploys don't run migrations automatically
npm run reembed                              # re-embed every transcript after changing the embedding model
psql "$DATABASE_URL" -f scripts/usage.sql    # weekly meetings, active users, searchable transcripts
```

## API Overview

All protected routes require a valid access token (httpOnly cookie).

| Area | Endpoints |
|------|-----------|
| Auth | `POST /auth/register` · `POST /auth/login` · `POST /auth/refresh` · `POST /auth/logout` · `POST /auth/otp/request` · `POST /auth/otp/verify` · `GET /auth/me` · `POST /auth/profile` · `GET /auth/ws-token` |
| Rooms | `POST /rooms` · `GET /rooms` · `GET /rooms/stats` · `GET /rooms/:id` · `GET /rooms/:id/transcript` · `POST /rooms/:id/join` · `POST /rooms/join/:inviteCode` · `POST /rooms/:id/leave` · `POST /rooms/:id/end` |
| AI | `POST /ai/suggest` · `POST /ai/summary` · `POST /ai/action-items` · `POST /ai/ask` |
| Health | `GET /health` |

`POST /ai/ask` takes `{ "query": "...", "history": [{ "role": "user" | "model", "text": "..." }] }` and returns
`{ "answer": "... [1]", "citations": [{ "roomId", "roomName", "chunkStartMs", "chunkEndMs", "snippet" }] }`.
History is optional, capped to the last 10 turns, and sanitized server-side.

### WebSocket Protocol

Messages are JSON: `{ type: string, ...payload }`.

| Category | Message types |
|----------|---------------|
| P2P signaling | `join-room`, `peer-joined`, `offer`, `answer`, `ice-candidate`, `peer-left` |
| SFU | `getRouterCapabilities`, `createTransport`, `connectTransport`, `produce`, `consume` |
| Collaboration | `chat-message`, `reaction`, `whiteboard-draw`, `whiteboard-clear`, `e2e-public-key` |

## Project Structure

```
.
├── backend/
│   └── src/
│   ├── scripts/usage.sql  # adoption metrics from existing tables
│   └── src/
│       ├── ai/            # LLM client (NVIDIA), embeddings, Ask agent, ranking
│       │   └── evals/     # benchmark data, metrics, eval runner
│       ├── controllers/   # Route handlers
│       ├── middleware/     # Auth, rate limiting, validation
│       ├── realtime/       # WebSocket server, WebRTC signaling, SFU services
│       ├── routes/         # auth, rooms, ai
│       ├── scripts/        # one-off jobs (reembed)
│       └── services/       # Business logic, incl. hybrid search (rag.service.ts)
├── client/
│   ├── app/               # Next.js app router (auth, call, dashboard, rooms, ...)
│   ├── components/        # UI components
│   ├── hooks/             # WebRTC, recording, transcription hooks
│   └── lib/               # Client utilities, crypto, API client
├── .github/workflows/     # ci.yml (typecheck + tests), evals.yml (live LLM evals)
├── docker-compose.yml
├── render.yaml
└── DEPLOYMENT.md
```

## Testing and Evals

```bash
cd backend
npm run typecheck   # TypeScript strict checks
npm test            # unit tests: chunking, validation, RRF, eval metrics, dataset integrity
```

### LLM evals

`backend/src/ai/evals/` holds a synthetic benchmark written for this repo: 36 meetings (including look-alike pairs
such as two planning meetings where the budget changed) and 70 questions with known answers. 6 of the questions
have no answer in any meeting, so the agent must say it could not find one. 30 transcripts have labeled action
items. A unit test checks that every evidence quote appears verbatim in its meeting, so labels can't silently rot.

| Eval | Metrics |
|------|---------|
| Retrieval | Recall@1, Recall@5, MRR@10 for vector-only, keyword-only and hybrid (RRF); `--rerank` adds an LLM re-rank experiment |
| Answers | Faithfulness and correctness (LLM judge), cites the right meeting and citation precision (exact match), abstention on unanswerable questions |
| Action items | Precision, recall, F1, owner accuracy, and how often the raw model output passes the Zod schema |

```bash
createdb synchub_eval   # throwaway Postgres with pgvector, never production
DATABASE_URL=postgresql://localhost/synchub_eval npx prisma migrate deploy
EVAL_DATABASE_URL=postgresql://localhost/synchub_eval npm run eval -- all   # or retrieval | answers | actions
# needs NVIDIA_API_KEY; optional: EVAL_JUDGE_MODEL, EVAL_CONCURRENCY, EVAL_MIN_RECALL_AT_5 / _FAITHFULNESS / _ACTION_F1
```

The `LLM evals` GitHub workflow runs the same suite on a pgvector service container whenever AI code changes,
once the `NVIDIA_API_KEY` repository secret is set. It posts the tables to the run summary and uploads
`eval-results.json`.

Results (2026-11-19, local run, single pass; LLM outputs vary by a few points between runs):

| Retrieval (64 answerable questions) | Recall@1 | Recall@5 | MRR@10 |
|---|---|---|---|
| Vector only | 74.2% | 98.4% | 0.858 |
| Keyword only (FTS) | 71.6% | 96.9% | 0.854 |
| **Hybrid (RRF), shipped** | **79.4%** | **100%** | **0.898** |
| Hybrid + LLM re-rank (rejected) | 39.3% | 81.3% | 0.560 |

The corpus is small (43 chunks), so Recall@5 saturates; Recall@1 and MRR are the discriminating metrics.
The re-rank row is from an earlier run: with reasoning off the model returned partial or malformed rankings, and
with reasoning on it took 40s+ per query, so re-ranking stayed out of production.

| Answers (70 questions) | Score |
|---|---|
| Faithfulness (LLM judge) | 100% |
| Correctness vs reference (LLM judge) | 100% |
| Cites the right meeting | 100% (85.9% before the citation repair pass) |
| Citation precision | 93.8% |
| Says "not found" on the 6 unanswerable questions | 100% |

| Action items (30 transcripts, 65 gold items) | Score |
|---|---|
| Precision / Recall / F1 | 90.8% / 90.8% / 90.8% |
| Owner accuracy | 96.6% |
| Raw output passes Zod schema | 100% |
| No-action transcripts returned empty | 2 of 5 (known weakness: invents items from general discussion) |

The judge is the same model that answers, which flatters faithfulness; set `EVAL_JUDGE_MODEL` to a different model
for a stricter grade. The dataset is synthetic: replace or extend it with real (consented) meeting transcripts.

## Contributing

1. Fork the repository and create a feature branch
2. Follow the existing TypeScript patterns and file structure
3. Test WebRTC flows in at least Chrome and Firefox
4. Open a pull request with a clear description

## License

Released under the ISC License (see `backend/package.json`).

---

<p align="center">Built by <strong>Praveen Dhankhar</strong></p>
