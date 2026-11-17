### Changed

- Decrease the server memory low threshold from 12% to 6.5% of total system memory in `src/main/server-memory.ts`. This change prevents false queue holds on hosted daemon servers.

### Fixed

- Support root and nested token payloads in `src/backend/boterdrop-client.ts`. Set solver node latency to maximum on failure to enable failover.
- Support entries list format and second-level domain matching in `src/backend/privault-password-vault.ts` for credential and TOTP resolution.
- Terminate tracked child process trees on POSIX systems in `src/backend/windows-process-tree.ts` when parent processes exit.
