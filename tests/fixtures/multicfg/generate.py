"""Regenerate cases.json for src/lib/multicfg.test.js from the Python tool.

Usage: python3 tests/fixtures/multicfg/generate.py /path/to/TBForge_mca.py

Each case is run through the unmodified tool's offline CLI entry point
(``main(["--files=..."])``) from a temporary folder, so the expected CSV
bytes are the Python tool's own bytes. Every capture here is synthetic and
uses documentation IP ranges only.
"""
import base64
import contextlib
import importlib.util
import io
import ipaddress
import json
import os
import random
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))

BASE = [
    'system config hostname "{host}" login-banner "Lab node, \\"authorized\\" use only"',
    'oc-if:interfaces interface "lb0" config name "lb0" mtu 9136 type loopback',
    'oc-if:interfaces interface "lb0" ipv4 addresses address {lb} config ip {lb} prefix-length 32',
    'oc-if:interfaces interface "mgmtbr0" ipv4 addresses address {mgmt} config ip {mgmt} prefix-length 24',
    'classifiers classifier "untagged" filter-entry "classifier:vtag-stack" untagged-exclude-priority-tagged false',
    'classifiers classifier "v100" filter-entry "classifier:vtag-stack" vtags 1 vlan-id 100',
    'fds fd "fd-100" mode vpls',
    'fps fp "fp-100" fd-name "fd-100" logical-port "1" classifier-list [ v100 ]',
    'isis instance "ISIS1" dynamic-hostname true level-type level-2 net "49.0001.1921.6800.1001.00"',
    'isis instance "ISIS1" interfaces interface "lb0" passive true',
    'bgp instance 65000 router-id {lb}',
    'bgp instance 65000 peer {peer} remote-as 65000',
    'exit',
]

ACCESS_PROFILES = [
    'access-profiles',
    'access-profile "MGMT"',
    'type IP-interface',
    'access-flow "SSH"',
    'filter-action allow',
    'classifier "ssh"',
    'filter-entry "classifier:destination-port" destination-port 22',
    'exit',
    'exit',
    'exit',
    'ntp client-admin-state enabled',
]

G8032 = [
    'g8032-rings g8032-ring "R1" ring-id 1',
    'g8032-ring "R1" ring-ports ring-port "east" logical-port "5"',
    'ring-ports ring-port "west" logical-port "6"',
    'ring-port "west" rpl-owner true',
    'g8032-rings g8032-ring "R1" revertive true',
]


def node(host, lb, mgmt, peer, extra=()):
    return [line.format(host=host, lb=lb, mgmt=mgmt, peer=peer) for line in BASE] + list(extra)


def transcript(prompt, lines, prefix=False):
    body = [
        "-- SESSION OPENED --",
        "Last login: Mon Jan 01 00:00:00 2026 from 192.0.2.200",
        f"{prompt}> sho ip in tbr",
        "SHELL PARSER FAILURE: 'tbr' no matching entry found",
        f"{prompt}> show running-config with-defaults",
        'system config hostname "stale-block"',
        f"{prompt}> sh run conf excl",
        "\x1b[0m" + lines[0],
        "--More--",
        *lines[1:],
        f"{prompt}> show running-config | grep bgp",
        lines[-2] if len(lines) > 1 else "",
        f"{prompt}> show run config excluding-bootstrap exit",
        "SHELL PARSER FAILURE: 'exit' no matching entry found",
        f"{prompt}> exit",
        "Goodbye.",
        "-- SESSION CLOSED --",
    ]
    if prefix:
        body = [f"2026-0101 - 10:00:{i % 60:02d}.{i:03d} // {line}" for i, line in enumerate(body)]
    return "\r\n".join(body) + "\r\n"


