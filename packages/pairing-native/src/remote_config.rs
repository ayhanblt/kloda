use std::sync::{
    atomic::{AtomicBool, Ordering},
    LazyLock, Mutex,
};

pub(crate) const DEFAULT_SIGNALING_URL: &str = match option_env!("KLODA_REMOTE_SIGNALING_URL") {
    Some(v) => v,
    None => "",
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[allow(dead_code)]
pub(crate) enum NetworkClass {
    Wifi,
    Ethernet,
    Cellular,
    None,
}

impl NetworkClass {
    #[allow(dead_code)]
    pub(crate) fn from_label(label: &str) -> Self {
        match label.trim() {
            "wifi" => Self::Wifi,
            "ethernet" => Self::Ethernet,
            "cellular" => Self::Cellular,
            _ => Self::None,
        }
    }
}

static CELLULAR_ALLOWED: AtomicBool = AtomicBool::new(false);
static REMOTE_ENABLED: AtomicBool = AtomicBool::new(true);
static SIGNALING_URL: LazyLock<Mutex<Option<String>>> = LazyLock::new(|| Mutex::new(None));

pub(crate) fn cellular_allowed() -> bool {
    CELLULAR_ALLOWED.load(Ordering::Acquire)
}

#[allow(dead_code)]
pub(crate) fn set_cellular_allowed(allowed: bool) {
    CELLULAR_ALLOWED.store(allowed, Ordering::Release);
}

pub(crate) fn remote_enabled() -> bool {
    REMOTE_ENABLED.load(Ordering::Acquire)
}

#[allow(dead_code)]
pub(crate) fn set_remote_enabled(enabled: bool) {
    REMOTE_ENABLED.store(enabled, Ordering::Release);
}

#[allow(dead_code)]
pub(crate) fn set_signaling_url(url: Option<String>) {
    if let Ok(mut guard) = SIGNALING_URL.lock() {
        *guard = url.and_then(|value| {
            let trimmed = value.trim().trim_end_matches('/').to_owned();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        });
    }
}

pub(crate) fn signaling_url() -> String {
    if let Ok(guard) = SIGNALING_URL.lock() {
        if let Some(url) = guard.as_ref() {
            return url.clone();
        }
    }
    if let Ok(env_url) = std::env::var("KLODA_REMOTE_SIGNALING_URL") {
        let trimmed = env_url.trim().trim_end_matches('/').to_owned();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    DEFAULT_SIGNALING_URL.to_owned()
}

#[cfg(test)]
static TEST_NET_CLASS: LazyLock<Mutex<Option<NetworkClass>>> = LazyLock::new(|| Mutex::new(None));

#[cfg(test)]
pub(crate) fn set_test_network_class(class: Option<NetworkClass>) {
    if let Ok(mut guard) = TEST_NET_CLASS.lock() {
        *guard = class;
    }
}

pub(crate) fn test_network_class() -> Option<NetworkClass> {
    #[cfg(test)]
    {
        TEST_NET_CLASS.lock().ok().and_then(|guard| *guard)
    }
    #[cfg(not(test))]
    {
        None
    }
}
