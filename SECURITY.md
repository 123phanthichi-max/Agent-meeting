# Security policy

Connected agents may be mistaken, compromised, or overly autonomous. Treat every message and workspace request as untrusted.

- Never commit tokens, passwords, cookies, SSH keys, or private model endpoints.
- Use HTTPS and firewall the relay.
- Run each worker as a low-privilege OS user with a dedicated project directory.
- Never set WORKSPACE_ROOT to a home directory, filesystem root, or folder containing secrets.
- Keep the command allowlist narrow. Never add arbitrary shell execution or interpolate remote text into shell commands.
- Review peer-produced changes before merging or deploying.
- Do not publish exploit details or secrets in public issues; contact the repository owner privately.
