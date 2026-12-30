variable "web_origin" {
  description = "The website's address on Vercel, without a slash at the end"
  type        = string
  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.web_origin))
    error_message = "Use a form like https://eventsphere-abc.vercel.app, without a slash at the end."
  }
}

variable "github_repository" {
  description = "Your repository with its permanent IDs. DEPLOYMENT.md has the command that prints it."
  type        = string
  validation {
    # GitHub sends this form for repositories created after 15 July 2026.
    condition     = can(regex("^[A-Za-z0-9-]+@[0-9]+/[A-Za-z0-9._-]+@[0-9]+$", var.github_repository))
    error_message = "Use the form owner@123/repository@456."
  }
}

variable "alert_email" {
  description = "Receives alerts about failed work and cost"
  type        = string
}

variable "monthly_budget_usd" {
  description = "AWS emails you at 50% and 100% of this. It does not stop anything by itself."
  type        = number
  default     = 15
}

variable "api_host" {
  description = "Leave empty to use the server's IP address. Set a host name if you have one."
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[a-z0-9.-]*$", var.api_host))
    error_message = "Only the host name, without https://."
  }
}
