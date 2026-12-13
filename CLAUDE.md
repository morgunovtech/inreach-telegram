# CLAUDE.md

General rules for every project (branches and PRs, worktrees, no twins, repos in `~`, secrets) live in `~/CLAUDE.md`. This file holds only what is specific to this project.

## Commands

- Run: `…`
- Test / lint (the same as CI): `…`

## Deploy

Where it runs, which branch deploys, how to verify a deploy.

## Conventions

Anything a new session needs to know before changing the code.

- Anything a visitor sees in a browser or a PDF — a page, a status page, a report — wears the morgunov.tech design system: `https://s.morgunov.tech/ds/v1/` (fonts, tokens, base, components; the guide is `about-me-page/ds/v1/USAGE.md`). Colours and type only from the `--v4-*` tokens, IBM Plex, square corners, no shadows, gradients, emoji in the chrome or font-weight 700; themes switch on `data-theme` on `<html>`. A product other people self-host inlines the tokens and takes only the fonts from the DS origin.

## Outside the repo

Keep the "Что проект создаёт снаружи" table in README.md current whenever the project gains a bot, key, server, DNS record or hosted project.
