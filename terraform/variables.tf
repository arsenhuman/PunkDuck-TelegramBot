variable "region" {
  description = "AWS region to deploy into."
  type        = string
  default     = "eu-central-1"
}

variable "project_name" {
  description = "Name prefix for all resources."
  type        = string
  default     = "punkduck"
}

variable "instance_type" {
  description = <<-EOT
    EC2 instance type. Must be x86_64 (the Ansible role installs amd64 Docker packages).
    t3.micro is free-tier eligible in most regions; use t2.micro where t3.micro isn't.
  EOT
  type        = string
  default     = "t3.micro"
}

variable "root_volume_size_gb" {
  description = "Root EBS volume size in GB. Free tier covers up to 30 GB of gp3/gp2."
  type        = number
  default     = 20

  validation {
    condition     = var.root_volume_size_gb >= 8 && var.root_volume_size_gb <= 30
    error_message = "Keep the root volume between 8 and 30 GB to stay inside the free tier."
  }
}

variable "swap_size_gb" {
  description = "Swap file size created on first boot. Free-tier instances have only 1 GB RAM, and `docker build` plus Postgres can exceed that."
  type        = number
  default     = 2
}

variable "ssh_public_key_path" {
  description = "Path to the SSH public key that Ansible will use to log in (matches SSH_KEY_PATH in .env, plus .pub)."
  type        = string
  default     = "~/.ssh/id_rsa.pub"
}

variable "allowed_ssh_cidrs" {
  description = "CIDR blocks allowed to SSH in. Use your own IP, e.g. [\"203.0.113.7/32\"]. The bot uses long polling, so no other inbound ports are opened."
  type        = list(string)

  validation {
    condition     = length(var.allowed_ssh_cidrs) > 0 && alltrue([for c in var.allowed_ssh_cidrs : can(cidrhost(c, 0))])
    error_message = "Provide at least one valid CIDR, e.g. [\"203.0.113.7/32\"]."
  }
}

variable "use_elastic_ip" {
  description = "Attach an Elastic IP so the address survives stop/start. Public IPv4 addresses are billed (~$3.6/month) once the free-tier allowance is used, whether or not they're elastic."
  type        = bool
  default     = true
}

variable "budget_alert_email" {
  description = "If set, creates a $1/month AWS Budget that emails this address when actual or forecasted spend exceeds it. Leave empty to skip."
  type        = string
  default     = ""
}
