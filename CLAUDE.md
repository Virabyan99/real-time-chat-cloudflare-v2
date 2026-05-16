# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A **private, self-destructing real-time chat app**. Two anonymous users join a room via a shared link, exchange messages, and the room (plus all message history) auto-deletes after a 10-minute TTL — or immediately when either user clicks "DESTROY NOW". There is no signup, no persistence beyond the TTL, and rooms are hard-capped at 2 participants.

## Tech Stack

- **Runtime / framework**: Next.js 16 (App Router) on React 19, with the **React Compiler** enabled (`reactCompiler: true` in `next.config.ts`, `babel-plugin-react-compiler` installed).
- **Backend framework**: **Elysia** (`elysia`) mounted *inside* a Next.js App Router catch-all route — not a separate server. The whole Elysia app is exported as `GET`/`POST`/`DELETE` handlers from `src/app/api/[[...slugs]]/route.ts`.
- **End-to-end typed API client**: **Eden Treaty** (`@elysia/eden`). The client in `src/lib/client.ts` imports `type { App }` from the route file, giving fully type-safe RPC-style calls (`client.room.create.post()`, `client.messages.get({ query: { roomId } })`, etc.).
- **State / storage**: **Upstash Redis** (`@upstash/redis`) via `Redis.fromEnv()`. There is no other database.
- **Realtime pub/sub**: **Upstash Realtime** (`@upstash/realtime`). Server emits events with `realtime.channel(roomId).emit(...)`; the client subscribes via the `useRealtime` hook generated from `createRealtime<RealtimeEvents>()`. The event schema is declared once in `src/lib/realtime.ts` and the type flows to the client.
- **Data fetching on client**: **TanStack React Query** (`@tanstack/react-query`) — wraps app in `QueryClientProvider` (see `src/components/providers.tsx`).
- **Validation**: **Zod 4** (`zod`) — used for Elysia route `query`/`body` schemas *and* the realtime event schema (same `z.object({...})` shapes serve both).
- **Styling**: **Tailwind CSS v4** via `@tailwindcss/postcss` (no `tailwind.config.*` — v4 is CSS-driven; theme lives in `src/app/globals.css` under `@theme inline`).
- **Misc**: `nanoid` for room IDs and auth tokens, `date-fns` for time formatting.
- **Package manager**: **Bun** (`bun.lock` is committed). Use `bun install` / `bun add ...`.

## Commands

```bash
bun install         # install deps (bun.lock is the source of truth)
bun run dev         # next dev — local dev server at http://localhost:3000
bun run build       # next build
bun run start       # next start (after build)
bun run lint        # eslint (uses eslint-config-next/core-web-vitals + /typescript)
```

There are **no tests** in this repo and no test runner is configured.

## Architecture

### Request flow for `/room/[roomId]`

1. **`src/proxy.ts`** — This is a Next.js **proxy** (the renamed equivalent of `middleware.ts` in Next 16). `config.matcher: '/room/:path*'`. On every request to a room URL it:
   - Looks up `meta:{roomId}` in Redis. If missing → redirect to `/?error=room-not-found`.
   - If the request has a valid `x-auth-token` cookie already in `meta.connected`, passes through.
   - If `meta.connected.length >= 2` → redirect to `/?error=room-full` (hard 2-user cap).
   - Otherwise mints a new `nanoid()` token, sets it as an httpOnly cookie, and appends it to `meta.connected`.
2. The page (`src/app/room/[roomId]/page.tsx`) is a client component that fetches messages + TTL via React Query and subscribes via `useRealtime`.
3. Every API call carries the cookie automatically; the **`AuthMiddleware`** in `src/app/api/[[...slugs]]/auth.ts` (an Elysia `.derive({ as: 'scoped' }, ...)`) re-validates that the cookie token is in `meta:{roomId}.connected` and throws a typed `AuthError` (mapped to 401) if not.

### API surface (all under `/api`, defined in `src/app/api/[[...slugs]]/route.ts`)

- `POST /api/room/create` — public, creates a room with 10-min TTL (`ROOM_TTL_SECONDS = 600`).
- `GET /api/room/ttl?roomId=...` — auth-gated, returns remaining TTL.
- `DELETE /api/room?roomId=...` — auth-gated, emits `chat.destroy` then deletes all keys.
- `POST /api/messages?roomId=...` — auth-gated, pushes to `messages:{roomId}` list and emits `chat.message`.
- `GET /api/messages?roomId=...` — auth-gated, returns the list. **Privacy detail**: the stored `token` on each message is only echoed back to the message's own author; for everyone else it's stripped to `undefined`.

The exported `type App = typeof app` is what makes Eden Treaty work — **do not break this export** or the client loses its types.

### Realtime contract (`src/lib/realtime.ts`)

A single `schema` object defines event groups (`chat.message`, `chat.destroy`) with Zod shapes. `InferRealtimeEvents<typeof realtime>` produces `RealtimeEvents`, which `src/lib/realtime-client.ts` feeds into `createRealtime<RealtimeEvents>()` to generate a fully-typed `useRealtime` hook. The room page subscribes with `channels: [roomId]`, `events: ['chat.message', 'chat.destroy']` — on `chat.message` it refetches via React Query; on `chat.destroy` it navigates home.

### Redis key layout

- `meta:{roomId}` — hash with `connected: string[]` (auth tokens) and `createdAt: number`. TTL = 600s on create.
- `messages:{roomId}` — list of `Message & { token }` objects. Its TTL is re-synced to `meta`'s remaining TTL on every send.

The message-send handler also re-applies `expire` to `history:{roomId}` and `{roomId}` — those keys aren't written anywhere in the current code; they appear to be reserved for future use.

### Anonymous identity

`src/hooks/use-username.ts` generates `anonymous-{wolf|pork|bear|shark}-{nanoid(5)}` on first visit and persists it in `localStorage` under `chat_username`. There is no server-side notion of a user — `sender` is just a string the client sends on each message.

## Environment

`.env` (gitignored) must define:

```
UPSTASH_REDIS_REST_URL=...
UPSTASH_REDIS_REST_TOKEN=...
```

`Redis.fromEnv()` reads these. Upstash Realtime piggybacks on the same Redis instance.

## Important gotchas

- **`src/lib/client.ts` hardcodes the production URL** (`https://real-time-chat-app-jet-ten.vercel.app/`). For local development against `bun run dev`, you'll likely need to switch this to `http://localhost:3000` (or refactor to read from an env var). The current setup means the dev UI talks to the deployed API.
- **`proxy.ts` is the Next 16 middleware file.** Don't rename it back to `middleware.ts`. The exported function is named `proxy` and the `config.matcher` export is what Next picks up.
- **TypeScript paths**: `@/*` → `./src/*` (set in `tsconfig.json`).
- **No `Content-Type`/CORS plumbing** is needed for Eden Treaty calls because everything is same-origin within the Next app.
- **React Compiler is on**: avoid manual `useMemo`/`useCallback` micro-optimizations — the compiler handles them. Don't fight it with `"use no memo"` unless you have a concrete reason.
- **Tailwind v4, not v3**: there is no `tailwind.config.js`. Theme tokens live in `globals.css` via `@theme inline`. The font variable `--font-jetbrains-mono` is wired in `src/app/layout.tsx`.
- **Room cap is enforced in the proxy, not the API.** Bypassing the proxy (e.g. calling `POST /api/messages` directly with no cookie) is blocked by `AuthMiddleware`, but the 2-user cap itself only lives in `src/proxy.ts`.
