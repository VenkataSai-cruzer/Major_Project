# Phase 2I — Laboratory Pilot Readiness

Status: **not started**. This document is the preparation checklist for the first
real laboratory pilot. It records what must be inspected and measured on site;
it deliberately contains no laboratory values, because none have been verified.

## Rule for this phase

Every value below must be **observed and recorded from the actual laboratory**.
Do not fill a field from an example, a vendor default or an assumption. Until a
value is recorded, the pilot cannot claim to have tested it. Where the system
cannot verify something (device integrity, physical location, video quality),
the pilot report must say so instead of implying it was checked.

Target discussed with the institution: approximately 50 student computers, one
central server, one teacher workstation. That is a target, **not** a measured
capacity claim.

## 1. Site inventory to capture

| Area | Record | How to obtain | Status |
| --- | --- | --- | --- |
| Laboratory subnet(s) | CIDR(s), gateway, DNS, DHCP scope | Network team / router configuration export | Unknown |
| VLAN / segmentation | VLAN IDs, which ports are student-facing | Switch configuration | Unknown |
| Proxy / NAT | Any proxy between students and server, TLS termination point | Network team | Unknown |
| Router(s) | Vendor, model, firmware, management IP, management port, SNMP availability | Device UI / label | Unknown |
| Switch(es) | Vendor, model, firmware, management IP, port count, uplinks | Device UI / label | Unknown |
| Student PCs | Count, OS and build, browser and version, hostname, MAC, static or DHCP address | Walk the lab | Unknown |
| Seat mapping | System number ↔ physical seat ↔ hostname/IP | Walk the lab | Unknown |
| PC lockdown | Whether students have local admin, USB access, second browser, screen-sharing tools | Lab policy | Unknown |
| Server hardware | CPU, cores, RAM, disk type/size, OS, UPS | Server inspection | Unknown |
| Server network | Static address, NIC count, which switch port | Server inspection | Unknown |
| CCTV cameras | Vendor, model, placement, field of view, whether faces/eyes are resolvable | Camera inspection | Unknown |
| NVR/DVR | Vendor, model, management IP/port, ONVIF profiles, RTSP availability, retention period | Recorder UI | Unknown |
| CCTV network | Whether cameras share the student VLAN or a separate one | Network team | Unknown |

Record the date, the person who observed each value, and the evidence
(screenshot, configuration export, photo) alongside it.

## 2. Server configuration before the pilot

Confirm each value explicitly; do not reuse a development default.

- [ ] `NODE_ENV=production` (the server refuses to start without the values below).
- [ ] `JWT_SECRET` — at least 32 random characters, stored outside the repository.
- [ ] `ALLOWED_ORIGINS` — the exact browser origin(s) students and staff will use.
- [ ] `LAB_SUBNET_CIDRS` — the observed laboratory subnet(s) only. This is the
      maximum boundary; profiles may narrow it but never widen it.
- [ ] `COOKIE_SECURE=true` with HTTPS terminated correctly before the app.
- [ ] `TRUSTED_PROXIES` — only the actual proxy addresses, if a proxy exists.
- [ ] `DATABASE_FILE` — on the intended data volume, included in backups.
- [ ] `EQUIPMENT_MONITOR_ADAPTER` and `CCTV_MONITOR_ADAPTER` remain `tcp`
      (the `mock` adapter is refused in production on purpose).
- [ ] A real administrator account exists (`npm run create-admin`), and no
      development account or test password remains.
- [ ] Time zone and clock synchronisation on server and student PCs (server
      timing is authoritative; client clocks are irrelevant to deadlines).

## 3. Application configuration inside SecureAssess

- [ ] Admin → Infrastructure: confirm the environment boundary shown matches
      the observed subnet exactly.
- [ ] Create one network profile for the pilot lab and activate it. Confirm the
      effective policy is the profile, not the boundary.
- [ ] Register the real router(s)/switch(es) and run a manual poll. Compare the
      result with a physical check: reachable means only that the management
      port accepted a TCP connection.
- [ ] Register the real cameras/NVR and run a connectivity check. This does not
      confirm video, recording or storage.
- [ ] **Do not register student computers yet.** Device enforcement becomes
      active as soon as any computer exists in the inventory, and the Lab Agent
      that supplies device credentials is not implemented. Registering real PCs
      now would block every student from starting an examination.
- [ ] Confirm `/admin/infrastructure/overview` shows the expected status for
      network, computers, equipment, CCTV, server and audit.
- [ ] Confirm `/admin/server` reports healthy CPU, memory, disk and database.

## 4. Examination setup

