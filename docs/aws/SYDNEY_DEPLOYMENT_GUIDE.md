# PUNARNIRMAN — Sydney Deployment Guide
**Region:** ap-southeast-2 (Sydney)  
**Prepared:** 2026-11-30  
**Branch:** `final-merge`

---

## 1. Files Changed (This Session)

| File | Change |
|------|--------|
| `infra/aws/stack.yml` | EC2 UserData rewrite, EBS DeleteOnTermination, CloudWatch 3-day retention, S3 lifecycle rules, versioning removed from ResultsBucket, parameter improvements, added Outputs |
| `.github/workflows/ci.yml` | NEW — lint + routing tests + frontend build/test + backend tests |
| `.github/workflows/deploy-frontend.yml` | NEW — S3 sync + CloudFront invalidation on push |
| `.github/workflows/deploy-backend.yml` | NEW — SSM send-command to EC2 deploy.sh on push |

### Files Changed in Prior Sessions (preserved, not re-modified)

| File | Change |
|------|--------|
| `backend/app/config.py` | S3 prefix, SQS region/endpoint, lazy boto3 |
| `backend/app/storage/s3_storage.py` | Explicit prefix config, bucket validation |
| `backend/app/workers/queue.py` | SQS region/endpoint, SQLite fallback preserved |
| `backend/app/workers/worker.py` | Lazy boto3 import |
| `backend/app/services/runtime.py` | Local-mode detection without boto3 |
| `docker-compose.yml` | Health checks, env vars |
| `infra/aws/compose.aws.yml` | CloudWatch logging, origin secret |
| `infra/aws/functions/spa-rewrite.js` | CloudFront Function for SPA routing |
| `infra/aws/functions/spa-rewrite.test.js` | 39-case SPA routing test suite |
| `infra/aws/functions/test_cloudfront_routing.py` | 10-assertion CloudFront config test |
| `infra/aws/functions/test_cfn_syntax.py` | CloudFormation reference validation |
| `docs/aws/AWS_DEPLOYMENT_GUIDE.md` | General deployment documentation |
| `docs/aws/AWS_IMPLEMENTATION_AUDIT.md` | Security and architecture audit |
| `docs/aws/FINAL_PREPARATION_REPORT.md` | Preparation report |
| `docs/aws/MUMBAI_COST_CHECKLIST.md` | Per-resource cost checklist |
| `.gitignore` | Added `.venv-full/` |

---

## 2. Exact Configuration Changes in `stack.yml`

### 2a. CloudWatch Log Retention
```yaml
# Before
RetentionInDays: 14

# After
RetentionInDays: 3
```
Saves ~\$0.03/month per log group for low-traffic demo usage.

### 2b. EBS `DeleteOnTermination`
```yaml
# Before
DeleteOnTermination: false   # EBS survives EC2 termination → retained charges

# After
DeleteOnTermination: true    # EBS deleted when EC2 terminates
```
> [!WARNING]
> When `DeleteOnTermination: true`, terminating the EC2 instance deletes the volume and all data on it. If you need to preserve the volume (e.g. for a re-deployment), **stop** the instance instead, or take a snapshot before terminating.

### 2c. S3 `ResultsBucket` — Versioning Removed, Lifecycle Added
```yaml
# Before
VersioningConfiguration:
  Status: Enabled            # accumulates ALL old versions indefinitely

# After (versioning removed, lifecycle added)
LifecycleConfiguration:
  Rules:
    - Id: AbortIncompleteMultipartUpload
      Status: Enabled
      AbortIncompleteMultipartUploadAge: 1
    - Id: ExpireDemoResultsAfter30Days
      Status: Enabled
      ExpirationInDays: 30
```
Prevents unbounded storage accumulation from optimization result artifacts.

### 2d. S3 `WebBucket` — Lifecycle Added
```yaml
LifecycleConfiguration:
  Rules:
    - Id: AbortIncompleteMultipartUpload
      Status: Enabled
      AbortIncompleteMultipartUploadAge: 1
```
Cleans up any interrupted frontend deploys.

### 2e. EC2 `UserData` — Full Rewrite

