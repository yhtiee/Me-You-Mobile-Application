# Closerly — database schema

Postgres schema for Supabase. Migrations are plain SQL and can be pasted
straight into the dashboard's SQL editor.

## Applying

Run in order. Each file is a single transaction's worth of work and assumes the
one before it has run.

| File | What it creates |
|------|-----------------|
| `0001_foundation.sql` | Extensions, enums, `updated_at` trigger, the three security helpers, `levels` table |
| `0002_identity.sql` | `profiles`, `couples`, `couple_members`, new-user trigger, pairing RPCs |
| `0003_checkins.sql` | `check_ins`, `love_languages`, streak trigger |
| `0004_shared.sql` | `goals`, `bucket_list_items`, `wiki_entries`, `calendar_events` |
| `0005_private.sql` | `todos`, `coach_messages`, `coach_usage` + quota RPC, `growth_habits` |
| `0006_tools.sql` | Picker + swipes + `picker_matches()`, trivia, date ideas, tool log |
| `0007_rls.sql` | Enables RLS on every table and defines all policies |
| `0008_seed.sql` | Levels, stock picker items, date ideas, trivia. Idempotent |
| `0009_realtime.sql` | Publishes the shared tables to `supabase_realtime`. Idempotent |
| `0010_profile.sql` | Profile phone + social columns, and the avatar storage bucket. Idempotent |
| `0011_gallery.sql` | Gallery media + its storage bucket |
| `0012_play.sql` | `wheel_options`, `trivia_rounds` (+ scoping `trivia_responses` to one), `play_stats()`, more stock content. Idempotent, with one destructive step |
| `0013_event_time.sql` | Optional `calendar_events.event_time`, and the ordering index that goes with it. Idempotent |
| `0014_reminders.sql` | `event_reminders` — lead times per event, shared by the couple. Idempotent |
| `0015_coach.sql` | Gemini model default, server-assigned `seq`, `coach_attachments` + private bucket, `coach_quota()`. Idempotent |
| `0022_wiki_personal_category.sql` | Wiki personal category & slot label normalization |
| `0023_picker_movies_meta.sql` | Picker movies metadata, poster thumbnails & match details |
| `0024_picker_items_external_id_constraint.sql` | Unique constraint on `picker_items.external_id` for TMDB upsert |

## Edge Functions

- `coach`: The AI relationship coach powered by Gemini.
- `movies`: Movie discovery & TMDB integration for the movie & meal picker.

```bash
npx supabase functions deploy coach
npx supabase functions deploy movies
```

### Email (Resend)

Every email the app sends goes through `functions/_shared/email.ts`: the
Resend client, one shared layout (banner from
`https://www.meandyou.tech/images/email-banner.png`, rendered by the website's
`npm run assets`), and all the templates.

| Function | Emails |
|----------|--------|
| `password-reset` | 6-digit reset code; "password changed" after it's used. Replaces Supabase's recovery email. Called signed out (`verify_jwt = false`) |
| `welcome-email` | Welcome, once per account (`email_sends`), called by the app after sign-up |
| `submit-feedback` | Every feedback/safety report to `SUPPORT_INBOX`; an acknowledgement to the reporter for safety reports |
| `leave-hub` | "Your hub has ended" to both people |
| `delete-account` | "Your account has been deleted" |

Secrets: `RESEND_API_KEY` (required). Optional: `EMAIL_FROM` (default
`Closerly <hello@meandyou.tech>`), `SUPPORT_INBOX` (default
`philipelias16@gmail.com`, also the child safety contact on the website),
`RESET_CODE_SECRET` (HMAC key for stored codes; defaults to the service role
key). `0031_email.sql` must be applied first.

### Subscriptions (RevenueCat)

Premium is per person: `profiles.is_premium` / `premium_until`, which only the
service role can write (0029). Two functions write it, both through
`functions/_shared/premium.ts`, which re-reads the customer from RevenueCat's
REST API rather than trusting the event:

| Function | Called by |
|----------|-----------|
| `revenuecat-webhook` | RevenueCat, on every subscription event (`verify_jwt = false`, shared-secret auth) |
| `sync-premium` | The app, straight after a purchase or restore |

