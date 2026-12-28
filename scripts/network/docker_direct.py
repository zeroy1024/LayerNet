"""Managed TCP enrollment on an internal Docker bridge, without the lab relay."""
import ipaddress
import sys

sys.dont_write_bytecode = True
from docker_lab import CONTROL, FIX, Lab, check, environment, passed, wait


def main():
    lan = ipaddress.ip_network("10.236.214.0/24")
    address = f"{lan[2]}:32220"
    with environment() as d:
        lab = Lab(d)
        bridge = d.network("direct", lan)
        cid = d.launch(CONTROL, bridge, str(lan[2]))
        d.call("exec", "-d", "-e", "LAYERNET_ET_ADDR=0.0.0.0:32220",
               cid, "python3", "-B", FIX, "controller")
        inventory = wait("托管入口", lambda: lab.api("/networks", starting=True), 15)
        check(inventory["management_addr"] is None, "不能签发通配地址")
        lab.api("/import", "POST", lab.draft, (409,))
        check(not lab.api("/networks")["networks"], "地址缺失时导入必须原子失败")
        lab.configure_gateway(address)
        check(lab.api("/networks")["management_addr"] == address, "通告地址不一致")
        status = lab.api("/status")
        check(status["management_addr"] == address and status["management_listen"] == "0.0.0.0:32220",
              "状态接口应区分实际监听地址和客户端通告地址")
        def check_url(entry):
            check(entry["management_url"] == f"tcp://{address}/" + entry["token"], "签发地址不一致")

        network = lab.api("/networks", "POST", {"name": "Direct", "cidr": "10.52.0.0/24"})
        base = "/networks/" + network["id"] + "/nodes"
        entries = [lab.api(base, "POST", {"name": name}) for name in ("East", "West")]
        check(entries[0]["token"] != entries[1]["token"], "节点必须使用独立凭据")
        for i, entry in enumerate(entries):
            check_url(entry)
            name = entry["node"]["name"]
            d.launch(name, bridge, str(lan[i + 3]), tun=True)
            d.execute(name, FIX, "enroll-url", address, data=entry["management_url"].encode())
            d.start(name, FIX, "node")

        def synced():
            nodes = lab.current()["nodes"]
            return len(nodes) == 2 and all(n["online"] and n["state"] == "applied"
                and n["version"].startswith("2.7.2") and n["observed_ip"] == n["ip"] for n in nodes)

        wait("两台官方 ET 直连并回读", synced, 45)
        passed("两台官方 ET 2.7.2 使用独立地址强制加密直连，无管理转发进程")
        def connected():
            rows = lab.api("/networks/" + network["id"] + "/telemetry")["nodes"]
            return len(rows) == 2 and all((r["stats"] or {}).get("gateway")
                                          == "connected" for r in rows)
        wait("共用端口的 Gateway 连接", connected, 45)
        lab.configure_gateway("", enabled=False)
        lab.api(base, "POST", {"name": "Blocked"}, (409,))
        lab.api(base + "/" + entries[0]["node"]["id"] + "/rotate", "POST",
                {"revision": lab.current()["revision"]}, (409,))
        wait("Gateway 停用后撤回连接器", lambda: synced() and not connected() and
             all(not lab.connectors(n) for n in ("East", "West")), 45)
        lab.configure_gateway(address)
        wait("恢复 Gateway 后自动重连", connected, 45)
        passed("同一监听端口热切换 Gateway，管理连接保持在线，空地址阻止签发")
        d.execute("East", FIX, "stop")
        wait("断开单节点", lambda: sum(n["online"] for n in lab.current()["nodes"]) == 1)
        d.start("East", FIX, "node")
        wait("保留机器身份重新接入", synced, 45)
        passed("同一官方客户端重连和配置回读")
        east = base + "/" + entries[0]["node"]["id"]
        lab.api(east + "/revoke", "POST", {"revision": lab.current()["revision"]})

        def isolated():
            nodes = {n["name"]: n for n in lab.current()["nodes"]}
            return (nodes["East"]["revoked"] and not nodes["East"]["online"]
                    and nodes["West"]["online"] and nodes["West"]["state"] == "applied")

        wait("单独撤销 East", isolated)
        d.execute("East", FIX, "stop")
        rotated = lab.api(east + "/rotate", "POST", {"revision": lab.current()["revision"]})
        check_url(rotated)
        check(rotated["token"] != entries[0]["token"], "轮换后凭据未变")
        imported = lab.api("/import", "POST", lab.draft)["enrollments"]
        check(len(imported) == len(lab.nodes), "导入缺少节点凭据")
        for entry in imported:
            check_url(entry)
        passed("单节点撤销不影响对端，轮换和批量导入使用通告地址")


if __name__ == "__main__":
    main()