Key improvements:
- **`CreationPolicy`/`cfn-signal` removed** — when `GitRepoUrl` is empty (standby mode), the old signal was never sent, causing the CloudFormation stack to wait 15 minutes then fail.
- **2 GB swap file created** — guards OR-Tools optimizer against OOM on t3.small/medium.
- **`.env` written first** — all required environment variables are written to `/opt/punarnirman/.env` before any Git operations.
- **`AWS_DEFAULT_REGION` and `PUNARNIRMAN_LOG_GROUP` exported** — required by `compose.aws.yml` for CloudWatch log routing.
- **`GitRepoUrl` empty → safe standby** — creates `/opt/punarnirman/deploy.sh` helper script. No Docker Compose is attempted. The stack completes cleanly.
- **`GitRepoUrl` set → auto-deploy** — clones repo, copies `.env`, starts Docker Compose only if `infra/aws/compose.aws.yml` exists.

### 2f. Instance Type `AllowedValues`
```yaml
AllowedValues: [t3.small, t3.medium, t3.large]
```

### 2g. Outputs Added
```yaml
ApiBaseUrl:
  Value: !Sub "https://${Edge.DomainName}/api"
AwsRegion:
  Value: !Ref AWS::Region
```

---

## 3. Test Results

| Suite | Result | Count |
|-------|--------|-------|
| **Backend tests** (`pytest backend/tests --ignore=.../test_planning_workflow.py`) | ✅ PASSED | 546 passed, 61 warnings |
| **Frontend unit tests** (`npm test`) | ✅ PASSED | 95 tests, 14 files |
| **Frontend production build** (`npm run build`) | ✅ PASSED | Exit 0, `dist/` populated |
| **cfn-lint** (`cfn-lint infra/aws/stack.yml`) | ✅ PASSED | Exit 0, 0 errors |
| **SPA routing tests** (`node spa-rewrite.test.js`) | ✅ PASSED | 39/39 |
| **CloudFront config tests** (`python test_cloudfront_routing.py`) | ✅ PASSED | 10/10 |
| **CFN syntax/ref tests** (`python test_cfn_syntax.py`) | ✅ PASSED | All refs valid |

**Skipped (intentional):**
- `backend/tests/integration/test_planning_workflow.py` — OR-Tools 90-minute benchmark, requires no time limit; not part of CI.

---

## 4. Manual Steps Before First Deployment

> [!IMPORTANT]
> Complete these steps **in order** before running the CloudFormation stack.

### Step 1 — AWS Prerequisites

1. Install AWS CLI v2: https://docs.aws.amazon.com/cli/latest/userguide/install-cliv2.html
2. Configure a profile for ap-southeast-2:
   ```bash
   aws configure --profile punarnirman
   # AWS Access Key ID: <your key>
   # AWS Secret Access Key: <your secret>
   # Default region: ap-southeast-2
   # Default output format: json
   ```
3. Confirm access:
   ```bash
   aws sts get-caller-identity --profile punarnirman
   ```

### Step 2 — Create the EC2 Key Pair

```bash
aws ec2 create-key-pair \
  --key-name punarnirman-key \
  --region ap-southeast-2 \
  --profile punarnirman \
  --query 'KeyMaterial' \
  --output text > punarnirman-key.pem
chmod 400 punarnirman-key.pem
```

> [!CAUTION]
> Store `punarnirman-key.pem` securely. It cannot be re-downloaded.

### Step 3 — Generate the CloudFront Origin Secret

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

Save this value — you will need it as a CloudFormation parameter.

### Step 4 — Build and Push the Docker Image (if using ECR)

If `GitRepoUrl` is set, EC2 clones the repo and runs `docker compose` on the instance. No separate ECR push is required for the initial deploy — Docker builds on the instance.

### Step 5 — Deploy the CloudFormation Stack

```bash
aws cloudformation deploy \
  --stack-name punarnirman \
  --template-file infra/aws/stack.yml \
  --region ap-southeast-2 \
  --profile punarnirman \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    KeyName=punarnirman-key \
    GitRepoUrl=https://github.com/<your-org>/PUNARNIRMAN \
    GitBranch=final-merge \
    OriginSecret=<generated-secret> \
    InstanceType=t3.medium \
    SqsQueueName=punarnirman-jobs \
  --tags Project=PUNARNIRMAN Environment=demo
```

