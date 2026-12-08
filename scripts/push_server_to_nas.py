#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Push the NAS API, service drop-in and log guard, then restart the API.

Usage:
    python scripts/push_server_to_nas.py

Requires: SSH key or password auth configured to NAS (root@192.168.100.254)
Compatible with Python 3.5.3+.
"""
import subprocess
import sys
import os
import time
import ast


def validate_server_source(path):
    with open(path, "r", encoding="utf-8") as handle:
        source = handle.read()
    tree = ast.parse(source)
    functions = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
    required = {"api_fast_search", "api_storage_summary", "requires_auth",
                "_index_resolve_directory", "_duplicate_cleanup", "api_duplicate_content",
                "api_duplicate_find", "api_duplicate_capabilities"}
    if not required.issubset(functions):
        raise ValueError("Backend is incomplete, outdated or a placeholder; refusing to upload/restart")
    companion = os.path.join(os.path.dirname(path), "nas_work_coordinator.py")
    if any(isinstance(node, (ast.Import, ast.ImportFrom)) and
           any(item.name == "nas_work_coordinator" for item in node.names) for node in ast.walk(tree)):
        with open(companion, "r", encoding="utf-8") as handle:
            module = ast.parse(handle.read())
        names = {node.name for node in module.body if isinstance(node, ast.FunctionDef)}
        if not {"initialize", "request_job", "claim_next", "checkpoint", "get_status"}.issubset(names):
            raise ValueError("Incomplete NAS work coordinator; refusing deployment")
        return companion
    return None

NAS_HOST = os.environ.get("NAS_HOST", "192.168.100.254")
NAS_USER = os.environ.get("NAS_USER", "root")
NAS_PATH = "/opt/nas_api_server.py"
SERVICE_DROP_IN = "/etc/systemd/system/nas_api.service.d/50-livestream.conf"
LOG_GUARD_PATH = "/usr/local/bin/nas_log_guard.sh"
WATCHDOG_PATH = "/etc/nas/nas_api_watchdog.sh"
LOCAL_PATH = os.path.join(os.path.dirname(__file__), "..", "backend", "nas_api_server.py")
if not os.path.exists(LOCAL_PATH):
    LOCAL_PATH = os.path.join(os.path.dirname(__file__), "..", "nas_api_server.py")


def run(cmd, check=True):
    print("  > %s" % (" ".join(cmd),))
    result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
    out = (result.stdout or b"").decode("utf-8", errors="ignore").strip()
    err = (result.stderr or b"").decode("utf-8", errors="ignore").strip()
    if out:
        print(out)
    if err:
        sys.stderr.write(err + "\n")
    if check and result.returncode != 0:
        sys.exit(result.returncode)
    return result


def main():
    if not os.path.exists(LOCAL_PATH):
        print("ERROR: %s not found" % (LOCAL_PATH,))
        sys.exit(1)

    companion = validate_server_source(LOCAL_PATH)
    backend_only = "--backend-only" in sys.argv
    drop_in = os.path.join(os.path.dirname(LOCAL_PATH), "systemd", "nas_api.service.d",
                           "50-livestream.conf")
    log_guard = os.path.join(os.path.dirname(__file__), "nas_log_guard.sh")
    watchdog = os.path.join(os.path.dirname(__file__), "nas_api_watchdog.sh")
    if not backend_only:
        for path in (drop_in, log_guard, watchdog):
            if not os.path.isfile(path):
                raise ValueError("Missing deployment file: %s" % path)

    target = "%s@%s:%s" % (NAS_USER, NAS_HOST, NAS_PATH)
    ssh_target = "%s@%s" % (NAS_USER, NAS_HOST)

    print("1. Uploading %s -> %s" % (LOCAL_PATH, target))
    run(["scp", LOCAL_PATH, target + ".next"])
    if companion:
        run(["scp", companion, "%s@%s:/opt/nas_work_coordinator.py.next" % (NAS_USER, NAS_HOST)])
    if not backend_only:
        run(["scp", drop_in, ssh_target + ":/opt/nas_api_livestream.conf.next"])
        run(["scp", log_guard, ssh_target + ":/opt/nas_log_guard.sh.next"])
        run(["scp", watchdog, ssh_target + ":/opt/nas_api_watchdog.sh.next"])

    force = "--force" in sys.argv or "--ignore-ffmpeg" in sys.argv
    # Publish the dependency before its importer; running processes keep their loaded module.
    publish = "set -eu; "
    if not force:
        # The previous API kills its children on SIGTERM. Wait for idle on the first rollout.
        publish += (
            'if ! grep -q "^def _livestream_snapshot_registry_locked" /opt/nas_api_server.py '
            '|| ! systemctl show nas_api -p KillMode | grep -qx KillMode=process; then '
            'if pgrep -x ffmpeg >/dev/null || pgrep -f "[l]oop_.*[.]py|[y]t-dlp" >/dev/null; then '
            'echo "Wait for the current recorder or download to finish before the first upgrade." >&2; '
            'exit 1; fi; fi; '
        )
    publish += "python3 -m py_compile /opt/nas_api_server.py.next; "
    if not backend_only:
        publish += "bash -n /opt/nas_log_guard.sh.next; "
        publish += "sh -n /opt/nas_api_watchdog.sh.next; "
    if companion:
        publish += "python3 -m py_compile /opt/nas_work_coordinator.py.next; chmod 644 /opt/nas_work_coordinator.py.next; mv /opt/nas_work_coordinator.py.next /opt/nas_work_coordinator.py; "
    publish += "chmod 644 /opt/nas_api_server.py.next; mv /opt/nas_api_server.py.next /opt/nas_api_server.py; "
    if not backend_only:
        publish += "install -D -m 644 /opt/nas_api_livestream.conf.next %s; systemctl daemon-reload" % SERVICE_DROP_IN
    run(["ssh", ssh_target, publish])

    print("2. Restarting nas_api_server daemon...")
    run(["ssh", ssh_target, "systemctl restart nas_api"])

    print("3. Verifying daemon is up...")
    time.sleep(2)
    run(["ssh", ssh_target, "systemctl is-active nas_api"])
    if not backend_only:
        run(["ssh", ssh_target,
             "set -eu; install -m 755 /opt/nas_log_guard.sh.next %s; "
             "install -D -m 750 /opt/nas_api_watchdog.sh.next %s; "
             "printf '%%s\\n' '*/15 * * * * root %s' > /etc/cron.d/.nas_log_guard.next; "
             "chmod 644 /etc/cron.d/.nas_log_guard.next; "
             "mv /etc/cron.d/.nas_log_guard.next /etc/cron.d/nas_log_guard; "
             "if [ -f /etc/cron.hourly/nas_log_guard ]; then "
             "mv /etc/cron.hourly/nas_log_guard /etc/cron.hourly/.nas_log_guard.disabled; fi"
             % (LOG_GUARD_PATH, WATCHDOG_PATH, LOG_GUARD_PATH)])

    print("4. Check thumbnail debug logs with:")
    print("   ssh %s 'grep -E \"ThumbImg|ThumbVideo|thumb_err\" /var/log/nas_api.log | tail -20'" % (ssh_target,))
    print("DONE")


if __name__ == "__main__":
    main()
