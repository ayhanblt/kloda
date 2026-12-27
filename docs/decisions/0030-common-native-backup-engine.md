# ADR0030 — Common native backup engine (Sans-IO `Step/Command`)

- Date: 2026-12-26.
- Status: approved by the user — Faz V2-2 locked architecture.
- Scope: `packages/sync-engine` (`kloda_sync_engine`, re-exported inside `libkloda_core`), phased mobile adoption across Dilim 0–4. PC Desktop local file authority (`packages/pairing-native`, ADR0016/0017/0018) is unchanged.

## Context

Across Android (`apps/mobile/modules/native/android/.../com/kloda/sync/`) and iOS (`apps/mobile/modules/native/ios/`), the same backup state machines are duplicated in Kotlin and Swift for WebDAV/Cloud, SFTP, SMB, FTPS, and PC Desktop:

- Upload publication phases (`prepared` -> `uploaded` -> `moving` -> `moved` -> `completed`), candidate deduplication, and conflict handling.
- Boot-clock retry runs (`attempts` vs `os_attempts`, monotonic rollback/reboot re-arm, 5-attempt caps).
- Sequential multi-destination plan settlement (`(due_ms, target)` tie-break, active lease exclusion).
- Weighted bounded concurrency pools (`> 16 MiB` / video exclusivity, case-insensitive `conflict_keys` serialization, fatal-error drain).
- Conflict copy naming (`YYYYMMDD-HHMMSS`, UTF-8 255-byte truncation), `backupSince` filtering, and ADR0029 recovery catalog trigger rules.

Maintaining two diverging implementations creates parity bugs and high review cost.

## Decision 1 — Sans-IO `Step/Command` pure Rust core (`packages/sync-engine`)

Implement `packages/sync-engine` (`kloda_sync_engine`) as a pure, OS-agnostic Rust state machine with a pull-driven `Step/Command` protocol:

- **Stateful session loop:** `create(config)` -> `next_action(handle)` -> platform executes I/O -> `report_outcome(handle, command_id, outcome)` -> terminal `Finished`/`Failed` -> `destroy(handle)`.
- **Stateless policy evaluator:** `eval(request)` for single-shot pure decisions (validation, path generation, error classification, `SyncRun` transitions, plan settlement, recovery catalog trigger, `backupSince` filter). Responses use JSON boolean `"ok"`: `{"ok":true,"value":...}` or `{"ok":false,"error":"<code>"}`. `settle_plans` never transitions a `Waiting` run to `Running` before an execution lease is actually claimed (matching Android/iOS).
- **Zero side effects inside Rust:** No FFI callbacks, no async runtime, no Rust threads, and no direct disk, network, or SQLite I/O inside `sync-engine`. This eliminates cross-FFI lock re-entrancy (`sourceLock`, `accessLock`, `IosWebDavContext.synchronized`), JNI local-reference leaks, and Swift `Unmanaged` lifetime hazards.
- **Deterministic correlation & idempotency:** Every emitted `Command` carries a monotonic `command_id`. Calling `next_action` repeatedly (e.g., two-pass sizing with `cap = 0`) returns the exact same JSON step without advancing state. Only `report_outcome` with the matching `command_id` and expected `Outcome` variant advances state.
- **Strict schemas:** All deserialized input structs and enums use `#[serde(deny_unknown_fields)]` and fail closed on unknown fields, bounds violations, or malformed IDs.
- **Zero new external crates:** `packages/sync-engine` depends only on crates already locked in root `Cargo.lock` (`serde`, `serde_json`, and optional `jni` for Android).

## Decision 2 — Platform-owned SQLite (zero breaking migrations)

Kotlin (`AndroidSyncJournal`) and Swift (`IosSyncJournal`) retain ownership of existing SQLite databases, WAL/FULL journaling, `AfterFirstUnlock` protection, and all immutable/retention triggers (`immutable_webdav_upload`, `retain_webdav_upload`, `immutable_webdav_run`, `retain_files_job`, `webdav_target_plan`, `imported_receipt`).

The engine expresses database reads and writes as typed `Command`s and validates every returned row fail-closed:

- `snapshot` IDs accept both Android (`[A-Za-z0-9_-]{21}[AQgw]`) and iOS (`<lowercase-uuid>.snapshot`) formats.
- `target` IDs accept 43-char unpadded base64url (32 bytes) for `CloudDav`/`LanSftp`/`LanSmb`/`LanFtps`, and 22-char unpadded base64url (16 bytes) for `PcDesktop`.
- `SyncRun.id` accepts canonical UUIDs for Cloud/LAN and bounded non-empty identifiers (`<= 255` UTF-8 bytes, no NUL) for `PcDesktop`.

Any future Rust-owned SQLite migration is explicitly out of scope and requires a new ADR.

## Decision 3 — Preserved security invariants (ADRs 0010, 0016–0029 & `DEVELOPER_NOTES.md`)

