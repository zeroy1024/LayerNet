#!/usr/bin/env python3
"""Atomic config, preview and history checks with a fresh managed DB and no ET clients."""

import copy
import json
import os
from pathlib import Path
import tempfile
import uuid

from .. import import_et
from ..local_client import LOCAL, env_for
from . import test_session
from .smoke import check
from .test_control import padded_json, server


def verify_cgnat(api):
    net = api("/networks", "POST", dict(name="Shared", cidr="100.64.0.0/24"), 201)
    path = "/networks/" + net["id"]
    node = api(path + "/nodes", "POST", dict(name="Gateway"), 201)["node"]
    check(node["ip"] == "100.64.0.1", "共享网段未分配首个可用地址")
    live = next(n for n in api("/networks")["networks"] if n["id"] == net["id"])
    policy = api(path + "/policy")
    policy["routes"] = [dict(id=str(uuid.uuid4()), name="LAN", node_id=node["id"], enabled=True,
                             cidr="100.65.0.0/24", mapped_cidr="100.66.0.0/24")]
    policy["services"] = [dict(id=str(uuid.uuid4()), name="HTTP", node_id=node["id"], enabled=True,
                               bind_ip=node["ip"], bind_port=8080, target_ip="100.66.0.2",
                               target_port=80, protocol="tcp")]
    policy["vpn_networks"] = [dict(id=str(uuid.uuid4()), name="Mobile", enabled=True, portal_ids=[],
                                   cidr="100.127.255.252/30", clients=[], allowed_ips=["100.66.0.2/32"])]
    change = dict(revision=live["revision"], policy=policy)
    for kind, field, value in (
        ("routes", "cidr", "100.63.255.0/24"),
        ("routes", "mapped_cidr", "100.128.0.0/24"),
        ("services", "target_ip", "100.128.0.1"),
        ("vpn_networks", "cidr", "100.65.0.0/24"),
        ("vpn_networks", "allowed_ips", ["100.67.0.0/24"]),
    ):
        invalid = copy.deepcopy(change)
        invalid["policy"][kind][0][field] = value
        api(path + "/preview", "POST", invalid, 422)
    api(path + "/preview", "POST", change)
    api(path + "/policy", "PUT", change)
    check(api(path + "/policy") == policy, "共享网段策略未完整保存")


