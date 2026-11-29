# Security Policy

MonoJS is a sandbox VM. Sandbox escapes and capability leaks are treated as
security issues.

## Supported versions

The project is **alpha**. Only the latest `0.1.0-alpha.x` release is supported.
Older alpha versions are not maintained.

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

- Email: **dangozero@gmail.com**
- Or use GitHub's private **"Report a vulnerability"** (Security advisories) on
  the repository.

Please include:

- affected version or commit;
- a minimal reproducer (guest program + host bindings);
- expected vs actual behavior;
- a short impact assessment (what the guest could reach).

We aim to acknowledge within 5 business days and to keep you informed until a
fix is released. Please give us reasonable time to fix the issue before any
public disclosure.

## Scope

**In scope:**

- sandbox escapes (reaching host globals, `process`, filesystem, network, memory);
- capability bypasses (reaching host exports that were not granted);
- denial of service not mitigated by `maxCallDepth` / `maxLoopIterations` /
  `maxExecutionMs`.

**Out of scope:**

- host bindings that intentionally expose capabilities — exposing the minimum is
  the host's responsibility;
- issues that require a malicious **host** rather than a malicious **guest**.

## No warranty

MonoJS is provided "as is" under the MIT license, without warranty of any kind.
Do not rely on it as your only line of defense without your own review.
