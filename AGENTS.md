# AGENTS.md

Rules for coding agents working in this repository (Codex reads this file; Claude reads CLAUDE.md and `~/CLAUDE.md`, which say the same).

- Every change goes through a branch and a PR. Don't open several PRs for alternative attempts at the same task; close what will not be merged.
- No twins: when rewriting or porting code, delete the old version in the same PR.
- Never commit secrets (`.env`, credential files). A secret that reached git history is revoked first; rewriting history comes second.
- When the project gains a bot, API key, server, DNS record or hosted project, add it to the "Что проект создаёт снаружи" table in README.md.
- A page, status page or PDF report uses the morgunov.tech design system (`https://s.morgunov.tech/ds/v1/`, guide: `about-me-page/ds/v1/USAGE.md`): `--v4-*` tokens, IBM Plex, square corners, no shadows or gradients, no emoji in the chrome, no font-weight 700.
