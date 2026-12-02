# Chats panel redesign: "In progress" + recent-by-use

## Why
Juggling several chats is hard. Three causes in `ChatHistorySidebar.tsx`:
- Chats are sorted and grouped by the day they were **started** (`createdAt`), so an old chat you're working in today is buried under its start date.
- "Working" is a title shimmer plus a small squircle shared with ~8 other states; it doesn't read at a glance.
- Every row looks the same whether it's running, blocked on you, or a week old.

## Goals
- See at a glance which chats are working and which need you.
- Pick up an older chat without it getting lost.
- Unblock an approval without switching chats.

## Non-goals
- The phone's chat list (separate UI in `mobile/`).
- Hiding, archiving, or deleting chats automatically.
- Changing what the status states mean or when they fire.

## Anti-goals
- Rows in Recent jumping around while you aren't touching them (only real activity reorders).
- An Allow button that approves something you can't see (it always shows the command/tool).

## Approaches considered
1. **Sections by state** (Needs you / Working / Done / Rest): easiest to triage, but every row moves on every state change.
2. **One list by last use, louder status**: stable, but running chats can scroll out of view.
3. **Hybrid (picked by darkharasho):** a pinned "In progress" section for chats that are working or need you, then one list ordered by last use.

## Design (as mocked and approved)
**In progress** (top, count badge). A card per chat that needs approval, asked a question, or is working (waiting-on-you first, then working by start time). Each card:
- 3px coloured left edge + a word label: Needs approval (orange), Asked you (blue), Working · 2m (amber, elapsed time ticks).
- One activity line: the command awaiting approval, the question text, or the latest tool step ("Editing ChatHistorySidebar.tsx", "Running npm test").
- Working cards: a thin sweeping bar along the bottom (replaces the title shimmer).
- Approval cards: **Allow** and **Open** buttons.
A chat leaves the section when its turn ends and lands in Recent.

**Recent.** Single-line rows sorted by last activity (`updatedAt`), not creation. Right side: relative time ("8m", "Yesterday", "Mon"), or "resumes 4:10" for scheduled waits. A small dot: white + bold title = finished and unread, red = error, purple = scheduled resume, none otherwise. A chat started more than a day before its last activity gets a muted "from Nov 18" tag (tag shrinks/never pushes the time off).

**Pinned** chats keep their own group between In progress and Recent.

**Older.** Chats with no activity in 7 days fold into a collapsed "Older · N chats" row.

**Current chat:** gold outline (card) / gold left edge + tint (row). The ACTIVE badge goes.

**Search** keeps today's behaviour (flat "Results" list with snippets).

## How (builder's calls, stated)
- App tracks per-scope `{ startedAt, activity }`, set on `streaming_start` and updated from tool-use messages in the same listener that already maintains `streamingScopes`; cleared when the turn ends. Passed to the sidebar as a map.
- Approval cards read `approvalSessions` (already holds `PendingApproval` per session). The approve logic in `ChatPanel.handleApprove` (codex vs log path) moves to a shared helper so both the chat panel and the sidebar call it.
- Question text comes from the pending question for that scope if available; otherwise the card says "Waiting for your answer".
- Elapsed time ticks once a second only while the section is non-empty.
- Context menu, rename, pin, delete, title-generating spinner, and existing `data-testid`s keep working.

## Left to the builder
Exact spacing/typography (match the mockup and existing tokens), animation timing, and test structure.
