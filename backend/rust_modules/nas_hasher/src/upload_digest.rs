use serde::{Deserialize, Serialize};
use sha2::{compress256, digest::generic_array::GenericArray};

#[derive(Clone, Deserialize, Serialize)]
pub struct UploadDigest {
    words: [u32; 8],
    tail: Vec<u8>,
    length: u64,
}

impl UploadDigest {
    pub fn new() -> Self {
        Self {
            words: [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19],
            tail: Vec::with_capacity(64),
            length: 0,
        }
    }

    pub fn valid_at(&self, offset: u64) -> bool {
        self.length == offset && self.tail.len() == (offset % 64) as usize
    }

    pub fn update(&mut self, mut bytes: &[u8]) {
        self.length += bytes.len() as u64;
        if !self.tail.is_empty() {
            let take = bytes.len().min(64 - self.tail.len());
            self.tail.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if self.tail.len() < 64 {
                return;
            }
            compress256(&mut self.words, &[GenericArray::clone_from_slice(&self.tail)]);
            self.tail.clear();
        }
        let mut blocks = bytes.chunks_exact(64);
        for block in &mut blocks {
            compress256(&mut self.words, &[GenericArray::clone_from_slice(block)]);
        }
        self.tail.extend_from_slice(blocks.remainder());
    }

    pub fn digest(&self) -> String {
        let mut padded = self.clone();
        let zeros = (119 - self.tail.len()) % 64;
        let mut suffix = vec![0; 1 + zeros];
        suffix[0] = 0x80;
        suffix.extend_from_slice(&self.length.wrapping_mul(8).to_be_bytes());
        padded.update(&suffix);
        padded.words.iter().map(|word| format!("{:08x}", word)).collect()
    }
}

pub fn file_identity(meta: &std::fs::Metadata) -> serde_json::Value {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        let mtime = meta.mtime() * 1_000_000_000 + meta.mtime_nsec();
        let ctime = meta.ctime() * 1_000_000_000 + meta.ctime_nsec();
        serde_json::json!([meta.dev(), meta.ino(), meta.len(), mtime, ctime])
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = meta;
        serde_json::Value::Null
    }
}

#[cfg(test)]
mod tests {
    use super::UploadDigest;
    use sha2::{Digest, Sha256};

    #[test]
    fn resumes_with_the_same_digest_at_block_and_padding_boundaries() {
        let payload: Vec<u8> = (0..1024).map(|i| (i % 251) as u8).collect();
        for split in [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128] {
            let mut prefix = UploadDigest::new();
            prefix.update(&payload[..split]);
            assert_eq!(prefix.digest(), format!("{:x}", Sha256::digest(&payload[..split])));
            let wire = serde_json::to_vec(&prefix).unwrap();
            let mut resumed: UploadDigest = serde_json::from_slice(&wire).unwrap();
            assert!(resumed.valid_at(split as u64));
            for bytes in payload[split..].chunks(73) {
                resumed.update(bytes);
            }
            assert_eq!(resumed.digest(), format!("{:x}", Sha256::digest(&payload)));
        }
    }
}