> [!NOTE]
> Leave `GitRepoUrl` empty for a standby-only stack with no running EC2 workload. The instance will start and wait for a manual deployment trigger.

### Step 6 — Get the CloudFormation Outputs

```bash
aws cloudformation describe-stacks \
  --stack-name punarnirman \
  --region ap-southeast-2 \
  --profile punarnirman \
  --query 'Stacks[0].Outputs'
```

Note these values:
- `DistributionUrl` — your public CloudFront URL
- `WebBucketName` — S3 bucket for frontend assets
- `ApiBaseUrl` — `/api` endpoint through CloudFront
- `InstanceId` — EC2 instance for SSM access

### Step 7 — Upload the Frontend

```bash
cd frontend
npm ci
VITE_API_BASE_URL=/api npm run build
aws s3 sync dist/ s3://<WebBucketName>/ \
  --region ap-southeast-2 \
  --profile punarnirman \
  --delete
aws cloudfront create-invalidation \
  --distribution-id <DistributionId> \
  --paths "/*" \
  --region ap-southeast-2 \
  --profile punarnirman
```

### Step 8 — Set Up GitHub Secrets (for GitHub Actions)

Go to `Settings → Secrets and variables → Actions` in your GitHub repository and add:

| Secret | Value |
|--------|-------|
| `AWS_REGION` | `ap-southeast-2` |
| `AWS_DEPLOY_ROLE_ARN` | IAM role ARN with OIDC trust (preferred) **or** use static keys below |
| `AWS_ACCESS_KEY_ID` | (if not using OIDC) |
| `AWS_SECRET_ACCESS_KEY` | (if not using OIDC) |
| `AWS_FRONTEND_BUCKET` | From CloudFormation output `WebBucketName` |
| `CLOUDFRONT_DISTRIBUTION_ID` | From CloudFormation output `DistributionId` |
| `EC2_INSTANCE_ID` | From CloudFormation output `InstanceId` |
| `VITE_API_BASE_URL` | `/api` |

> [!TIP]
> OIDC (OpenID Connect) is strongly preferred over static access keys. It eliminates long-lived credentials in GitHub. Configure the OIDC provider in AWS IAM and add a trust policy to the IAM role.

---

## 5. Sydney (ap-southeast-2) Cost Estimates

> [!WARNING]
> Prices below are estimates based on publicly available AWS ap-southeast-2 rates. Verify exact current prices at https://aws.amazon.com/pricing before budgeting. Sydney is typically 15–20% more expensive than Mumbai (ap-south-1).

### Assumptions
- EC2 used 8 hours/day (team working hours), stopped at night
- Light demo load: <1 GB S3 storage, <100 MB CloudWatch logs/day
- CloudFront: ~10,000 requests/day
- SQS: well under the 1 million free-tier limit

### Resource Cost Table

| Resource | Rate (ap-southeast-2) | 15 days (8h/day on) | 30 days (8h/day on) |
|----------|----------------------|---------------------|---------------------|
| EC2 `t3.medium` On-Demand | ~\$0.0564/hr | ~\$6.77 | ~\$13.54 |
| EC2 `t3.small` On-Demand | ~\$0.0282/hr | ~\$3.38 | ~\$6.77 |
| 20 GiB gp3 EBS | ~\$0.1152/GB-mo | ~\$1.15 | ~\$2.30 |
| Elastic IP (while EC2 running) | \$0.00/hr | \$0 | \$0 |
| Elastic IP (while EC2 stopped) | ~\$0.005/hr | ~\$1.44 | ~\$2.88 |
| S3 storage (<1 GB) | \$0.025/GB-mo | <\$0.02 | <\$0.04 |
| S3 PUT/GET requests | \$0.005/1000 PUT | <\$0.05 | <\$0.10 |
| CloudFront (PriceClass_100) | ~\$0.009/10K reqs | <\$0.14 | <\$0.27 |
| CloudFront data transfer | \$0.114/GB | <\$0.57 (5 GB) | <\$1.14 (10 GB) |
| SQS requests | First 1M free | ~\$0 | ~\$0 |
| CloudWatch logs ingestion | \$0.76/GB | <\$0.08 | <\$0.15 |
| CloudWatch logs storage | \$0.033/GB-mo (3-day) | <\$0.01 | <\$0.01 |
| Data transfer EC2→Internet | \$0.114/GB | <\$0.57 (5 GB) | <\$1.14 (10 GB) |

