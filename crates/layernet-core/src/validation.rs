pub const DEFAULT_MTU: u32 = 1380;

pub fn mtu(value: u32) -> Result<u32, &'static str> {
    (576..=9000)
        .contains(&value)
        .then_some(value)
        .ok_or("MTU 必须为 576 到 9000 之间的整数")
}

pub fn network_name(name: &str) -> Result<&str, &'static str> {
    let name = name.trim();
    if !(1..=48).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err("网络名需要 1 到 48 个字符，不允许控制字符");
    }
    Ok(name)
}

pub fn node_name(name: &str) -> Result<&str, &'static str> {
    let name = name.trim();
    if !(1..=32).contains(&name.len())
        || name.starts_with('-')
        || name.ends_with('-')
        || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("节点名使用 1 到 32 位字母、数字或短横线，首尾必须是字母或数字");
    }
    Ok(name)
}
