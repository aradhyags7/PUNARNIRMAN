# PUNARNIRMAN — AWS Deployment, Rollback & Cleanup Guide

> **Pre-Deployment Gate:** Do **not** provision resources or run CloudFormation deployments without explicit team approval and billing alerts configured (see [TECHFEST_AWS_COST_CONTROL.md](TECHFEST_AWS_COST_CONTROL.md)).

---

## 1. Required AWS Services

Preserving the existing single-host architecture (`infra/aws/stack.yml`):
- **Amazon EC2** (`t3.medium`, Amazon Linux 2023) + **20 GiB `gp3` Encrypted EBS** + **Elastic IP**
- **Amazon S3**: `ResultsBucket` (private, AES-256, versioned) and `WebBucket` (private, AES-256)
- **Amazon SQS**: `JobsQueue` + `DeadLetterQueue` (SSE enabled, 14-day retention)
- **Amazon CloudFront**: `Edge` distribution (OAC to `WebBucket`, HTTPS viewer policy, `/api/*` routed to EC2 origin)
- **Amazon CloudWatch Logs**: `ApplicationLogs` (14-day retention)
- **AWS IAM & SSM**: `HostRole`, `InstanceProfile`, and Session Manager (`AmazonSSMManagedInstanceCore`)

---

## 2. Required Configuration Variables

Create an untracked `.env` file on the EC2 host (never commit to Git):

| Variable | Required in AWS Mode | Default / Example | Purpose |
|---|---|---|---|
| `AWS_DEFAULT_REGION` | **Yes** | `ap-south-1` | Region for SQS, S3, and Docker `awslogs` |
| `PUNARNIRMAN_QUEUE_MODE` | **Yes** | `sqs` | Switches worker from local SQLite polling to SQS outbox relay |
| `PUNARNIRMAN_SQS_QUEUE_URL` | **Yes** | Stack output `QueueUrl` | Target SQS queue URL |
| `PUNARNIRMAN_OBJECT_STORAGE` | **Yes** | `s3` | Switches artifact storage from local disk to S3 |
| `PUNARNIRMAN_S3_BUCKET` | **Yes** | Stack output `ResultsBucketName` | Private S3 bucket for plan/schedule/verification JSON |
| `PUNARNIRMAN_S3_PREFIX` | Recommended | `backend` | Key prefix matching `HostRole` (`${ResultsBucket.Arn}/backend/*`) |
| `PUNARNIRMAN_LOG_GROUP` | **Yes** | Stack output `LogGroup` | CloudWatch Log Group for `api`, `worker`, and `origin` |
| `PUNARNIRMAN_ORIGIN_SECRET` | **Yes** | Same 32–128 char value as `OriginSecret` | Shared secret verified by Nginx (`X-Origin-Verify`) |
| `PUNARNIRMAN_ALLOWED_ORIGINS` | Optional | `https://<Edge.DomainName>` | CORS allowlist (not required for same-origin CloudFront) |
| `PUNARNIRMAN_SOLVE_SECONDS` | Optional | `10` | Per-job CP-SAT solver time limit `(0, 15]` |
| `PUNARNIRMAN_LEASE_SECONDS` | Optional | `120` | Worker claim lease (`VisibilityTimeout = lease + 30 = 150s`) |
| `PUNARNIRMAN_MAX_ACTIVE_JOBS` | Optional | `12` | Max concurrent active jobs before `429 QUEUE_FULL` |
| `PUNARNIRMAN_MAX_ATTEMPTS` | Optional | `3` | Max retry attempts before terminal `FAILED` |
| `PUNARNIRMAN_SQS_ENDPOINT_URL` / `PUNARNIRMAN_S3_ENDPOINT_URL` | LocalStack only | Unset in AWS | Optional custom endpoint for local AWS emulators |

---

## 3. Deployment Sequence (Manual / Approved Execution Only)

1. **Validate Template:**
   ```powershell
   aws cloudformation validate-template --template-body file://infra/aws/stack.yml --profile punarnirman
   ```
2. **Create Stack via Reviewed Change Set:**
   - Supply `VpcId`, `PublicSubnetId`, `CloudFrontOriginPrefixListId` (`com.amazonaws.global.cloudfront.origin-facing`), and `OriginSecret`.
   - Deploy with `--capabilities CAPABILITY_IAM`.
3. **Bootstrap EC2 Host via AWS Systems Manager (SSM):**
   - Connect via Session Manager (port 22 is closed).
   - Install Docker Engine & Docker Compose v2, check out the reviewed Git revision, and write the untracked `.env` using the stack outputs.
4. **Start Backend, Worker, and Nginx Origin:**
   ```bash
   docker compose -f docker-compose.yml -f infra/aws/compose.aws.yml up -d --build
   ```
   - Verify container health (`docker compose ps`) and CloudWatch log streams.
5. **Build and Upload Frontend:**
   - Leave `VITE_API_BASE_URL` unset so `/api/v1/*` routes same-origin through CloudFront.
   ```powershell
   cd frontend
   npm ci
   npm run build
   aws s3 sync dist/ s3://<WebBucketName>/ --delete --profile punarnirman
   ```
6. **Verify Live Deployment:**
   ```powershell
   python scripts/smoke_backend.py https://<Edge.DomainName> --spatial
   ```

---

## 4. Rollback Procedure

- **Application Rollback (EC2):**
  1. Connect to `Host` via SSM Session Manager.
  2. Check out the previous known-good Git commit.
  3. Rebuild and restart: `docker compose -f docker-compose.yml -f infra/aws/compose.aws.yml up -d --build`.
  4. SQLite schema (`PRAGMA user_version = 2`) is backward-compatible with v2 code; avoid rolling back across schema version bumps without restoring the EBS snapshot/SQLite backup.
- **Frontend Rollback (S3 + CloudFront):**
  1. Rebuild the previous commit's `frontend/dist/` and run `aws s3 sync dist/ s3://<WebBucketName>/ --delete`.
  2. Create a CloudFront invalidation for `/index.html` (and changed assets).
- **Infrastructure Rollback (CloudFormation):**
  - If a stack update fails, CloudFormation automatically rolls back to the previous stack state.

---

## 5. Complete Cleanup Procedure

To stop all recurring AWS charges after the demo:
1. **Empty Both S3 Buckets** (`ResultsBucket` has versioning enabled; delete all object versions and delete markers, plus all objects in `WebBucket`).
2. **Delete Both S3 Buckets** manually (`DeletionPolicy: Retain` keeps them after stack deletion).
3. **Record the EBS Volume ID** attached to `Host` (`/dev/xvda`).
4. **Delete the CloudFormation Stack:**
   ```powershell
   aws cloudformation delete-stack --stack-name <stack-name> --profile punarnirman
   aws cloudformation wait stack-delete-complete --stack-name <stack-name> --profile punarnirman
   ```
5. **Delete the Retained EBS Volume:** Because `DeleteOnTermination: false`, delete the unattached 20 GiB `gp3` volume in EC2 -> Volumes.
6. **Confirm Zero Active Resources** in the target region (EC2, EIP, EBS, S3, SQS, CloudFront, CloudWatch Logs).