### Totals (t3.medium, 8h/day on)

| Duration | Low estimate | High estimate |
|----------|-------------|---------------|
| 15 days  | ~\$10       | ~\$15         |
| 30 days  | ~\$20       | ~\$30         |

### Totals (t3.small, 8h/day on)

| Duration | Low estimate | High estimate |
|----------|-------------|---------------|
| 15 days  | ~\$7        | ~\$11         |
| 30 days  | ~\$13       | ~\$21         |

> [!NOTE]
> The Elastic IP costs ~\$0.005/hr when EC2 is **stopped**. If EC2 is stopped 16 hours/day, that is ~\$0.08/day → **\$1.20 for 15 days, \$2.40 for 30 days**. This is included in the high estimate above.

### Resources That Continue Charging When EC2 Is Stopped

| Resource | Charges when EC2 stopped? |
|----------|--------------------------|
| EC2 instance | ✅ No compute charge |
| EBS volume | ⚠️ **Yes** — ~\$0.077/day for 20 GiB gp3 |
| Elastic IP | ⚠️ **Yes** — ~\$0.12/day when unattached |
| S3 buckets | ⚠️ Yes, but negligible (<\$0.001/day) |
| CloudWatch logs | ⚠️ Yes if log data was stored |
| CloudFront | ✅ No charge when no requests |
| SQS queues | ✅ No charge when no requests |

---

## 6. Instance Type Recommendation

### t3.medium (4 GiB RAM) — **Recommended for OR-Tools**

The OR-Tools CP-SAT solver for the Dharavi scenario allocates ~2.5–3 GiB RAM under full load. `t3.medium` provides 4 GiB with comfortable headroom for the FastAPI server and worker process.

### t3.small (2 GiB RAM) — Use only for frontend demos

The updated `stack.yml` UserData creates a 2 GiB swap file. With swap, `t3.small` can survive moderate solver runs but:
- Swap-based solving is **5–10× slower** than RAM
- OOM kills are possible during peak optimization
- Not suitable for production or multi-user load

**Use `t3.small` only if:** the backend is fully stopped between demos and no concurrent jobs are expected.

---

## 7. Elastic IP — Cost Risk and Architecture Reasoning

**Why EIP is kept:**

CloudFront uses `!GetAtt Host.PublicDnsName` as the API origin. When an EC2 instance is **stopped and restarted** without an EIP, AWS assigns a new public IP and a new public DNS name. This breaks the CloudFront origin configuration, requiring a CloudFormation stack update to restore API routing.

An EIP provides a stable, persistent public IP. The public DNS name (`ec2-X-X-X-X.ap-southeast-2.compute.amazonaws.com`) based on this EIP does not change across stop/start cycles.

**Cost:**
- \$0.00/hr while EIP is attached to a running instance
- ~\$0.005/hr while EIP is attached to a **stopped** instance
- ~\$0.005/hr while EIP is **unattached**

For 16 hours stopped/day over 15 days: ~\$1.20 total.

**Alternative (if cost is a concern):** Remove the EIP and manually update the CloudFront origin each time EC2 is restarted. Not recommended for a 15–30 day demo window.

---

## 8. GitHub Actions — Workflow Overview

| Workflow | File | Trigger |
|----------|------|---------|
| CI | `.github/workflows/ci.yml` | Push/PR to `main`, `final-merge` |
| Deploy Frontend | `.github/workflows/deploy-frontend.yml` | Push to `main`/`final-merge` on `frontend/**` |
| Deploy Backend | `.github/workflows/deploy-backend.yml` | Push to `main`/`final-merge` on `backend/**`, `infra/**`, or manual dispatch |

**CI workflow includes:**
1. `cfn-lint infra/aws/stack.yml`
2. `node spa-rewrite.test.js`
3. `python test_cloudfront_routing.py`
4. Frontend `npm ci` → `npm test` → `npm run build`
5. Backend `pip install -r requirements.txt` → `pytest backend/tests --ignore=.../test_planning_workflow.py`

**Frontend deploy:** `npm run build` → `aws s3 sync` → CloudFront invalidation

