# AGENTS.md

Rules for coding agents working in this repository (Codex reads this file; Claude reads CLAUDE.md and `~/CLAUDE.md`, which say the same).

- Every change goes through a branch and a PR. Don't open several PRs for alternative attempts at the same task; close what will not be merged.
- No twins: when rewriting or porting code, delete the old version in the same PR.
- Never commit secrets (`.env`, credential files). A secret that reached git history is revoked first; rewriting history comes second.
- When the project gains a bot, API key, server, DNS record or hosted project, add it to the "What it creates outside the repo" table in README.md.
- Logs never hold message text, positions or addresses. SOS is not touched; no public page: MapShare stays behind its access code and the live location goes only to the private group.
- The silence watch, the track's alarm and the SOS signal are not SOS: they only post to the private group and must say so; they never contact Garmin's response center.
