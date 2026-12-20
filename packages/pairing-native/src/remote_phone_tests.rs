use super::should_fallback_to_turn;
use crate::error::PairingError;

#[test]
fn skips_turn_fallback_when_pc_never_answered_signaling() {
    assert!(!should_fallback_to_turn(
        &PairingError::RemoteUnavailable,
        false
    ));
    assert!(!should_fallback_to_turn(
        &PairingError::ConnectionClosed,
        false
    ));
}

#[test]
fn allows_turn_fallback_after_answer_received() {
    assert!(should_fallback_to_turn(
        &PairingError::RemoteUnavailable,
        true
    ));
    assert!(should_fallback_to_turn(
        &PairingError::ConnectionClosed,
        true
    ));
}

#[test]
fn never_falls_back_on_cancelled_or_cellular_disabled() {
    assert!(!should_fallback_to_turn(&PairingError::Cancelled, true));
    assert!(!should_fallback_to_turn(
        &PairingError::CellularDisabled,
        true
    ));
}
