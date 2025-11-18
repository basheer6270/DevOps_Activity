# pulumi-demo

This is a minimal Pulumi JavaScript demo scaffolded to follow the "Pulumi Complete Crash Course" video. It creates a single AWS S3 bucket as a starter example.

Prerequisites
- Install Node.js (LTS)
- Install the Pulumi CLI: `https://www.pulumi.com/docs/get-started/install/`
- Configure your cloud credentials (e.g., `aws configure` for AWS)

Quick start
```powershell
cd "d:/devops/18 nov activity/pulumi-demo"
npm install
pulumi login --local
pulumi stack init dev
pulumi config set aws:region us-east-1
pulumi up
```

To tear down:
```powershell
pulumi destroy
pulumi stack rm dev
```

Switching languages or providers
- The original video demonstrates JavaScript and Python, and multiple providers (AWS/GCP/Kubernetes). If you prefer Python or want to follow the AWS/GCP/Kubernetes sections from the video, tell me which one and I will add the corresponding project structure and code.

AWS JavaScript sample notes
- This scaffold now also creates an EC2 instance. For the EC2 key pair we require you to provide an SSH public key via Pulumi config:

```powershell
# from PowerShell (example)
cd "d:/devops/18 nov activity/pulumi-demo"
pulumi config set sshPublicKey "ssh-rsa AAAA... your public key ... user@host"
```

- After setting `sshPublicKey` run `pulumi up` to provision the S3 bucket, security group and EC2 instance.

Outputs
- `bucketName`: S3 bucket id
- `instancePublicIp`: EC2 public IP (use to SSH into the instance)

If you want, I can also:
- add a bootstrap script to the EC2 instance (user data) to install a web server,
- add an Elastic IP, or
- create an ECS/EKS example like in the video.

What I added now
- A user-data bootstrap (in the JS and Python projects) that installs Node.js, clones a Git repo (if configured), runs `npm install`, and runs the app via `systemd`.
- An Elastic IP allocated and associated with the EC2 instance. Output `elasticIp` shows the address.

What changed (Node app)
- Both the JavaScript and Python examples now bootstrap a small Node.js HTTP server on the EC2 instance instead of NGINX. The instance installs Node.js, writes a tiny `app.js` that responds on port 80, and creates a `systemd` service `nodeapp` to run it.
- The service runs as the `ec2-user` and the instance's public `elasticIp` can be used to access the app in a browser.

If you'd like the instance to run a more complex Node app (pull from Git, install npm deps, or run behind a process manager), tell me where the source should come from and I can update the bootstrap accordingly.

Deploying your Node app from a Git repository
- This project now supports pulling your Node app from a Git repository and running `npm install` automatically. Set these Pulumi config values before `pulumi up`:

```powershell
cd "d:/devops/18 nov activity/pulumi-demo"
pulumi config set appRepo "https://github.com/yourname/your-node-app.git"
pulumi config set appBranch "main"   # optional, default is 'main'
pulumi config set sshPublicKey "ssh-rsa AAAA... your-public-key ... user@host"
pulumi up
```

- The bootstrap will `git clone` the repo into `/home/ec2-user/app`, run `npm install --production`, and start the app using `npm start` through a `systemd` unit named `nodeapp`.
- Make sure your app's `package.json` defines a `start` script (e.g., `node index.js`), and that it binds to port 80 or reads `PORT` env var (the example expects port 80).

Security and notes
- If your repository is private, you can either:
	- Make it temporarily public for deployment, or
	- Bake the app into an AMI, or
	- Use a deploy key stored as a Pulumi secret (recommended). To set a deploy key:

```powershell
cd "d:/devops/18 nov activity/pulumi-demo"
# set the private key as a Pulumi secret (replace with your private key contents)
pulumi config set --secret deployKey "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----"
pulumi up
```

	- Upload application artifacts to S3 and fetch them in the user-data script.

Automatic GitHub deploy-key creation
- You can provide a GitHub Personal Access Token (PAT) as a Pulumi secret and the Pulumi program will automatically generate an SSH keypair and register the public key as a repository deploy key (read-only). To do this:

```powershell
pulumi config set --secret githubToken "ghp_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
pulumi config set appRepo "https://github.com/owner/repo.git"
pulumi config set appBranch "main"
pulumi up
```

- The program will create a `tls.PrivateKey` and a `github.RepositoryDeployKey` using the token. The private key will be treated as a Pulumi secret and used by the bootstrap on the EC2 instance to clone the repo via SSH.
- Best practice: create a GitHub PAT with the minimal repo permissions required (repo:public_repo or repo:repo for private repositories) and store it as a Pulumi secret.

Python equivalent
- A Python Pulumi project was added at `pulumi-demo-py/` which provisions the same resources (S3, EC2 with nginx user-data, security group, keypair, Elastic IP).

Python quick start
```powershell
cd "d:/devops/18 nov activity/pulumi-demo-py"
python -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
pulumi login --local
pulumi stack init dev
pulumi config set aws:region us-east-1
pulumi config set sshPublicKey "ssh-rsa AAAA... your-public-key ... user@host"
pulumi up
```

Notes and troubleshooting
- Ensure your AWS credentials are configured (`aws configure`) and your IAM user has permissions to create EC2, EIP, S3, and KeyPair resources.
- Common issues:
	- "UnauthorizedOperation": your IAM user lacks permissions — attach a policy that allows EC2 and S3 actions.
	- "VPC resource required": if your account requires specific VPC settings, you may need to supply subnet IDs or create a custom VPC.
	- Resource limits: some accounts have limits for public IPs or EC2 instances in a region.

If you want, I can next:
- Add an Elastic Load Balancer + ECS Fargate service example (requires creating or using VPC subnets), or
- Add an EKS example using Pulumi (more complex and may require `eksctl`-style setup), or
- Walk you step-by-step running `pulumi up` in your terminal and troubleshoot errors live.
