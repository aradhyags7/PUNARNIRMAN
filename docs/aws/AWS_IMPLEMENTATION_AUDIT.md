# PUNARNIRMAN — AWS Infrastructure & Integration Audit (Phase 1)

**Audit Date:** 2026-11-29  
**Branch:** `final-merge` (HEAD `b87a47f`)  
**Scope:** Read-only audit of `infra/`, `backend/app/`, `frontend/`, `docker-compose.yml`, `.env.example`, `docs/`, and `backend/tests/` prior to any AWS modifications.

---

## Status Legend

- **IMPLEMENTED** — Code/template exists, is wired end-to-end, and matches documented behavior.
- **PARTIAL** — Code/template exists, but lacks full wiring, automation, error handling, or test coverage.
- **MISSING** — Documented or operationally required capability does not exist in the codebase.
- **BROKEN** — Present but contains a configuration mismatch or runtime defect when enabled.
- **UNVERIFIED** — Implemented in code/IaC, but never executed against live AWS or a local AWS emulator (e.g., LocalStack/moto); tested only with in-memory fakes or not tested at all.

---

## 1. Existing AWS Architecture

PUNARNIRMAN's designed AWS architecture is a **single-EC2-host + managed edge/storage/queue** topology:

1. **Edge & Static Hosting (`infra/aws/stack.yml`)**:
   - **Amazon CloudFront** (`Edge`) terminates viewer HTTPS (`redirect-to-https` on default, `https-only` on `/api/*`).
   - Static React/Vite SPA + bundled Dharavi geo-assets are stored in a private S3 bucket (`WebBucket`) and served via CloudFront **Origin Access Control (OAC)** (`WebOriginAccess` with SigV4).
   - API traffic (`/api/*`) is routed to the EC2 host over **HTTP port 80** (`OriginProtocolPolicy: http-only`), authenticated by a shared custom header (`X-Origin-Verify: <OriginSecret>`).
2. **Compute & Reverse Proxy (`infra/aws/stack.yml`, `docker-compose.yml`, `infra/aws/compose.aws.yml`, `infra/nginx/origin.conf.template`)**:
   - Single **EC2 instance** (`Host`, `t3.medium`, Amazon Linux 2023) in a public subnet with an Elastic IP (`HostAddress`), IMDSv2 required (`HttpPutResponseHopLimit: 2`), and an encrypted 20 GiB `gp3` EBS volume (`DeleteOnTermination: false`).
   - **Nginx (`origin`)** listens on port `80 -> 8080`, validates `X-Origin-Verify`, strips the secret header, rate-limits per `CloudFront-Viewer-Address` (`4r/s`, burst `20`), and proxies `/api/v1/` to `http://api:8000`.
   - **FastAPI (`api`)** and **Worker (`worker`)** run in separate containers on the same host, sharing a named Docker volume (`state:/var/lib/punarnirman`) containing the SQLite WAL database (`jobs.sqlite3`).
3. **Queue & Object Storage (`backend/app/workers/`, `backend/app/storage/`)**:
   - **SQLite Outbox + SQS (`JobsQueue` + `DeadLetterQueue`)**: The API writes jobs to SQLite (`jobs` + `job_requests`). In `sqs` mode, the **worker** polls SQLite for unpublished `QUEUED` jobs, publishes `job_id` to SQS, receives from SQS, executes/verifies the job, and deletes the SQS message.
   - **Private S3 (`ResultsBucket`)**: `S3ObjectStorage` writes immutable `plan.json`, `schedule.json`, `verification.json` (and optional `financial_report.json`) under `backend/results/{job_id}/{plan_id}/` using AES-256 SSE.
4. **Local SQLite Independence (`backend/app/config.py`)**:
   - Local mode (`PUNARNIRMAN_QUEUE_MODE=local`, `PUNARNIRMAN_OBJECT_STORAGE=local`) is the default and operates completely independently of AWS credentials, SQS, or S3.

---

## 2. Existing AWS Resources (`infra/aws/stack.yml`)

