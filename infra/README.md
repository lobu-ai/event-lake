# Create Event Lake storage on AWS

[CloudFormation template](s3-tables.yaml) · [Use an existing table](../S3.md) · [Run locally](../README.md#try-the-lobu-project)

The stack creates one Amazon S3 **table bucket**, the `analytics` namespace, an unpartitioned Iceberg table called `events` and two IAM managed policies. The six columns match [the collector](../s3sink.py). Your machine runs Lobu, capture and DuckDB. The stack creates no compute, public endpoint, IAM credentials or Glue integration.

Use a fresh checkout with synthetic traffic for the first run. Each stack serves one trusted project. The archive includes original identifiers and JSON properties. The reader can see the entire table.

**Billing** starts with AWS usage. [S3 Tables pricing](https://aws.amazon.com/s3/pricing/) includes PutRows ingestion by uncompressed data volume, storage, requests, object monitoring and maintenance. Scans can also incur data transfer costs. Deleting the stack retains the data and can leave ongoing charges.

## 1. Check the template offline

Run from the repository root. Use a separate validation environment if desired. These checks make no AWS calls. They validate the template and writer contract. A live AWS deployment remains unverified.

```sh
python -m pip install cfn-lint==1.64.0 boto3==1.45.10
cfn-lint -r us-east-2 eu-west-2 -t infra/s3-tables.yaml
python -m unittest -v infra.test_stack test_s3sink
```

## 2. Deploy in a sandbox

Choose a region listed under **Considerations and limitations** in [Setting up PutRows](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-putrows-setting-up.html). Ohio (`us-east-2`) and London (`eu-west-2`) are examples. Check PutRows availability even if S3 Tables itself is available. Use a recent AWS CLI v2.

Provide two **existing IAM role names** in the deployment account. Each must have its own trust policy and a matching local AWS profile. Replace the example names and profiles below. Choose distinct roles. IAM role names are case-insensitive. The deployment identity needs permission to provision S3 Tables resources, create managed policies and attach them to these roles. Creating a table with a schema requires `s3tables:PutTableData` as well as `s3tables:CreateTable`.

| Role | Access granted by this stack |
|---|---|
| Writer | The four [PutRows permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-putrows-setting-up.html) on this table. These include data reads and metadata commits. |
| Reader | [Iceberg REST](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-integrating-open-source.html) discovery within this dedicated bucket and read access to this one table. |

These permissions add to existing grants. Check that the reader role has no other write access. The template uses default S3-managed encryption. Customer-managed KMS keys need additional grants. Neither runtime policy includes `GetChannel` or permission to delete the table.

The following command creates or updates resources. Check the caller and use a fresh stack name. Add `--no-execute-changeset` to preview changes without executing them. To manage attachments separately, omit the role parameters on creation and use the `WriterPolicyArn` and `ReaderPolicyArn` outputs.

```sh
export AWS_REGION=us-east-2
STACK=event-lake-sandbox
DEPLOYER=my-deployer
aws --profile "$DEPLOYER" sts get-caller-identity

aws --profile "$DEPLOYER" cloudformation deploy \
  --region "$AWS_REGION" --stack-name "$STACK" \
  --template-file infra/s3-tables.yaml --capabilities CAPABILITY_IAM \
  --parameter-overrides WriterRoleName=EventLakeWriter ReaderRoleName=EventLakeReader

aws --profile "$DEPLOYER" cloudformation describe-stacks \
  --region "$AWS_REGION" --stack-name "$STACK" \
  --query 'Stacks[0].Outputs' --output table
```

## 3. Connect the project

Finish the [local setup](../README.md#try-the-lobu-project) through `npm run setup`. Keep the Python environment active. Start from a shell without exported AWS keys or session tokens. They can override profile selection. DuckDB expects a named reader section in `~/.aws/config`. A credentials file alone can fail profile validation. For example, in addition to the role or credential configuration for your reader, include its region in that section.

```ini
[profile my-event-lake-reader]
region = us-east-2
```

In the same shell as step 2, replace both example profile names with the profiles for your roles. Use the region you selected in step 2 throughout.

```sh
python -m pip install boto3==1.45.10 -r requirements-iceberg.txt
export AWS_PROFILE=my-event-lake-writer
export EVENTLAKE_READER_PROFILE=my-event-lake-reader

event_lake_output() {
  aws --profile "$DEPLOYER" cloudformation describe-stacks \
    --stack-name "$STACK" --region "$AWS_REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
EVENTLAKE_TABLE_ARN=$(event_lake_output TableArn)
EVENTLAKE_BUCKET_ARN=$(event_lake_output TableBucketArn)
export EVENTLAKE_TABLE_ARN EVENTLAKE_BUCKET_ARN
export EVENTLAKE_NAMESPACE=analytics EVENTLAKE_TABLE_NAME=events

aws --profile "$EVENTLAKE_READER_PROFILE" s3tables get-table \
  --region "$AWS_REGION" --table-bucket-arn "$EVENTLAKE_BUCKET_ARN" \
  --namespace "$EVENTLAKE_NAMESPACE" --name "$EVENTLAKE_TABLE_NAME" \
  --query tableARN --output text
```

Confirm the returned ARN matches **TableArn** from step 2 before starting. The writer takes that table ARN. The reader takes **TableBucketArn** as the warehouse and finds the table by namespace and name. The two ARNs are different. Keep credentials on the server.

```sh
npm start
```

Use persistent mode. `npm run demo` ignores the AWS destination. Only new captures enter the outbound queue. Keep the local database tied to its original table.

## 4. Verify a synthetic write

In another terminal, send one event to the local collector. This example assumes the default local development token.

```sh
curl -fsS http://127.0.0.1:8790/i/v0/e/ \
  -H 'Content-Type: application/json' \
  -d '{"api_key":"phc_demo_eventlake","uuid":"fd4f4722-a76c-4d2d-9a4b-39af73f98647","event":"signup","distinct_id":"test-1","properties":{"channel":"search","plan":"trial","$session_id":"setup"}}'
```

Success means SQLite has the event. Let the queue drain. [PutRows](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-tables-putrows.html) buffers rows before committing a snapshot and targets visibility within a minute. In a terminal with the same environment as step 3, run the reader directly. These queries can scan the full table.

```sh
python -m iceberg_reader
```

For a fresh table with no other producers, expect one row and its receipt timestamp. To verify the specific event, use the same DuckDB connection code. A repeat of the same UUID is a retry. An ambiguous AWS timeout can produce multiple physical rows, so check for at least one matching row.

```sh
python - <<'PY'
from iceberg_reader import open_source

with open_source() as db:
    copies, = db.execute(
        "SELECT count(*) FROM lake_source WHERE event_id = ? AND event_name = ?",
        ["fd4f4722-a76c-4d2d-9a4b-39af73f98647", "signup"],
    ).fetchone()
if not copies:
    raise SystemExit("Test event absent. Check the queue, wait for a snapshot and retry.")
print(f"Verified signup in Iceberg ({copies} physical rows)")
PY
```

## 5. Retire the sandbox

Stop producers, confirm delivery and visibility, then stop the collector. Record the stack outputs. If you attached either policy outside CloudFormation, detach those manual attachments first. Check for other users of the resources before proceeding.

```sh
aws --profile "$DEPLOYER" cloudformation delete-stack \
  --stack-name "$STACK" --region "$AWS_REGION"
aws --profile "$DEPLOYER" cloudformation wait stack-delete-complete \
  --stack-name "$STACK" --region "$AWS_REGION"
```

CloudFormation removes the managed policies and their stack-managed attachments. The bucket, namespace and table use [RetainExceptOnCreate](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html) and [UpdateReplacePolicy Retain](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-updatereplacepolicy.html). Rollback of their initial creation can remove them. Normal stack deletion or replacement keeps them, including billable data. Schema changes can trigger replacement, so review change sets before updating. A new stack gets a new bucket.

To finish a disposable test, match the retained resource ARNs to your recorded outputs. Once you have confirmed that the data may be permanently discarded, delete the table, the empty namespace and then the empty table bucket in the S3 Tables console. Check for retained resources from earlier replacements and any separate query results. Your local `.lake/` directory remains on disk.
