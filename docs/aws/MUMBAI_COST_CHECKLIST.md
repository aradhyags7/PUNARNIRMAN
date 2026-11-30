# PUNARNIRMAN — Mumbai Region (ap-south-1) AWS Cost Checklist

> **IIT Bombay Techfest Hackathon — Promotional Credit Awareness Document**
>
> This document lists every AWS resource that the CloudFormation stack (`infra/aws/stack.yml`) provisions, its unit price in `ap-south-1`, whether it incurs charges while EC2 is stopped, and cleanup priority.
>
> ⚠️ **Do NOT assume AWS Free Tier applies.** Techfest promotional credits are separate from the 12-month AWS Free Tier. The team may or may not qualify for Free Tier on a new account — verify before relying on it.

---

## 1. Resource-by-Resource Cost Table (ap-south-1, Nov 2026)

| # | Resource | CloudFormation Logical ID | Billing Unit | Approx. Unit Price | Charges When EC2 Stopped? | Credit-Eligible? |
|---|---|---|---|---|---|---|
| 1 | EC2 `t3.medium` On-Demand | `BackendInstance` | per vCPU-hour | ~$0.0472/hr | ❌ No — compute halts | ✅ Yes |
| 2 | 20 GiB `gp3` EBS root volume | (attached to `BackendInstance`) | per GB-month | ~$0.0960/GB-mo ≈ **$1.92/mo** | ⚠️ **YES — billed even when stopped** | ✅ Yes |
| 3 | Elastic IP (public IPv4) | `ElasticIP` | per hour | $0.005/hr when EC2 running; **$0.005/hr when unattached/stopped** | ⚠️ **YES — if EC2 is stopped** | ✅ Yes |
| 4 | S3 bucket — results | `ResultsBucket` | per GB-month stored + per-request | $0.025/GB-mo; PUT $0.005/1K; GET $0.0004/1K | ⚠️ **YES — storage billed continuously** | ✅ Yes |
| 5 | S3 bucket — static site | `FrontendBucket` | per GB-month stored + per-request | Same as above; demo site is <10 MB | ⚠️ **YES** (negligible) | ✅ Yes |
| 6 | CloudFront distribution | `Distribution` | per GB transferred out + per HTTP request | $0.085–$0.170/GB (first 1 TB/mo); $0.0075/10K HTTPS requests | ❌ No — pay-per-request | ✅ Yes |
| 7 | SQS standard queue | `JobQueue` | per million requests | $0.40/million (first 1M/mo free tier) | ❌ No — pay-per-request | ✅ Yes (1M free) |
| 8 | CloudWatch Log Group (backend) | `BackendLogGroup` | per GB ingested + per GB stored | $0.57/GB ingested; $0.03/GB stored (retention=14d, then auto-deleted) | ❌ No — per-event billing | ✅ Yes |
| 9 | CloudWatch Log Group (nginx) | `NginxLogGroup` | same as above | Same as above | ❌ No | ✅ Yes |
| 10 | IAM Role | `HostRole` | Free | $0 | — | — |
| 11 | IAM Instance Profile | `HostProfile` | Free | $0 | — | — |
| 12 | EC2 Security Group | `BackendSG` | Free | $0 | — | — |
| 13 | CloudFront OAC | `S3OAC` | Free | $0 | — | — |

---

## 2. Monthly Cost Estimate — Demo Scenario

> **Assumption:** EC2 runs 8 hours/day during Techfest (3-day demo), then is **stopped** (not terminated). Moderate CloudFront traffic during demo.

| Phase | Resource | Est. Cost |
|---|---|---|
| Demo (3 days × 8 hrs) | EC2 `t3.medium` compute | 24 hrs × $0.0472 ≈ **$1.13** |
| Continuous (1 month) | 20 GiB gp3 EBS | **$1.92/mo** |
| Continuous (1 month) | Elastic IP while EC2 stopped | ~720 hrs × $0.005 ≈ **$3.60/mo** |
| Continuous | S3 storage (< 1 GB demo data) | < $0.03/mo |
| Demo traffic | CloudFront (~1 GB transfer) | ~$0.085 |
| Demo traffic | SQS (< 1 M requests) | ~$0 (within free tier) |
| Demo traffic | CloudWatch Logs (< 100 MB) | < $0.06 |
| **Total demo period** | | **~$6.80 for demo + 1 mo idle** |

