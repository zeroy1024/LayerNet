//! Offline restore. No HTTP listener or background workers are started here.
use super::{PartialSnapshot, ensure_standalone, inspect};
use crate::{Control, auth::Auth, database};
use anyhow::{Context, Result, ensure};
use std::{
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
};
use uuid::Uuid;

fn check_target(target: &Path, replace: bool, source: &Path) -> Result<bool> {
    super::check_sidecars(target)?;
    match target.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        result => ensure!(result?.is_file(), "目标必须是普通文件"),
    }
    ensure!(
        replace,
        "目标已存在，如需保留旧库并替换，请显式指定 --replace"
    );
    ensure!(
        target.canonicalize()? != source.canonicalize()?,
        "不能覆盖备份本身"
    );
    let mut header = [0; 16];
    fs::File::open(target)?.read_exact(&mut header)?;
    ensure!(
        &header == b"SQLite format 3\0",
        "目标不是 SQLite 数据库，请改用新路径"
    );
    Ok(true)
}

pub async fn restore_offline() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(2).collect();
    let replace = match args.as_slice() {
        [_] => false,
        [_, flag] if flag == "--replace" => true,
        _ => anyhow::bail!("用法：layernet-server restore <备份文件> [--replace]"),
    };
    ensure!(
        env::var_os("LAYERNET_DB").is_some_and(|p| !p.is_empty()),
        "请显式设置目标路径 LAYERNET_DB"
    );
    let source = PathBuf::from(&args[0]);
    let target = database::sqlite_path()?;
    ensure_standalone(&source)?;
    let _lock = database::lock_sqlite(&target)?;
    let existed = check_target(&target, replace, &source)?;
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let id = Uuid::new_v4();
    let path = parent.join(format!(".restore-{id}.partial"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut out = options.open(&path)?;
    let work = PartialSnapshot(path);
    io::copy(&mut fs::File::open(&source)?, &mut out)?;
    out.sync_all()?;
    drop(out);

    // Run startup checks and any pending migrations on the staged copy only.
    sqlx::any::install_default_drivers();
    inspect(&work.0).await.context("快照校验失败")?;
    let db = database::sqlite(work.0.clone())
        .await
        .context("快照版本不兼容")?;
    let control = Control::new(db, "127.0.0.1:0".parse()?, Auth::offline());
    let checks = async {
        control.load_entry().await?;
        control.prepare().await?;
        control.db.backup_policy().await?;
        Ok::<_, anyhow::Error>(())
    }
    .await;
    control.db.close().await;
    checks.context("恢复副本启动检查失败")?;
    ensure_standalone(&work.0)?;
    inspect(&work.0).await?;
    fs::File::open(&work.0)?.sync_all()?;
    ensure!(
        check_target(&target, replace, &source)? == existed,
        "恢复期间目标发生变动"
    );
    if existed {
        let rollback = parent.join(format!("before-restore-{id}.backup"));
        fs::hard_link(&target, &rollback).context("无法保留原库，已停止恢复")?;
        #[cfg(unix)]
        fs::File::open(parent)?.sync_all()?;
        println!("已保留原库 {}", rollback.display());
        fs::rename(&work.0, &target).context("切换失败，原库已保留")?;
    } else {
        fs::hard_link(&work.0, &target).context("发布恢复文件失败")?;
    }
    #[cfg(unix)]
    fs::File::open(parent)?
        .sync_all()
        .context("文件已切换，目录同步失败，请检查磁盘")?;
    println!(
        "已恢复 {}，启动前请复核备份时间及之后的凭据撤销记录。",
        target.display()
    );
    Ok(())
}
