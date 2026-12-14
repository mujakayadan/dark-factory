# BAND Room Typed Hand-off Templates

Seats coordinate in the BAND Desktop room exclusively through `@mentions` using these structured templates.
Every hand-off must cite exact commit SHAs and observed command outputs. Do not paste large logs into the room; summarize counts and cite committed evidence paths when needed.

---

## 1. PLAN (`@lead` -> `@all`)

```text
@all PLAN
Integration branch: dev @ <base-sha>
Design note: <path>
Ledger: <path>
Stages:
- S1: <goal> | tests: <provided test selector>
- S2: <goal> | tests: <provided test selector>
Build & start contract: <build cmd> | <start cmd> | <health cmd>
```

## 2. STAGE-OPEN (`@lead` -> `@verify`)

```text
@verify STAGE-OPEN <stage-id>
Base commit: <sha>
Acceptance criteria:
- <criterion 1>
- <criterion 2>
Provided tests: <selector>
Note: Prepare independent acceptance checks for <stage-id> while @builder implements.
```

## 3. TASK (`@lead` -> `@builder`)

```text
@builder TASK <stage-id>
Base commit: <sha>
Branch: feat/<stage-id>
Goal: <one-sentence stage goal>
Provided tests to pass: <selector>
Acceptance criteria:
- <criterion 1>
- <criterion 2>
Constraints: <e.g., no outbound network at runtime, no edits to provided tests>
Definition of done: commit on feat/<stage-id>, all listed tests pass, post READY-FOR-VERIFY to @verify.
```

## 4. READY-FOR-VERIFY (`@builder` -> `@verify`)

```text
@verify READY-FOR-VERIFY <stage-id>
Branch: feat/<stage-id>
Commit: <exact-sha>
Files changed:
- <file1>
- <file2>
Checks run:
- `<cmd1>` -> PASS (<summary>)
- `<cmd2>` -> PASS (<summary>)
Container / health note: <unchanged | updated: <build/health cmd>>
```

## 5. VERDICT (`@verify` -> `@lead` & `@builder`)

```text
@lead @builder VERDICT <stage-id> PASS|FAIL
Commit: <exact-sha>
Provided tests: `<cmd>` -> <PASS/FAIL summary>
Independent checks: `<cmd>` -> <PASS/FAIL summary>
Release gate (if run): <NOT_RUN | PASS | FAIL>
Failure details (if FAIL):
- Check: <name>
- Repro: <minimal command>
- Expected vs observed: <summary>
```

## 6. MERGED (`@lead` -> `@all`)

```text
@all MERGED <stage-id>
Verified commit: <candidate-sha>
New dev head: <merged-sha>
Ledger updated: <ledger-path>
Next: <next stage-id | RELEASE>
```

## 7. RELEASE (`@lead` -> `@verify`)

```text
@verify RELEASE
Target commit: <dev-head-sha>
Containerfile/Dockerfile: <path>
Health command: <health-cmd>
Full test command: <full-suite-cmd>
```

## 8. RELEASE-VERDICT (`@verify` -> `@lead`)

```text
@lead RELEASE-VERDICT PASS|FAIL
Target commit: <dev-head-sha>
Container build: <PASS/FAIL>
Run (--network none): <PASS/FAIL>
Health check (`<health-cmd>`): <PASS/FAIL>
Full suite (`<full-suite-cmd>`): <PASS/FAIL>
Notes / failure repro (if FAIL): <summary>
```

## 9. BLOCKED / STOP (`@builder` or `@verify` -> `@lead`, or `@lead` -> `@all`)

```text
@lead BLOCKED <stage-id>
Seat: <@builder|@verify>
Commit: <sha-or-base>
Retries used: <n>/3
Blocker: <exact error or environment gap>
Tried: <summary>
```

```text
@all STOP <stage-id>
Reason: <retry cap / time box / environment block>
Evidence: <commit-or-ledger-ref>
Action: <deferring stage and continuing with <next-stage-id> | proceeding to RELEASE on merged stages>
```

## 10. DONE (`@lead` -> `@all`)

```text
@all DONE
Final commit: <sha>
Stages passed: <list>
Stages stopped/deferred: <none | list with reasons>
Release gate: PASS on <sha>
Ledger: <path>
```