| Logical ID | AWS Resource Type | Key Configuration | Status |
|---|---|---|---|
| `ResultsBucket` | `AWS::S3::Bucket` | Private (all 4 PublicAccessBlock flags), AES256 SSE, Versioning enabled, `Retain` | **UNVERIFIED** |
| `WebBucket` | `AWS::S3::Bucket` | Private (all 4 PublicAccessBlock flags), AES256 SSE, `Retain` | **UNVERIFIED** |
| `WebPolicy` | `AWS::S3::BucketPolicy` | Grants `cloudfront.amazonaws.com` `s3:GetObject` scoped by `AWS:SourceArn` | **UNVERIFIED** |
| `DeadLetterQueue` | `AWS::SQS::Queue` | SSE enabled (`SqsManagedSseEnabled: true`), 14-day retention (`1209600s`) | **UNVERIFIED** |
| `JobsQueue` | `AWS::SQS::Queue` | SSE enabled, `ReceiveMessageWaitTimeSeconds: 10`, `VisibilityTimeout: 150`, redrive to DLQ after `5` | **UNVERIFIED** |
| `ApplicationLogs` | `AWS::Logs::LogGroup` | `RetentionInDays: 14` | **UNVERIFIED** |
| `HostRole` | `AWS::IAM::Role` | `AmazonSSMManagedInstanceCore` + inline `PunarnirmanApplication` policy | **PARTIAL** |
| `InstanceProfile` | `AWS::IAM::InstanceProfile` | Wraps `HostRole` | **UNVERIFIED** |
| `OriginSecurityGroup` | `AWS::EC2::SecurityGroup` | Ingress TCP 80 from `CloudFrontOriginPrefixListId` (`pl-*`) only; no SSH | **UNVERIFIED** |
| `Host` | `AWS::EC2::Instance` | AL2023 SSM AMI, `t3.medium`, IMDSv2 hop-limit 2, encrypted 20 GiB `gp3`, no `UserData` | **PARTIAL** |
| `HostAddress` | `AWS::EC2::EIP` | VPC EIP attached to `Host` | **UNVERIFIED** |
| `WebOriginAccess` | `AWS::CloudFront::OriginAccessControl` | OAC for S3 (`sigv4`, `always`) | **UNVERIFIED** |
| `ApiOriginRequest` | `AWS::CloudFront::OriginRequestPolicy` | Whitelists `Accept`, `Content-Type`, `Origin`, `Access-Control-*`, `Idempotency-Key`, `CloudFront-Viewer-Address`; forwards all query strings | **UNVERIFIED** |
| `Edge` | `AWS::CloudFront::Distribution` | `PriceClass_100`, `http2`, `WebBucket` default + `API` `/api/*` (`http-only` port 80) | **PARTIAL** |

---

## 3. Implemented vs. Missing Functionality

| AWS Component | Audit Area | Status | Evidence & Notes |
|---|---|---|---|
| **EC2** | Provisioning & Docker | **PARTIAL** | `Host` defined in `stack.yml`, but lacks `UserData` to install Docker/Compose v2, configure `.env`, or pull/start containers. Deployment is 100% manual over SSM. |
| **EC2** | Health checks | **PARTIAL** | `api` service in `docker-compose.yml` has a `/api/v1/health` healthcheck, but `worker` and `origin` (Nginx) have no container healthchecks. |
| **S3** | Bucket config & permissions | **PARTIAL** | `ResultsBucket` and `WebBucket` are private + encrypted. `HostRole` grants `GetObject`/`PutObject` on `${ResultsBucket.Arn}/backend/*`, omitting `s3:ListBucket` and `s3:DeleteObject` (needed if `list_keys()` or `delete()` are ever called). |
| **S3** | Uploads & downloads | **UNVERIFIED** | `S3ObjectStorage` (`s3_storage.py`) is fully implemented with AES-256 SSE and presigned URLs, but tested **only** with `FakeS3Client` (`test_storage_adapters.py`). |
| **SQS** | Publishing, polling, ack | **UNVERIFIED** | `SqsQueue` (`queue.py`) implements `publish`, `receive`, `acknowledge`, but has **zero unit or integration tests** exercising `SqsQueue` itself. |
| **SQS** | Decoupled API -> Worker | **PARTIAL** | API does not publish to SQS directly; `Worker.poll_once()` relays from SQLite outbox to SQS and consumes on the same host. |
| **IAM** | Execution role & least privilege | **PARTIAL** | Scoped to specific queue ARN, `ResultsBucket/backend/*`, and `ApplicationLogs` log streams. Missing `logs:DescribeLogStreams` (if needed by Docker `awslogs`) and `s3:ListBucket` if `list_keys` is used. |
| **CloudFront** | Distribution, origins, HTTPS | **PARTIAL** | OAC + HTTPS viewer policy implemented. Missing `CustomErrorResponses` (403/404 -> `index.html`) for SPA client-side routing. Origin hop to EC2 is plaintext `http-only`. |
| **CloudWatch** | Logs | **PARTIAL** | `ApplicationLogs` LogGroup exists and `compose.aws.yml` sets `awslogs` driver, but no `awslogs-stream-prefix` or structured JSON app logging is configured. |
| **CloudWatch** | Metrics & Alarms | **MISSING** | Zero CloudWatch Alarms (e.g., `DeadLetterQueue` `ApproximateNumberOfMessagesVisible > 0`, EC2 `StatusCheckFailed`, CloudFront `5xxErrorRate`) and no custom metrics. |
| **CloudFormation** | Completeness & dependencies | **PARTIAL** | `stack.yml` exists (`validate-template` / `cfn-lint` not run in this audit). Missing CloudFront WAF, HTTPS origin cert/ALB, alarms, and EC2 bootstrap. |
| **Security Groups** | Network exposure | **IMPLEMENTED** | `OriginSecurityGroup` restricts ingress to TCP 80 from `CloudFrontOriginPrefixListId` only; SSH port 22 is closed (SSM used instead). |

