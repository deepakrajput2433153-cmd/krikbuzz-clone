# Krikbuzz Live

Run (Node 22.13+): `npm install && npm start`, then open http://localhost:3000. Test: `npm test`.

Environment: `LLM_API_KEY` (Groq by default, model `openai/gpt-oss-20b`; `LLM_BASE_URL`, `LLM_MODEL` for any OpenAI-compatible API), `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DB_PATH`, `PORT`, `BALL_MS` (max 3000).
Without a key: template commentary, wordlist moderation, keyword-based Ask.

Deploy the Dockerfile to a host with WebSocket support and mount a volume at `/data`.

Two instances: `JWT_SECRET=change-me docker compose up --build` (ports 3000, 3001; Redis pub/sub, shared SQLite, same host only). Push and PWA need HTTPS (or localhost).

## Walkthrough answers
- **Reconnect:** the client sends its last `seq`; the server replays from SQLite and joins the socket in the same synchronous tick, so there are no gaps.
- **No invented stats:** the LLM only classifies a question into a fixed intent; code computes every number. Unknown questions are refused. LLM commentary containing digits is discarded.
- **100,000 fans:** one Node process breaks first (fan-out CPU, memory, file descriptors). Next steps: stateless WebSocket nodes fed by Redis pub/sub, a single simulator/writer, Postgres, a cached replay buffer, and jittered reconnects. Chat fan-out also needs batching.

## Not included
Multi-host scale-out needs Postgres instead of SQLite.

Load check (50 clients): `node scripts/load.mjs https://your-live-link`
