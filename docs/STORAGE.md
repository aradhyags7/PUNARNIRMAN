# PUNARNIRMAN — Persistence & Storage (Phase 5)

**Owner:** Shrikar (Backend & AWS)
**Status:** implemented; no AWS resources provisioned
**Code:** `backend/app/storage/` · **Tests:** `backend/tests/storage/`

---

## 1. What this layer owns

| Concern | Where |
|---|---|
| SQLite schema, transactions, pragmas | `database.py` |
| Lifecycle states, records, errors | `models.py` |
| Storage interface, keys, canonical JSON | `object_storage.py` |
| Local filesystem adapter | `local_storage.py` |
| Private S3 adapter | `s3_storage.py` |
| Scenario/dataset persistence | `repositories/scenario_repository.py` |
| Job lifecycle persistence | `repositories/job_repository.py` |
| Result references + documents | `repositories/result_repository.py` |

Large documents (schedules, plans, verification reports, financial reports,
datasets) live in object storage. SQLite stores only references, SHA-256
digests, lifecycle state, verification status and the small financial summary.

---

## 2. Database schema (v1)

Schema version is tracked in `PRAGMA user_version`; `Database.initialize()` is
idempotent and refuses to open a database newer than the code.

### `scenarios`
Immutable canonical `Scenario` JSON plus `content_sha256`. Re-saving the same
id with different content is rejected. Optional `dataset_id` references a
registered dataset.

### `datasets`
Object-storage references for geospatial/uploaded datasets: `object_key`,
`content_sha256`, `size_bytes`, JSON metadata. Immutable per `dataset_id`.

### `jobs`
`job_id`, `scenario_id` (FK), `preset`, `idempotency_key` (UNIQUE), internal
`status`, `solver_status`, `plan_id`, `error_code`, `error_message`,
`attempts`, `max_attempts`, and timestamps (`created_at`, `updated_at`,
`queued_at`, `started_at`, `finished_at`).

Database constraints enforce:
- status is one of the six lifecycle states;
- `COMPLETED` requires `plan_id` and `solver_status`;
- `FAILED` requires `error_message`;
- `PENDING` has `attempts = 0`;
- `attempts <= max_attempts`;
- foreign keys are ON (`scenario_id` cannot dangle).

### `results`
One row per job (`UNIQUE(job_id)`), one row per plan (`UNIQUE(plan_id)`).
Stores object keys, digests, `verification_status` (`ACCEPTED`/`REJECTED`),
`solver_status`, and `financial_summary_json`.

Indexes cover the access paths used by the API/worker: job status + time,
scenario + time, plan lookup, result scenario + time, verification status.

### Transactions
- Writes use `BEGIN IMMEDIATE`; reads use the same connection.
- Nested `Database.transaction()` calls use SAVEPOINTs.
- File databases use WAL, `synchronous=NORMAL`, `busy_timeout=5000`, and
  foreign keys per connection.

---

## 3. Job lifecycle

```
PENDING -> QUEUED -> RUNNING -> VERIFYING -> COMPLETED
   |         |         |          |
   +---------+---------+----------+-------> FAILED -> QUEUED (retry)
```

- `COMPLETED` is absolutely terminal and immutable.
- `FAILED` may be requeued only while `attempts < max_attempts`.
- `start()` increments `attempts` (1-based) and records `started_at` once.
- Every mutation is compare-and-set on `(job_id, status, attempts)`. A stale
  worker gets `StaleAttemptError`; a late failure cannot overwrite
  `COMPLETED`.
- Repeating the exact same `complete()` is idempotent; a different plan is
  rejected.

### Wire-contract mapping (unchanged frontend enum)

`app.schemas.JobStatus` remains `QUEUED/RUNNING/SUCCEEDED/FAILED`.
`JobRecord.to_public_job()` maps:

| Persisted | Public |
|---|---|
| `PENDING` | `QUEUED` |
| `QUEUED` | `QUEUED` |
| `RUNNING` | `RUNNING` |
| `VERIFYING` | `RUNNING` |
| `COMPLETED` | `SUCCEEDED` |
| `FAILED` | `FAILED` |