def verify_vpn_networks(api):
    def uid():
        return str(uuid.uuid4())

    net = api("/networks", "POST", dict(name="VPN", cidr="10.68.0.0/24"), 201)
    path = "/networks/" + net["id"]
    a, b, c = [api(path + "/nodes", "POST", dict(name=name), 201)["node"]["id"]
               for name in ("Gateway-A", "Gateway-B", "Observer")]

    def current():
        return next(n for n in api("/networks")["networks"] if n["id"] == net["id"])

    policy = api(path + "/policy")
    alpha, beta = uid(), uid()
    policy["vpn"] = [dict(id=alpha, name="A", enabled=True, node_id=a, listen_port=51820),
                     dict(id=beta, name="B", enabled=True, node_id=b, listen_port=51820)]

    def publish():
        change = dict(revision=current()["revision"], policy=policy)
        result = api(path + "/preview", "POST", change)
        check(api(path + "/policy", "PUT", change) == policy, "VPN 策略未完整保存")
        return result

    publish()
    old = current()["revision"]
    mobile = dict(id=uid(), name="Phone", enabled=True, ip="10.70.0.1", portal_id=alpha)
    laptop = dict(id=uid(), name="Laptop", enabled=True, ip="10.71.0.2", portal_id=alpha)
    home = dict(id=uid(), name="Home", cidr="10.70.0.0/30", enabled=True,
                portal_ids=[alpha, beta], clients=[mobile])
    work = dict(id=uid(), name="Work", cidr="10.71.0.0/24", enabled=True,
                portal_ids=[alpha], clients=[laptop], allowed_ips=["10.68.0.1/32"])
    policy["vpn_networks"] = [home, work]
    result = publish()
    check(result["impacts"] == {a: "patch", b: "patch", c: "patch"}, "独立地址池应向各节点下发回程路由")
    check(not any("AllowedIPs" in w for w in result["warnings"]), "新设备没有旧配置需要更新")
    before = current()
    api(path + "/vpn/" + mobile["id"] + "/profile", "POST", {}, 409)

    def reject(f):
        invalid = copy.deepcopy(policy)
        f(invalid, *invalid["vpn_networks"])
        for suffix, method in (("/preview", "POST"), ("/policy", "PUT")):
            api(path + suffix, method, dict(revision=before["revision"], policy=invalid), 422)

    for cidr in ("10.68.0.0/24", "10.70.0.0/24", "10.71.0.1/24", "10.71.0.0/31", "1.1.1.0/24"):
        reject(lambda p, h, w: w.update(cidr=cidr, clients=[], enabled=False))
    for real, mapped in ((home["cidr"], "172.30.1.0/30"), ("172.30.1.0/30", home["cidr"])):
        reject(lambda p, h, w: p["routes"].append(
            dict(id=uid(), name="LAN", node_id=b, enabled=True, cidr=real, mapped_cidr=mapped)))
    for ids in ([alpha, alpha], [alpha, uid()], [beta]):
        reject(lambda p, h, w: h.update(portal_ids=ids))
    for ip in ("", "10.70.0.0", "10.70.0.3", "10.68.0.6", "10.71.0.7"):
        reject(lambda p, h, w: h["clients"][0].update(ip=ip))
    reject(lambda p, h, w: h["clients"][0].pop("portal_id"))
    reject(lambda p, h, w: h["clients"].append(dict(mobile, name="dup", id=uid(), enabled=False)))
    reject(lambda p, h, w: h["clients"].append(dict(mobile, name="phone", id=uid(), ip="10.70.0.2")))
    reject(lambda p, h, w: w.update(id=mobile["id"]))
    reject(lambda p, h, w: w.update(allowed_ips=["10.85.0.1/32"]))
    reject(lambda p, h, w: p["vpn"][0].update(clients=[]))
    reject(lambda p, h, w: p["vpn"][0].update(clients=[dict(id=uid(), name="Tablet", enabled=True, ip="10.68.0.100")]))
    reject(lambda p, h, w: p["vpn"].pop())
    rule = dict(id=uid(), name="VPN", enabled=True, sources=[home["cidr"]], destinations=[laptop["ip"]],
                protocols=["tcp"], source_ports="51000-51010", ports="443", action="deny")
    reject(lambda p, h, w: p["firewall"]["rules"].append(dict(rule, sources=[h["id"]])))
    reject(lambda p, h, w: p["firewall"]["rules"].append(dict(rule, destinations=[laptop["id"]])))
    # Home and work clients all share the same 64 slots.
    def fill(p, h, w, count=63):
        w["clients"].extend(dict(laptop, name=f"Client-{i}", id=uid(), ip=f"10.71.0.{i+3}")
                            for i in range(count))
    reject(fill)
    for resource in (home, policy["vpn"][0]):
        resource["enabled"] = False
        reject(fill)  # Enabled devices still count against a paused network or portal.
        resource["enabled"] = True
    full = copy.deepcopy(policy)
    fill(full, *full["vpn_networks"], count=62)
    api(path + "/preview", "POST", dict(revision=before["revision"], policy=full))
    api(path, "PATCH", dict(revision=before["revision"], mtu=1380, policy=dict(policy, vpn_networks=[])), 422)
    check(current() == before and api(path + "/policy") == policy, "失败请求或预览修改了 VPN 状态")

    mobile["portal_id"] = beta
    result = publish()
    check(result["impacts"] == {a: "patch", b: "patch", c: "unchanged"}
          and any("切换入口" in w for w in result["warnings"]), "切换应只更新两个入口")
    home["allowed_ips"] = ["10.71.0.0/24", "10.68.0.2/32"]
    check(not publish()["affected"], "仅改变下载的路由不应重启节点")
    policy["firewall"]["rules"] = [rule]
    publish()
    flow = dict(source=mobile["ip"], destination=laptop["ip"], protocol="tcp", source_port=51000, port=443)
    result = api(path + "/check", "POST", flow)
    check(result["rule_id"] == rule["id"] and result["action"] == "deny", "VPN 网段与设备 IP 规则未命中")
    for invalid in (dict(source=mobile["id"]), dict(destination=laptop["id"]), dict(source=home["cidr"])):
        api(path + "/check", "POST", dict(flow, **invalid), 422)
    check(api(path + "/check", "POST", dict(flow, source_port=51011))["rule_id"] is None,
          "VPN 网段规则命中了范围外的源端口")

    def routes_changed(expected):
        warnings = [w for w in publish()["warnings"] if "AllowedIPs" in w]
        check(len(warnings) == expected and all("1 台" in w and "重新下载并导入" in w for w in warnings),
              "路由变化应只提示实际受影响的已有 VPN 设备")

    del home["allowed_ips"]
    routes_changed(1)
    proxy = dict(id=uid(), name="LAN", node_id=b, enabled=True, cidr="172.30.1.0/24")
    policy["routes"].append(proxy)
    routes_changed(1)  # Only Home inherits advertised routes.
    proxy["name"] = "Office"
    routes_changed(0)
    proxy["mapped_cidr"] = "172.30.2.0/24"
    routes_changed(1)
    mobile["allowed_ips"] = [proxy["mapped_cidr"], home["cidr"], net["cidr"]]
    routes_changed(0)  # Same effective set, different order and source.
    mobile["allowed_ips"] = [net["cidr"]]
    routes_changed(1)
    policy["routes"].clear()
    routes_changed(0)  # Both the device and the other pool have custom routes.

    policy["services"] = [dict(id=uid(), name="Mobile-Web", node_id=c, enabled=True, protocol="tcp",
                               bind_ip="127.0.0.1", bind_port=8080, target_ip=mobile["ip"], target_port=443)]

    def target_warning(preview):
        return any("Mobile-Web" in warning and "未匹配" in warning for warning in preview["warnings"])

    check(not target_warning(publish()), "启用的 VPN 设备应匹配转发目标")
    for resource in (mobile, home, policy["vpn"][1]):
        resource["enabled"] = False
        check(target_warning(publish()), "停用设备、VPN 网络或当前入口应允许保存并提示转发目标未匹配")
        duplicate = copy.deepcopy(policy)
        duplicate["vpn_networks"][0]["clients"].append(dict(mobile, id=uid(), name="Other", enabled=True))
        conflict = api(path + "/preview", "POST", dict(revision=current()["revision"], policy=duplicate), 422)
        check("占用" in conflict["error"], "已停用的 VPN 绑定仍应保留地址")
        resource["enabled"] = True
        check(not target_warning(publish()), "恢复 VPN 设备绑定后应重新匹配转发目标")

    for revision in (before["revision"], old):
        history = path + "/history/" + str(revision)
        snapshot = api(history)["snapshot"]["policy"]
        api(history + "/restore", "POST", dict(revision=current()["revision"]))
        check(api(path + "/policy") == snapshot, "VPN 多网关配置恢复失败")
    check("vpn_networks" not in api(path + "/policy"), "恢复未创建 VPN 网络的版本后应无设备池")
    print("✓ VPN 独立地址池、入口关联与容量、路由冲突、切换范围、防火墙、版本恢复")