---

## 4. File-by-File Implementation Assessment

| File | Role | Status | Findings |
|---|---|---|---|
| `infra/aws/stack.yml` | CloudFormation template (239 lines) | **PARTIAL** | Solid baseline (OAC, IMDSv2, DLQ, encrypted EBS/S3/SQS, prefix-list SG). Gaps: plaintext HTTP origin, no `UserData`, no alarms, no SPA 403/404 error responses. |
| `infra/aws/compose.aws.yml` | AWS Compose override (25 lines) | **PARTIAL** | Adds `awslogs` driver and Nginx `origin` container. Missing `healthcheck` on `origin`/`worker`, missing `PUNARNIRMAN_ALLOWED_ORIGINS`, missing `awslogs-stream-prefix`. |
| `infra/nginx/origin.conf.template` | Nginx reverse proxy (40 lines) | **IMPLEMENTED** | Enforces `X-Origin-Verify`, strips secret header, rate-limits on `CloudFront-Viewer-Address` (`4r/s`, burst 20), caps body at `16k`, returns 404 outside `/api/v1/`. |
| `docker-compose.yml` | Base Compose definition (40 lines) | **PARTIAL** | Runs `api` (`127.0.0.1:8000:8000`) and `worker` with shared `state` volume. Missing env passthrough for `PUNARNIRMAN_ALLOWED_ORIGINS`, `PUNARNIRMAN_LEASE_SECONDS`, `PUNARNIRMAN_MAX_ACTIVE_JOBS`, `PUNARNIRMAN_S3_ENDPOINT_URL`. |
| `backend/Dockerfile` | Backend container image (20 lines) | **IMPLEMENTED** | `python:3.11-slim-bookworm`, non-root `planner` user (UID 10001), `/var/lib/punarnirman` state dir, copies `backend/app`, `data/synthetic`, `benchmarks/results/results.json`. |
| `backend/app/config.py` | Runtime `Settings` (66 lines) | **PARTIAL** | Validates `queue_mode` (`local`/`sqs`), `object_storage` (`local`/`s3`), `sqs_queue_url`. **Gap:** Does not validate `PUNARNIRMAN_S3_BUCKET` at startup (deferred to `S3ObjectStorage.from_env()`). `S3ObjectStorage` prefix/bucket are not fields on `Settings`. |
| `backend/app/services/runtime.py` | Shared API/Worker runtime (36 lines) | **IMPLEMENTED** | Switches between `LocalObjectStorage` and `S3ObjectStorage.from_env()` cleanly based on `settings.object_storage`. |
| `backend/app/storage/s3_storage.py` | S3 adapter (297 lines) | **UNVERIFIED** | Well-structured: lazy `boto3`, AES-256 SSE, no ACLs, SHA-256 metadata, key traversal protection, presigned URLs capped at 3600s. Never tested against real S3/moto. |
| `backend/app/workers/queue.py` | SQS adapter (52 lines) | **UNVERIFIED** | `SqsQueue` imports `boto3` at **top level** (unlike `s3_storage.py`). Does not pass `region_name` explicitly. Zero tests cover this file. |
| `backend/app/workers/worker.py` | Background worker (133 lines) | **PARTIAL** | Top-level `from .queue import SqsQueue` forces `boto3` import even in `local` mode. Outbox relay (`ready -> publish -> receive -> execute -> acknowledge`) works in mock test. |
| `backend/app/api/routes.py` | FastAPI `/api/v1` routes (163 lines) | **IMPLEMENTED** | `/health` exposes `queue_mode`. `/optimize`, `/jobs/{id}`, `/plans/{id}`, `/replan`, `/benchmarks`, `/scenarios` all implemented. |
| `backend/app/main.py` | FastAPI app & middleware (125 lines) | **IMPLEMENTED** | `RequestBodyLimit` (16 KiB), `CORSMiddleware`, structured error handlers (`StorageError` -> 503, `QueueFullError` -> 429). |
| `frontend/src/services/api.ts` | Frontend API client (52 lines) | **IMPLEMENTED** | `ROOT` defaults to `''` (same-origin `/api/v1/...`), matching CloudFront `/api/*` routing. |
| `frontend/vite.config.ts` | Frontend build & asset bundling (140 lines) | **IMPLEMENTED** | Bundles Dharavi GeoJSON/PNG assets into `dist/data/processed/dharavi/` for static S3 deployment. |
| `backend/tests/storage/test_storage_adapters.py` | Storage adapter tests (378 lines) | **PARTIAL** | 24/24 tests pass locally, but S3 tests use `FakeS3Client` only. |
| `backend/tests/integration/test_planning_workflow.py` | Workflow integration tests (287 lines) | **PARTIAL** | Tests worker SQS dispatch with a custom `class Queue` stub; never instantiates `SqsQueue`. |