1. **Zero credential custody in engine:** No passwords, OAuth tokens, S3 keys, recovery codes, or device keys exist in any `sync-engine` struct, command, outcome, or log. Keychain/Keystore custody and `tokenLock` OAuth refresh-token rotation remain native.
2. **Independent explicit destinations (ADR0023/0027):** Each enabled destination keeps its own `target`, `binding`, `SyncPlan`, and `SyncRun`. Automatic dispatch selects the earliest `(due_ms, target)` sequentially with zero implicit failover or cross-target completion.
3. **No-overwrite & verified-ACK authority (ADR0010/0024/0025):**
   - Upload phases transition strictly along `prepared -> uploaded -> moving -> moved -> completed` (with `conflict` only from `uploaded`/`moving`).
   - Received mutation ACKs (`UploadTemp`, `MoveNoOverwrite`) MUST emit `AdvanceJobPhase` **before** `CheckContext`, preventing concurrent cancellation from losing a known server ACK.
   - Remote bytes and current source identity/bytes are re-verified before `CompleteJob`.
   - On `PrepareSnapshot` mismatch or `CheckContext` failure **before** `InsertJob`, the engine emits `DiscardSnapshot`. Once `InsertJob` is emitted, staging bytes are retained on error/insertion uncertainty and discarded only after confirmed `CompleteJob` (when the initial phase was not already `Completed`).
   - `skip` in `CloudReview` (ADR0025) is terminal and never `Completed`.
4. **LAN pre-ACK single-retry fence (`DEVELOPER_NOTES.md` §5):** For SFTP/SMB/FTPS, allow at most one session-reopen retry **only** when `allow_pre_ack_retry && !had_wire_ack && native_code == 8` (retrying with `already_inserted = true`). Post-ACK failures never blindly retry and preserve the first error via `COALESCE`.
5. **Weighted bounded concurrency (`DEVELOPER_NOTES.md` §5):** Items `> 16 MiB` or marked heavy (e.g., video) require exclusive permits (`cost = max_concurrency`) with a front-of-queue anti-starvation barrier. Lowercased `conflict_keys` serialize colliding light items without head-of-line blocking non-conflicting light items. Fatal errors halt new dispatches immediately while allowing in-flight work to drain.
6. **Recovery catalog & `backupSince` rules:** ADR0029 catalog publication runs only when `has_catalog_keys` is true and the run outcome is `None` or `Some("review_required")`. `backupSince` never drops items with missing/`<= 0` timestamps and never filters explicit `rebackup`/`review` flows.
7. **PC Desktop authority unchanged (ADR0016/0017/0018):** `packages/pairing-native` (`cap-std`, pinned mTLS/SPKI, receiver lifecycle) remains the sole PC-local file authority. `sync-engine` never fabricates PC operation IDs or bypasses grants.

## Decision 4 — FFI & ABI boundary (`libkloda_core`)

`kloda_sync_engine` is compiled into and re-exported by the unified `libkloda_core` (`packages/kloda-core`). No new shared library is shipped.

- **C ABI (5 symbols, `packages/sync-engine/include/kloda_sync_engine.h`):**
  - `kloda_sync_engine_create(input, input_len, out_handle)`
  - `kloda_sync_engine_next_action(handle, output, output_cap, out_written)`
  - `kloda_sync_engine_report_outcome(handle, input, input_len)`
  - `kloda_sync_engine_destroy(handle)`
  - `kloda_sync_engine_eval(input, input_len, output, output_cap, out_written)`
- **Calling contract:** Caller-owned non-overlapping buffers, two-pass sizing (`0` = ok, `1` = invalid/error, `2` = output too small with `*out_written = required`), `MAX_INPUT = 1 MiB`, `MAX_OUTPUT = 4 MiB`, `MAX_ACTIVE_SESSIONS = 256`, and `catch_unwind` on every entry point.
- **Android JNI (5 methods on `com.kloda.sync.SyncEngineJni`):** `create`, `nextAction`, `reportOutcome`, `destroy`, `eval`.

## Decision 5 — Phased slices & rollback

- **Dilim 0:** This ADR (`0030-common-native-backup-engine.md`).
- **Dilim 1:** Pure Rust `packages/sync-engine` + `libkloda_core` re-exports + unit/state-machine/FFI tests (zero Android/iOS/Desktop edits).
- **Dilim 2:** WebDAV + OAuth cloud pilot on Android and iOS (replacing duplicated publication/review/run/plan/pool logic with thin Sans-IO adapters).
- **Dilim 3:** LAN runners (`SFTP` -> `SMB` -> `FTPS`).
- **Dilim 4:** PC Desktop mobile policy harmonization.

Because platform SQLite schemas and triggers remain unchanged throughout Dilim 0–4, each slice can be rolled back cleanly with zero data migration.

## Preserved boundaries

ADRs 0010, 0016, 0017, 0018, 0019, 0020, 0022, 0023, 0024, 0025, 0026, 0027, 0028, and 0029 remain unchanged in their respective scopes. This ADR does not authorize remote deletion, cloud adoption from equal hashes, central OAuth brokers, or custom-CA trust.
