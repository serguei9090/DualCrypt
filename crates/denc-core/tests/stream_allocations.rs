use denc_core::cipher::{
    decrypt_stream_chunks, encrypt_stream_chunks, CipherSuite, DEFAULT_CHUNK_SIZE, TAG_SIZE,
};
use sha2::{Digest, Sha256};
use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

struct CountingAllocator;

static COUNTING_ACTIVE: AtomicBool = AtomicBool::new(false);
static ALLOC_COUNT: AtomicUsize = AtomicUsize::new(0);
static TEST_SERIALIZE: Mutex<()> = Mutex::new(());

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if COUNTING_ACTIVE.load(Ordering::Relaxed) {
            ALLOC_COUNT.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        if COUNTING_ACTIVE.load(Ordering::Relaxed) {
            ALLOC_COUNT.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

fn count_allocations<F: FnOnce()>(f: F) -> usize {
    let _guard = TEST_SERIALIZE.lock().unwrap_or_else(|e| e.into_inner());
    ALLOC_COUNT.store(0, Ordering::SeqCst);
    COUNTING_ACTIVE.store(true, Ordering::SeqCst);
    f();
    COUNTING_ACTIVE.store(false, Ordering::SeqCst);
    ALLOC_COUNT.load(Ordering::SeqCst)
}

fn make_deterministic_payload(len: usize) -> Vec<u8> {
    let mut data = vec![0u8; len];
    for (i, byte) in data.iter_mut().enumerate() {
        *byte = ((i.wrapping_mul(31).wrapping_add(17)) & 0xFF) as u8;
    }
    data
}

fn measure_stream_allocations(suite: CipherSuite, num_chunks: usize) -> (usize, usize) {
    let key = [0x42u8; 32];
    let base_nonce = [0x24u8; 24];
    let header_aad = b"DENC_ALLOCATION_REGRESSION_AAD_V2";
    let payload_len = num_chunks * DEFAULT_CHUNK_SIZE;
    let plaintext = make_deterministic_payload(payload_len);

    // Pre-allocate output buffers so writer growth does not contribute to measured allocations.
    let encrypted_capacity = payload_len + (num_chunks + 1) * (4 + TAG_SIZE);
    let mut encrypted = Vec::with_capacity(encrypted_capacity);

    let encrypt_allocs = count_allocations(|| {
        encrypt_stream_chunks(
            &mut Cursor::new(&plaintext),
            &mut encrypted,
            &key,
            &base_nonce,
            suite,
            header_aad,
            payload_len as u64,
            DEFAULT_CHUNK_SIZE,
            |_, _| {},
            None,
        )
        .expect("encrypt_stream_chunks failed");
    });

    let mut decrypted = Vec::with_capacity(payload_len);
    let cipher_len = encrypted.len() as u64;

    let decrypt_allocs = count_allocations(|| {
        decrypt_stream_chunks(
            &mut Cursor::new(&encrypted),
            &mut decrypted,
            &key,
            &base_nonce,
            suite,
            header_aad,
            cipher_len,
            |_, _| {},
            None,
        )
        .expect("decrypt_stream_chunks failed");
    });

    assert_eq!(plaintext, decrypted, "roundtrip mismatch for {:?}", suite);
    (encrypt_allocs, decrypt_allocs)
}

#[test]
fn test_constant_heap_allocations_all_ciphers() {
    for suite in [CipherSuite::Aes256Gcm, CipherSuite::XChaCha20Poly1305] {
        let (enc_small, dec_small) = measure_stream_allocations(suite, 4);
        let (enc_large, dec_large) = measure_stream_allocations(suite, 32);

        assert_eq!(
            enc_small, enc_large,
            "{:?} encrypt_stream_chunks heap allocations grew with chunk count: 4 chunks={enc_small}, 32 chunks={enc_large}",
            suite
        );
        assert_eq!(
            dec_small, dec_large,
            "{:?} decrypt_stream_chunks heap allocations grew with chunk count: 4 chunks={dec_small}, 32 chunks={dec_large}",
            suite
        );
        assert!(
            enc_large <= 3,
            "{:?} encrypt_stream_chunks performed unexpected allocations: {enc_large}",
            suite
        );
        assert!(
            dec_large <= 2,
            "{:?} decrypt_stream_chunks performed unexpected allocations: {dec_large}",
            suite
        );
    }
}

/// Throughput benchmark on a 64 MiB payload for both AES-256-GCM and XChaCha20-Poly1305.
/// Run with:
/// `cargo test --release -p denc-core --test stream_allocations bench_streaming_throughput_64mib -- --ignored --nocapture`
#[test]
#[ignore]
fn bench_streaming_throughput_64mib() {
    const PAYLOAD_SIZE: usize = 64 * 1024 * 1024; // 64 MiB
    const ITERATIONS: usize = 3;
    let num_chunks = PAYLOAD_SIZE / DEFAULT_CHUNK_SIZE;
    let key = [0x99u8; 32];
    let base_nonce = [0x33u8; 24];
    let header_aad = b"DENC_BENCHMARK_HEADER_AAD_64MIB";
    let plaintext = make_deterministic_payload(PAYLOAD_SIZE);

    for suite in [CipherSuite::Aes256Gcm, CipherSuite::XChaCha20Poly1305] {
        let encrypted_capacity = PAYLOAD_SIZE + (num_chunks + 1) * (4 + TAG_SIZE);
        let mut encrypted = Vec::with_capacity(encrypted_capacity);
        let mut decrypted = Vec::with_capacity(PAYLOAD_SIZE);

        let mut best_enc_secs = f64::MAX;
        let mut best_dec_secs = f64::MAX;
        let mut enc_allocs = 0;
        let mut dec_allocs = 0;
        let mut cipher_digest = String::new();

        for iter in 0..ITERATIONS {
            encrypted.clear();
            let t0 = Instant::now();
            let a_enc = count_allocations(|| {
                encrypt_stream_chunks(
                    &mut Cursor::new(&plaintext),
                    &mut encrypted,
                    &key,
                    &base_nonce,
                    suite,
                    header_aad,
                    PAYLOAD_SIZE as u64,
                    DEFAULT_CHUNK_SIZE,
                    |_, _| {},
                    None,
                )
                .expect("benchmark encrypt failed");
            });
            let enc_secs = t0.elapsed().as_secs_f64();
            if enc_secs < best_enc_secs {
                best_enc_secs = enc_secs;
            }
            enc_allocs = a_enc;

            if iter == 0 {
                let hash = Sha256::digest(&encrypted);
                cipher_digest = hash.iter().map(|b| format!("{b:02x}")).collect();
            }

            decrypted.clear();
            let cipher_len = encrypted.len() as u64;
            let t1 = Instant::now();
            let a_dec = count_allocations(|| {
                decrypt_stream_chunks(
                    &mut Cursor::new(&encrypted),
                    &mut decrypted,
                    &key,
                    &base_nonce,
                    suite,
                    header_aad,
                    cipher_len,
                    |_, _| {},
                    None,
                )
                .expect("benchmark decrypt failed");
            });
            let dec_secs = t1.elapsed().as_secs_f64();
            if dec_secs < best_dec_secs {
                best_dec_secs = dec_secs;
            }
            dec_allocs = a_dec;

            assert_eq!(plaintext.len(), decrypted.len());
            assert_eq!(plaintext, decrypted);
        }

        let enc_mibs = (PAYLOAD_SIZE as f64 / (1024.0 * 1024.0)) / best_enc_secs;
        let dec_mibs = (PAYLOAD_SIZE as f64 / (1024.0 * 1024.0)) / best_dec_secs;

        println!(
            "[{:?}] 64 MiB ({} chunks): encrypt={:.4}s ({:.1} MiB/s, allocs={}), decrypt={:.4}s ({:.1} MiB/s, allocs={}), ciphertext_sha256={}",
            suite, num_chunks, best_enc_secs, enc_mibs, enc_allocs, best_dec_secs, dec_mibs, dec_allocs, cipher_digest
        );
    }
}
