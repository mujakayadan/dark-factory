# Dark Factory Architecture & Operating Manual

An autonomous, three-seat software factory built on **BAND Desktop** and **OpenCode** with plain `git worktree` isolation, a durable git-committed ledger, typed `@mention` hand-offs, independent acceptance checks, and a clean-container, no-network release gate.

## Task

Build the **Exposure** track from the Starfield Buildathon 2026 challenge (`https://github.com/band-ai/starfield-buildathon-2026`) autonomously across four sequential stages:

- **Stages (`stage-1/`..`stage-4/`)**:
  - **Stage 1**: Core exposure tracking service (`plain` versions/ranges, releases, advisories, exploited flags, scans, exposures, remediation plans, summary, `Idempotency-Key`, `stale_time`, and restart persistence).
  - **Stage 2**: Multi-ecosystem support (`plain`, `wren`, `heron`, `crane`), yanks, freezes, shared-slot planning, and self-hosted `GET /dashboard`.
  - **Stage 3**: Package dependencies (`requires` & `via` chains) and historical state queries (`as_of`).
  - **Stage 4**: Advisory amendments and withdrawals, late exploit reporting (`since`), late scans (up to 14 days), `known` timeline queries, and accepted risk (`POST /acceptances`).
- **Layout & Container Contract**: Each of `stage-1/`..`stage-4/` is a complete, standalone buildable folder (no nested `.git`) containing its source code, `Dockerfile`, and `RUN.md`. Each container listens on `0.0.0.0:$PORT` (`PORT=8080`) and serves `GET /health` returning `200 {"status": "ok"}`.
- **Release Gate**: Each stage is verified via the challenge harness, with final acceptance in `--mode isolated` (no-network container gate, 2 vCPU, 3 GiB RAM).

---

## 1. Topology

Three independent **OpenCode** seats operate in one BAND Desktop room, with zero human steering after the initial job post:

| Seat | Role | Mandate | Worktree / Branch | Owns |
|---|---|---|---|---|
| `@lead` | Planner & Architect | [mandates/lead.md](mandates/lead.md) | `dev` (integration) | Staged plan, design note, durable ledger, merging verified commits |
| `@builder` | Implementer | [mandates/builder.md](mandates/builder.md) | `feat/<stage-id>` | Stage implementation, build/container files, local tests |
| `@verify` | Independent Verifier | [mandates/verify.md](mandates/verify.md) | Clean verifier worktree (detached `HEAD` at candidate SHA) | Independent acceptance checks, PASS/FAIL verdicts, clean-container release gate |

Seats coordinate exclusively via `@mentions` in the BAND Desktop room.

---

## 2. Worktree Isolation

Each seat runs in its own plain `git worktree` created from `dev`:

```bash
git worktree add ../wt-lead dev
git worktree add ../wt-builder -b feat/init dev
git worktree add --detach ../wt-verify dev
```

Rules:
1. `@builder` never commits to `dev` and never edits inside `@lead` or `@verify` worktrees.
2. `@verify` resets its worktree to the exact commit SHA named in `READY-FOR-VERIFY` (`git checkout --detach <sha> && git clean -fdx`) before running any check.
3. `@lead` is the sole writer to `dev` and merges only commits that have a `PASS` verdict from `@verify` for that exact SHA.

---

## 3. Durable Ledger

Chat transcripts are ephemeral; the **Run Ledger** (instantiated from [factory/ledger-template.md](factory/ledger-template.md)) is the single source of truth for factory state.

- `@lead` initializes the ledger on `dev` during `PLAN` and updates it on every stage open, verdict, merge, assumption, and stop report.
- On any seat restart or context loss, the seat reads the ledger from `dev` before acting.
- If chat history and the ledger disagree, the ledger wins.

---

## 4. Hand-off Protocol

All room coordination uses the typed templates in [factory/handoff-templates.md](factory/handoff-templates.md):

