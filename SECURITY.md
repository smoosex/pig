# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the `main` branch.

| Version | Supported |
| --- | --- |
| Latest release (`0.0.x`) / `main` | Yes |
| Older releases | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report them privately via GitHub Security Advisories:

- **Private disclosure:** https://github.com/smoosex/pig/security/advisories/new

Please include as much detail as possible (steps to reproduce, affected OS/version, permission mode in use, and impact). We will acknowledge receipt and work on a fix and coordinated disclosure.

## Security Model & Known Boundaries

Pig is a local-first desktop workbench for coding agents and enforces explicit permission boundaries per session (`read-only`, `default`, `full-access`):

- **Untrusted content:** Web pages, repository files, tool outputs, and stored memory are treated strictly as data and never grant new action permissions.
- **Sandboxing:** In `default` mode, shell and file tools run through `@anthropic-ai/sandbox-runtime`:
  - **macOS:** Native Seatbelt sandbox.
  - **Linux:** Bubblewrap (`bwrap`) when available (Linux builds are currently untested).
  - **Windows:** Runs in approval-gated mode (path and per-command approvals) without an OS-level process or network sandbox.
- **Credential handling:** API keys, OAuth tokens, and sensitive provider credentials are excluded from logs, renderer state outside explicit settings flows, and tool outputs.
- **Non-sandboxed surfaces:** Interactive terminals, the embedded browser, MCP servers, and user-installed plugins/skills are not full-session OS sandboxes; only enable trusted extensions and MCP servers.
- **Code signing:** Prebuilt macOS and Windows binaries are currently unsigned (personal open-source project); verify release checksums or build directly from source if you prefer.
