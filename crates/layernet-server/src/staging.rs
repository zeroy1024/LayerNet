//! Offline-only staging. The administrative HTTP API never accepts old secrets.
use crate::{
    control::random_key,
    plan::{self, Blueprint},
    validation,
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{collections::BTreeMap, env, io::Read, path::PathBuf};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Legacy {
    draft: Blueprint,
    network_name: String,
    network_secret: String,
    instance_ids: BTreeMap<String, String>,
}

pub async fn stage() -> Result<()> {
    ensure!(
        env::var_os(crate::database::POSTGRES_FILE).is_none(),
        "离线暂存只接受新 SQLite 文件"
    );
    let path = PathBuf::from(env::var_os("LAYERNET_DB").context("请选择未使用的目标路径")?);
    let mut buf = vec![];
    std::io::stdin()
        .take(plan::MAX_POLICY_BYTES as u64 + 1)
        .read_to_end(&mut buf)?;
    ensure!(buf.len() <= plan::MAX_POLICY_BYTES, "暂存输入过大");
    let mut input: Legacy =
        serde_json::from_slice(&buf).map_err(|_| anyhow::anyhow!("暂存输入格式不符合约定"))?;
    plan::secure_defaults(&mut input.draft.policy);
    let draft = &input.draft;
    draft.validate_change()?;
    ensure!(
        !input.network_name.is_empty()
            && !input.network_secret.is_empty()
            && input.network_name.len() <= 255
            && input.network_secret.len() <= 4096
            && !input.network_name.chars().any(char::is_control),
        "原网络身份不完整"
    );
    ensure!(
        !draft.nodes.is_empty() && input.instance_ids.len() == draft.nodes.len(),
        "节点实例映射不完整"
    );
    for n in &draft.nodes {
        validation::uuid(input.instance_ids.get(&n.id).context("缺少 ET 实例映射")?)?;
    }
    draft.check_derp_identity(&input.network_name, &input.network_secret)?;
    crate::auth::check_plaintext_secret(&input.network_name, "ET 网络名")?;
    crate::auth::check_plaintext_secret(&input.network_secret, "网络密钥")?;
    let net = uuid::Uuid::new_v4().to_string();
    let name = input.network_name;
    let secret = input.network_secret;
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    let mut options = std::fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .write(true)
        .create_new(true)
        .open(&path)
        .context("暂存只接受不存在的新数据库文件")?;
    struct PartialDb(Option<PathBuf>);
    impl Drop for PartialDb {
        fn drop(&mut self) {
            let Some(path) = self.0.take() else {
                return;
            };
            let base = path.as_os_str();
            for suffix in ["", "-wal", "-shm", "-journal"] {
                let mut target = base.to_owned();
                target.push(suffix);
                let _ = std::fs::remove_file(PathBuf::from(target));
            }
        }
    }
    let mut guard = PartialDb(Some(path.clone()));
    let db = crate::database::sqlite(path).await?;
    let mut tx = db.begin().await?;
    tx.stage_managed_mode().await?;
    tx.insert_network(&net, draft, &secret, Some(&name)).await?;
    for n in &draft.nodes {
        // No recoverable management tokens are exported. Issue a fresh one per
        // offline node from the protected UI after reviewing the staged state.
        tx.insert_member(
            &net,
            n,
            &crate::control::token_hash(&random_key()),
            Some(&input.instance_ids[&n.id]),
        )
        .await?;
    }
    tx.record(&net, "离线暂存，所有现有实例仅观察").await?;
    tx.commit().await?;
    guard.0 = None;
    db.close().await;
    println!(
        "已暂存 {} 个节点，当前仅观察，不会下发配置。",
        draft.nodes.len()
    );
    Ok(())
}
