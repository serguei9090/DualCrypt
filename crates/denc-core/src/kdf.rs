use crate::error::DencError;
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use rand::rngs::OsRng;
use rand::RngCore;
use zeroize::Zeroize;

pub const SALT_LEN: usize = 32;
pub const KEY_LEN: usize = 32;

/// Derives a 256-bit symmetric key from a password and salt using Argon2id.
pub fn derive_key_argon2id(password: &[u8], salt: &[u8]) -> Result<[u8; KEY_LEN], DencError> {
    if salt.len() < 16 {
        return Err(DencError::KdfError(
            "Salt must be at least 16 bytes".to_string(),
        ));
    }

    // Enterprise Argon2id parameters (m_cost = 64 MB, t_cost = 3, p_cost = 4)
    let params =
        Params::new(65536, 3, 4, Some(KEY_LEN)).map_err(|e| DencError::KdfError(e.to_string()))?;

    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);

    let mut key = [0u8; KEY_LEN];
    argon2
        .hash_password_into(password, salt, &mut key)
        .map_err(|e| DencError::KdfError(e.to_string()))?;

    Ok(key)
}

/// Generates a cryptographically secure 32-byte salt using OsRng.
pub fn generate_salt() -> [u8; SALT_LEN] {
    let mut salt = [0u8; SALT_LEN];
    OsRng.fill_bytes(&mut salt);
    salt
}

/// Helper struct that holds derived key material and automatically zeroizes memory on drop.
pub struct ZeroizedKey {
    pub key: [u8; KEY_LEN],
}

impl Drop for ZeroizedKey {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

/// Tuple returned by [`encrypt_bytes_with_pin`]: `(salt, nonce, ciphertext)`.
pub(crate) type PinEncryptedPayload = ([u8; SALT_LEN], [u8; 12], Vec<u8>);

/// Encrypts arbitrary bytes with a PIN/passphrase using Argon2id + AES-256-GCM.
///
/// Generates a fresh 32-byte salt and 12-byte random nonce, binds the salt as AAD,
/// and zeroizes the derived key immediately after initializing the AEAD cipher.
pub(crate) fn encrypt_bytes_with_pin(
    plaintext: &[u8],
    pin: &str,
    err_msg: &str,
) -> Result<PinEncryptedPayload, DencError> {
    let salt = generate_salt();
    let mut key = derive_key_argon2id(pin.as_bytes(), &salt)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    key.zeroize();

    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);

    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad: &salt,
            },
        )
        .map_err(|_| DencError::Custom(err_msg.to_string()))?;

    Ok((salt, nonce, ciphertext))
}

/// Decrypts bytes encrypted by [`encrypt_bytes_with_pin`].
///
/// Derives the key with Argon2id, zeroizes it immediately after initializing the
/// AEAD cipher, and authenticates `salt` as AAD.
pub(crate) fn decrypt_bytes_with_pin(
    ciphertext: &[u8],
    salt: &[u8; SALT_LEN],
    nonce: &[u8; 12],
    pin: &str,
    err_msg: &str,
) -> Result<Vec<u8>, DencError> {
    let mut key = derive_key_argon2id(pin.as_bytes(), salt)?;
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    key.zeroize();

    cipher
        .decrypt(
            Nonce::from_slice(nonce),
            Payload {
                msg: ciphertext,
                aad: salt,
            },
        )
        .map_err(|_| DencError::Custom(err_msg.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_argon2id_derivation() {
        let password = b"P@ssw0rdEnterprise2026";
        let salt = generate_salt();
        let key1 = derive_key_argon2id(password, &salt).expect("KDF failed");
        let key2 = derive_key_argon2id(password, &salt).expect("KDF failed");
        assert_eq!(key1, key2);

        let salt2 = generate_salt();
        let key3 = derive_key_argon2id(password, &salt2).expect("KDF failed");
        assert_ne!(key1, key3);
    }

    #[test]
    fn test_pin_crypto_roundtrip_wrong_pin_and_tampered_aad() {
        let plaintext = b"sensitive custodian key material";
        let pin = "Pin#2026";
        let enc_err = "Failed to encrypt test payload";
        let dec_err = "Invalid PIN for test payload";

        let (salt, nonce, ciphertext) =
            encrypt_bytes_with_pin(plaintext, pin, enc_err).expect("PIN encryption failed");

        // Roundtrip with correct PIN
        let decrypted = decrypt_bytes_with_pin(&ciphertext, &salt, &nonce, pin, dec_err)
            .expect("PIN decryption failed");
        assert_eq!(decrypted, plaintext);

        // Wrong PIN rejection preserves error message
        let wrong_pin_err =
            decrypt_bytes_with_pin(&ciphertext, &salt, &nonce, "WrongPin", dec_err).unwrap_err();
        assert!(matches!(wrong_pin_err, DencError::Custom(msg) if msg == dec_err));

        // Tampered salt (changes AAD and derived key) is rejected
        let mut tampered_salt = salt;
        tampered_salt[0] ^= 0xFF;
        let tampered_salt_err =
            decrypt_bytes_with_pin(&ciphertext, &tampered_salt, &nonce, pin, dec_err).unwrap_err();
        assert!(matches!(tampered_salt_err, DencError::Custom(msg) if msg == dec_err));

        // Ciphertext encrypted with identical key & nonce but different AAD is rejected
        let mut key = derive_key_argon2id(pin.as_bytes(), &salt).expect("KDF failed");
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
        key.zeroize();
        let wrong_aad_ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad: b"tampered-aad",
                },
            )
            .expect("Direct AEAD encryption failed");
        let tampered_aad_err =
            decrypt_bytes_with_pin(&wrong_aad_ct, &salt, &nonce, pin, dec_err).unwrap_err();
        assert!(matches!(tampered_aad_err, DencError::Custom(msg) if msg == dec_err));
    }
}