---

## 5. Current Deployment Readiness

- **Local SQLite Mode:** **READY.** Works out of the box with `PUNARNIRMAN_QUEUE_MODE=local` and `PUNARNIRMAN_OBJECT_STORAGE=local` without AWS credentials.
- **AWS Cloud Mode:** **NOT PRODUCTION-READY (PRE-DEPLOYMENT / UNVERIFIED).**
  - No live AWS deployment evidence exists in the repository.
  - `SqsQueue` has zero test coverage; `S3ObjectStorage` has zero real/emulator (`moto`/`LocalStack`) test coverage.
  - CloudFormation template has not been validated (`cfn-lint` / `aws cloudformation validate-template` not executed) and lacks EC2 bootstrap automation, alarms, and HTTPS origin encryption.
  - Enabling AWS mode via environment variables **is possible** (`PUNARNIRMAN_QUEUE_MODE=sqs`, `PUNARNIRMAN_SQS_QUEUE_URL`, `PUNARNIRMAN_OBJECT_STORAGE=s3`, `PUNARNIRMAN_S3_BUCKET`, `PUNARNIRMAN_S3_PREFIX=backend`, `AWS_DEFAULT_REGION`), **provided** `PUNARNIRMAN_S3_PREFIX=backend` is explicitly set (see Integration Problems below).

---

## 6. Security Vulnerabilities & Recommendations

1. **Plaintext HTTP Origin Hop (Medium/High Risk)**
   - **Finding:** `Edge` in `infra/aws/stack.yml` uses `OriginProtocolPolicy: http-only` on port `80` between CloudFront and the EC2 public DNS (`Host.PublicDnsName`). Both `X-Origin-Verify` (`OriginSecret`) and API payloads travel unencrypted over the public internet between CloudFront edge PoPs and EC2.
   - **Recommendation:** Terminate TLS on an ALB (with ACM certificate) or on EC2 Nginx (port 443 with a trusted certificate / Cloudflare Origin CA / ACM via ALB) and set `OriginProtocolPolicy: https-only`.
2. **No WAF / Bot Protection on CloudFront (Medium Risk)**
   - **Finding:** `Edge` has no `WebACLId`. While Nginx applies `4r/s` rate limiting per `CloudFront-Viewer-Address`, an attacker hitting `/api/v1/optimize` from distributed IPs can still saturate `max_active_jobs` (12) and trigger CloudFront/EC2 compute costs.
   - **Recommendation:** Attach an AWS WAFv2 WebACL (rate-based rule + AWSManagedRulesCommonRuleSet) to `Edge`.
3. **Unrestricted Security Group Egress (Low Risk)**
   - **Finding:** `OriginSecurityGroup` defines ingress only, leaving default allow-all egress (`0.0.0.0/0`).
   - **Recommendation:** Restrict egress to HTTPS (443) for AWS APIs (SQS, S3, CloudWatch, SSM) and DNS (53), or use VPC Endpoints (Gateway endpoints for S3, Interface endpoints for SQS/Logs/SSM).
