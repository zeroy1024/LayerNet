use super::*;
use std::{fs, path::Path, process::Command};

#[derive(Default, Clone)]
pub struct Disk {
    pub bytes: Option<u64>,
    pub wal: Option<u64>,
    pub available: Option<u64>,
    pub free_percent: Option<f64>,
    pub backup: Option<i64>,
    pub readable: bool,
}
pub fn disk(path: &Path) -> Disk {
    let mut wal = path.as_os_str().to_owned();
    wal.push("-wal");
    let snapshots = crate::maintenance::snapshots(&crate::maintenance::directory(path));
    let mut disk = Disk {
        bytes: fs::metadata(path).ok().map(|m| m.len()),
        wal: match fs::metadata(wal) {
            Ok(m) => Some(m.len()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(0),
            _ => None,
        },
        readable: snapshots.is_ok(),
        backup: snapshots
            .ok()
            .and_then(|rows| rows.iter().find(|f| f.kind == "backup").map(|r| r.at)),
        ..Default::default()
    };
    if let Some((free, pct)) = space(path) {
        disk.available = Some(free);
        disk.free_percent = Some(pct);
    }
    disk
}
fn space(path: &Path) -> Option<(u64, f64)> {
    let result = Command::new("/bin/df")
        .env_clear()
        .env("LC_ALL", "C")
        .arg("-Pk")
        .arg(fs::canonicalize(path).ok()?)
        .output()
        .ok()?;
    if !result.status.success() {
        return None;
    }
    let out = String::from_utf8(result.stdout).ok()?;
    let mut columns = out.lines().nth(1)?.split_whitespace();
    let used = columns.nth(2)?.parse::<u64>().ok()?;
    let free = columns.next()?.parse::<u64>().ok()?;
    (used + free > 0).then(|| (free * 1024, 100. * free as f64 / (used + free) as f64))
}

#[derive(Default)]
pub struct Process {
    previous: Option<(Instant, u64)>,
    ticks: Option<u64>,
}
impl Process {
    pub fn new() -> Self {
        // Linux AT_CLKTCK, independent of USER_HZ and CPU quota. On unsupported
        // platforms unavailable samples stay null rather than simulating zero.
        let ticks = fs::read("/proc/self/auxv").ok().and_then(|v| {
            let n = size_of::<usize>();
            v.chunks_exact(n * 2).find_map(|pair| {
                let tag = usize::from_ne_bytes(pair[..n].try_into().ok()?);
                let val = usize::from_ne_bytes(pair[n..].try_into().ok()?);
                (tag == 17 && val > 0).then_some(val as u64)
            })
        });
        Self {
            ticks,
            previous: None,
        }
    }
    fn cpu(&mut self) -> Option<f64> {
        let ticks = self.ticks?;
        let stat = fs::read_to_string("/proc/self/stat").ok()?;
        let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
        let total = fields.nth(11)?.parse::<u64>().ok()? + fields.next()?.parse::<u64>().ok()?;
        let (at, prev) = self.previous.replace((Instant::now(), total))?;
        Some(total.checked_sub(prev)? as f64 * 100. / ticks as f64 / at.elapsed().as_secs_f64())
    }
    pub fn read(&mut self) -> (Option<f64>, Option<u64>, Option<usize>) {
        let rss = fs::read_to_string("/proc/self/status")
            .ok()
            .and_then(|v| {
                v.lines().find_map(|line| {
                    line.strip_prefix("VmRSS:")?
                        .split_whitespace()
                        .next()?
                        .parse::<u64>()
                        .ok()
                })
            })
            .map(|k| k * 1024);
        let fds = fs::read_dir("/proc/self/fd")
            .ok()
            .map(|d| d.count().saturating_sub(1));
        (self.cpu(), rss, fds)
    }
}
