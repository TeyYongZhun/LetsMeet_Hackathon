# Backlog (out of MVP scope)

- Discord adapter (core is platform-agnostic; implement `ChatPlatform` + event mapping).
- Attribute constraints people state about others ("Sam lands Sat"), with that person's confirmation.
- Budget-aware suggestions: use `budget_low` to suggest cheaper venues/activities or potluck.
- Optional calendar sync (Google/Apple free-busy) as a high-confidence constraint source.
- Natural-language organizer options ("make it 2 hours and Sam has to come").
- Shareable browser-only build of the Demo Studio (in-memory store + heuristic LLM).
- Webhook mode + horizontal scaling (move the rolling buffer to Redis with TTL).
- Per-group window editor (`/windows`), and per-user typical availability learned over time.
- Multi-language prefilter and prompts.
- Venue/location suggestions after lock; recurring hangouts ("every other Friday").
- Merge the lock card and the `.ics` file into one message (Telegram allows a document with a caption and buttons).
- Offline extractor: understand more time idioms ("after work", "9 to 5 weekdays except Fri"). The Claude path already does.
