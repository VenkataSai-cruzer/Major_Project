# Load test — 70 and 120 students at once

Run: `npm run test:load` (builds backend, runs 70 then 120 students,
10 answers each, on a throwaway database; not part of CI).
Custom: `node scripts/load-test.mjs 70 10`.

Every simulated student does the real flow: lobby (assigned PC, no
password) -> start -> session start -> answers -> done, all at the same
time. The script verifies in the database that no answer was lost and
prints answer-save latency p50/p95/max, errors, wall time, server memory.

## Results (2026-12-28, this dev machine: 1.5 CPU shared, client+server same box)

| Students | Answers | Errors | Lost | Wall | Answer p50 | Answer p95 | Answer max | Server RAM |
|---|---|---|---|---|---|---|---|---|
| 70 | 700 | 0 | 0 | 2.0 s | 108 ms | 183 ms | 1219 ms | 160 MB |
| 120 | 1200 | 0 | 0 | 2.8 s | 173 ms | 253 ms | 1132 ms | 160 MB |

This is a worst case: every student answering continuously with no think
time, and the load generator sharing the same small CPU as the server.
In a real lab, students read questions between answers and the server PC
does nothing else, so real delay is far lower. Teacher home shows
"Answers saving: fast / okay / slow" live during the exam.

## What was fixed for load

- Device/agent credentials are random tokens: verified with SHA-256
  instead of bcrypt rounds-12 on every request (legacy hashes upgrade
  automatically on first good verify). This was the main bottleneck.
- Launch is batched: PCs are released 10 at a time, ~1 second apart
  (`LAUNCH_BATCH_SIZE`, `LAUNCH_BATCH_GAP_MS`), so 70 systems do not hit
  the server in the same second. Teacher count rises batch by batch.
- Double Launch is idempotent; Retry reaches only failed/offline PCs.
- lastSeen/lease writes throttled; SQLite WAL + NORMAL sync + 64 MB cache.

## Edge cases covered

PC off/offline named in launch panel; agent offline / SEB missing named
error; double Launch safe; retry only missing; absent/seat mismatch
cannot start (lobby tests); network drop reconnect resumes same
question/time (existing socket tests); all-submit-at-once loses no
answers (this load test); agent update never during exam; server time
authoritative for deadlines.
