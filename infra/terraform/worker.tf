# Background work: a queue, and two Lambda functions with the same code.

resource "aws_sqs_queue" "dead" {
  name                      = "${local.name}-dead"
  message_retention_seconds = 14 * 24 * 60 * 60
}

resource "aws_sqs_queue" "main" {
  name                       = local.name
  visibility_timeout_seconds = 180 # AWS advises 6 times the worker's timeout
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead.arn
    maxReceiveCount     = 5
  })
}

# Terraform creates the functions, GitHub puts the real code in. Until then they
# fail on purpose, so no message can be lost by "succeeding" without doing anything.
data "archive_file" "placeholder" {
  type        = "zip"
  output_path = "${path.module}/.terraform/placeholder.zip"
  source {
    filename = "apps/worker/src/lambda.mjs"
    content  = "throw new Error('Not deployed yet');"
  }
}

locals {
  functions = {
    worker      = { handler = "onMessages", timeout = 30 }
    maintenance = { handler = "onSchedule", timeout = 120 }
  }
}

resource "aws_cloudwatch_log_group" "worker" {
  for_each          = local.functions
  name              = "/aws/lambda/${local.name}-${each.key}"
  retention_in_days = 14
}

resource "aws_lambda_function" "worker" {
  for_each      = local.functions
  function_name = "${local.name}-${each.key}"
  role          = aws_iam_role.worker.arn
  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "apps/worker/src/lambda.${each.value.handler}"
  timeout       = each.value.timeout
  memory_size   = 512
  filename      = data.archive_file.placeholder.output_path

  environment {
    variables = {
      NODE_ENV         = "production"
      SECRETS_PATH     = local.secrets_path
      WEB_ORIGIN       = var.web_origin
      QUEUE_URL        = aws_sqs_queue.main.url
      TICKETS_BUCKET   = aws_s3_bucket.tickets.bucket
      PAYMENT_PROVIDER = "razorpay"
    }
  }
  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }
  depends_on = [aws_cloudwatch_log_group.worker, aws_iam_role_policy.worker]
}

resource "aws_lambda_event_source_mapping" "queue" {
  event_source_arn        = aws_sqs_queue.main.arn
  function_name           = aws_lambda_function.worker["worker"].arn
  batch_size              = 5
  function_response_types = ["ReportBatchItemFailures"] # only the failed messages come back
  scaling_config {
    maximum_concurrency = 2 # protects the database from too many connections
  }
}

# Every 30 minutes, not more often: each run wakes Neon, and its free hours are limited.
resource "aws_cloudwatch_event_rule" "maintenance" {
  name                = "${local.name}-maintenance"
  schedule_expression = "rate(30 minutes)"
}

resource "aws_cloudwatch_event_target" "maintenance" {
  rule = aws_cloudwatch_event_rule.maintenance.name
  arn  = aws_lambda_function.worker["maintenance"].arn
}

resource "aws_lambda_permission" "maintenance" {
  function_name = aws_lambda_function.worker["maintenance"].function_name
  action        = "lambda:InvokeFunction"
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.maintenance.arn
}

data "aws_iam_policy_document" "assume_lambda" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "worker" {
  name               = "${local.name}-worker"
  assume_role_policy = data.aws_iam_policy_document.assume_lambda.json
}

data "aws_iam_policy_document" "worker" {
  statement {
    actions   = ["ssm:GetParametersByPath"]
    resources = local.secrets_arns
  }
  statement {
    actions   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:SendMessage"]
    resources = [aws_sqs_queue.main.arn]
  }
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.tickets.arn}/*"]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = [for g in aws_cloudwatch_log_group.worker : "${g.arn}:*"]
  }
}

resource "aws_iam_role_policy" "worker" {
  name   = "worker"
  role   = aws_iam_role.worker.id
  policy = data.aws_iam_policy_document.worker.json
}