4. **S3 Bucket Access Logging & Lifecycle Policies Missing (Low Risk)**
   - **Finding:** Neither `ResultsBucket` nor `WebBucket` configures server access logging or lifecycle expiration for old noncurrent versions (`ResultsBucket` has `VersioningConfiguration: Enabled`).
   - **Recommendation:** Add a lifecycle rule on `ResultsBucket` to expire noncurrent versions after 90 days.

---

## 7. Integration Problems & Config Mismatches

1. **CRITICAL: `PUNARNIRMAN_S3_PREFIX` Mismatch Outside `docker-compose.yml`**
   - `HostRole` in `stack.yml` restricts S3 access to `${ResultsBucket.Arn}/backend/*`.
   - `docker-compose.yml` defaults `PUNARNIRMAN_S3_PREFIX` to `backend`, **but** `S3ObjectStorage.from_env()` in `backend/app/storage/s3_storage.py` defaults `prefix` to `""`. Running the backend/worker outside Docker Compose without explicitly setting `PUNARNIRMAN_S3_PREFIX=backend` will cause `AccessDenied` on every S3 write/read.
2. **HIGH: Missing CloudFront SPA Fallback (`403`/`404` -> `index.html`)**
   - `WebBucket` is private behind OAC. Any browser navigation or refresh on a non-root path causes S3 to return `403 AccessDenied` directly through CloudFront unless `CustomErrorResponses` are added.
3. **MEDIUM: `docker-compose.yml` Omits `PUNARNIRMAN_ALLOWED_ORIGINS` & Tunables**
   - `backend/app/config.py` supports `PUNARNIRMAN_ALLOWED_ORIGINS`, `PUNARNIRMAN_LEASE_SECONDS`, `PUNARNIRMAN_MAX_ACTIVE_JOBS`, `PUNARNIRMAN_MAX_ATTEMPTS`, `PUNARNIRMAN_MAX_REQUEST_BYTES`, and `PUNARNIRMAN_S3_ENDPOINT_URL`, none of which are forwarded in `docker-compose.yml`.
4. **MEDIUM: Non-Lazy `boto3` Import in `backend/app/workers/queue.py`**
   - `s3_storage.py` imports `boto3` lazily inside `.client`, whereas `queue.py` imports `boto3` and `botocore` at module top level, and `worker.py` imports `SqsQueue` at top level. This breaks `worker.py` in environments without `boto3` even when `PUNARNIRMAN_QUEUE_MODE=local`.
5. **MEDIUM: `SqsQueue` Ignores `AWS_REGION` / Explicit Endpoint Configuration**
   - `SqsQueue.__init__` calls `boto3.client("sqs", ...)` with no `region_name` or `endpoint_url` parameter (unlike `S3ObjectStorage.from_env()`), making LocalStack testing harder and relying implicitly on `AWS_DEFAULT_REGION`.
6. **LOW: `HostRole` Missing `s3:ListBucket` / `s3:DeleteObject`**
   - `S3ObjectStorage` exposes `list_keys()` and `delete()`, which will fail under `HostRole` if invoked.

---

## 8. Prioritized Remaining Tasks

| Priority | Task | Reason |
|---|---|---|
| **P0** | Add unit & emulator (`moto` / fake boto3) tests for `SqsQueue` and `S3ObjectStorage` + `Worker` in `sqs`/`s3` mode | `SqsQueue` is currently completely untested; catches serialization/region/visibility bugs before AWS deploy. |
| **P0** | Make `S3ObjectStorage.from_env()` / `Settings` validate S3 bucket & default prefix alignment (`backend`), and lazy-load `boto3` in `queue.py` | Prevents `AccessDenied` misconfigurations and preserves clean local-mode isolation. |
| **P1** | Validate `infra/aws/stack.yml` (`cfn-lint` + `aws cloudformation validate-template`) and add `CustomErrorResponses` for SPA routing | Ensures CloudFormation template is valid and S3-hosted SPA routes don't 403. |
| **P1** | Add CloudWatch Alarms (`DeadLetterQueue` depth > 0, EC2 `StatusCheckFailed_System`, CloudFront `5xxErrorRate`) | Currently zero operational alerting exists if the worker crashes or DLQ fills. |
| **P1** | Pass missing runtime env vars (`PUNARNIRMAN_ALLOWED_ORIGINS`, `PUNARNIRMAN_S3_ENDPOINT_URL`, etc.) in `docker-compose.yml` and add `healthcheck` to `origin` | Ensures runtime configurability and container health visibility. |
| **P2** | Upgrade CloudFront-to-Origin hop from `http-only` to HTTPS (ALB + ACM or TLS on origin) and attach AWS WAFv2 | Eliminates plaintext `X-Origin-Verify` transit over public internet and protects `/api/v1/optimize`. |
| **P2** | Add EC2 `UserData` (or cloud-init script) for automated Docker/Compose bootstrap and deployment | Eliminates fragile manual SSH/SSM setup steps. |
| **P3** | Run end-to-end live AWS smoke test using `scripts/smoke_backend.py https://<distribution-domain> --spatial` | Required before claiming AWS deployment readiness. |

