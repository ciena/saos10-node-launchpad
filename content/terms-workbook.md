# SAOS10 Terms (from the workbook)

## Key SAOS Terms

XCVR - Plugs into the device faceplate. Sets the XCVR mode (e.g. 10GE, 400GZR, etc.)

PTP (Physical Termination Point) - Transmitter frequency, power, FEC - More relevant with Coherent and Tunable Optics

ETTP (Ethernet Trail Termination Point) - A type of oc-if:interface mapped directly to an XCVR. Sets port speed, auto-neg

Logical Port - Maps to one or more ETTP. A logical port could point to multiple ETTPs with a LAG. Sets MTU.

"FP" Flow-Point (like SAOS8 SubPort, SAOS6 Virtual Circuit) - Service Endpoint which attaches to the Forwarding Domain and Logical Port.

"FD" Forwarding Domain (like SAOS6/8 Virtual Switch) - Virtual broadcast domain for frame classification, processing, and switching.

Classifier - Filter to determine what L2 traffic (like Untagged, VLAN(s) and L2CP) belong to a Flow-Point.

CLI Tip: Many cmds/configs are in a "plural singular" structure. e.g.  "classifiers classifier &lt;name&gt;", "fds fd &lt;name&gt;", "fps fp &lt;name&gt;", "xcvrs xcvr &lt;#&gt;"

## Advanced details about VLAN and QinQ Classifying

Assigning a Port's VLAN(s) to a Flow-Point (FP) and attaching it to the Forwarding Domain (FD).

Only one Flow-Point can attach to a single VLAN per port. (i.e. Multiple FPs cannot attach to the same VLAN per port. If this is required, you might need to look at Double-tag Classification to filter on the Inner AND Outer VLAN.

Note: Double-tag classification is not supported on 392x platforms. See 3948 for lowest-cost, dual-classifier option.

EPL classification generally means a single flow point on a logical port with a classification of untagged + tagged-all.

Other flow points can be configured with single or double-tagged classification in addition to an EPL flow-point and will take precedence over the EPL flow point.

Double tagged classifiers take precedence over single tagged classifiers with same outer-vid value.

Single tagged and double tagged classifiers take precedence over tagged-all classification.

CVID bundling is achieved by individually adding multiple classifiers to the same flow point.

CVID range means classifying multiple CVIDs to the same flow point by attaching a single classifier. CVID range is achieved by attaching a single ranged classifier to the flow point. CVID range (without H/W optimization) acts as a bundled CVID when added to a flow point, which means all VIDs in a range would use hardware resources on an individual basis rather than a single ranged hardware resource.

VLAN-tagged classifiers are categorized into two types: outer tags and inner tags. A classifier can be configured with only an outer tag or with both outer and inner tags. Each type of tag, whether outer or inner, has the capability to support a range of Customer VLAN IDs (CVIDs).

Note: The CVID range cannot be simultaneously supported on both outer and inner tags. The system allows for the CVID range to be applied to only one tag type at a time. The CVID range can either be associated with the outer tag or the inner tag, but not both concurrently.

## CLI Cheat Sheet for Ethernet and IP

```text
============================================================================
+-------------------------------+    +-------------------------------------+
| FORWARDING DOMAIN (vSwitch)   | -> | IP INTERFACE (L3 Interface)         |
| # fds fd (fd-name)            |    | # oc-if:interfaces interface (name) |
| > show forwarding-domains     |    |      type ip                        |
+-------------------------------+    | > show ip                           |
  v                                  +-------------------------------------+
+-----------------------------------+
| FLOW POINT (subport/vc)           |
| # fps fp (fp-name)                |
|       fd-name (fd-name)           |
|       classifier-list (classifier)|
| > show flow-points                |
+-----------------------------------+
  |\
  | +-> +----------------------------------+
  |     | CLASSIFIER (vlan filter)         |
  |     | # classifiers classifier (name)  |
  |     | > show classifiers               |
  |     +----------------------------------+
  v
+------------------------------------+
| LOGICAL PORT (mtu)                 |
| # logical-ports logical-port (id)  |
| > show logical-ports               |
+------------------------------------+
  v
+-----------------------------=-----+
| ETHERNET PORT (eth)               |
| # oc-if:interfaces interface (id) |
|      type ettp                    |
| > show ettps                      |
+-----------------------------------+
  v
+-------------------------------+
| XCVR (sfp)                    |
| # xcvrs xcvr (id)             |
| > show xcvrs                  |
+-------------------------------+
============================================================================
```
