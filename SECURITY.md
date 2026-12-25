# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.4.x   | Yes       |
| < 0.4.0 | No        |

## Reporting a vulnerability

Please report suspected vulnerabilities privately through
[GitHub Security Advisories](https://github.com/xinrilie/gcims-pos/security/advisories)
on this repository instead of opening a public issue. You should receive an
initial response within a few days.

## Scope notes for self-hosters

- This is a single-outlet, local-first prototype. Run it on a trusted device
  or network; do not expose it directly to the public internet.
- Cash payment confirmation is test-only and hard-disabled in production
  (`NODE_ENV=production`). No payment provider is integrated yet.
- The SQLite database file contains password hashes and business data.
  Treat it like a credential: keep it out of version control (already
  git-ignored) and back it up with `npm run db:backup`.
- Change the bootstrap prototype admin password before any real use.
