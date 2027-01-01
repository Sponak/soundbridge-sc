# Security & Code Signing Policy

## Free Code Signing (SignPath Foundation)

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Build Provenance & Transparency

- All official Windows releases (`SoundBridge-Setup.exe`) are built exclusively on GitHub-hosted `windows-latest` runners from public source code in this repository via `.github/workflows/build-windows-exe.yml`.
- No proprietary or closed-source code is included. All source code is licensed under the OSI-approved MIT License (`LICENSE`).
- Every release publishes a `SHA256SUMS.txt` file for cryptographic verification.

## Team Roles

- **Author / Maintainer / Approver:** Krigan (`@kirillagut666`) — responsible for code review, release creation, and signing approval.

## Privacy Policy

- SoundBridge does **not** collect telemetry, analytics, or crash reports.
- SoundCloud OAuth tokens, listening history, offline cached tracks, and user settings are stored **exclusively locally** on the user's device (`%APPDATA%\SoundBridge\data`) and are never transmitted to any third-party server other than official SoundCloud APIs (`api-v2.soundcloud.com`, `soundcloud.com`).

## Reporting a Vulnerability

Please open a security advisory or issue at https://github.com/kirillagut666/soundbridge-sc/security or contact Krigan (`@kirillagut666`, `kirillagutin1@gmail.com`).
