# PUNARNIRMAN — AWS Cost Control & Techfest Credit Restrictions

**Context:** IIT Bombay Techfest Student Hackathon  
**Architecture Baseline:** Existing `infra/aws/stack.yml` (Single EC2 Host + S3 + SQS + CloudFront + CloudWatch Logs)  
**Primary Goal:** Demonstrate the complete PUNARNIRMAN AWS workflow within fixed AWS promotional credits while preventing personal or out-of-credit charges.

---

## 1. Mandatory Operational Restrictions

1. **No automatic provisioning:** Never run `aws cloudformation create-stack`, `deploy`, `run-instances`, or any resource-creation CLI command without explicit human approval.
2. **No unapproved billable services:** Do **not** add NAT Gateways, Application Load Balancers (ALBs), AWS WAF, RDS databases, Elasticache, or EKS clusters. Preserve the existing **EC2 + S3 + SQS + CloudFront** architecture.
3. **No paid third-party services:** Use bundled Sentinel-2 imagery and open-source Docker/Nginx/SQLite components only.
4. **No hardcoded secrets:** Never commit AWS access keys, session tokens, or `OriginSecret` values to Git, frontend code, or chat. Use IAM Instance Profile (`HostRole`) on EC2 and local AWS CLI SSO/profiles for deployment.
5. **Local SQLite mode preserved:** Local development and offline fallback (`PUNARNIRMAN_QUEUE_MODE=local`, `PUNARNIRMAN_OBJECT_STORAGE=local`) must remain 100% functional with zero AWS dependencies.

---

## 2. Resource Inventory & Cost-Control Assessment (`infra/aws/stack.yml`)

| Logical ID | Resource Type | Why It Is Required | Required for Demo? | Recurring / Idle Cost? | Cleanup / Stop Behavior | Promotional Credit Coverage (Subject to AWS Terms) |
|---|---|---|---|---|---|---|
| `Host` | `AWS::EC2::Instance` (`t3.medium`, AL2023) | Runs `api` (FastAPI), `worker` (OR-Tools CP-SAT), and `origin` (Nginx) containers | **Yes** | **Yes** (compute billed per second while `running`) | **Stop** instance between rehearsals (`$0` compute while stopped); **Terminate** / delete stack after Techfest | Likely covered for standard On-Demand EC2, subject to credit eligibility & expiration |
| `Host` EBS | 20 GiB `gp3` Encrypted Volume (`/dev/xvda`) | Stores OS, Docker images, and SQLite WAL database (`/var/lib/punarnirman`) | **Yes** | **Yes** (billed per GB-month even while EC2 is stopped) | **Warning:** `DeleteOnTermination: false` in `stack.yml` leaves this volume billing after stack deletion; **must delete manually** | Likely covered, subject to credit eligibility |
| `HostAddress` | `AWS::EC2::EIP` (Public IPv4) | Static public IP/DNS for CloudFront `API` origin | **Yes** | **Yes** (AWS bills public IPv4 hourly even when EC2 is stopped) | Released only when disassociated and deleted with stack | Likely covered, subject to credit eligibility |
| `ResultsBucket` | `AWS::S3::Bucket` (Private, AES256, Versioned) | Stores immutable `plan.json`, `schedule.json`, `verification.json` | **Yes** (for AWS mode) | Minimal (per GB-month stored) | **Warning:** `DeletionPolicy: Retain` keeps bucket after stack deletion; **must empty (including versions) & delete manually** | Likely covered, subject to credit eligibility |
| `WebBucket` | `AWS::S3::Bucket` (Private, AES256) | Hosts built React/Vite static bundle + Dharavi GeoJSON/PNG assets | **Yes** | Minimal (per GB-month stored) | **Warning:** `DeletionPolicy: Retain` keeps bucket after stack deletion; **must empty & delete manually** | Likely covered, subject to credit eligibility |
| `Edge` | `AWS::CloudFront::Distribution` (`PriceClass_100`) | Provides viewer HTTPS and routes `/` -> S3, `/api/*` -> EC2 | **Yes** | Pay-per-use (requests + data transfer out; `$0` when idle) | Deleted on `delete-stack` (disable first if deleting manually) | Likely covered, subject to credit eligibility |
| `JobsQueue` & `DeadLetterQueue` | `AWS::SQS::Queue` | Durable job ID delivery & poison-message isolation | **Yes** (for SQS mode) | Negligible (pay-per-request; 1M req/mo free tier) | Deleted automatically on `delete-stack` | Likely covered, subject to credit eligibility |
| `ApplicationLogs` | `AWS::Logs::LogGroup` (`14` days) | Stores `api`, `worker`, and `origin` container logs | Recommended | Minimal (per GB ingested/stored; 5 GB free tier) | Deleted automatically on `delete-stack` | Likely covered, subject to credit eligibility |
| `HostRole`, `InstanceProfile`, `OriginSecurityGroup`, `WebOriginAccess`, `ApiOriginRequest`, `WebPolicy` | IAM / SG / CloudFront OAC & Policies | Least-privilege execution, CloudFront-only ingress, S3 OAC signing | **Yes** | **No (`$0`)** | Deleted automatically on `delete-stack` | N/A (free) |

> **Important Credit Caveat:** Do not assume AWS promotional credits cover every charge. Credits typically exclude taxes/GST (where applicable), domain registrations, third-party AWS Marketplace fees, and any usage after credits expire or are exhausted.

