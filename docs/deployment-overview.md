# Deployment overview

This document describes how Wasl is deployed and operated. The specific hosting details below reflect the actual production setup; they are described at the level needed to understand the system's operational posture, without exposing any private configuration.

## Hosting model

- **Application** — a single Node.js web service on a managed PaaS (Render), running `node server.js`.
- **Database** — PostgreSQL, hosted on a serverless provider (Neon). The connection uses SSL; the connection pool is deliberately sized for the provider's transaction-mode pooler (`max: 10`, idle timeout 30 s).
- **Object storage** — Cloudflare R2 (S3-compatible) for processed video files, because the app's local disk is ephemeral and lost on restart.
- **Cache / scale-out** — Redis, optional. When configured, it provides the Socket.IO pub/sub adapter (multi-instance) and a shared cache for the downloaded Qur'an/hadith indices.

## Environment and configuration

- All configuration is read from **environment variables** at boot. Required values are validated **fail-fast**: if a required variable is missing, the process logs the missing keys and exits rather than starting in a broken state.
- Secrets (API keys, database URL, session secret) live only in the host's environment — never in the repository.
- If no admin password is configured, the service generates a secure random one and prints it once, so there is never a known default password.

## Startup sequence

On boot, the service:

1. Validates the environment.
2. Initialises the HTTP + Socket.IO servers and applies middleware (security headers, body parsing, request logging, sessions, rate limiting).
3. Runs database migrations (schema + RBAC + video tables) idempotently.
4. Starts listening, then starts the video worker.
5. Loads the Qur'an and hadith indices **in parallel** (from Redis cache if available, otherwise from their source APIs) and broadcasts readiness to connected clients.
6. Registers a graceful shutdown handler.

## Health and observability

A `/health` endpoint reports, in one response:

- process uptime and memory,
- database connectivity and query latency,
- whether each index is loaded,
- the state of every circuit breaker (open / half-open / closed),
- per-room AI usage (calls and tokens for the current day),
- in-memory counters (translations, citation detections, socket connections, errors).

Logging uses **structured JSON** (pino) in production. A lightweight instrumentation helper emits correlated events with a `streamId`, so the lifecycle of a single stream can be traced across logs. High-frequency events are logged at `debug` level, anomalies at `warn`.

## Graceful shutdown

On `SIGTERM`/`SIGINT` (the signals a PaaS sends before stopping a service):

1. Stop accepting new HTTP connections.
2. Close all active Deepgram streams and notify rooms.
3. Stop the video worker from claiming new jobs.
4. Disconnect Redis clients.
5. Close the PostgreSQL pool.

A safety timeout forces an exit if shutdown stalls (for example, an API that never responds).

## Multi-instance considerations

- **Socket.IO** scales across instances when Redis is configured (rooms are shared through the adapter).
- **Video jobs** are safe across instances because claims use `FOR UPDATE SKIP LOCKED` — two instances never claim the same job.
- **Indices** are cached in Redis so a second instance can reuse the first instance's download instead of re-fetching from the source APIs.
- **In-memory metrics and AI-usage counters** are per-instance and reset on restart; this is a documented limitation at the current scale, not a correctness issue.

## Security posture

- `helmet` with a Content-Security-Policy; WebSocket origins allowed for `ws:`/`wss:`.
- Login rate limiting to slow credential attacks.
- Passwords hashed with `bcrypt`.
- Server-side sessions (stored in PostgreSQL) with `httpOnly`, `secure` (in production) and `sameSite: strict` cookies.
- Role-based access control with organisation-scoped data access (multi-tenant queries).
- Soft deletes for users and organisations.
- The deployment trusts the platform's load balancer for client IPs (`trust proxy`) so rate limiting works correctly behind the proxy.
