# PUNARNIRMAN backend and AWS build

Run the API and worker on one EC2 host. Their SQLite database is shared on the host's encrypted EBS volume. The local mode polls SQLite directly. In SQS mode the worker publishes each durable queued request and consumes its delivery. The queue carries a job ID only. The solver and verifier read the same immutable scenario snapshot from SQLite. Results go to private S3, with result digests and job state recorded in SQLite.

## Local development

From the repository root with Python 3.11:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest backend/tests
```

Use two terminals from the repository root:

```powershell
.\.venv\Scripts\python.exe -m uvicorn --app-dir backend app.main:app --host 127.0.0.1 --port 8000
```

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m app.workers.worker
```

Alternatively, start both processes with `docker compose up --build`. The default catalog contains the synthetic financial fixture and both scalability fixtures. No AWS credentials are required. Run `python scripts/smoke_backend.py http://127.0.0.1:8000` to submit and replan the small fixture through HTTP.

## Plan API

Routes use `/api/v1`. Requests may override capital, crews, starter housing, and horizon independently. A supplied starter-housing object replaces the three category counts together. The base scenario remains immutable. The API accepts `cost` and `time` from the existing frontend client and stores their canonical presets, `economic` and `accelerated`.

| Method | Route | Result |
|---|---|---|
| GET | `/health` | API health and configured queue mode |
| GET | `/scenarios`, `/scenarios/{id}`, `/scenarios/{id}/assets` | Catalog, validated scenario, and its published asset URLs |
| POST | `/optimize` | HTTP 202 and a job ID |
| GET | `/jobs/{id}` | Job and solver status |
| GET | `/jobs/{id}/result` | Verified plan, or the solver outcome and diagnostics |
| GET | `/plans/{id}`, `/plans/{id}/verification` | Immutable plan and independent replay |
| POST | `/plans/{id}/replan` | HTTP 202 for a cost shock on a verified original |
| GET | `/benchmarks` | Published benchmark run |

Send an optional `Idempotency-Key` with either POST to safely recover a submission after a network error. Optimization outcomes such as `INFEASIBLE` and `UNKNOWN` complete the job successfully and carry no plan. The API returns a public plan only after the verifier accepts it. For replans the worker loads the persisted disruption and original schedule. The verifier checks frozen commitments and reconstructs shocked expenditures independently. Period states include the terminal period, so cash received and construction completed exactly at the horizon appear in the plan.

Set `PUNARNIRMAN_SCENARIOS_DIR` to a directory of validated scenario JSON files to publish a different catalog. If map data is available, mount approved files at `PUNARNIRMAN_ASSETS_DIR/<scenario_id>/`. The API lists only allowlisted files that exist. A Dharavi scenario and its corresponding assets must be supplied by the geospatial integration.

## AWS deployment

Deployment artifacts are ready for an approved AWS account. The stack uses viewer HTTPS and a CloudFront-restricted HTTP origin for the synthetic/public-data demo. The origin security group accepts the region's CloudFront origin-facing prefix list, and Nginx requires a random origin header from the distribution. The origin hop is HTTP. The static S3 origin uses signed CloudFront requests. S3 results stay private, and the EC2 role is scoped to the application queue, result prefix, and log group. [CloudFront S3 origin access](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html) · [CloudFront custom origin headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/adding-custom-headers.html)

1. Confirm AWS credentials, region, budget, a public subnet with public DNS and Internet access, and the `com.amazonaws.global.cloudfront.origin-facing` prefix list ID. Validate `infra/aws/stack.yml` with `cfn-lint` and `aws cloudformation validate-template --template-body file://infra/aws/stack.yml`. Use a reviewed CloudFormation change set with `CAPABILITY_IAM` and a random alphanumeric `OriginSecret`.
2. Connect to the EC2 instance through Session Manager. Install Docker with Compose v2 and copy the reviewed backend revision to the host.
3. In an untracked, access-restricted `.env`, set `AWS_DEFAULT_REGION`, `PUNARNIRMAN_QUEUE_MODE=sqs`, `PUNARNIRMAN_SQS_QUEUE_URL`, `PUNARNIRMAN_OBJECT_STORAGE=s3`, `PUNARNIRMAN_S3_BUCKET`, `PUNARNIRMAN_LOG_GROUP` and `PUNARNIRMAN_ORIGIN_SECRET`. Use the stack outputs and the same origin secret. The instance role handles AWS credentials.
4. Run `docker compose -f docker-compose.yml -f infra/aws/compose.aws.yml up -d --build`. Keep the project and its named state volume on the same EC2 host. Confirm the API and worker log streams in CloudWatch.
5. When the integrated frontend build is available, publish its static files to the stack's web bucket with the API set to the same origin. Use the static assets from the approved geospatial release. Verify the CloudFront URL from another network with `python scripts/smoke_backend.py https://<distribution-domain>`.

The worker uses the SQLite request as a durable outbox, recovers expired leases, and limits retries. SQS deliveries are acknowledged after a durable outcome or retry has been recorded. Duplicate deliveries cannot overwrite a completed result. The stack includes a dead-letter queue and bounded log retention. [SQS standard queue delivery](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html) · [SQS visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html)

Before replacing the instance, back up the SQLite database and record the state volume location. On teardown, review the retained buckets and EBS volume separately. The stack retains them intentionally.