This is a deliberate storage/API boundary: the frontend contract was not
changed in this phase.

---

## 4. Idempotency guarantees

| Scenario | Protection |
|---|---|
| Duplicate job submission | `UNIQUE(idempotency_key)`; `create_or_get()` returns the existing job. Reusing a key with a different scenario/preset/job id raises `IdempotencyConflictError`. |
| Concurrent submissions | DB unique constraint + `BEGIN IMMEDIATE`; exactly one job is created. |
| Duplicate scenario/dataset registration | Content digest comparison; identical is a no-op, different raises a conflict. |
| Queue redelivery of a result | `UNIQUE(job_id)` + document digests; identical save returns the existing result, different raises `ResultConflictError`. |
| Stale worker completion/failure | Attempt-guarded conditional update; `COMPLETED` is immutable. |
| Conflicting retry overwriting documents | Result keys are scoped by `plan_id`, so a conflicting plan writes to different keys; the accepted result is never overwritten. |

---

## 5. Object storage

`ObjectStorage` provides `put`, `get`, `head`, `delete`, `list_keys`,
`presigned_url`, `exists`, `put_json`, `get_json` (plus boto3-style aliases).

### Stable keys

```
scenarios/{scenario_id}/scenario.json
scenarios/{scenario_id}/assets/{filename}
datasets/{dataset_id}/{filename}
results/{job_id}/{plan_id}/schedule.json
results/{job_id}/{plan_id}/plan.json
results/{job_id}/{plan_id}/verification.json
results/{job_id}/{plan_id}/financial_report.json
```

Keys are validated for path traversal and Windows/POSIX portability. Each
object carries `sha256` metadata and a content type.

### Local adapter
Atomic writes (temp + `os.replace`), sidecar metadata under `.metadata/`,
thread-safe, no AWS/boto3 required. Presigned URLs raise
`PresignNotSupportedError` because there is no local equivalent.

### S3 adapter
- Private buckets: no `ACL` is ever sent.
- Server-side encryption (`AES256` by default).
- Credentials only from the standard AWS chain (IAM role/env/profile); the
  module never accepts, stores or logs access keys.
- Short-lived presigned URLs: default 900 s, hard cap 3600 s.
- Pagination-aware listing, prefix scoping, metadata validation (ASCII).
- boto3 is imported lazily; tests inject a fake client.

Environment configuration (see `S3ObjectStorage.from_env`):

| Variable | Purpose |
|---|---|
| `PUNARNIRMAN_S3_BUCKET` / `S3_BUCKET` / `S3_BUCKET_NAME` | bucket name (required) |
| `PUNARNIRMAN_S3_PREFIX` / `S3_KEY_PREFIX` / `S3_PREFIX` | key prefix |
| `AWS_REGION` / `AWS_DEFAULT_REGION` | region |
| `PUNARNIRMAN_S3_ENDPOINT_URL` / `S3_ENDPOINT_URL` | LocalStack/custom endpoint |

No credentials are read or exposed by this layer, and none may be sent to the
frontend.

---

## 6. Testing

`backend/tests/storage/` (103 tests):

- `test_database.py` — schema, indexes, pragmas, FK/CHECK constraints,
  commit/rollback, savepoints, env config.
- `test_job_repository.py` — full lifecycle, invalid transitions, attempt
  guards, terminal immutability, retries, listing, public mapping.
- `test_result_repository.py` — document round-trips, references, digests,
  verification/financial persistence, consistency checks, conflicts.
- `test_storage_adapters.py` — local atomic storage, unsafe keys, key helpers,
  fake-S3 private/encrypted writes, pagination, presigned expiry.
- `test_idempotency.py` — duplicate/concurrent submissions, scenario/dataset
  idempotency, redelivery, conflicting results.

Run:

```powershell
cd backend
..\.venv\Scripts\python.exe -m pytest tests\storage -q
```

---

## 7. Explicitly out of scope

- No AWS resources are provisioned in this phase.
- No API routes, worker loop, queue adapter or deployment code.
- Production database choice (SQLite vs managed Postgres) remains open; the
  repository layer is the boundary that keeps that decision replaceable.