1. **`PLAN`** (`@lead` -> `@all`): commits staged plan, design note, and initial ledger on `dev`.
2. **`STAGE-OPEN`** (`@lead` -> `@verify`): opens a stage so `@verify` can prepare independent acceptance checks in parallel.
3. **`TASK`** (`@lead` -> `@builder`): assigns one stage at a time with base SHA, provided tests, acceptance criteria, and constraints.
4. **`READY-FOR-VERIFY`** (`@builder` -> `@verify`): names the exact candidate commit SHA, changed files, and observed local check outputs.
5. **`VERDICT`** (`@verify` -> `@lead` & `@builder`): `PASS` or `FAIL` for that exact SHA with command outputs or minimal failure repro.
6. **`MERGED`** (`@lead` -> `@all`): records merge into `dev`, updates the ledger, and opens the next stage.
7. **`RELEASE`** / **`RELEASE-VERDICT`** (`@lead` <-> `@verify`): final full-suite + clean-container, no-network release gate on `dev` head.
8. **`BLOCKED`** / **`STOP`** / **`DONE`**: structured escalation and final reporting.

---

## 5. Gates & Stop-and-Report Policy

- **No self-grading**: `@builder` cannot pass its own work; `@lead` cannot merge without `@verify` `PASS` on the exact commit SHA.
- **Provided tests are immutable**: no seat may edit, skip, or weaken provided tests.
- **Retry cap**: if a stage receives 3 consecutive `FAIL` verdicts, `@verify` / `@lead` issue a `STOP` report, record the blocker in the ledger, defer that stage, and continue with independent stages.
- **Release gate (owned by `@verify`)**: builds the repository's `Containerfile` or `Dockerfile` from a clean checkout and runs it with `--network none`, then verifies the health command via [factory/container-smoke.sh](factory/container-smoke.sh):
  ```bash
  ./factory/container-smoke.sh -- "<health-command>"
  ```

---

## 6. Models & Configuration

- **Primary**: `bedrock/qwen-coder-next` (`qwen.qwen3-coder-next` on Amazon Bedrock `us-east-1` via `@opencode/ai/providers/amazon-bedrock`, using ambient AWS CLI / IAM credentials).
- **Fallback**: Local `llama-server` (`127.0.0.1:8080/v1`) for offline resilience.
- **Template**: [factory/opencode.template.jsonc](factory/opencode.template.jsonc) defines `bedrock` (AWS CLI / IAM credentials) and `local` (`LOCAL_LLM_API_KEY`, `LOCAL_LLM_MODEL_ID` environment variable references). No credentials are stored in the repository.
- Exact model IDs used for a run (`bedrock/qwen-coder-next` / `qwen.qwen3-coder-next`) are recorded in the Run Ledger at kickoff.

---

## 7. Reused Tools (Disclosure)

In accordance with hackathon rules requiring disclosure of pre-existing tools:

- **`litemcp`** (pre-existing open-source tool by the same author, `https://github.com/mujakayadan/litemcp`): used to compile canonical rules, skills, and MCP definitions into OpenCode-compatible configuration (`opencode.json`, `AGENTS.md`, `.opencode/skills/`) and to run a shared loopback MCP hub (`127.0.0.1`) for auxiliary developer tooling.
- **`tickit`** (pre-existing open-source plugin suite by the same author, `https://github.com/mujakayadan/tickit`): provides reusable canonical rules, skills, and least-privilege MCP servers compiled via `litemcp`. Seat git isolation for project repositories uses plain `git worktree` directly.

---

## 8. How to Run

1. **Validate mandates & secret hygiene**:
   ```bash
   python factory/lint-mandates.py
   ```
2. **Configure OpenCode providers**: copy [factory/opencode.template.jsonc](factory/opencode.template.jsonc) to your local OpenCode config location and export the required environment variables.
3. **Create seat worktrees** from `dev` (`wt-lead`, `wt-builder`, `wt-verify`).
4. **Configure BAND Desktop**: create three OpenCode seats (`@lead`, `@builder`, `@verify`), point each to its respective worktree and link `mandates/lead.md`, `mandates/builder.md`, and `mandates/verify.md`.
5. **Start the run**: paste the kickoff job specification into the BAND room and let the seats run autonomously without steering.
6. **Publish**: after `@verify` passes `RELEASE-VERDICT` and `@lead` posts `DONE`, export the BAND room transcript into the repository, merge `dev` into `main`, and push `main` to the public submission repository.
