# Contributing to Kloda

Thank you for your interest in contributing to **Kloda**!

## How to Contribute

1. Fork the repository at `https://github.com/ayhanblt/kloda` and create a
   feature branch from `main`.
2. Follow the project's architecture and security invariants:
   - Keep `TR` / `EN` / `DE` translation key parity for all user-facing strings.
   - Respect Feature-Sliced Design (FSD) boundaries (`eslint-plugin-boundaries`)
     and the 300-effective-line ESLint limit on `.ts` / `.tsx` files.
   - Never introduce central token/key brokers or bypass native path/TLS
     custody checks.
3. Run the relevant test and lint suites before opening a pull request.
4. For security vulnerabilities, **do not** open a public issue — follow
   [SECURITY.md](SECURITY.md).

## Contributor License Agreement (CLA) & DCO

By submitting a pull request or patch to Kloda, you certify and agree that:

1. **Originality & Authority (DCO):** Your contribution is your original work
   (or you have full legal authority to submit it) and does not infringe any
   third-party intellectual property rights.
2. **Outbound Licensing Grant:** You grant Ayhan Bulut (the Kloda project
   maintainer) a perpetual, worldwide, non-exclusive, royalty-free, irrevocable
   copyright and patent license to use, reproduce, modify, distribute, and
   sublicense your contribution under **GNU AGPLv3 + Section 7** (see
   [LICENSE](LICENSE)) as well as under any future open-source or commercial
   distribution terms required for official app store releases.
3. **Attribution:** Your GitHub handle / name may be credited in release notes
   and repository history.
