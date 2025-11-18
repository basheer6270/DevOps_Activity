import pulumi
import pulumi_aws as aws
import pulumi_tls as tls
import pulumi_github as gh

config = pulumi.Config()

# Application repo to deploy on the EC2 instance
app_repo = config.require("appRepo")
app_branch = config.get("appBranch") or "main"
deploy_key = config.get_secret("deployKey")
github_token = config.get_secret("githubToken")

# If a GitHub token is provided and no deploy_key is provided, generate an RSA keypair
if github_token and not deploy_key:
    rsa_key = tls.PrivateKey("repo-deploy-key-py", algorithm="RSA", rsa_bits=4096)

    # parse owner/repo from app_repo
    import re
    m = re.search(r"github\.com[:/](.+?)(?:\.git)?$", app_repo)
    if m:
        owner_repo = m.group(1)
        owner, repo = owner_repo.split("/")
        gh_provider = gh.Provider("gh", token=github_token)
        deploy = gh.RepositoryDeployKey("repo-deploy-key-py",
                                       repository=repo,
                                       owner=owner,
                                       key=rsa_key.public_key_openssh,
                                       read_only=True,
                                       opts=pulumi.ResourceOptions(provider=gh_provider))
        deploy_key = pulumi.Output.secret(rsa_key.private_key_pem)


# Create an S3 bucket (same as JS sample)
site_bucket = aws.s3.Bucket("site-bucket-py", acl="private")

# Require SSH public key via Pulumi config
ssh_public_key = config.require("sshPublicKey")

key_pair = aws.ec2.KeyPair("deployer-key-py", public_key=ssh_public_key)

# Security group for SSH and HTTP
web_sg = aws.ec2.SecurityGroup(
    "web-sg-py",
    description="Allow SSH and HTTP",
    ingress=[
        aws.ec2.SecurityGroupIngressArgs(protocol="tcp", from_port=22, to_port=22, cidr_blocks=["0.0.0.0/0"]),
        aws.ec2.SecurityGroupIngressArgs(protocol="tcp", from_port=80, to_port=80, cidr_blocks=["0.0.0.0/0"]),
    ],
    egress=[aws.ec2.SecurityGroupEgressArgs(protocol="-1", from_port=0, to_port=0, cidr_blocks=["0.0.0.0/0"])],
)

# Find latest Amazon Linux 2 AMI
ami = aws.get_ami(filters=[{"name":"name","values":["amzn2-ami-hvm-*-x86_64-gp2"]}], owners=["137112412989"], most_recent=True)

# user-data: install Node.js and run a simple Node server under systemd
def _build_user_data(dk):
    script = """#!/bin/bash
yum update -y
curl -sL https://rpm.nodesource.com/setup_18.x | bash -
yum install -y nodejs git

rm -rf /home/ec2-user/app
"""

    if dk:
        # write deploy key and configure SSH for github
        script += f"""
mkdir -p /home/ec2-user/.ssh
cat > /home/ec2-user/.ssh/deploy_key <<'KEY'
{dk}
KEY
chmod 600 /home/ec2-user/.ssh/deploy_key
chown -R ec2-user:ec2-user /home/ec2-user/.ssh

# add GitHub to known_hosts
ssh-keyscan github.com >> /home/ec2-user/.ssh/known_hosts

# convert https URL to ssh if needed and clone via SSH
REPO_URL='{app_repo}'
if echo "$REPO_URL" | grep -qE "^https://github.com/"; then
  REPO_SSH=$(echo "$REPO_URL" | sed -E 's#https://github.com/(.*)#git@github.com:\\1#')
else
  REPO_SSH="$REPO_URL"
fi
git clone --branch {app_branch} "$REPO_SSH" /home/ec2-user/app || git clone "$REPO_SSH" /home/ec2-user/app

"""
    else:
        # clone via HTTPS
        script += f"""
git clone --branch {app_branch} {app_repo} /home/ec2-user/app || git clone {app_repo} /home/ec2-user/app

"""

    script += """
chown -R ec2-user:ec2-user /home/ec2-user/app
cd /home/ec2-user/app || exit 0
npm install --production || true

cat > /etc/systemd/system/nodeapp.service <<'SERVICE'
[Unit]
Description=Node App
After=network.target

[Service]
Type=simple
User=ec2-user
WorkingDirectory=/home/ec2-user/app
ExecStart=/usr/bin/npm start
Restart=on-failure

[Install]
WantedBy=multi-user.target
SERVICE

systemctl daemon-reload
systemctl enable nodeapp
systemctl start nodeapp
"""

    return script

user_data = pulumi.Output.all(deploy_key).apply(lambda args: _build_user_data(args[0] if args else None))

server = aws.ec2.Instance(
    "web-server-py",
    instance_type="t3.micro",
    ami=ami.id,
    key_name=key_pair.key_name,
    vpc_security_group_ids=[web_sg.id],
    user_data=user_data,
    tags={"Name": "pulumi-web-server-py"},
)

# Elastic IP and association
web_eip = aws.ec2.Eip("web-eip-py", vpc=True)
eip_assoc = aws.ec2.EipAssociation("eip-assoc-py", instance_id=server.id, allocation_id=web_eip.allocation_id)

pulumi.export("bucketName", site_bucket.id)
pulumi.export("instancePublicIp", server.public_ip)
pulumi.export("securityGroupId", web_sg.id)
pulumi.export("elasticIp", web_eip.public_ip)
