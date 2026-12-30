// Publish only completely written files. A preflight existence check alone cannot
// protect a destination that another worker or application creates mid-transfer.
use std::{
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile, TempPath};

pub fn stage(directory: &Path) -> io::Result<NamedTempFile> {
    Builder::new()
        .prefix(".trakgrab-")
        .suffix(".mp3.part")
        .tempfile_in(directory)
}

pub fn publish(mut staged: TempPath, target: PathBuf, policy: &str) -> io::Result<Option<PathBuf>> {
    if policy == "overwrite" {
        staged.persist(&target).map_err(|err| err.error)?;
        return Ok(Some(target));
    }

    let stem = target.file_stem().unwrap_or_default().to_string_lossy();
    let mut candidate = target.clone();
    for index in 2..=10000 {
        match staged.persist_noclobber(&candidate) {
            Ok(()) => return Ok(Some(candidate)),
            Err(err) if err.error.kind() == ErrorKind::AlreadyExists => {
                if policy != "rename" {
                    return Ok(None);
                }
                staged = err.path;
                candidate = target.with_file_name(format!("{stem} ({index}).mp3"));
            }
            Err(err) => return Err(err.error),
        }
    }
    Err(io::Error::new(
        ErrorKind::AlreadyExists,
        "too many duplicate files",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Write, sync::Barrier, thread};

    fn concurrent_publish(directory: &Path, policy: &str) -> Vec<PathBuf> {
        let barrier = Barrier::new(4);
        thread::scope(|scope| {
            let jobs: Vec<_> = (0..4)
                .map(|byte| {
                    let barrier = &barrier;
                    scope.spawn(move || {
                        let mut file = stage(directory).unwrap();
                        file.write_all(&[byte; 4096]).unwrap();
                        let staged = file.into_temp_path();
                        barrier.wait();
                        publish(staged, directory.join("same.mp3"), policy).unwrap()
                    })
                })
                .collect();
            jobs.into_iter()
                .filter_map(|job| job.join().unwrap())
                .collect()
        })
    }

    #[test]
    fn rename_protects_all_parallel_writers() {
        let dir = tempfile::tempdir().unwrap();
        let paths = concurrent_publish(dir.path(), "rename");
        assert_eq!(paths.len(), 4);
        assert!(dir.path().join("same (4).mp3").is_file());
        let mut contents: Vec<_> = paths.iter().map(|p| fs::read(p).unwrap()).collect();
        contents.sort();
        for (n, data) in contents.iter().enumerate() {
            assert_eq!(data, &vec![n as u8; 4096]);
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
    }

    #[test]
    fn skip_publishes_only_one_complete_file() {
        let dir = tempfile::tempdir().unwrap();
        let paths = concurrent_publish(dir.path(), "skip");
        assert_eq!(paths.len(), 1);
        let data = fs::read(&paths[0]).unwrap();
        assert_eq!(data, vec![data[0]; 4096]);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn only_explicit_replace_can_change_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("existing.mp3");
        fs::write(&target, b"original").unwrap();
        drop(stage(dir.path()).unwrap());
        assert!(publish(
            stage(dir.path()).unwrap().into_temp_path(),
            target.clone(),
            "skip"
        )
        .unwrap()
        .is_none());
        assert_eq!(fs::read(&target).unwrap(), b"original");
        let mut replacement = stage(dir.path()).unwrap();
        replacement.write_all(b"new").unwrap();
        publish(replacement.into_temp_path(), target.clone(), "overwrite").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
