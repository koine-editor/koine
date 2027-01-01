use std::fs;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::PathBuf;

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};

use crate::paths;

pub const DEFAULT_PORT: u16 = 17331;

fn default_port() -> u16 {
    DEFAULT_PORT
}

fn default_whitelist() -> Vec<String> {
    vec!["127.0.0.1".to_string(), "::1".to_string()]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BridgeConfig {
    pub developer_mode: bool,
    pub enabled: bool,
    pub password_hash: String,
    pub port: u16,
    pub whitelist: Vec<String>,
}

impl Default for BridgeConfig {
    fn default() -> Self {
        Self {
            developer_mode: false,
            enabled: false,
            password_hash: String::new(),
            port: default_port(),
            whitelist: default_whitelist(),
        }
    }
}

fn config_path() -> Result<PathBuf, String> {
    Ok(paths::config_dir()?.join("dev-bridge.toml"))
}

pub fn read_config() -> Result<BridgeConfig, String> {
    let path = config_path()?;
    match fs::read_to_string(&path) {
        Ok(source) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
            }
            let mut config: BridgeConfig =
                toml::from_str(&source).map_err(|e| format!("invalid dev-bridge.toml: {e}"))?;
            if config.port == 0 {
                config.port = DEFAULT_PORT;
            }
            if config.whitelist.is_empty() {
                config.whitelist = default_whitelist();
            }
            Ok(config)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BridgeConfig::default()),
        Err(error) => Err(format!("{}: {error}", path.display())),
    }
}

pub fn write_config(config: &BridgeConfig) -> Result<(), String> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let source = toml::to_string_pretty(config).map_err(|e| e.to_string())?;
    let temporary = path.with_extension(format!("toml.tmp-{}", std::process::id()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.create(true).write(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&temporary)
            .map_err(|e| format!("{}: {e}", temporary.display()))?;
        file.write_all(source.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        #[cfg(windows)]
        if path.exists() {
            fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        fs::rename(&temporary, &path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

pub fn hash_password(password: &str) -> Result<String, String> {
    if password.len() < 8 {
        return Err("Developer bridge password must contain at least 8 characters".into());
    }
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|value| value.to_string())
        .map_err(|e| e.to_string())
}

pub fn verify_password(password: &str, encoded: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(encoded) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn random_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Network {
    V4(Ipv4Addr, u8),
    V6(Ipv6Addr, u8),
}

fn parse_network(value: &str) -> Option<Network> {
    let (address, prefix) = value
        .split_once('/')
        .map_or((value, None), |(address, prefix)| (address, Some(prefix)));
    let address: IpAddr = address.trim().parse().ok()?;
    match address {
        IpAddr::V4(address) => {
            let prefix = prefix.map(str::parse).transpose().ok()?.unwrap_or(32);
            (prefix <= 32).then_some(Network::V4(address, prefix))
        }
        IpAddr::V6(address) => {
            let prefix = prefix.map(str::parse).transpose().ok()?.unwrap_or(128);
            (prefix <= 128).then_some(Network::V6(address, prefix))
        }
    }
}

fn network_matches(network: &Network, address: IpAddr) -> bool {
    match (*network, address) {
        (Network::V4(network, prefix), IpAddr::V4(address)) => {
            let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix) };
            u32::from(network) & mask == u32::from(address) & mask
        }
        (Network::V6(network, prefix), IpAddr::V6(address)) => {
            let mask = if prefix == 0 { 0 } else { u128::MAX << (128 - prefix) };
            u128::from(network) & mask == u128::from(address) & mask
        }
        (Network::V4(network, prefix), IpAddr::V6(address)) => address
            .to_ipv4_mapped()
            .is_some_and(|address| network_matches(&Network::V4(network, prefix), IpAddr::V4(address))),
        _ => false,
    }
}

pub fn normalize_whitelist(values: &[String]) -> Result<Vec<String>, String> {
    let mut output = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        if parse_network(trimmed).is_none() {
            return Err(format!("Invalid developer bridge IP or CIDR: {trimmed}"));
        }
        if !output.iter().any(|item| item == trimmed) {
            output.push(trimmed.to_string());
        }
    }
    if output.is_empty() {
        return Err("Developer bridge whitelist cannot be empty".into());
    }
    Ok(output)
}

pub fn allowed(whitelist: &[String], address: IpAddr) -> bool {
    whitelist
        .iter()
        .filter_map(|value| parse_network(value))
        .any(|network| network_matches(&network, address))
}

pub fn bind_addresses(whitelist: &[String], port: u16) -> Vec<SocketAddr> {
    let loopback_only = whitelist.iter().all(|value| {
        let Some(network) = parse_network(value) else {
            return false;
        };
        match network {
            Network::V4(address, prefix) => prefix >= 8 && (address.is_loopback() || address.octets()[0] == 127),
            Network::V6(address, prefix) => prefix >= 128 && address.is_loopback(),
        }
    });
    if loopback_only {
        let mut addresses = Vec::new();
        if whitelist
            .iter()
            .filter_map(|value| parse_network(value))
            .any(|network| matches!(network, Network::V4(address, _) if address.is_loopback()))
        {
            addresses.push(SocketAddr::from(([127, 0, 0, 1], port)));
        }
        if whitelist
            .iter()
            .filter_map(|value| parse_network(value))
            .any(|network| matches!(network, Network::V6(address, _) if address.is_loopback()))
        {
            addresses.push(SocketAddr::from((Ipv6Addr::LOCALHOST, port)));
        }
        return addresses;
    }
    if whitelist
        .iter()
        .filter_map(|value| parse_network(value))
        .any(|network| matches!(network, Network::V6(address, _) if !address.is_loopback()))
    {
        vec![SocketAddr::from((Ipv6Addr::UNSPECIFIED, port))]
    } else {
        vec![SocketAddr::from(([0, 0, 0, 0], port))]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelist_matches_cidr_and_loopback() {
        let values = normalize_whitelist(&[
            "127.0.0.1".into(),
            "192.168.1.0/24".into(),
            "::1".into(),
        ])
        .unwrap();
        assert!(allowed(&values, "127.0.0.1".parse().unwrap()));
        assert!(allowed(&values, "192.168.1.42".parse().unwrap()));
        assert!(allowed(&values, "::1".parse().unwrap()));
        assert!(!allowed(&values, "10.0.0.1".parse().unwrap()));
        assert!(normalize_whitelist(&["not-an-ip".into()]).is_err());
        assert!(normalize_whitelist(&[]).is_err());
    }

    #[test]
    fn password_hash_roundtrip_rejects_short_passwords() {
        assert!(hash_password("short").is_err());
        let hash = hash_password("correct horse battery").unwrap();
        assert!(verify_password("correct horse battery", &hash));
        assert!(!verify_password("wrong password", &hash));
    }

    #[test]
    fn loopback_whitelist_binds_loopback_only() {
        let addresses = bind_addresses(&["127.0.0.1".into(), "::1".into()], 17331);
        assert!(addresses.iter().all(|address| address.ip().is_loopback()));
        assert_eq!(addresses.len(), 2);
        let lan = bind_addresses(&["192.168.1.0/24".into()], 17331);
        assert_eq!(lan[0].ip(), IpAddr::V4(Ipv4Addr::UNSPECIFIED));
    }
}