def cases():
    a = node("PE-1", "198.51.100.1", "192.0.2.11", "198.51.100.2", ACCESS_PROFILES)
    b = node("PE-2", "198.51.100.2", "192.0.2.12", "198.51.100.1", G8032)
    c = ['system config hostname "CE-3"', 'bgp instance 65001 router-id 203.0.113.3', 'isis instance "X" net "49.0001"',
         'mpls interfaces interface "lb0"', 'oc-if:interfaces interface "mgmtbr0" ipv6 addresses address 2001:db8::3']
    reordered = ['system config hostname "CE-4"', 'isis instance "X" net "49.0002"', 'bgp instance 65001 router-id 203.0.113.4',
                 'evpn instance 10', 'exit']
    yield "single-node", False, [("pe1.cfg", "\n".join(a) + "\n")]
    yield "transcripts-and-plain", False, [
        ("PE-1 capture.log", "\ufeff" + transcript("PE-1", a, prefix=True)),
        ("pe2.txt", transcript("PE-2", b)),
        ("ce3.cfg", "\n".join(c)),
        ("ce4.cfg", "\n".join(reordered)),
    ]
    yield "prefer-ipv6", True, [("ce3.cfg", "\n".join(c)), ("pe1.cfg", "\n".join(a))]
    ipv6 = ['system config hostname "V6"',
            'oc-if:interfaces interface "lb12" config type loopback',
            'oc-if:interfaces interface "lb3" config type loopback',
            'oc-if:interfaces interface "lb12" ipv6 addresses address 2001:db8::12',
            'oc-if:interfaces interface "lb3" ipv6 addresses address 2001:db8::3,',
            'oc-if:interfaces interface "lb3" ipv4 addresses address 203.0.113.33',
            'static 010.1.1.1 1.2.3 256.1.1.1 1.2.3.4/24 ::ffff:192.0.2.1 fe80::1%eth0 :: 1::2::3 12345::1']
    yield "ip-selection", False, [("v6.cfg", "\n".join(ipv6)), ("v6b.cfg", "\n".join(ipv6[:1] + ipv6[3:]))]
    yield "ip-selection-ipv6", True, [("v6.cfg", "\n".join(ipv6)), ("v6b.cfg", "\n".join(ipv6[:1] + ipv6[3:]))]
    special = ['exit', 'system config hostname "=HYPERLINK(1,2)"', 'description "a,b" "c""d"',
               'description \x00nul\x1cfs\u3000ideo\ufeffbom', '\x85 next-line \u2028', '\u017fh \u0280un conf',
               'snmp community "\u00e9 \u03a9 \U0001d7d8"', 'bgp a', 'isis b', 'bgp c', 'exit']
    yield "special-characters", False, [("special.cfg", "\n".join(special)), ("empty.cfg", "")]
    rng = random.Random(7)
    yield "binary", False, [("bin.log", rng.randbytes(4096)), ("pe1.cfg", "\n".join(a))]
    yield "no-command-marker-chrome", False, [("chrome.log", "\n".join([
        "node1> ", "Connection to 192.0.2.1 closed.", "Goodbye. bye", *a, "PE-1# ", "-- more --", "  ", *b]))]
    many = [("n%02d.cfg" % i, "\n".join(node("N%d" % i, "198.51.100.%d" % (i + 10), "192.0.2.%d" % (i + 10),
                                               "198.51.100.1", G8032 if i % 2 else ACCESS_PROFILES)[i % 3:]))
            for i in range(6)]
    yield "six-nodes", False, many


def load_tool(path):
    spec = importlib.util.spec_from_file_location("mca_reference", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def run(mca, name, prefer_ipv6, files):
    previous = os.getcwd()
    with tempfile.TemporaryDirectory() as work:
        os.chdir(work)
        try:
            for filename, data in files:
                with open(filename, "wb") as fh:
                    fh.write(data if isinstance(data, bytes) else data.encode("utf-8"))
            argv = ["--files=" + ",".join(f for f, _ in files), "-o", "out.csv"]
            if prefer_ipv6:
                argv.append("--prefer-ipv6")
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                status = mca.main(argv)
            assert status == 0, (name, status)
            with open("out.csv", "rb") as fh:
                return fh.read().decode("utf-8")
        finally:
            os.chdir(previous)


IP_TOKENS = [
    "1.2.3.4", "0.0.0.0", "255.255.255.255", "256.0.0.1", "01.2.3.4", "1.2.3", "1.2.3.4.5", "1..3.4",
    "\uff11.2.3.4", "1.2.3.4/32", "::", "::1", "1::", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7::", "::2:3:4:5:6:7:8",
    "1:2:3:4:5:6:7:8:9", ":1:2:3:4:5:6:7", "1:2:3:4:5:6:7:", "1::2::3", "12345::", "abcd::EF01", "g::1",
    "::ffff:1.2.3.4", "::1.2.3.4", "1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5:6:7:1.2.3.4", "::1.2.3", "fe80::1%eth0",
    "fe80::1%", "fe80::1%a%b", "%x", "1.2.3.4%x", ":::", "1:", ":", "", "1:2", "::0:0:0:0:0:0:0",
    "0:0:0:0:0:0:0::", "::01234", "2001:db8::/64", "1:2:3:4:5:6:7::8", "::1:2:3:4:5:6:7", "1:2:3:4:5:6::7",
]


def main():
    mca = load_tool(sys.argv[1])
    out = {"tool": "TBForge_mca.py", "cases": [], "ips": []}
    for name, prefer_ipv6, files in cases():
        out["cases"].append({
            "name": name,
            "preferIpv6": prefer_ipv6,
            "files": [{"name": f, "base64": base64.b64encode(d if isinstance(d, bytes) else d.encode("utf-8")).decode()}
                      for f, d in files],
            "csv": run(mca, name, prefer_ipv6, files),
        })
    for token in IP_TOKENS:
        try:
            version = ipaddress.ip_address(token).version
        except ValueError:
            version = 0
        out["ips"].append([token, version])
    with open(os.path.join(HERE, "cases.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=True, indent=1)
        fh.write("\n")


if __name__ == "__main__":
    main()