---

## 3. Estimated Cost Report (Hackathon Window)

*Approximate USD estimates (region-dependent, e.g., `ap-south-1` / `us-east-1`, excluding Free Tier):*

### Scenario A: Cost-Controlled Demo Mode (Recommended)
Run `Host` (`t3.medium`) only during active testing and live Techfest judging (**~12 hours total** across 3 days), stopping the EC2 instance overnight:
- **EC2 Compute (`t3.medium` × 12 hrs):** ~\$0.50 – \$0.55
- **EBS Storage (20 GiB `gp3` × 7 days):** ~\$0.37
- **Public IPv4 / EIP (7 days × 24 hrs):** ~\$0.84
- **S3 + CloudFront + SQS + CloudWatch (demo traffic < 1 GB):** ~\$0.05 – \$0.25
- **Estimated Total (7-day window, stopped when idle):** **~\$1.80 – \$2.00**

### Scenario B: Left Running 24/7 for 1 Month (If Forgotten)
- **EC2 (`t3.medium` × 730 hrs):** ~\$30.37 – \$32.70
- **EBS (20 GiB `gp3`) + EIP:** ~\$5.25
- **S3 / CloudFront / Logs (light traffic):** ~\$0.50 – \$1.50
- **Estimated Total (1 month 24/7):** **~\$36 – \$40/month**

### Why Expensive Services Are Excluded
Adding an ALB (~\$16–\$22/mo), NAT Gateway (~\$32/mo), or AWS WAF (~\$5+/mo) would add **\$53+/month** in fixed hourly charges with no benefit for a single-host hackathon demo.

---

## 4. Pre-Deployment Checklist (Requires Explicit Human Approval)

Before running any AWS deployment:
- [ ] **Explicit Approval:** Team lead / account owner approves stack creation and credit usage.
- [ ] **Billing Alarm Set:** AWS Billing / Budgets alert configured in the AWS Console (e.g., threshold at \$5 and \$10, and 80% of Techfest credit balance).
- [ ] **Local Smoke Check Passed:** `python scripts/dev.py --check` and backend tests pass locally in SQLite mode first.
- [ ] **Template Validated (Dry-Run):** Run `aws cloudformation validate-template --template-body file://infra/aws/stack.yml` (read-only, free).
- [ ] **Parameters Verified:** Confirm `VpcId`, `PublicSubnetId`, `CloudFrontOriginPrefixListId` (`com.amazonaws.global.cloudfront.origin-facing`), and a freshly generated 32–128 char alphanumeric `OriginSecret`.
- [ ] **Frontend Built:** `npm ci && npm run build` in `frontend/` with `VITE_API_BASE_URL` unset (same-origin CloudFront routing).
- [ ] **Review Change Set:** Inspect CloudFormation Change Set before executing.

---

## 5. Post-Demo Cleanup Checklist (Mandatory After Techfest)

To guarantee **\$0.00 ongoing charges** after judging:
1. [ ] **Empty S3 Buckets:** Delete all objects and object versions in `ResultsBucket` (versioned!) and `WebBucket`.
2. [ ] **Delete S3 Buckets:** Manually delete `ResultsBucket` and `WebBucket` (they have `DeletionPolicy: Retain`).
3. [ ] **Record EBS Volume ID:** Note the `/dev/xvda` Volume ID attached to `Host` before deleting the stack.
4. [ ] **Delete CloudFormation Stack:** Run `aws cloudformation delete-stack --stack-name <stack-name>` and wait for `DELETE_COMPLETE`.
5. [ ] **Delete Retained EBS Volume:** Because `DeleteOnTermination: false`, verify the 20 GiB `gp3` volume is `available` and delete it in EC2 -> Volumes.
6. [ ] **Verify Zero Remaining Resources:** Confirm 0 running/stopped EC2 instances, 0 Elastic IPs, 0 EBS volumes, 0 S3 buckets, 0 CloudFront distributions, and 0 SQS queues in the target region.

---

## 6. Required IAM Permissions (Deployer vs. Runtime)

### A. Runtime Permissions (Already Scoped in `HostRole` in `stack.yml`)
- `AmazonSSMManagedInstanceCore` (for Session Manager access without SSH)
- `sqs:SendMessage`, `sqs:ReceiveMessage`, `sqs:DeleteMessage` on `JobsQueue`
- `s3:GetObject`, `s3:PutObject` on `${ResultsBucket.Arn}/backend/*`
- `logs:CreateLogStream`, `logs:PutLogEvents` on `ApplicationLogs`

### B. Deployer Permissions (Human/CLI Profile for Setup & Teardown Only)
Keep separate from runtime; never embed on EC2:
- `cloudformation:*` (stack validation, change sets, create/delete)
- `ec2:*` (describe VPC/subnet/prefix-list, manage instance/EIP/SG/EBS)
- `s3:*` (sync `frontend/dist/` to `WebBucket`, empty & delete buckets on cleanup)
- `sqs:*`, `logs:*`, `cloudfront:*`, `ssm:GetParameter`
- `iam:CreateRole`, `iam:DeleteRole`, `iam:PutRolePolicy`, `iam:AttachRolePolicy`, `iam:PassRole`, `iam:CreateInstanceProfile`, `iam:AddRoleToInstanceProfile` (for `CAPABILITY_IAM`)
