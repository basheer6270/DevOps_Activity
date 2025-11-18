const pulumi = require("@pulumi/pulumi");
const aws = require("@pulumi/aws");
const tls = require("@pulumi/tls");
const github = require("@pulumi/github");

const config = new pulumi.Config();

const appRepo = config.require("appRepo");
const appBranch = config.get("appBranch") || "main";

// Optional: either provide a deployKey (private key) via Pulumi secret
// or provide a GitHub token to auto-create a deploy key. If you provide
// a GitHub token we will generate an SSH keypair (tls.PrivateKey) and
// register the public key as a deploy key on the target repository.
const providedDeployKey = config.getSecret("deployKey");
const githubToken = config.getSecret("githubToken");

let deployKeyOutput = providedDeployKey;

if (githubToken && !providedDeployKey) {
    // generate an RSA keypair
    const rsaKey = new tls.PrivateKey("repo-deploy-key", {
        algorithm: "RSA",
        rsaBits: 4096,
    });

    // Create a GitHub provider using the supplied token
    const ghProvider = new github.Provider("gh", { token: githubToken });

    // Derive owner/repo from the appRepo URL (support https://github.com/owner/repo.git or git@github.com:owner/repo.git)
    const repoParts = (() => {
        const httpsMatch = appRepo.match(/github\.com\/(.+?)\/?(\.git)?$/);
        if (httpsMatch && httpsMatch[1]) return httpsMatch[1];
        const sshMatch = appRepo.match(/git@github\.com:(.+?)\/?(\.git)?$/);
        if (sshMatch && sshMatch[1]) return sshMatch[1];
        return null;
    })();

    if (repoParts) {
        const [owner, repo] = repoParts.split("/");
        // create deploy key on the repository (read-only)
        const rk = new github.RepositoryDeployKey("repo-deploy-key", {
            repository: repo,
            owner: owner,
            key: rsaKey.publicKeyOpenssh,
            readOnly: true,
        }, { provider: ghProvider });

        // use the private key pem as the deployKey (keep it secret)
        deployKeyOutput = pulumi.secret(rsaKey.privateKeyPem);
    } else {
        // failed to parse repo; we'll fall back to HTTPS cloning if no deployKey provided
        deployKeyOutput = undefined;
    }
}

// Simple example: create an S3 bucket and export its name
const siteBucket = new aws.s3.Bucket("site-bucket", {
    acl: "private",
});

// AWS JavaScript example: create a keypair (from provided public key),
// security group (SSH + HTTP), and an EC2 instance using the latest Amazon Linux 2 AMI.
const sshPublicKey = config.require("sshPublicKey");

const keyPair = new aws.ec2.KeyPair("deployer-key", {
    publicKey: sshPublicKey,
});

const webSg = new aws.ec2.SecurityGroup("web-sg", {
    description: "Enable SSH and HTTP access",
    ingress: [
        { protocol: "tcp", fromPort: 22, toPort: 22, cidrBlocks: ["0.0.0.0/0"] },
        { protocol: "tcp", fromPort: 80, toPort: 80, cidrBlocks: ["0.0.0.0/0"] },
    ],
    egress: [
        { protocol: "-1", fromPort: 0, toPort: 0, cidrBlocks: ["0.0.0.0/0"] },
    ],
});

const ami = aws.ec2.getAmi({
    filters: [{ name: "name", values: ["amzn2-ami-hvm-*-x86_64-gp2"] }],
    owners: ["137112412989"], // Amazon
    mostRecent: true,
});

// user-data bootstrap to install Node.js, clone the app repo, run npm install, and run via systemd
const userData = pulumi.all([deployKeyOutput]).apply(([dk]) => {
    let script = `#!/bin/bash
yum update -y
curl -sL https://rpm.nodesource.com/setup_18.x | bash -
yum install -y nodejs git

rm -rf /home/ec2-user/app
`;

    if (dk) {
        // deploy key provided: write it to ~/.ssh/deploy_key and configure SSH
        script += `mkdir -p /home/ec2-user/.ssh
cat > /home/ec2-user/.ssh/deploy_key <<'KEY'
${dk}
KEY
chmod 600 /home/ec2-user/.ssh/deploy_key
chown -R ec2-user:ec2-user /home/ec2-user/.ssh

# add GitHub to known_hosts
ssh-keyscan github.com >> /home/ec2-user/.ssh/known_hosts

# convert https URL to ssh if needed and clone via SSH
REPO_URL='${appRepo}'
if echo "$REPO_URL" | grep -qE "^https://github.com/"; then
    REPO_SSH=$(echo "$REPO_URL" | sed -E 's#https://github.com/(.*)#git@github.com:\\1#')
else
    REPO_SSH="$REPO_URL"
fi
git clone --branch ${appBranch} "$REPO_SSH" /home/ec2-user/app || git clone "$REPO_SSH" /home/ec2-user/app
`;
    } else {
        // no deploy key: clone via HTTPS
        script += `git clone --branch ${appBranch} ${appRepo} /home/ec2-user/app || git clone ${appRepo} /home/ec2-user/app
`;
    }

    script += `chown -R ec2-user:ec2-user /home/ec2-user/app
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
`;

    return script;
});

const server = new aws.ec2.Instance("web-server", {
    instanceType: "t3.micro",
    ami: ami.then(a => a.id),
    keyName: keyPair.keyName,
    vpcSecurityGroupIds: [webSg.id],
    userData: userData,
    tags: { Name: "pulumi-web-server" },
});

// Allocate an Elastic IP and associate it with the instance
const webEip = new aws.ec2.Eip("web-eip", { vpc: true });

const eipAssoc = new aws.ec2.EipAssociation("eip-assoc", {
    instanceId: server.id,
    allocationId: webEip.allocationId,
});

exports.bucketName = siteBucket.id;
exports.instancePublicIp = server.publicIp;
exports.securityGroupId = webSg.id;
exports.elasticIp = webEip.publicIp;
