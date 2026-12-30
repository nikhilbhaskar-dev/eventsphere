terraform {
  required_version = ">= 1.11"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.75" }
    archive = { source = "hashicorp/archive", version = "~> 2.8" }
  }
  # The state stays on your computer (ignored by git). It holds no passwords.
}

provider "aws" {
  region = "ap-southeast-1" # Singapore, close to Neon and Upstash
  default_tags {
    tags = { Project = "eventsphere" }
  }
}

data "aws_caller_identity" "me" {}
data "aws_region" "here" {}

locals {
  name         = "eventsphere"
  account      = data.aws_caller_identity.me.account_id
  region       = data.aws_region.here.region
  secrets_path = "/eventsphere/prod"
  secrets_arns = [for end in ["", "/*"] : "arn:aws:ssm:${local.region}:${local.account}:parameter${local.secrets_path}${end}"]
  api_host     = var.api_host != "" ? var.api_host : aws_eip.api.public_ip
}

# Ticket PDFs. Nobody can read them without a signed link from the API.
resource "aws_s3_bucket" "tickets" {
  bucket        = "${local.name}-tickets-${local.account}"
  force_destroy = true # `terraform destroy` also deletes the PDFs
}

resource "aws_s3_bucket_public_access_block" "tickets" {
  bucket                  = aws_s3_bucket.tickets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