---

## 9. Exact Files That Need Modification (In Later Phases)

- `backend/app/workers/queue.py` — Lazy `boto3` import, optional `region_name`/`endpoint_url`, logging for malformed SQS messages.
- `backend/app/config.py` — Validate S3 bucket configuration when `object_storage == "s3"`.
- `backend/app/storage/s3_storage.py` — Align default/documented prefix handling or surface clear configuration errors.
- `docker-compose.yml` — Forward `PUNARNIRMAN_ALLOWED_ORIGINS`, `PUNARNIRMAN_LEASE_SECONDS`, `PUNARNIRMAN_MAX_ACTIVE_JOBS`, `PUNARNIRMAN_S3_ENDPOINT_URL`.
- `infra/aws/compose.aws.yml` — Add `origin` healthcheck and `awslogs-stream-prefix` / `awslogs-create-group: "false"`.
- `infra/aws/stack.yml` — Add CloudFront `CustomErrorResponses`, CloudWatch Alarms (DLQ, EC2, 5xx), optional HTTPS origin/ALB, and EC2 `UserData`.
- `backend/tests/workers/test_sqs_queue.py` *(new)* — Unit tests for `SqsQueue` (`publish`, `receive`, malformed JSON, `acknowledge`, visibility timeout).
- `backend/tests/integration/test_aws_mode.py` *(new)* — End-to-end API + Worker test with `queue_mode="sqs"` and `object_storage="s3"` using fake/mocked AWS clients.

---

## 10. Tests Required to Prove AWS Functionality

1. **Unit Tests — `SqsQueue` (`backend/tests/workers/test_sqs_queue.py`)**:
   - `publish()` sends valid `{"schema_version": "1.0", "job_id": ...}` JSON to `QueueUrl`.
   - `receive()` parses valid delivery, sets `VisibilityTimeout = lease_seconds + 30`, ignores malformed JSON without crashing, returns `None` on empty poll.
   - `acknowledge()` calls `delete_message` with exact `ReceiptHandle`.
2. **Unit/Integration Tests — `Settings` & `open_runtime` in AWS Mode**:
   - Verify `Settings.from_env()` with `PUNARNIRMAN_QUEUE_MODE=sqs`, `PUNARNIRMAN_OBJECT_STORAGE=s3`, and missing `PUNARNIRMAN_SQS_QUEUE_URL` or `PUNARNIRMAN_S3_BUCKET` fails fast with clear `ValueError`/`StorageConfigurationError`.
   - Verify `open_runtime` + `Worker` + `TestClient` executes a full `POST /optimize` -> `SqsQueue` -> `S3ObjectStorage` -> `GET /plans/{id}` -> `POST /replan` flow using fake/mocked SQS & S3 clients.
3. **IaC Validation (Pre-Deploy)**:
   - `cfn-lint infra/aws/stack.yml` passes with 0 errors.
   - `aws cloudformation validate-template --template-body file://infra/aws/stack.yml` succeeds.
4. **Live AWS Smoke Verification (Post-Deploy)**:
   - `GET https://<cloudfront-domain>/api/v1/health` returns `{"queue_mode": "sqs", ...}`.
   - Direct `http://<ec2-eip>/api/v1/health` is blocked by `OriginSecurityGroup` (timeout) and direct requests without `X-Origin-Verify` return `403`.
   - `python scripts/smoke_backend.py https://<cloudfront-domain> --spatial` passes end-to-end, confirming SQS delivery, S3 result persistence, and CloudWatch log streams.
