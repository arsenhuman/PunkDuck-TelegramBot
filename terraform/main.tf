# Provisions a single free-tier EC2 host for PunkDuck.
# Terraform only creates the server; Ansible (ansible/run.sh) installs Docker
# and deploys the bot onto it.

# ---------- Networking (default VPC) ----------

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
  filter {
    name   = "default-for-az"
    values = ["true"]
  }
}

# Not every AZ offers every instance type (t3.micro is missing in some),
# so pick a default subnet in an AZ that has it.
data "aws_ec2_instance_type_offerings" "available" {
  location_type = "availability-zone"
  filter {
    name   = "instance-type"
    values = [var.instance_type]
  }
}

data "aws_subnet" "default" {
  for_each = toset(data.aws_subnets.default.ids)
  id       = each.value
}

locals {
  eligible_subnet_ids = sort([
    for s in data.aws_subnet.default : s.id
    if contains(data.aws_ec2_instance_type_offerings.available.locations, s.availability_zone)
  ])
}

resource "aws_security_group" "bot" {
  name        = "${var.project_name}-sg"
  description = "PunkDuck bot: SSH in from allowed CIDRs, all egress (Telegram/OpenAI long polling)."
  vpc_id      = data.aws_vpc.default.id
}

resource "aws_vpc_security_group_ingress_rule" "ssh" {
  for_each          = toset(var.allowed_ssh_cidrs)
  security_group_id = aws_security_group.bot.id
  description       = "SSH for Ansible"
  cidr_ipv4         = each.value
  from_port         = 22
  to_port           = 22
  ip_protocol       = "tcp"
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.bot.id
  description       = "All outbound"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

# ---------- Instance ----------

# Ubuntu 22.04 LTS (amd64) from Canonical. 22.04 rather than 24.04 because the
# Ansible role uses apt_key and the focal Docker repo.
data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd*/ubuntu-jammy-22.04-amd64-server-*"]
  }
  filter {
    name   = "architecture"
    values = ["x86_64"]
  }
}

resource "aws_key_pair" "deploy" {
  key_name   = "${var.project_name}-deploy"
  public_key = file(pathexpand(var.ssh_public_key_path))
}

resource "aws_instance" "bot" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  subnet_id              = local.eligible_subnet_ids[0]
  vpc_security_group_ids = [aws_security_group.bot.id]
  key_name               = aws_key_pair.deploy.key_name

  associate_public_ip_address = true

  # Stay on baseline CPU so a busy t3 can't run up "unlimited" surplus credit charges.
  credit_specification {
    cpu_credits = "standard"
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.root_volume_size_gb
    encrypted             = true
    delete_on_termination = true
  }

  metadata_options {
    http_tokens   = "required" # IMDSv2 only
    http_endpoint = "enabled"
  }

  user_data = templatefile("${path.module}/user_data.sh.tftpl", {
    swap_size_gb = var.swap_size_gb
  })

  tags = {
    Name = var.project_name
  }

  lifecycle {
    # Newer Ubuntu AMIs shouldn't trigger a rebuild of a running bot (and its Postgres data).
    ignore_changes = [ami, user_data]
  }
}

resource "aws_eip" "bot" {
  count    = var.use_elastic_ip ? 1 : 0
  domain   = "vpc"
  instance = aws_instance.bot.id

  tags = {
    Name = var.project_name
  }
}

# ---------- Cost guard ----------

resource "aws_budgets_budget" "monthly" {
  count        = var.budget_alert_email == "" ? 0 : 1
  name         = "${var.project_name}-monthly"
  budget_type  = "COST"
  limit_amount = "1"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.budget_alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.budget_alert_email]
  }
}