**Backend deploy:** AWS SSM `send-command` to EC2 running `/opt/punarnirman/deploy.sh`, which does `git pull` → `docker compose up -d`. The EC2 instance must be **running** for this to work.

---

## 9. Deployment Sequence

```
1. Configure AWS CLI (ap-southeast-2)
2. Create EC2 key pair
3. Generate origin secret
4. Deploy CloudFormation stack
5. Note stack outputs (DistributionUrl, WebBucketName, DistributionId, InstanceId)
6. Build frontend locally (VITE_API_BASE_URL=/api npm run build)
7. Upload frontend to S3
8. Invalidate CloudFront cache
9. SSH into EC2 → verify Docker Compose is running
10. Test: curl https://<DistributionUrl>/api/health
11. Test: open https://<DistributionUrl>/ in browser
12. Set up GitHub repository secrets
13. Push a commit to test CI workflow
14. Verify deploy-frontend workflow triggers and completes
```

---

## 10. Rollback Procedure

### Frontend Rollback
```bash
# Re-deploy previous frontend build from local dist/
aws s3 sync dist-prev/ s3://<WebBucketName>/ --delete --region ap-southeast-2
aws cloudfront create-invalidation --distribution-id <DistId> --paths "/*"
```

### Backend Rollback
```bash
ssh -i punarnirman-key.pem ec2-user@<EIP>
cd /opt/punarnirman
git checkout <previous-tag-or-commit>
docker compose -f docker-compose.yml -f infra/aws/compose.aws.yml up -d
```

### Full Stack Rollback (CloudFormation)
```bash
# CloudFormation does not automatically roll back stack.yml changes
# Roll back manually by deploying the previous stack.yml commit:
git checkout <prev-commit> -- infra/aws/stack.yml
aws cloudformation deploy \
  --stack-name punarnirman \
  --template-file infra/aws/stack.yml \
  --region ap-southeast-2 \
  --capabilities CAPABILITY_NAMED_IAM \
  [... same parameters ...]
```

---

## 11. Full Cleanup Procedure

> [!CAUTION]
> This permanently deletes all AWS resources and data. There is no undo.

```bash
# 1. Empty S3 buckets (required before CloudFormation can delete them)
aws s3 rm s3://<WebBucketName> --recursive --region ap-southeast-2
aws s3 rm s3://<ResultsBucketName> --recursive --region ap-southeast-2

# 2. Delete the CloudFormation stack
aws cloudformation delete-stack \
  --stack-name punarnirman \
  --region ap-southeast-2 \
  --profile punarnirman

# 3. Wait for deletion
aws cloudformation wait stack-delete-complete \
  --stack-name punarnirman \
  --region ap-southeast-2

# 4. Release Elastic IP if not deleted by stack
aws ec2 release-address --allocation-id <AllocationId> --region ap-southeast-2

# 5. Delete the key pair
aws ec2 delete-key-pair --key-name punarnirman-key --region ap-southeast-2

# 6. Delete CloudWatch log groups (if log retention did not auto-expire)
aws logs delete-log-group --log-group-name /punarnirman --region ap-southeast-2
```

---

## 12. Risks and Limitations

| Risk | Severity | Mitigation |
|------|----------|------------|
| OR-Tools OOM on `t3.small` during peak solve | Medium | Use `t3.medium`; 2 GiB swap added as backup |
| EIP cost if EC2 left stopped for extended periods | Low | ~\$0.005/hr → ~\$3.60/month max |
| `deploy.sh` runs as root on EC2 | Medium | Acceptable for demo; harden for production with dedicated deploy user |
| GitHub Actions static credentials in Secrets | Medium | Migrate to OIDC IAM role for production |
| S3 results deleted after 30 days | Low | Expected for demo; extend `ExpirationInDays` for longer projects |
| `test_planning_workflow.py` takes 90+ minutes | Low | Excluded from CI; run manually with `--timeout` flag for benchmarking |
| CloudFront propagation delay after stack create | Low | Allow 10–15 minutes for global propagation; distribution may show 503 initially |
| `t3.medium` burstable CPU credits | Low | Demo workload should not exhaust credits; monitor `CPUCreditBalance` in CloudWatch |

---

*Generated by PUNARNIRMAN AWS deployment preparation — session 2026-11-30*
