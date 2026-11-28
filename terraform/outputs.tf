output "public_ip" {
  description = "Public IP of the bot server. Put it in .env as SERVER_IP."
  value       = var.use_elastic_ip ? aws_eip.bot[0].public_ip : aws_instance.bot.public_ip
}

output "instance_id" {
  value = aws_instance.bot.id
}

output "ami" {
  description = "Ubuntu AMI the instance was launched from."
  value       = "${data.aws_ami.ubuntu.name} (${data.aws_ami.ubuntu.id})"
}

output "ssh_command" {
  value = "ssh -i ${trimsuffix(var.ssh_public_key_path, ".pub")} ubuntu@${var.use_elastic_ip ? aws_eip.bot[0].public_ip : aws_instance.bot.public_ip}"
}

output "next_steps" {
  value = <<-EOT
    1. In .env set:  SERVER_IP=${var.use_elastic_ip ? aws_eip.bot[0].public_ip : aws_instance.bot.public_ip}  SERVER_USER=ubuntu
    2. Wait ~1 min for first boot, then from the repo root:  ./ansible/run.sh
  EOT
}
