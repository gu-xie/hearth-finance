//! Multi-tenant context, storage backend descriptors, and per-household HKDF
//! envelope encryption for Phase 2 Managed Cloud Vault (`PostgresStore` + RLS).

use crate::db::MasterKey;
use crate::types::UserRole;
use crate::vault::VaultError;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hkdf::Hkdf;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

const TENANT_VAULT_HKDF_SALT: &[u8] = b"hearth-cloud-vault-v1";
const XCHACHA_NONCE_LEN: usize = 24;

/// Active storage backend behind the dual-backend boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageBackendKind {
    SqlCipher,
    PostgresRls,
}

/// Platform-level role distinct from per-household `UserRole`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlatformRole {
    Superadmin,
    User,
}

/// Scoped tenant identity threaded through every dual-backend repository call.
///
/// In `SqlCipher` (self-hosted) mode `household_id` defaults to `"default"`.
/// In `PostgresRls` (SaaS Cloud Vault) mode each transaction binds
/// `SELECT set_config('app.current_household_id', $1, true)` to `household_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TenantContext {
    pub household_id: String,
    pub user_id: String,
    pub household_role: UserRole,
    pub platform_role: PlatformRole,
}

impl TenantContext {
    pub fn single_household(user_id: impl Into<String>, role: UserRole) -> Self {
        Self {
            household_id: "default".to_string(),
            user_id: user_id.into(),
            household_role: role,
            platform_role: PlatformRole::User,
        }
    }
}

/// Minimal async-agnostic trait describing the active storage backend and
/// tenant-scoped readiness contract shared by `SqlCipherStore` and `PostgresStore`.
pub trait TenantStorageBackend: Send + Sync {
    fn kind(&self) -> StorageBackendKind;
    fn requires_rls_session_binding(&self) -> bool {
        self.kind() == StorageBackendKind::PostgresRls
    }
}

#[derive(Zeroize, ZeroizeOnDrop)]
pub struct TenantVaultKey([u8; 32]);

impl TenantVaultKey {
    /// Derives a unique 256-bit subkey for `household_id` from the platform `MasterKey`.
    pub fn derive(master_key: &MasterKey, household_id: &str) -> Result<Self, VaultError> {
        if household_id.trim().is_empty() {
            return Err(VaultError::EmptyKey);
        }
        let hk = Hkdf::<Sha256>::new(Some(TENANT_VAULT_HKDF_SALT), master_key.as_bytes());
        let mut okm = [0u8; 32];
        hk.expand(household_id.as_bytes(), &mut okm)
            .map_err(|_| VaultError::Kdf)?;
        Ok(Self(okm))
    }

    pub fn encrypt(
        &self,
        household_id: &str,
        key_name: &str,
        plaintext: &str,
    ) -> Result<([u8; XCHACHA_NONCE_LEN], Vec<u8>), VaultError> {
        if household_id.is_empty() || key_name.is_empty() {
            return Err(VaultError::EmptyKey);
        }
        let mut nonce = [0u8; XCHACHA_NONCE_LEN];
        OsRng.fill_bytes(&mut nonce);
        let aad = format!("{household_id}:{key_name}");
        let cipher = XChaCha20Poly1305::new((&self.0).into());
        let ciphertext = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| VaultError::Encrypt)?;
        Ok((nonce, ciphertext))
    }

    pub fn decrypt(
        &self,
        household_id: &str,
        key_name: &str,
        nonce: &[u8],
        ciphertext: &[u8],
    ) -> Result<Zeroizing<String>, VaultError> {
        if household_id.is_empty() || key_name.is_empty() {
            return Err(VaultError::EmptyKey);
        }
        if nonce.len() != XCHACHA_NONCE_LEN {
            return Err(VaultError::InvalidNonce);
        }
        let aad = format!("{household_id}:{key_name}");
        let cipher = XChaCha20Poly1305::new((&self.0).into());
        let plaintext = cipher
            .decrypt(
                XNonce::from_slice(nonce),
                Payload {
                    msg: ciphertext,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| VaultError::Decrypt)?;
        let decoded = String::from_utf8(plaintext).map_err(|_| VaultError::Decrypt)?;
        Ok(Zeroizing::new(decoded))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tenant_hkdf_keys_isolate_households_and_bind_aad() {
        let master = MasterKey::from_bytes([0x99; 32]);
        let key_a = TenantVaultKey::derive(&master, "hh-alpha").expect("derive A");
        let key_b = TenantVaultKey::derive(&master, "hh-beta").expect("derive B");

        let (nonce, ct) = key_a
            .encrypt("hh-alpha", "ai.byo.api_key", "sk-secret-alpha")
            .expect("encrypt");

        // Correct household decrypts cleanly.
        assert_eq!(
            key_a
                .decrypt("hh-alpha", "ai.byo.api_key", &nonce, &ct)
                .unwrap()
                .as_str(),
            "sk-secret-alpha"
        );

        // Different household key or swapped AAD must fail decryption.
        assert!(key_b
            .decrypt("hh-beta", "ai.byo.api_key", &nonce, &ct)
            .is_err());
        assert!(key_b
            .decrypt("hh-alpha", "ai.byo.api_key", &nonce, &ct)
            .is_err());
        assert!(key_a
            .decrypt("hh-alpha", "ai.other.key", &nonce, &ct)
            .is_err());
    }
}