def verify_batch_mtu(api):
    net = api("/networks", "POST", dict(name="Batch", cidr="10.43.0.0/24", mtu=1380), 201)
    path = "/networks/" + net["id"]

    def current():
        return next(n for n in api("/networks")["networks"] if n["id"] == net["id"])

    a, b, c = [api(path + "/nodes", "POST", dict(name=name, mtu_override=mtu), 201)["node"]["id"]
               for name, mtu in (("Matching", 1380), ("Different", 1300), ("Unselected", 1340))]
    policy = api(path + "/policy")
    before = current()
    reset = dict(revision=before["revision"], policy=policy, reset_mtu=[a])
    result = api(path + "/preview", "POST", reset)
    check(not result["affected"] and current() == before, "仅恢复相同 MTU 的来源不应触发下发或写入")
    api(path + "/policy", "PUT", reset)
    inherited = current()
    expected = copy.deepcopy(before)
    expected["revision"] += 1
    expected["nodes"][0]["mtu_override"] = None
    check(inherited == expected, "仅改变继承来源应保存网络版本，保留所有节点版本和其他覆盖")

    changes = copy.deepcopy(policy)
    # Relay alone is patchable. Only the effective MTU change should rebuild B.
    changes["overrides"] = {a: dict(relay=True), b: dict(relay=True)}
    batch = dict(revision=inherited["revision"], policy=changes, reset_mtu=[a, b])
    single = {k: inherited["nodes"][1][k] for k in ("id", "name", "ip", "mtu_override", "revision")}
    network = {k: inherited[k] for k in ("name", "cidr", "mtu")}
    for suffix, method in (("/preview", "POST"), ("/policy", "PUT")):
        for invalid in ([b, b], [b, "invalid"], [b, str(uuid.uuid4())]):
            api(path + suffix, method, dict(batch, reset_mtu=invalid), 422)
        for forbidden in ({"node": single}, {"network": network}):
            api(path + suffix, method, dict(batch, **forbidden), 422)
        api(path + suffix, method, dict(batch, revision=before["revision"]), 409)
    result = api(path + "/preview", "POST", batch)
    check(result["impacts"] == {a: "patch", b: "rebuild", c: "unchanged"} and result["affected"] == [a, b],
          "批量重置 MTU 与普通覆盖的预览范围不符")
    check(current() == inherited and api(path + "/policy") == policy, "失败请求或批量预览造成部分写入")
    api(path + "/policy", "PUT", batch)
    expected["revision"] += 1
    for node in expected["nodes"][:2]:
        node["revision"] += 1
    expected["nodes"][1].update(mtu_override=None, effective_mtu=1380)
    expected["resources"]["overrides"] = {a: ["relay"], b: ["relay"]}
    check(current() == expected and api(path + "/policy") == changes, "批量重置 MTU 与节点覆盖未原子生效")
    history = api(path + "/history/" + str(expected["revision"]))["snapshot"]
    check(history["policy"] == changes and [n["mtu_override"] for n in history["nodes"]] == [None, None, 1340],
          "批量版本快照缺失继承来源或策略")
    print("✓ 批量恢复 MTU 继承、同时发布普通覆盖、旧版本和无效节点拒绝、单事务历史")


