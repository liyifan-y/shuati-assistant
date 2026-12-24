//! 凭据层：API Key 只保存在受 Windows DPAPI 保护的本机用户目录中。
//! 不写入 SQLite、前端 state、日志、备份包或版本库。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::error::{AppError, AppResult};

pub trait CredentialStore: Send + Sync {
    fn set(&self, provider: &str, secret: &str) -> AppResult<()>;
    fn get(&self, provider: &str) -> AppResult<Option<String>>;
    fn delete(&self, provider: &str) -> AppResult<()>;
    fn is_configured(&self, provider: &str) -> bool {
        matches!(self.get(provider), Ok(Some(s)) if !s.is_empty())
    }
}

/// DPAPI 加密文件存储：每个 provider 一个 `<provider>.bin`，内容为 CryptProtectData 密文。
pub struct DpapiCredentialStore {
    dir: PathBuf,
}

impl DpapiCredentialStore {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn path_for(&self, provider: &str) -> AppResult<PathBuf> {
        let safe: String = provider.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
        if safe.is_empty() {
            return Err(AppError::validation("无效的 provider 名称"));
        }
        Ok(self.dir.join(format!("{safe}.bin")))
    }
}

impl CredentialStore for DpapiCredentialStore {
    fn set(&self, provider: &str, secret: &str) -> AppResult<()> {
        let secret = secret.trim();
        if secret.is_empty() {
            return Err(AppError::validation("API Key 不能为空"));
        }
        if secret.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(AppError::validation("API Key 不能包含空白字符或换行"));
        }
        let path = self.path_for(provider)?;
        std::fs::create_dir_all(&self.dir).map_err(|_| AppError::io("无法创建凭据目录"))?;
        let blob = dpapi::protect(secret.as_bytes())?;
        // 先写临时文件再原子替换，避免半写
        let tmp = path.with_extension("bin.tmp");
        std::fs::write(&tmp, &blob).map_err(|_| AppError::io("写入凭据失败"))?;
        std::fs::rename(&tmp, &path).map_err(|_| AppError::io("保存凭据失败"))?;
        Ok(())
    }

    fn get(&self, provider: &str) -> AppResult<Option<String>> {
        let path = self.path_for(provider)?;
        if !path.exists() {
            return Ok(None);
        }
        let blob = std::fs::read(&path).map_err(|_| AppError::io("读取凭据失败"))?;
        let plain = dpapi::unprotect(&blob)?;
        let s = String::from_utf8(plain).map_err(|_| AppError::new("credential_error", "凭据内容已损坏"))?;
        Ok(Some(s))
    }

    fn delete(&self, provider: &str) -> AppResult<()> {
        let path = self.path_for(provider)?;
        if path.exists() {
            std::fs::remove_file(&path).map_err(|_| AppError::io("删除凭据失败"))?;
        }
        Ok(())
    }

    fn is_configured(&self, provider: &str) -> bool {
        match self.path_for(provider) {
            Ok(p) => std::fs::metadata(p).map(|m| m.len() > 0).unwrap_or(false),
            Err(_) => false,
        }
    }
}

/// 内存凭据存储：仅用于自动化测试（fake adapter），不落盘。
#[derive(Default)]
pub struct MemoryCredentialStore {
    map: Mutex<HashMap<String, String>>,
}

impl MemoryCredentialStore {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn with(provider: &str, secret: &str) -> Self {
        let s = Self::default();
        s.set(provider, secret).unwrap();
        s
    }
}

impl CredentialStore for MemoryCredentialStore {
    fn set(&self, provider: &str, secret: &str) -> AppResult<()> {
        let secret = secret.trim();
        if secret.is_empty() {
            return Err(AppError::validation("API Key 不能为空"));
        }
        self.map.lock().unwrap().insert(provider.to_string(), secret.to_string());
        Ok(())
    }
    fn get(&self, provider: &str) -> AppResult<Option<String>> {
        Ok(self.map.lock().unwrap().get(provider).cloned())
    }
    fn delete(&self, provider: &str) -> AppResult<()> {
        self.map.lock().unwrap().remove(provider);
        Ok(())
    }
}

#[cfg(windows)]
mod dpapi {
    use super::*;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB};

    pub fn protect(plain: &[u8]) -> AppResult<Vec<u8>> {
        unsafe {
            let in_blob = CRYPT_INTEGER_BLOB { cbData: plain.len() as u32, pbData: plain.as_ptr() as *mut u8 };
            let mut out_blob = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
            let ok = CryptProtectData(
                &in_blob,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            );
            if ok == 0 {
                return Err(AppError::new("credential_error", "系统凭据加密失败（DPAPI）"));
            }
            let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
            LocalFree(out_blob.pbData as *mut core::ffi::c_void);
            Ok(slice)
        }
    }

    pub fn unprotect(blob: &[u8]) -> AppResult<Vec<u8>> {
        unsafe {
            let in_blob = CRYPT_INTEGER_BLOB { cbData: blob.len() as u32, pbData: blob.as_ptr() as *mut u8 };
            let mut out_blob = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
            let ok = CryptUnprotectData(
                &in_blob,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            );
            if ok == 0 {
                return Err(AppError::new("credential_error", "系统凭据解密失败（可能由其他 Windows 用户或机器加密）"));
            }
            let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize).to_vec();
            LocalFree(out_blob.pbData as *mut core::ffi::c_void);
            Ok(slice)
        }
    }
}

#[cfg(not(windows))]
mod dpapi {
    use super::*;
    pub fn protect(_plain: &[u8]) -> AppResult<Vec<u8>> {
        Err(AppError::new("credential_error", "仅 Windows 支持 DPAPI 凭据保护"))
    }
    pub fn unprotect(_blob: &[u8]) -> AppResult<Vec<u8>> {
        Err(AppError::new("credential_error", "仅 Windows 支持 DPAPI 凭据保护"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_store_roundtrip() {
        let s = MemoryCredentialStore::new();
        assert!(!s.is_configured("volcengine"));
        s.set("volcengine", "sk-test-123456").unwrap();
        assert!(s.is_configured("volcengine"));
        assert_eq!(s.get("volcengine").unwrap().as_deref(), Some("sk-test-123456"));
        s.delete("volcengine").unwrap();
        assert!(!s.is_configured("volcengine"));
        assert!(s.set("volcengine", "   ").is_err());
    }

    #[test]
    fn dpapi_store_roundtrip_and_ciphertext_is_not_plain() {
        let dir = std::env::temp_dir().join(format!("cpa-secure-test-{}", uuid::Uuid::new_v4()));
        let store = DpapiCredentialStore::new(dir.clone());
        store.set("volcengine", "ark-secret-value-001").unwrap();
        let raw = std::fs::read(dir.join("volcengine.bin")).unwrap();
        assert!(!raw.windows(10).any(|w| w == b"ark-secret"));
        assert_eq!(store.get("volcengine").unwrap().as_deref(), Some("ark-secret-value-001"));
        store.delete("volcengine").unwrap();
        assert!(!store.is_configured("volcengine"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