Secrets: `REVENUECAT_SECRET_KEY` (v1 secret key, `sk_…`) and
`REVENUECAT_WEBHOOK_SECRET` (any long random string, also entered in
RevenueCat as the webhook's Authorization header). Entitlement id: `premium`.

```bash
npx supabase db push --remote
npx supabase secrets set RESEND_API_KEY=re_your_key
npx supabase functions deploy password-reset welcome-email submit-feedback leave-hub delete-account --use-api
```

It needs `GEMINI_API_KEY` in the project's secrets; `SUPABASE_URL`,
`SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically.

It exists because the key cannot live on the device — anything prefixed
`EXPO_PUBLIC_` is compiled into the app bundle — and because it is where
`claim_coach_question()` is called, which is what makes the free-tier quota a
limit rather than a suggestion. It holds two Supabase clients on purpose: one
bearing the caller's JWT, so every read and write is still checked by the 0007
policies, and a service-role one used *only* to read the private attachments
bucket.

`0008` is safe to re-run. `0001`–`0007` are not — they use bare `create table`,
so re-running raises "already exists" rather than silently doing something
surprising. That is deliberate for a first cut.

### Why the order is strict

Postgres parses a **`language sql`** function body at `CREATE` time, so such a
function cannot reference a table that does not exist yet. **`language plpgsql`**
bodies are not parsed until first call, which is why the RPCs can reference each
other freely regardless of order.

That distinction dictates one placement: the security helpers
(`current_couple_id`, `is_couple_member`, `shares_couple_with`) are `language
sql` and read `couple_members`, so they live at the **bottom of 0002**, after
that table — not in 0001 with the other shared plumbing. Moving them "somewhere
tidier" reintroduces `relation "public.couple_members" does not exist`.

The only other `language sql` function is `picker_matches()` in 0006, which sits
below the two tables it reads.

### Starting over after a failed run

A partial run leaves half the objects behind, and re-running from the top then
fails on the ones that already exist. **On a development project with no real
data**, reset first:

```sql
-- DESTRUCTIVE. Drops every table, function, and policy in `public`.
-- Rows in auth.users survive; their profiles do not.
drop trigger if exists on_auth_user_created on auth.users;
drop schema public cascade;
create schema public;
grant usage on schema public to anon, authenticated, service_role;
grant all on schema public to postgres, service_role;
```

Then run `0001` → `0008` in order.

**Apply `0007` before letting any client connect.** Between `0001` and `0007`
the tables exist with RLS off, which in Supabase means the anon key can read
everything.

## Shape

```
auth.users ──1:1── profiles ──┬── couple_members ──── couples
                              │                          │
                              │   (shared, both partners) │
                              ├── check_ins ──────────────┤
                              ├── goals, bucket_list_items│
                              ├── wiki_entries ───────────┤
                              ├── calendar_events ────────┤
                              │                           │
                              │   (private, owner only)   │
                              ├── todos                   │
                              ├── coach_messages ─────────┘
                              ├── growth_habits
                              └── picker_swipes
```

## Decisions worth arguing with

**Enums mirror `types/domain.ts` literally**, hyphens and all — `'quality-time'`,
`'first-date'`. The UI already ships those strings, so matching them means the
API layer never translates between wire and database values. The cost is that
renaming a mood is a migration.

**`couple_members` is a join table, not `user_a`/`user_b` columns on `couples`.**
Two columns would be smaller, but every policy would then be
`user_a = auth.uid() or user_b = auth.uid()`, and unpair/re-pair history has
nowhere to live. Members are marked with `left_at` rather than deleted so a
re-pair cannot silently inherit the previous couple's streak.

**Streak is denormalised onto `couples`** and maintained by trigger, rather than
counted from `check_ins` on read. The home screen asks for it on every render.

**The invite code is nulled on redemption**, not flagged. The create-hub screen
promises "it only works once", and removing the value is a stronger guarantee
than a boolean somebody forgets to check. Codes expire after 7 days and exclude
`I`, `O`, `0`, `1` — the characters people misread off someone else's screen.

**Pairing goes through `create_couple()` / `redeem_couple_code()`, never direct
inserts.** Redeeming means reading a couple you are by definition not a member
of, which RLS correctly forbids; putting that lookup in a `SECURITY DEFINER`
function with a narrow contract is what lets the policies stay strict. There is
no INSERT policy on `couples` or `couple_members` at all.

**The coach quota is enforced in `claim_coach_question()`**, server-side, in one
atomic statement. A client-side limit is not a limit, and this one guards the
only revenue path in the app. `coach_usage` is SELECT-only to clients.

**The coach transcript is shaped for a model, not a chat log.** The coach is a
conversational AI, so `coach_messages` is not just a record of what was said —
it is the thing replayed into the model's `messages` array on every turn, and
that changes four decisions:

- **Roles are wire roles** (`user` / `assistant` / `system`), not the UI's
  `you` / `coach`. One mapping at the edge beats translating a whole transcript
  per request, and a stray `coach` reaching the API is a 400.
- **`content` is `jsonb`, holding the API's content-block array verbatim** —
  not extracted text. Thinking is on by default on current models, and an
  assistant turn's thinking blocks must be replayed *unchanged* on the same
  model; flattening to a string silently drops them and breaks the next turn.
  `preview` holds flattened text for list rendering, and is never replayed.
- **Order is an explicit `seq`, not `created_at`.** Two rows in the same
  millisecond would order arbitrarily, and any reshuffle of the prefix
  invalidates the prompt cache from that point — turning a cheap cache read
  into a full re-process of the thread.
- **Usage is split four ways** (`input`, `output`, `cache_creation`,
  `cache_read`). Cache reads bill at roughly a tenth of fresh input, so one
  combined number both overstates the coach's cost and hides a broken cache.

`model` is pinned **per conversation** rather than globally: thinking blocks
may only be replayed to the model that produced them, and the prompt cache is
model-scoped, so switching mid-thread has to be deliberate. `prompt_version`
records which build of the system prompt a thread started under, since editing
it mid-thread shifts behaviour and breaks the cached prefix.

`stop_reason` gets its own column because a safety decline arrives as a normal
HTTP 200 with empty content — without it, a refused turn is indistinguishable
from one that produced nothing.

**Reminders belong to the event, not to a person.** `event_reminders` has no
`user_id`: both partners should be reminded of their own anniversary, and a
reminder one of them sets is information the other needs. Each device schedules
its own local notifications from the shared rows (`lib/notifications.ts`), which
is why the table is published to realtime — a reminder added on one phone has to
reach the other phone, because that is what has to schedule it. The cost is that
neither partner can silence one just for themselves; if that matters, add a
per-user mute table rather than making these rows private.

**`recurs_annually` is resolved on read, never written forward.** A birthday
keeps its original stored year for ever, and `nextOccurrence()` in `utils/date.ts`
rolls it into the current one at render. Storing the next occurrence instead
would need a job to advance every row each year, and would throw away the
original date — which is what makes "their 3rd birthday together" answerable.

**Trivia is scoped to a round, not to a question.** `0006` keyed
`trivia_responses` on `(question_id, user_id)`, which means a person can answer
any given question exactly once, for ever — so a score is permanent and "play
again" is impossible. `0012` adds `trivia_rounds` and re-keys responses on
`(round_id, question_id, user_id)`. The round also denormalises `score` and
`total` on completion, because the hub asks for a personal best on every open
and deriving it from the responses is three joins deep.

**`play_stats()` output columns are suffixed `_count`.** Three of the numbers it
returns are about tables named `wheel_options`, `picker_matches` and
`trivia_rounds`. A `returns table` column is in scope inside the body like a
parameter, so naming them after those objects puts a variable and a relation
under one identifier — which Postgres resolves inconsistently by position. The
suffixes are the fix and `lib/play.ts` maps them back to unsuffixed domain
fields at the edge.

**`picker_matches()` is a function, not a view.** Swipes are owner-only —
"swipe separately, you'll only hear about the matches" — but computing a match
needs both sides. A `security_invoker` view would run under the caller's own
policy, see one row where it needs two, and return no matches ever. The definer
rights are contained by the function's shape: it only emits items where the
count is 2, and hard-scopes to the caller's couple.

**`couples.level` has no FK to `levels`.** That table holds five named tiers
(1, 5, 10, 20, 50); an FK would make level 7 unrepresentable. Resolve a title by
taking the highest tier at or below the number.

**Relationship health is not in the schema.** The formula in
`hooks/use-relationship.ts` is flagged in that file as invented from PRD wording
and awaiting your review. Encoding a guess as a generated column or view would
make it look decided. It stays computed in the app until you confirm it.

## Open questions

1. **Time zones.** `check_ins.entry_date` is UTC. A couple split across zones
   can disagree about which day it is, which matters because the streak is
   date-keyed — one of them could break a streak that, locally, they kept. The
   fix is storing a per-couple or per-user zone and computing the date in it.
   Not modelled, because the right answer depends on whether you treat the
   couple or the person as the clock.

   `0013` adds `calendar_events.event_time` as a bare `time`, not a
   `timestamptz`, which is a deliberate position on the same question in the
   other direction: "dinner at 7:30" means 7:30 where the couple is, and an
   instant would move the dinner when one of them travels. That is right for a
   plan two people make out loud and wrong for anything needing a true ordering
   across zones — so if this table ever grows reminders or notifications, they
   need the zone this question is really about.

2. **Growth habit history.** `growth_habits.rating` holds only the current
   value. The PRD calls it a *weekly* self-rating, which implies a
   `(habit_id, week_start, rating)` history table. Still left out after `0012`,
   on the same reasoning: the redesigned growth screen shows this week and no
   trend, so the table would be written and never read. `rated_at` *is* now
   written on every rating (`rateGrowthHabit`), which is what makes the history
   recoverable when a trend view does ship.

3. ~~**`tool_events` may be dead weight.**~~ **Settled — it is read.** The
   redesigned coin screen shows a fairness tally ("you've gone first 3 of the
   last 5") off `kind = 'coin'`, and `play_stats()` counts both kinds for the
   hub tiles. The payload shape is now fixed by those readers: coin rows carry
   `{ winner, stake }` and wheel rows `{ options, landed_on }`. Do not drop it.

4. **Premium is per couple, not per user** (`couples.is_premium`). If one
   partner subscribes, both get it. That seems right for a shared app but it is
   a pricing decision, not a technical one, and it changes what you can charge.

5. ~~**No storage bucket yet.**~~ **Settled for avatars, in `0010`.** The bucket
   is public-read, owner-write, keyed `<user_id>/avatar`: a profile photo is
   shown to the one person allowed to see it anyway, and signed URLs would mean
   re-signing on every render of the home banner and every list row. The bucket
   name is `me&u` and appears in exactly two places — the top of `0010` and
   `EXPO_PUBLIC_SUPABASE_AVATAR_BUCKET`, which `lib/profile.ts` falls back to
   the same literal for. Still open for the **couple banner photo**, which is a
   shared object and therefore a different policy: `<couple_id>/…` written by
   either member.

6. **Ads and receipts.** No tables for AdMob or store receipts. `is_premium` is
   currently something you would flip by hand; real billing needs a
   `subscriptions` table keyed on the store transaction.

7. ~~**Who assigns `coach_messages.seq`?**~~ **Settled in `0015`.** A
   `before insert` trigger now takes `max(seq) + 1` under a per-conversation
   advisory lock, so two devices posting to one thread can no longer race — the
   loser's insert used to be rejected *after* the model had been paid for.

8. ~~**The model key does not belong in the app.**~~ **Settled.** Coach calls go
   through `supabase/functions/coach`, which holds `GEMINI_API_KEY` server-side
   and is where `claim_coach_question()` is called.

   Still open within it: the function writes the assistant row once, at the end,
   rather than writing `pending` up front and settling it. That is what the
   `status` column was designed for, and doing it would let a reply survive the
   client dying mid-stream. Today a dropped connection loses the partial answer
   — acceptable while replies are a few seconds long.

9. **Nothing here decides the system prompt.** `prompt_version` records *which*
   one a thread used; it does not store the text. The prompt currently lives as
   a constant at the top of the Edge Function, which is reviewable but means
   `prompt_version` is not actually bumped when it changes. Wire that up before
   the prompt is edited a second time.

10. **Attachments have no reaper.** `coach_attachments` cascades on message and
    conversation delete, but archiving a conversation leaves its objects in the
    bucket, and a file picked and then removed before sending is orphaned
    outright. A scheduled function reconciling the bucket against the table is
    the fix; nothing does it today.

## What the client actually uses

The seam held: screens read through `hooks/`, so migrating one means rewriting a
hook, not a screen tree.

| Wired to Postgres | Still reading `mocks/couple.ts` |
|---|---|
| Auth and pairing (`lib/pairing.ts`, `components/providers/auth-provider.tsx`) | Premium / upgrade (`hooks/use-premium.ts`) |
| Home (`lib/home.ts` → `hooks/use-home.ts`) | The level ladder itself, which is static reference data |
| Check-in and the need follow-up (`app/checkin.tsx`, `app/need.tsx`) | |
| Streak and level (`hooks/use-streak.ts`) | |
| **Coach (`lib/coach.ts` → `hooks/use-coach.ts`, + the `coach` function)** | |
| Us — goals, bucket list, wiki, love languages (`lib/us.ts`) | |
| Private reminders (`lib/todos.ts` → `hooks/use-todos.ts`) | |
| **Play and all six games (`lib/play.ts` → `hooks/use-play.ts`)** | |
| **Calendar + reminders (`lib/calendar.ts` → `hooks/use-calendar.ts`)** | |

**The calendar and the date setter are one feature now.** Play's date setter
writes a `calendar_events` row, the Play hero reads upcoming events to decide
whether to suggest planning one, and the Calendar tab renders the same table.
While the tab was still on the mock array, an event created in a game was
written to Postgres and then invisible — the bug that migration closed.

### Realtime

Both partners are looking at the same rows on two devices, so a write on one
has to reach the other without a reload. `0009_realtime.sql` publishes the
shared tables; `components/providers/realtime-provider.tsx` opens **one** channel
per couple and hands screens a way to name the tables they care about.

A change is treated as a **signal, not as data** — the subscribing hook re-runs
its own query rather than merging the payload. That is one extra round trip per
change, and it avoids three problems: `fetchHomeSnapshot` joins profiles and
filters on today's date, so a row-level payload cannot be folded into its result
without reimplementing the query on the client; a DELETE carries only the
primary key unless the table is `REPLICA IDENTITY FULL`; and a patched cache is
a second copy of the truth that has to stay right forever.

The focus refetch stays as the backstop. A socket that was backgrounded or
offline misses events, and no realtime system removes the need to re-read on the
way back in.

Two things to know before adding a table:

- **Publish it in 0009 or the channel errors.** `CHANNEL_ERROR` on subscribe
  almost always means the table is missing from the publication; the provider
  logs that in development.
- **Filters need a column.** Most tables are subscribed with
  `couple_id=eq.<id>`. `profiles` and `love_languages` have no such column and
  are subscribed unfiltered — Realtime evaluates their `shares_couple_with`
  policies per subscriber, so publishing them does not widen who can read them,
  but it does mean the server checks every change in those tables against every
  subscriber. Worth revisiting if either grows.

`hooks/use-async-data.ts` is the only fetching primitive — loading/error/refetch
plus a refetch on screen focus, which is how home picks up a check-in written by
a sheet without the two routes sharing state. There is no client-side cache; add
one when two screens want the same rows at the same time.

Two schema facts the home screen had to be built around, worth knowing before
changing either:

- **`checked_on_partner` lives on `check_ins`**, whose `mood` and `battery` are
  `not null`. So the "I've checked up on them" control cannot create its own
  row — inventing a mood to hold the flag would also feed the mutual-day streak
  trigger. Home only offers the control once that day's check-in exists.
- **`entry_date` defaults to UTC**, so the client computes "today" in UTC too
  (`todayKey()` in `lib/home.ts`). Using the device's local date would put the
  two sides of the one-per-day unique constraint on different days. Open
  question 1 below is the real fix.

**Never put the `service_role` key in `.env`.** Anything prefixed
`EXPO_PUBLIC_` is compiled into the app bundle, and that key bypasses every
policy in `0007`.
