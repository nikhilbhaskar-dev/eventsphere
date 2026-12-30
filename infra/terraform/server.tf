# One small server that runs the API and Caddy (HTTPS) in Docker.

data "aws_vpc" "default" {
  default = true
}

data "aws_ssm_parameter" "amazon_linux" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

# No SSH. You open a terminal through AWS Session Manager instead.
resource "aws_security_group" "api" {
  name        = "${local.name}-api"
  description = "Web traffic in, everything out"
  vpc_id      = data.aws_vpc.default.id
}

resource "aws_vpc_security_group_ingress_rule" "web" {
  for_each          = toset(["80", "443"]) # 80 is only for certificates and redirects
  security_group_id = aws_security_group.api.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = each.value
  to_port           = each.value
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.api.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_instance" "api" {
  ami                         = data.aws_ssm_parameter.amazon_linux.insecure_value
  instance_type               = "t4g.micro"
  vpc_security_group_ids      = [aws_security_group.api.id]
  iam_instance_profile        = aws_iam_instance_profile.api.name
  associate_public_ip_address = true
  tags                        = { Name = "${local.name}-api" }

  user_data = <<-EOF
    #!/bin/bash
    set -e
    dnf install -y docker
    systemctl enable --now docker
  EOF

  credit_specification {
    cpu_credits = "standard" # slows down under long load instead of charging more
  }
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 2 # containers are one step further away
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 10
    encrypted   = true
  }
  lifecycle {
    ignore_changes = [ami] # a new Amazon Linux must not replace the server by surprise
  }
}

# Keeps the same address if the server restarts. The certificate belongs to it.
resource "aws_eip" "api" {
  domain = "vpc"
}

resource "aws_eip_association" "api" {
  instance_id   = aws_instance.api.id
  allocation_id = aws_eip.api.id
}

resource "aws_ecr_repository" "api" {
  name                 = "${local.name}-api"
  image_tag_mutability = "IMMUTABLE" # a commit always means the same image
  force_delete         = true
}

resource "aws_ecr_lifecycle_policy" "api" {
  repository = aws_ecr_repository.api.name
  policy = jsonencode({ rules = [{
    rulePriority = 1
    selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 5 }
    action       = { type = "expire" }
  }] })
}

# The only thing GitHub can run on the server.
resource "aws_ssm_document" "deploy" {
  name            = "${local.name}-deploy"
  document_type   = "Command"
  document_format = "JSON"
  content = jsonencode({
    schemaVersion = "2.2"
    description   = "Starts one version of the EventSphere API"
    parameters = {
      commit = { type = "String", allowedPattern = "^[0-9a-f]{40}$" }
    }
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "deploy"
      inputs = {
        timeoutSeconds = "300"
        runCommand = split("\n", templatefile("${path.module}/deploy.sh.tftpl", {
          repository   = aws_ecr_repository.api.repository_url
          region       = local.region
          caddyfile    = templatefile("${path.module}/Caddyfile.tftpl", { api_host = local.api_host })
          web_origin   = var.web_origin
          secrets_path = local.secrets_path
          queue_url    = aws_sqs_queue.main.url
          bucket       = aws_s3_bucket.tickets.bucket
        }))
      }
    }]
  })
}

data "aws_iam_policy_document" "assume_ec2" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "${local.name}-api"
  assume_role_policy = data.aws_iam_policy_document.assume_ec2.json
}

resource "aws_iam_instance_profile" "api" {
  name = "${local.name}-api"
  role = aws_iam_role.api.name
}

resource "aws_iam_role_policy_attachment" "api_session_manager" {
  role       = aws_iam_role.api.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "api" {
  statement {
    actions   = ["ssm:GetParametersByPath"]
    resources = local.secrets_arns
  }
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.main.arn]
  }
  statement {
    actions   = ["s3:GetObject"] # signed download links carry this permission
    resources = ["${aws_s3_bucket.tickets.arn}/*"]
  }
  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"] # AWS allows no narrower choice
  }
  statement {
    actions   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"]
    resources = [aws_ecr_repository.api.arn]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "api"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api.json
}
