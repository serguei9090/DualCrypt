package com.enterprise.dualcrypt.auth;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.security.KeyStore;
import java.security.UnrecoverableKeyException;
import java.util.Arrays;
import java.util.concurrent.Executor;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Hardware-backed Android Keystore + BiometricPrompt bridge for wrapping and unwrapping
 * the DualCrypt vault key.
 *
 * Security invariants:
 * - AES-256-GCM key is generated inside AndroidKeyStore and never leaves hardware.
 * - User authentication is required on every cryptographic operation (timeout = 0 / -1).
 * - Key is invalidated automatically when device biometric enrollment changes.
 * - Unwrapped vault key bytes are never persisted on the Android side and are zeroed
 *   immediately after encryption/decryption.
 */
@CapacitorPlugin(name = "BiometricKeystore")
public class BiometricKeystorePlugin extends Plugin {

    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "dualcrypt_vault_biometric_key_v1";
    private static final String CIPHER_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_IV_LENGTH_BYTES = 12;
    private static final int GCM_TAG_LENGTH_BITS = 128;
    private static final int GCM_MIN_CIPHERTEXT_BYTES = GCM_IV_LENGTH_BYTES + 16;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        BiometricManager biometricManager = BiometricManager.from(getContext());
        int canAuth = biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);

        JSObject result = new JSObject();
        switch (canAuth) {
            case BiometricManager.BIOMETRIC_SUCCESS:
                result.put("available", true);
                result.put("hardwareBacked", true);
                result.put("status", "available");
                break;
            case BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED:
                result.put("available", false);
                result.put("hardwareBacked", true);
                result.put("status", "none_enrolled");
                result.put("reason", "No fingerprint or face biometrics are enrolled in Android security settings.");
                break;
            case BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE:
                result.put("available", false);
                result.put("hardwareBacked", false);
                result.put("status", "unavailable");
                result.put("reason", "This device does not have strong biometric hardware.");
                break;
            case BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE:
                result.put("available", false);
                result.put("hardwareBacked", false);
                result.put("status", "unavailable");
                result.put("reason", "Biometric hardware is currently unavailable.");
                break;
            case BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED:
                result.put("available", false);
                result.put("hardwareBacked", false);
                result.put("status", "unavailable");
                result.put("reason", "A security update is required before biometrics can be used.");
                break;
            default:
                result.put("available", false);
                result.put("hardwareBacked", false);
                result.put("status", "unavailable");
                result.put("reason", "Hardware biometric authentication is not available on this device.");
                break;
        }
        call.resolve(result);
    }

    @PluginMethod
    public void wrapVaultKey(PluginCall call) {
        String rawKeyBase64 = call.getString("rawKeyBase64");
        if (rawKeyBase64 == null || rawKeyBase64.isEmpty()) {
            call.reject("Missing vault key payload to wrap.", "INVALID_INPUT");
            return;
        }

        BiometricManager biometricManager = BiometricManager.from(getContext());
        if (biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Strong biometric hardware is unavailable or not enrolled.", "UNAVAILABLE");
            return;
        }

        final String title = call.getString("title", "Bind Hardware Biometrics");
        final String subtitle = call.getString(
                "subtitle",
                "Authenticate to bind your vault key to Android Hardware Keystore"
        );

        final byte[] rawKeyBytes;
        try {
            rawKeyBytes = Base64.decode(rawKeyBase64, Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            call.reject("Invalid base64 key payload.", "INVALID_INPUT");
            return;
        }

        final Cipher cipher;
        try {
            // Generate a fresh hardware-backed key whenever binding or re-binding.
            deleteKeyInternal();
            SecretKey secretKey = generateHardwareKey();
            cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey);
        } catch (Exception e) {
            Arrays.fill(rawKeyBytes, (byte) 0);
            call.reject("Failed to initialize Android Hardware Keystore cipher: " + e.getMessage(), "KEYSTORE_ERROR");
            return;
        }

        FragmentActivity activity = getActivity();
        if (activity == null) {
            Arrays.fill(rawKeyBytes, (byte) 0);
            call.reject("Android activity unavailable for biometric prompt.", "ERROR");
            return;
        }

        activity.runOnUiThread(() -> {
            Executor executor = ContextCompat.getMainExecutor(getContext());
            BiometricPrompt biometricPrompt = new BiometricPrompt(
                    activity,
                    executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(
                                @NonNull BiometricPrompt.AuthenticationResult result
                        ) {
                            try {
                                BiometricPrompt.CryptoObject cryptoObject = result.getCryptoObject();
                                if (cryptoObject == null || cryptoObject.getCipher() == null) {
                                    call.reject("Biometric CryptoObject missing after verification.", "KEYSTORE_ERROR");
                                    return;
                                }
                                Cipher authedCipher = cryptoObject.getCipher();
                                byte[] iv = authedCipher.getIV();
                                byte[] ciphertext = authedCipher.doFinal(rawKeyBytes);

                                byte[] combined = new byte[iv.length + ciphertext.length];
                                System.arraycopy(iv, 0, combined, 0, iv.length);
                                System.arraycopy(ciphertext, 0, combined, iv.length, ciphertext.length);

                                JSObject ret = new JSObject();
                                ret.put("wrappedKeyBase64", Base64.encodeToString(combined, Base64.NO_WRAP));
                                call.resolve(ret);
                            } catch (Exception e) {
                                call.reject("Failed to wrap vault key in hardware keystore: " + e.getMessage(), "KEYSTORE_ERROR");
                            } finally {
                                Arrays.fill(rawKeyBytes, (byte) 0);
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            Arrays.fill(rawKeyBytes, (byte) 0);
                            String code = isCancellationError(errorCode) ? "USER_CANCELLED" : "BIOMETRIC_ERROR";
                            call.reject(errString.toString(), code);
                        }

                        @Override
                        public void onAuthenticationFailed() {
                            // BiometricPrompt stays open for retry until user cancels or locks out.
                        }
                    }
            );

            BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("Use Master PIN")
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .build();

            biometricPrompt.authenticate(promptInfo, new BiometricPrompt.CryptoObject(cipher));
        });
    }

    @PluginMethod
    public void unwrapVaultKey(PluginCall call) {
        String wrappedKeyBase64 = call.getString("wrappedKeyBase64");
        if (wrappedKeyBase64 == null || wrappedKeyBase64.isEmpty()) {
            call.reject("Missing wrapped vault key payload.", "INVALID_INPUT");
            return;
        }

        BiometricManager biometricManager = BiometricManager.from(getContext());
        if (biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Strong biometric hardware is unavailable or not enrolled.", "UNAVAILABLE");
            return;
        }

        final byte[] combined;
        try {
            combined = Base64.decode(wrappedKeyBase64, Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            call.reject("Corrupted wrapped vault key encoding.", "INVALID_INPUT");
            return;
        }

        if (combined.length < GCM_MIN_CIPHERTEXT_BYTES) {
            call.reject("Wrapped vault key payload is truncated.", "INVALID_INPUT");
            return;
        }

        final byte[] iv = Arrays.copyOfRange(combined, 0, GCM_IV_LENGTH_BYTES);
        final byte[] ciphertext = Arrays.copyOfRange(combined, GCM_IV_LENGTH_BYTES, combined.length);

        final Cipher cipher;
        try {
            SecretKey secretKey = loadHardwareKey();
            if (secretKey == null) {
                call.reject(
                        "Hardware biometric key is missing or was reset. Enter your Master PIN to unlock and re-bind biometrics.",
                        "KEY_INVALIDATED"
                );
                return;
            }
            cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, secretKey, new GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv));
        } catch (KeyPermanentlyInvalidatedException | UnrecoverableKeyException e) {
            deleteKeyInternal();
            call.reject(
                    "Biometric credentials changed on this device. Enter your Master PIN to unlock and automatically re-bind biometrics.",
                    "KEY_INVALIDATED"
            );
            return;
        } catch (Exception e) {
            call.reject("Failed to initialize hardware decryption cipher: " + e.getMessage(), "KEYSTORE_ERROR");
            return;
        }

        final String title = call.getString("title", "Unlock DualCrypt Vault");
        final String subtitle = call.getString("subtitle", "Authenticate to unwrap your offline vault key");

        FragmentActivity activity = getActivity();
        if (activity == null) {
            call.reject("Android activity unavailable for biometric prompt.", "ERROR");
            return;
        }

        activity.runOnUiThread(() -> {
            Executor executor = ContextCompat.getMainExecutor(getContext());
            BiometricPrompt biometricPrompt = new BiometricPrompt(
                    activity,
                    executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(
                                @NonNull BiometricPrompt.AuthenticationResult result
                        ) {
                            byte[] rawKeyBytes = null;
                            try {
                                BiometricPrompt.CryptoObject cryptoObject = result.getCryptoObject();
                                if (cryptoObject == null || cryptoObject.getCipher() == null) {
                                    call.reject("Biometric CryptoObject missing after verification.", "KEYSTORE_ERROR");
                                    return;
                                }
                                rawKeyBytes = cryptoObject.getCipher().doFinal(ciphertext);
                                JSObject ret = new JSObject();
                                ret.put("rawKeyBase64", Base64.encodeToString(rawKeyBytes, Base64.NO_WRAP));
                                call.resolve(ret);
                            } catch (Exception e) {
                                call.reject(
                                        "Hardware keystore could not unwrap vault key. Enter your Master PIN to recover.",
                                        "KEY_INVALIDATED"
                                );
                            } finally {
                                if (rawKeyBytes != null) {
                                    Arrays.fill(rawKeyBytes, (byte) 0);
                                }
                            }
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            String code = isCancellationError(errorCode) ? "USER_CANCELLED" : "BIOMETRIC_ERROR";
                            call.reject(errString.toString(), code);
                        }

                        @Override
                        public void onAuthenticationFailed() {
                            // Allow user to retry on the system biometric dialog.
                        }
                    }
            );

            BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("Use Master PIN")
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .build();

            biometricPrompt.authenticate(promptInfo, new BiometricPrompt.CryptoObject(cipher));
        });
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        BiometricManager biometricManager = BiometricManager.from(getContext());
        if (biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Strong biometric hardware is unavailable or not enrolled.", "UNAVAILABLE");
            return;
        }

        final String title = call.getString("title", "Authorize DualCrypt Action");
        final String subtitle = call.getString("subtitle", "Verify your biometric identity");

        FragmentActivity activity = getActivity();
        if (activity == null) {
            call.reject("Android activity unavailable for biometric prompt.", "ERROR");
            return;
        }

        activity.runOnUiThread(() -> {
            Executor executor = ContextCompat.getMainExecutor(getContext());
            BiometricPrompt biometricPrompt = new BiometricPrompt(
                    activity,
                    executor,
                    new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(
                                @NonNull BiometricPrompt.AuthenticationResult result
                        ) {
                            JSObject ret = new JSObject();
                            ret.put("success", true);
                            call.resolve(ret);
                        }

                        @Override
                        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                            String code = isCancellationError(errorCode) ? "USER_CANCELLED" : "BIOMETRIC_ERROR";
                            call.reject(errString.toString(), code);
                        }

                        @Override
                        public void onAuthenticationFailed() {
                            // Allow user to retry on the system biometric dialog.
                        }
                    }
            );

            BiometricPrompt.PromptInfo promptInfo = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setSubtitle(subtitle)
                    .setNegativeButtonText("Cancel")
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                    .build();

            biometricPrompt.authenticate(promptInfo);
        });
    }

    @PluginMethod
    public void clearKey(PluginCall call) {
        deleteKeyInternal();
        call.resolve();
    }

    private SecretKey generateHardwareKey() throws Exception {
        KeyGenerator keyGenerator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES,
                ANDROID_KEYSTORE
        );
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
        )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG);
        } else {
            // Require fresh biometric auth via CryptoObject on every use.
            builder.setUserAuthenticationValidityDurationSeconds(-1);
        }

        keyGenerator.init(builder.build());
        return keyGenerator.generateKey();
    }

    private SecretKey loadHardwareKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
        keyStore.load(null);
        if (!keyStore.containsAlias(KEY_ALIAS)) {
            return null;
        }
        return (SecretKey) keyStore.getKey(KEY_ALIAS, null);
    }

    private void deleteKeyInternal() {
        try {
            KeyStore keyStore = KeyStore.getInstance(ANDROID_KEYSTORE);
            keyStore.load(null);
            if (keyStore.containsAlias(KEY_ALIAS)) {
                keyStore.deleteEntry(KEY_ALIAS);
            }
        } catch (Exception ignored) {
            // Best-effort cleanup of keystore alias
        }
    }

    private boolean isCancellationError(int errorCode) {
        return errorCode == BiometricPrompt.ERROR_USER_CANCELED
                || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                || errorCode == BiometricPrompt.ERROR_CANCELED;
    }
}
