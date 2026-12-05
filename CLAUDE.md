# CLAUDE.md - site-api

The standard site API every site includes so Carrel can edit and publish its content (`@dustinedwards/site-api`). `README.md` is the reference.

## Rules for this repo

- **Production.** Never deploy, tag, release or run production DDL from a session, except a table drop Dustin approved on a card with row counts; a merge deploys. Back up and restore D1 only with d1-dump.

## Commands

- `npm test`.
