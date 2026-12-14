# Dark Factory Architecture & Operating Manual

An autonomous, three-seat software factory built on **BAND Desktop** and **OpenCode** with plain `git worktree` isolation, a durable git-committed ledger, typed `@mention` hand-offs, independent acceptance checks, and a clean-container, no-network release gate.

## Task

`<filled at kickoff>`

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

- **Primary**: Open-weight model(s) accessed via an OpenAI-compatible API endpoint.
- **Fallback**: Local `llama-server` (`127.0.0.1:8080/v1`) for offline resilience.
- **Template**: [factory/opencode.template.jsonc](factory/opencode.template.jsonc) defines both providers using environment variable references only (`OPENWEIGHT_BASE_URL`, `OPENWEIGHT_API_KEY`, `OPENWEIGHT_MODEL_ID`, `LOCAL_LLM_API_KEY`, `LOCAL_LLM_MODEL_ID`). No credentials are stored in the repository.
- Exact model IDs used for a run are recorded in the Run Ledger at kickoff (`<filled at kickoff>`).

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