def verify_large_policy(api):
    draft = import_et.convert([dict(virtual_ipv4=f"10.44.0.{i}") for i in range(1, 19)], "LargePolicy")
    net = api("/import", "POST", draft)["network"]
    path = "/networks/" + net["id"]
    policy = api(path + "/policy")
    revision = net["revision"]
    for host in ("node.test", "0.0.0.0", "[::]"):
        probe = copy.deepcopy(policy)
        probe["defaults"]["advanced"] = dict(listener_urls=[f"tcp://{host}:11010"])
        result = api(path + "/preview", "POST", dict(revision=revision, policy=probe))
        check(not any("域名监听" in w for w in result["warnings"]), "监听地址不应产生额外提示")

    # Use real per-node settings exceeding the former 512 KiB limit before
    # padding the request envelope to its exact permitted wire size.
    listeners = [f"tcp://n{i}." + ("x" * 56 + ".") * 4 + "test:11010" for i in range(128)]
    policy["overrides"] = {n["id"]: dict(advanced=dict(mapped_listeners=listeners)) for n in net["nodes"]}
    check(len(json.dumps(policy, separators=(",", ":")).encode()) > 512 * 1024, "大策略样本不足 512 KiB")
    body = padded_json(dict(revision=revision, policy=policy), 1024 * 1024 + 24 * 1024)
    for suffix, method in (("/preview", "POST"), ("/policy", "PUT")):
        error = api(path + suffix, method, body + b" ", 413)
        check(isinstance(error.get("error"), str) and error["error"], "超限策略应返回 JSON 错误")
    preview = api(path + "/preview", "POST", body)
    check(len(preview["affected"]) == 18, "大策略预览遗漏节点")
    api(path + "/policy", "PUT", body)
    check(api(path + "/policy") == policy, "大策略未完整保留")
    # A compact policy just above 1 MiB still fits in the editor envelope.
    large = copy.deepcopy(policy)
    for prefs in large["overrides"].values():
        prefs["advanced"]["listener_urls"] = listeners[:105]
    revision += 1
    size = len(json.dumps(large, separators=(",", ":")).encode())
    payload = json.dumps(dict(revision=revision, policy=large), separators=(",", ":")).encode()
    check(1024 * 1024 < size < len(payload) <= 1024 * 1024 + 24 * 1024, "超限策略测试用例大小不符合要求")
    for suffix, method in (("/preview", "POST"), ("/policy", "PUT")):
        error = api(path + suffix, method, payload, 422)
        check("完整策略超过" in error["error"], "编辑请求的封装余量不应扩大策略限额")
    check(api(path + "/policy") == policy, "超限策略写入数据库")
    print("✓ 域名及 IP 监听校验、超过 512 KiB 的策略预览及保存、联合编辑上限和 JSON 413")