- [ ] Create the pilot examination and add questions at all three difficulties.
- [ ] Assign candidates through Staff → Examination → **Candidates**. Verify the
      assigned count, then confirm an unassigned student is refused with
      `EXAM_UNASSIGNED`.
- [ ] Confirm the examination has an assigned teacher; the student start gate
      refuses every candidate otherwise.
- [ ] Publish instructions to students (start time, duration, rules, what counts
      as a violation).

## 5. Pilot test matrix

Run each scenario and keep the evidence (request/response, screenshot, audit
row). Do not mark a scenario passed from a code reading alone.

| # | Scenario | Expected result |
| --- | --- | --- |
| 1 | Eligible student starts from an authorized lab PC | Session created, questions served without the answer key |
| 2 | Same student starts from outside the lab subnet | `403 EXAM_UNAUTHORIZED_NETWORK`, audit `EXAM_NETWORK_DENIED` |
| 3 | Staff and admin use the portals from outside the lab subnet | Allowed; the LAN gate applies to students only |
| 4 | Unassigned student attempts to start | `403 EXAM_UNASSIGNED` |
| 5 | Assignment added and removed by the owning teacher | Roster updates; audit rows `EXAM_CANDIDATES_ASSIGNED` / `EXAM_CANDIDATE_UNASSIGNED` |
| 6 | Non-owning teacher opens another teacher's candidate roster | `403` from the API, not merely a hidden page |
| 7 | Answers saved, browser closed, student signs in again | Previously saved answers restored from the server |
| 8 | Client clock changed or requests delayed | Deadline behaviour recorded exactly as observed; report any remaining client-paced timing as a known gap |
| 9 | Network cable unplugged for a short period | Session recoverable; answers intact; server time still authoritative |
| 10 | Server restarted during an active examination | Record actual behaviour: sessions, timers and saved answers after restart |
| 11 | Examination deadline reached | Record whether auto-submission occurred and how the student saw it |
| 12 | Tab switch / focus loss / full-screen exit | Violation timestamped, attributed to the correct session, visible to the teacher, recorded in audit |
| 13 | Teacher supervision on the projector workstation | Student states and violation feed readable at projection distance |
| 14 | 50 concurrent students (or the real count) | Measure; do not assume |
| 15 | Equipment and CCTV polling while examinations run | Monitoring failures do not affect start, save or submit |
| 16 | Admin infrastructure overview during the examination | Shows the same state as the individual pages; no separate monitor |
| 17 | Audit review after the pilot | Start, assignment, violations, submission and infrastructure actions are present, with no secrets |

## 6. Capacity measurement

Measure, then report the result against the actual hardware recorded in §1.

- Record the real number of simultaneous students used (do not report "50"
  unless 50 actually ran).
- Capture p50/p95 latency for: login, examination start, answer save, question
  fetch and submission.
- Record server CPU, memory and disk during the peak window (`/admin/server`).
- Note any request timeouts, 5xx responses or dropped Socket.IO connections.
- State plainly either "the pilot ran N concurrent students on this hardware
  with these latencies" or "capacity was not established".

## 7. Abort and rollback conditions

Stop the pilot and return to a prepared state if any of the following occurs:

- Students cannot start or save answers for reasons not explained by a known limitation.
- Answers are lost after a reconnect that the server should have survived.
- Any student can read another student's session, answers or account.
- Staff or admin access is blocked by the student LAN policy.
- The audit log stops recording, or records a credential or secret.
- Monitoring activity affects examination requests.

Rollback: deactivate the pilot network profile (restores the environment
boundary), stop the pilot examination from the staff portal, and restore the
database from the pre-pilot backup if data integrity is in doubt.

## 8. Limitations to state in the pilot report

These are properties of the current implementation, not pilot defects:

- Browser events are monitoring signals, not proof of misconduct. The system
  cannot prevent a determined student from using another device.
- An IP address inside the lab subnet does not prove physical connection to the
  laboratory Ethernet, and a device credential does not prove the computer is
  uncompromised.
- Device identity enforcement has no Lab Agent yet.
- Router, switch and CCTV checks are TCP reachability only. There is no SNMP
  health, no configuration control, no live video, no ONVIF session, no
  recording access and no movement or eye-tracking analytics.
- Eye movement cannot be inferred from a distant camera when the eyes are not
  resolvable.
- The strict server-authoritative examination deadline and full lifecycle audit
  coverage remain backlog items until verified in this pilot.

## 9. Sign-off

| Item | Result | Evidence | Date | Verified by |
| --- | --- | --- | --- | --- |
| Site inventory complete | | | | |
| Server configuration verified | | | | |
| Application configuration verified | | | | |
| Test matrix executed | | | | |
| Capacity measured | | | | |
| Known limitations accepted | | | | |
