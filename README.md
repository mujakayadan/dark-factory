# Dark Factory — Charlie's Dark Chocolate Factory

- **Team:** Charlie's Dark Chocolate Factory
- **Track:** `exposure` (Starfield Labs × BAND Dark Factory Hackathon)
- **Seats:** `@lead`, `@builder`, `@verify` — OpenCode v2.5.1 on Amazon Bedrock (`qwen.qwen3-coder-next`, `us-east-1`)

[Watch the hackathon demo](https://www.youtube.com/watch?v=Kz5ctvXqKRU) · [Read the architecture](FACTORY.md) · [Run stage 2](stage-2/RUN.md)

Three coding agents divide the work. The lead assigns tasks, the builder implements them in a separate Git worktree, and the verifier checks the result in an isolated Docker environment.

| Build | Stage 1 checks | Stage 2 checks |
| --- | --- | --- |
| Stage 1 | 8/8 | — |
| Stage 2 | 5/8 | 10/12 |

Start with the [handoff templates](factory/handoff-templates.md) to see what evidence moves between the agents.

## Repository Map

- [FACTORY.md](FACTORY.md) — Factory architecture, worktree isolation, durable ledger, hand-off protocol, gates, measured run timing/spend, failure recovery, and pre-existing tool disclosures (`litemcp`, `tickit`).
- [mandates/](mandates/) — Strictly generic seat mandates (`Harness:` / `Model:` / `Provider:` + 4 required headings):
  - [mandates/lead.md](mandates/lead.md)
  - [mandates/builder.md](mandates/builder.md)
  - [mandates/verify.md](mandates/verify.md)
- [room-1.json](room-1.json) & [room-2.json](room-2.json) — Unchanged BAND Desktop full-session exports for Stage 1 and Stage 2.
- [stage-1/](stage-1/) — Complete standalone Stage 1 Exposure service (`Dockerfile`, `RUN.md`, `src/`; verified **8/8 PASS** in `--mode isolated`).
- [stage-2/](stage-2/) — Complete standalone Stage 2 Exposure service (`Dockerfile`, `RUN.md`, `src/`; multi-ecosystem `plain`/`wren`/`heron`/`crane`, `/yanks`, `/freezes`, shared-slot plans, and `/dashboard` UI; **5/8 Stage 1 + 10/12 Stage 2** in `--mode isolated`).
- [factory/](factory/) — Reusable generic factory machinery (`lint-mandates.py`, `container-smoke.sh`, `ledger-template.md`, `handoff-templates.md`, `opencode.template.jsonc`).
