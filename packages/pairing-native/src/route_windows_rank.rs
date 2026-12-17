use std::net::IpAddr;

pub(crate) fn is_virtual_description(description: &str) -> bool {
    let lower = description.to_ascii_lowercase();
    [
        "virtualbox",
        "vmware",
        "hyper-v",
        "vethernet",
        "wsl",
        "docker",
        "tap-windows",
        "zerotier",
        "hamachi",
        "wi-fi direct",
        "virtual adapter",
        "loopback",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RankInput {
    pub(crate) local: IpAddr,
    pub(crate) is_virtual: bool,
    pub(crate) has_connector: bool,
    pub(crate) has_default_gateway: bool,
    pub(crate) metric: u32,
    pub(crate) index: u32,
}

pub(crate) fn selection_rank(input: RankInput) -> (bool, bool, bool, bool, bool, u32, u32, IpAddr) {
    let is_apipa = match input.local {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(_) => false,
    };
    (
        input.local.is_ipv6(),
        is_apipa,
        input.is_virtual,
        !input.has_connector,
        !input.has_default_gateway,
        input.metric,
        input.index,
        input.local,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn physical_default_gateway_ipv4_beats_apipa_virtual_and_ipv6() {
        let mk = |index: u32,
                  ip: &str,
                  is_virtual: bool,
                  has_connector: bool,
                  has_default_gateway: bool,
                  metric: u32| RankInput {
            local: ip.parse().unwrap(),
            is_virtual,
            has_connector,
            has_default_gateway,
            metric,
            index,
        };

        let real_lan = mk(11, "192.168.1.149", false, true, true, 35);
        let dock_apipa = mk(4, "169.254.12.34", false, true, false, 25);
        let vbox = mk(5, "192.168.56.1", true, false, false, 25);
        let hyperv = mk(6, "172.20.16.1", true, false, false, 15);
        let lan_v6 = mk(11, "fd70::1", false, true, true, 35);
        let faster_metric_lan = mk(14, "192.168.1.200", false, true, true, 20);

        assert!(selection_rank(real_lan) < selection_rank(dock_apipa));
        assert!(selection_rank(real_lan) < selection_rank(vbox));
        assert!(selection_rank(real_lan) < selection_rank(hyperv));
        assert!(selection_rank(real_lan) < selection_rank(lan_v6));
        assert!(selection_rank(faster_metric_lan) < selection_rank(real_lan));
        assert!(is_virtual_description(
            "VirtualBox Host-Only Ethernet Adapter"
        ));
        assert!(is_virtual_description("Hyper-V Virtual Ethernet Adapter"));
        assert!(!is_virtual_description(
            "Realtek PCIe GbE Family Controller"
        ));
    }
}
