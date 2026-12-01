use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::os::unix::fs::MetadataExt;
use std::path::Path;

fn publish(source: &Path, staged: &Path, target: &Path, overwrite: bool, expected: &[String]) -> io::Result<()> {
    let metadata = fs::metadata(source)?;
    let version = [
        metadata.dev().to_string(),
        metadata.ino().to_string(),
        metadata.len().to_string(),
        (i128::from(metadata.mtime()) * 1_000_000_000 + i128::from(metadata.mtime_nsec())).to_string(),
        (i128::from(metadata.ctime()) * 1_000_000_000 + i128::from(metadata.ctime_nsec())).to_string(),
    ];
    if !metadata.is_file() || version != expected {
        return Err(io::Error::new(ErrorKind::InvalidData, "USB source changed during copy"));
    }
    let dir = target.parent().ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "missing destination directory"))?;
    if staged.parent() != Some(dir) || !fs::symlink_metadata(staged)?.is_file() {
        return Err(io::Error::new(ErrorKind::InvalidData, "invalid USB staging file"));
    }
    let file = File::open(staged)?;
    if file.metadata()?.len() != metadata.len() {
        return Err(io::Error::new(ErrorKind::UnexpectedEof, "incomplete USB copy"));
    }
    file.sync_all()?;
    if overwrite {
        fs::rename(staged, target)?;
    } else {
        fs::hard_link(staged, target)?;
        fs::remove_file(staged)?;
    }
    File::open(dir)?.sync_all()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 10 || !matches!(args[4].as_str(), "replace" | "create") {
        std::process::exit(2);
    }
    if let Err(error) = publish(Path::new(&args[1]), Path::new(&args[2]), Path::new(&args[3]), args[4] == "replace", &args[5..]) {
        eprintln!("{}", error);
        std::process::exit(if error.kind() == ErrorKind::AlreadyExists { 3 } else { 1 });
    }
}
