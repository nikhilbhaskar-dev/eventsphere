output "api_origin" {
  description = "Vercel's API_ORIGIN"
  value       = "https://${local.api_host}"
}
output "deploy_role" {
  description = "GitHub's AWS_DEPLOY_ROLE"
  value       = aws_iam_role.deploy.arn
}
output "instance_id" {
  description = "GitHub's INSTANCE_ID"
  value       = aws_instance.api.id
}
