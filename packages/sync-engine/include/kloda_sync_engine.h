#ifndef KLODA_SYNC_ENGINE_H
#define KLODA_SYNC_ENGINE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Pure Sans-IO Step/Command backup state machine (ADR0030).
 * No callbacks, no Rust threads, no direct disk/network/SQLite I/O, and zero
 * credential custody (never pass passwords, tokens, secrets, or keys).
 *
 * Limits:
 *   - MAX_INPUT = 1 MiB (1048576 bytes)
 *   - MAX_OUTPUT = 4 MiB (4194304 bytes)
 *   - MAX_ACTIVE_SESSIONS = 256
 *
 * Buffer & sizing contract:
 *   - Caller owns all non-overlapping buffers.
 *   - Return codes: 0 = success, 1 = invalid/error, 2 = output too small
 *     (*out_written is set to required byte count).
 *   - Null output with output_cap == 0 is permitted for sizing.
 *   - kloda_sync_engine_next_action is idempotent: repeated calls return the
 *     exact same pending JSON step until report_outcome advances the session. */

int32_t kloda_sync_engine_create(
    const uint8_t *input,
    size_t input_len,
    uint64_t *out_handle);

int32_t kloda_sync_engine_next_action(
    uint64_t handle,
    uint8_t *output,
    size_t output_cap,
    size_t *out_written);

int32_t kloda_sync_engine_report_outcome(
    uint64_t handle,
    const uint8_t *input,
    size_t input_len);

int32_t kloda_sync_engine_destroy(uint64_t handle);

int32_t kloda_sync_engine_eval(
    const uint8_t *input,
    size_t input_len,
    uint8_t *output,
    size_t output_cap,
    size_t *out_written);

#ifdef __cplusplus
}
#endif

#endif