> 💡 **Biggest post-demo cost:** Elastic IP ($3.60/mo) + EBS ($1.92/mo) = **$5.52/mo even with EC2 off**. Release the EIP and delete/snapshot the EBS volume after Techfest.

---

## 3. Resources That Bill Even When EC2 Is Stopped

| Resource | Charge | Action to Stop Billing |
|---|---|---|
| gp3 EBS volume | ~$1.92/mo | Create a snapshot, then delete the volume |
| Elastic IP | $0.005/hr (~$3.60/mo) | Release (disassociate) the EIP |
| S3 buckets | Based on stored objects | Delete objects; buckets themselves are free if empty |

> ⚠️ **`DeletionPolicy: Retain`** is set on both S3 buckets in `stack.yml`. This means `aws cloudformation delete-stack` will NOT delete the buckets. You must manually delete bucket contents and the buckets themselves.

---

## 4. Resources NOT Covered by Promotional Credits (verify with AWS)

The following may be billed separately or not covered by all credit types:

| Item | Note |
|---|---|
| **GST / Indian taxes** | AWS India applies 18% GST on bills. Promotional credits typically do NOT cover taxes. Actual charges will be invoiced. |
| **Data transfer out to internet** | CloudFront data transfer is covered by credits, but verify your specific credit type. |
| **t3 On-Demand vs Savings Plans** | Credits cover On-Demand; not applicable to Reserved Instances or Savings Plans. |

---

## 5. Deployment Checklist (Before Deploying)

- [ ] Confirm promotional credit balance is sufficient (at least $20 buffer recommended)
- [ ] Confirm credit expiry date is after Techfest demonstration date
- [ ] Set up an AWS Budget alert (threshold: 80% of credit balance)
- [ ] Confirm the team AWS account is correctly linked to the Techfest credit grant
- [ ] Verify which services are excluded from the credit grant
- [ ] Run `aws configure` and verify region is set to `ap-south-1`
- [ ] Confirm EC2 key pair exists in `ap-south-1` before deploying CloudFormation

---

## 6. Post-Demo Cleanup Checklist

Run these **in order** after the Techfest demo to avoid ongoing charges:

```bash
# Step 1 — Stop EC2 immediately after demo
aws ec2 stop-instances --instance-ids <BackendInstance-id> --region ap-south-1

# Step 2 — Release the Elastic IP (stops $0.005/hr charge)
aws ec2 release-address --allocation-id <EIP-alloc-id> --region ap-south-1

# Step 3 — Snapshot the EBS volume (optional but recommended)
aws ec2 create-snapshot --volume-id <vol-id> --description "PUNARNIRMAN Techfest backup" --region ap-south-1

# Step 4 — Empty both S3 buckets (required before stack deletion)
aws s3 rm s3://<ResultsBucketName> --recursive
aws s3 rm s3://<FrontendBucketName> --recursive

# Step 5 — Delete the CloudFormation stack (EBS and EIP are terminated; S3 buckets remain due to DeletionPolicy: Retain)
aws cloudformation delete-stack --stack-name punarnirman --region ap-south-1

# Step 6 — Manually delete retained S3 buckets
aws s3api delete-bucket --bucket <ResultsBucketName> --region ap-south-1
aws s3api delete-bucket --bucket <FrontendBucketName> --region ap-south-1

# Step 7 — Verify CloudWatch log groups are deleted (stack deletion should handle these)
aws logs describe-log-groups --log-group-name-prefix /punarnirman --region ap-south-1
```

---

## 7. Cost Monitoring Setup (Recommended)

Create a billing alert before first deployment:

```bash
# Set a budget alert at $15 (adjust to your credit amount)
aws budgets create-budget \
  --account-id <AWS_ACCOUNT_ID> \
  --budget '{
    "BudgetName": "PUNARNIRMAN-Techfest",
    "BudgetLimit": {"Amount": "15", "Unit": "USD"},
    "TimeUnit": "MONTHLY",
    "BudgetType": "COST"
  }' \
  --notifications-with-subscribers '[{
    "Notification": {
      "NotificationType": "ACTUAL",
      "ComparisonOperator": "GREATER_THAN",
      "Threshold": 80
    },
    "Subscribers": [{
      "SubscriptionType": "EMAIL",
      "Address": "your-team-email@example.com"
    }]
  }]'
```

---

*Last updated: 2026-11-30 | Region: ap-south-1 (Mumbai) | Prices may vary; verify at [aws.amazon.com/pricing](https://aws.amazon.com/pricing)*