def verify(api):
    net = api("/networks", "POST", dict(name="Config", cidr="10.41.0.0/24"), 201)
    path = "/networks/" + net["id"]
    first, second = [api(path + "/nodes", "POST", dict(name=n), 201)["node"]
                     for n in ("First", "Second")]
    a, b = first["id"], second["id"]
    member = path + "/nodes/" + a
    policy = api(path + "/policy")
    defaults = policy["defaults"]
    check(defaults["udp_punch"] and defaults["tcp_punch"] and not defaults["relay"]
          and not policy["peers"], "新建网络应默认开启双协议打洞、关闭节点中继并留空手动对端")
    node = {k: first[k] for k in ("id", "name", "ip", "mtu_override", "revision")}
    network = {k: net[k] for k in ("name", "cidr", "mtu")}

    def current():
        return api("/networks")["networks"][0]

    def check_impact(result, alpha, beta):
        expected = {a: alpha, b: beta}
        check(result["impacts"] == expected, f"节点影响不符 {result['impacts']} / {expected}")
        check(result["affected"] == [k for k, v in expected.items() if v != "unchanged"],
              "影响范围与发布方式不符")
        check(any("重建" in w for w in result["warnings"]) == ("rebuild" in expected.values()),
              "重建告警与发布方式不符")

    def preview(alpha, beta, **change):
        request = dict(revision=current()["revision"], policy=policy, **change)
        check_impact(api(path + "/preview", "POST", request), alpha, beta)
        return request

    def publish(alpha, beta):
        request = preview(alpha, beta)
        api(path + "/policy", "PUT", request)

    def change_node(status=200):
        data = dict(node, policy=policy, network_revision=current()["revision"])
        del data["id"]
        return api(member, "PATCH", data, status)

    before = current()
    policy["overrides"][a] = dict(magic_dns=False)
    node["mtu_override"] = net["mtu"]
    preview("unchanged", "unchanged", node=node)
    check(current() == before, "节点预览产生写入")
    saved = change_node()
    check(saved["revision"] == first["revision"] and saved["mtu_override"] == net["mtu"],
          "相同生效值仍需持久化独立来源，无需下发")
    check(api(path + "/policy") == policy, "高级独立配置丢失")
    check(current()["revision"] == before["revision"] + 1, "一次变更产生多个版本")

    policy["defaults"]["magic_dns"] = True
    network.update(name="Config2", mtu=1320)
    request = preview("unchanged", "rebuild", network=network)
    data = dict(network, policy=policy, revision=request["revision"])
    changed = api(path, "PATCH", data)
    check(changed["name"] == network["name"] and changed["mtu"] == network["mtu"]
          and api(path + "/policy") == policy, "网络基础字段与策略未同时生效")
    check([n["revision"] for n in changed["nodes"]] == [first["revision"], second["revision"] + 1],
          "独立配置节点被下发")
    # Only the network list includes derived resource and link summaries.
    saved_overview = current()
    check(saved_overview == dict(changed, resources=saved_overview["resources"], degraded=0),
          "网络更新响应和列表中的已保存字段不一致")
    api(path + "/preview", "POST", request, 409)
    api(path, "PATCH", data, 409)

    node.update(name="Renamed", ip="10.41.0.10", mtu_override=None)
    policy["overrides"].clear()
    preview("rebuild", "unchanged", node=node)
    node["revision"] += 1
    change_node(409)
    api(path + "/preview", "POST", dict(revision=changed["revision"], policy=policy, node=node), 409)
    node["revision"] -= 1
    policy["overrides"][b] = dict(magic_dns=False)
    change_node(422)
    policy["overrides"].clear()
    check(current() == saved_overview, "版本冲突或跨节点编辑造成部分写入")
    updated = change_node()
    check(updated["effective_mtu"] == network["mtu"] and updated["ip"] == node["ip"] and
          updated["name"] == node["name"] and api(path + "/policy") == policy, "节点联合发布失败")
    check(current()["revision"] == changed["revision"] + 1, "节点联合发布应只增加一次网络版本")
    print("✓ 联合预览与原子发布、版本冲突、相同生效值覆盖、恢复继承、跨节点编辑保护")

    policy["ipv4_pool"] = dict(start="10.41.0.128", end="10.41.0.192", automatic=True)
    publish("unchanged", "unchanged")
    before = current()
    rev = before["revision"]
    bad = dict(network, cidr="10.41.0.0/25", name="Rejected")
    api(path + "/preview", "POST", dict(network=bad, policy=policy, revision=rev), 422)
    api(path, "PATCH", dict(bad, policy=policy, revision=rev), 422)
    api(path, "PATCH", dict(network, cidr="10.42.0.0/24", revision=rev), 422)
    api(path + "/preview", "POST", dict(network=network, node=node, policy=policy, revision=rev), 422)
    check(current() == before, "非法网段变更不应写入")
    expanded = dict(network, cidr="10.41.0.0/23")
    preview("rebuild", "rebuild", network=expanded)
    changed = api(path, "PATCH", dict(expanded, policy=policy, revision=rev))
    check(changed["cidr"] == expanded["cidr"], "新网段未落库")
    history = path + "/history/" + str(rev)
    check_impact(api(history)["preview"], "rebuild", "rebuild")
    check_impact(api(history + "/restore", "POST", dict(revision=changed["revision"])),
                 "rebuild", "rebuild")
    check(current()["cidr"] == network["cidr"], "历史恢复未还原网段")
    print("✓ 网段变更校验、受影响节点、历史版本与还原")

    policy["defaults"]["relay"] = True
    publish("patch", "patch")
    policy["defaults"]["udp_punch"] = False
    publish("rebuild", "rebuild")
    policy["routes"].append(dict(id=str(uuid.uuid4()), enabled=True, name="LAN", node_id=a,
                                 cidr="192.168.8.0/24"))
    publish("rebuild", "unchanged")
    policy["routes"][0]["cidr"] = "192.168.9.0/24"
    publish("patch", "unchanged")
    policy["routes"][0]["name"] = "Internal"
    publish("unchanged", "unchanged")
    policy["services"].append(dict(id=str(uuid.uuid4()), name="HTTP", enabled=True, node_id=b,
                                   bind_ip="127.0.0.1", bind_port=18081, target_ip=updated["ip"],
                                   target_port=80, protocol="tcp"))
    publish("unchanged", "patch")
    service = policy["services"][0]
    for addr, impact in ((second["ip"], "patch"), ("0.0.0.0", "rebuild"),
                         ("192.168.1.10", "rebuild"), ("127.0.0.1", "patch")):
        service["bind_ip"] = addr
        publish("unchanged", impact)
        check(api(path + "/policy")["services"] == [service], "监听地址回读不符")
    # A free port can be bound before the previous one is released.
    service.update(bind_ip="0.0.0.0", bind_port=18082)
    publish("unchanged", "patch")
    service["target_port"] = 8080
    publish("unchanged", "patch")
    print("✓ 四种监听地址发布与回读，同端口切换全部接口预告重建，换端口和修改目标保持热更新")
    portal = dict(id=str(uuid.uuid4()), name="WG", node_id=a, listen_port=51820, enabled=True)
    policy["vpn"].append(portal)
    publish("rebuild", "unchanged")
    phone = dict(id=str(uuid.uuid4()), name="Phone", enabled=True, ip="10.89.0.220", portal_id=portal["id"])
    group = dict(id=str(uuid.uuid4()), name="Office", cidr="10.89.0.0/24", enabled=True,
                 portal_ids=[portal["id"]], clients=[])
    policy["vpn_networks"] = [group]
    publish("patch", "patch")
    group["clients"].append(phone)
    publish("patch", "unchanged")
    before = current()
    invalid = copy.deepcopy(policy)
    invalid["vpn_networks"][0]["clients"][0]["ip"] = "10.42.0.220"
    api(path, "PATCH", dict(network, revision=before["revision"], policy=invalid), 422)
    check(before == current() and api(path + "/policy") == policy, "网络编辑越权替换 VPN 资源")
    portal["id"] = str(uuid.uuid4())
    phone["portal_id"] = portal["id"]
    group["portal_ids"] = [portal["id"]]
    publish("rebuild", "unchanged")
    rule = dict(id=str(uuid.uuid4()), name="Test", enabled=True, sources=[updated["ip"]],
                destinations=[second["ip"]], protocols=["tcp"], ports="443", action="deny")
    policy["firewall"]["rules"] = [rule]
    publish("patch", "patch")
    rule["ports"] = "8443"
    publish("unchanged", "patch")
    print("✓ 中继和打洞、首次与已有代理、转发、VPN 入口与设备、按实际 ACL 差异预览")

    flow = dict(source=updated["ip"], destination=second["ip"], protocol="tcp", source_port=51000, port=8443)
    check(api(path + "/check", "POST", flow)["rule_id"] == rule["id"], "省略源端口范围应匹配所有源端口")
    rule["source_ports"] = "50000,51000-51002"
    publish("unchanged", "patch")
    for source_port, port, match in ((50000, 8443, True), (51000, 8443, True), (51002, 8443, True),
                                     (51003, 8443, False), (51000, 443, False)):
        result = api(path + "/check", "POST", dict(flow, source_port=source_port, port=port))
        check(result["rule_id"] == (rule["id"] if match else None)
              and result["action"] == ("deny" if match else "allow"), "源端口和目标端口应同时匹配")
    for field in ("source_port", "port"):
        api(path + "/check", "POST", {k: v for k, v in flow.items() if k != field}, 422)
    for invalid in (dict(source=a), dict(destination=b), dict(source=updated["ip"] + "/32"),
                    dict(destination="*"), dict(source_port=0), dict(source_port=65536),
                    dict(protocol="udp", port=0), dict(protocol="icmp", port=0),
                    dict(protocol="icmp", source_port=0)):
        api(path + "/check", "POST", dict(flow, **invalid), 422)
    ping = dict(source=updated["ip"], destination=second["ip"], protocol="icmp")
    for request in (ping, dict(ping, port=0, source_port=0)):
        check(api(path + "/check", "POST", request)["rule_id"] is None, "ICMP 允许省略端口或指定零")

    # Address objects (IP, IP range, CIDR, nesting) and multi-protocol rules.
    obj_a = str(uuid.uuid4())
    obj_b = str(uuid.uuid4())
    policy["firewall"]["objects"] = [
        dict(id=obj_a, name="RangeA", entries=[f"{updated['ip']}-{updated['ip']}", "172.28.61.10-172.28.61.20"]),
        dict(id=obj_b, name="GroupB", entries=["10.99.0.0/24"], children=[obj_a]),
    ]
    rule["sources"] = [f"object:{obj_b}"]
    rule["protocols"] = ["tcp", "udp"]
    publish("unchanged", "patch")
    for proto in ("tcp", "udp"):
        check(api(path + "/check", "POST", dict(flow, protocol=proto))["rule_id"] == rule["id"],
              "地址对象嵌套和多协议规则应匹配")
    check(api(path + "/check", "POST", dict(flow, source="172.28.61.15", protocol="udp"))["rule_id"] == rule["id"],
          "地址对象中的 IP 范围应匹配")

    before = current()
    for invalid in (dict(sources=[a]), dict(destinations=[phone["id"]], enabled=False),
                    dict(sources=["*", updated["ip"]]), dict(destinations=["10.41.0.1/24"]),
                    dict(sources=["172.28.61.20-172.28.61.10"]), dict(sources=[f"object:{uuid.uuid4()}"]),
                    dict(source_ports="0"), dict(source_ports="60000-50000"), dict(source_ports="65536"),
                    dict(protocols=[]), dict(protocols=["any", "tcp"]), dict(protocols=["tcp", "tcp"]),
                    dict(protocols=["tcp", "icmp"], ports="8443"),
                    dict(protocols=["icmp"], ports=""), dict(protocols=["any"], ports="")):
        rejected = copy.deepcopy(policy)
        rejected["firewall"]["rules"][0].update(invalid)
        api(path + "/policy", "PUT", dict(policy=rejected, revision=before["revision"]), 422)
    # Reject cyclic nesting, wildcard inside object, and deleting a referenced object.
    for mutate in (
        lambda fw: fw["objects"][0].setdefault("children", []).append(obj_b),
        lambda fw: fw["objects"][0]["entries"].append("*"),
        lambda fw: fw["objects"].pop(0),
        lambda fw: fw["objects"].pop(1),
    ):
        rejected = copy.deepcopy(policy)
        mutate(rejected["firewall"])
        api(path + "/policy", "PUT", dict(policy=rejected, revision=before["revision"]), 422)
    check(current() == before and api(path + "/policy") == policy, "无效防火墙策略造成写入")
    print("✓ 双端端口匹配、ICMP 检查、地址对象嵌套与防环、多协议规则及拒绝非法输入")


if __name__ == "__main__":
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="config-", dir=LOCAL) as name:
        directory = Path(name)
        env = dict(env_for(directory), **test_session.credentials(directory),
                   LAYERNET_DB=str(directory / "test.db"),
                   LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
        with server(env) as api:
            api.login(test_session.admin(env))
            verify(api)
            verify_batch_mtu(api)
            verify_vpn_networks(api)
            verify_large_policy(api)
            verify_cgnat(api)
