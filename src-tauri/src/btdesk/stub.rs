use super::*;

pub struct Platform;

impl Platform {
    pub fn new() -> Self { Platform }
    pub async fn available(&self) -> bool { false }
    pub async fn prepare(&self) -> bool { false }
    pub async fn start_server(&self, _on_incoming: OnIncoming) -> Result<(), String> { Err("bluetooth mode isn't supported here :(".into()) }
    pub async fn stop_server(&self) {}
    pub async fn scan(&self, _on_device: OnDevice) {}
    pub async fn make_discoverable(&self) -> Result<(), String> { Err("unsupported".into()) }
    pub async fn dial(&self, _address: &str) -> Result<BoxLink, String> { Err("unsupported".into()) }
    pub async fn name_of(&self, _address: &str) -> Option<String> { None }
}