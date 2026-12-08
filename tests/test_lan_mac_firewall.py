from types import SimpleNamespace

from backend import nas_api_server as server


def test_mac_validator_and_neighbor_lookup(monkeypatch):
    assert server._validate_mac("2E:7B:EA:E4:EC:B6")
    assert not server._validate_mac("2e:7b:ea:e4:ec:b6; -j ACCEPT")
    monkeypatch.setattr(
        server.subprocess,
        "run",
        lambda *args, **kwargs: SimpleNamespace(
            stdout=b"192.168.100.75 dev eth0 lladdr 2e:7b:ea:e4:ec:b6 STALE",
            returncode=0,
        ),
    )
    assert server._lookup_mac_for_ip("192.168.100.75") == "2e:7b:ea:e4:ec:b6"


def test_mac_ban_rule_matches_mac_without_ip(monkeypatch, tmp_path):
    commands = []
    monkeypatch.setattr(server, "LAN_BANNED_MACS_PATH", str(tmp_path / "banned_macs.conf"))
    monkeypatch.setattr(server, "_lan_banned_macs", set())

    def fake_run(command, **kwargs):
        commands.append(command)
        return SimpleNamespace(stdout=b"", stderr=b"", returncode=1 if "-C" in command else 0)

    monkeypatch.setattr(server.subprocess, "run", fake_run)
    server._apply_mac_ban("2e:7b:ea:e4:ec:b6")

    insert = next(command for command in commands if "-I" in command)
    assert "--mac-source" in insert
    assert "2e:7b:ea:e4:ec:b6" in insert
    assert insert[-2:] == ["-j", "DROP"]
    assert "-s" not in insert
    assert (tmp_path / "banned_macs.conf").read_text().strip() == "2e:7b:ea:e4:ec:b6"


def test_lan_whitelist_loads_ip_mac_pairs(monkeypatch, tmp_path):
    config = tmp_path / "lan_whitelist.conf"
    config.write_text(
        "192.168.100.75 2e:7b:ea:e4:ec:b6\n"
        "192.168.100.0/24\n"
        "192.168.100.76 invalid-mac\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(server, "LAN_WHITELIST_PATH", str(config))
    monkeypatch.setattr(server, "_lan_whitelist", set())
    monkeypatch.setattr(server, "_lan_subnets", [])
    monkeypatch.setattr(server, "_lan_whitelist_devices", {})

    server._load_lan_whitelist()

    assert "192.168.100.75" in server._lan_whitelist
    assert server._lan_whitelist_devices == {"192.168.100.75": "2e:7b:ea:e4:ec:b6"}
    assert server._lan_subnets == ["192.168.100.0/24"]
