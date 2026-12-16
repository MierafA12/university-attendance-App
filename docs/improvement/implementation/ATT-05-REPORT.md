# ATT-05 attendance session ownership and lifecycle

## Requirement traceability

| GitHub task or criterion | Audit baseline | Implementation and evidence |
|---|---|---|
| Analyze existing session management | The Android DAO, repository, teacher screens and projector used date, duration and an active Boolean. | Audit caller paths, rules, Functions, cache and legacy documents. |
| Replace global deactivation | Global fallback remained in the ViewModel and Room DAO. | Remove the global operation. |
| Restrict creation to assigned teachers and validate ownership | Client start was disabled. | Active teacher plus canonical schedule assignment and academic relationship checks. |
| Restrict modification and closure to authorized owners | Rules denied writes. No trusted close existed. | Immutable UID in the new session. Owner-only transactional closure. |
| Support simultaneous independent sessions | The teacher ViewModel attempted global shutdown before starting. | One live session per schedule. Other schedules remain independent. |
| Implement server expiration and remove UI dependency | Android used wall-clock checks, a timeout loop and a capacity monitor. | Trusted time decides eligibility. Countdown displays the deadline. |
| Validate start time, duration and maximum | Device supplied start time. UI allowed up to 500 minutes. | Immediate server-time start and an integer duration between 1 and 120 minutes. |
| Manage status and handle closed and expired sessions | Active Boolean was the only lifecycle state. | Active, closed and expired with a server-derived effective status. |
| Make creation and closure retry-safe | No trusted retry flow. | Request identity and transactional schedule reservation. Idempotent owner closure. |
| Teacher A cannot close Teacher B's session | No trusted operation. | Backend and Firestore tests denied cross-owner closure and reads after reassignment. |
| One teacher's start leaves the other's session active | Global fallback remained. | Concurrent starts succeeded on independent schedules and closing one left the other active. |
| Multiple teachers conduct independent sessions | No verified trusted flow. | Emulator integration returned independent active sessions and immutable owners. |
| Expired sessions reject attendance | ATT-06 recording was unavailable. | The Firestore snapshot guard rejected expired and future sessions. ATT-06 submission remains separate. |
| Expiry works with the Android app closed | UI attempted automatic closing. | The emulator computed effective expiry and released the slot without Android or cleanup. |
| Lifecycle tests pass | Existing suites covered prior authorization foundations. | Lifecycle and rules integration passed. See the Android verification results below. |

Source [GitHub issue #5](https://github.com/boldhab/university-attendance-App/issues/5).

## Implementation

The previous teacher start and stop methods attempted a global fallback. The countdown and capacity monitor could call that same path. The old Room query treated a Boolean as authority. The replacement uses three authenticated endpoints in `functions/src/sessions.ts` and immutable versioned ownership in both Firestore rules files. The existing demo-only Functions guard applies to all three endpoints.

The Firestore transaction validates active teacher status, canonical schedule ownership, course, department and cohort, and any configured section or academic period. Sessions start immediately using Firestore server read time. The server rejects client-supplied timestamps and malformed weekly times. It accepts durations from 1 to 120 minutes and capacities from 0 to 200. An academic period, when supplied by the schedule, must contain the full session. The current schema has no authoritative timezone or weekly attendance window.

One active session can occupy each schedule. A teacher may run more than one session on different schedules. Independent schedules do not share a reservation. A repeated start with the same UID, request ID and parameters returns the same document. A repeated close returns its existing terminal state. Both read authorization and closure use the session's original owner after reassignment. The server records closure time and actor for manual closure before expiry. At or after the deadline it treats stored active sessions as expired and releases their effective claim on the slot. No Android timer or scheduled cleanup runs a mutation.

Android recovers live sessions from the backend and reads versioned teacher history by immutable owner. The countdown uses the server deadline and elapsed monotonic time. Start retries reuse the same request ID for matching parameters while the ViewModel remains alive. After an app restart, the dashboard reloads the server's active set and the schedule slot still prevents a second active session. The static projector displays the same deadline. Its QR value remains a display value for this issue. ATT-06 owns trusted attendance submission and capacity enforcement. ATT-07 owns rotating QR and verification.

Historical sessions remain in Firestore and Room v11. Unversioned data remains available to the administrator and cannot authorize teacher reads, close operations or attendance eligibility. Historical teacher access needs provenance for the owner UID. Live lifecycle state does not depend on the Room cache. [Database schema](../../architecture/DATABASE.md) · [Security boundaries](../../architecture/SECURITY.md) · [Backend contracts](../../../functions/API_CONTRACTS.md)

## Verification on 11 December 2026

| Check | Actual result |
|---|---|
| TypeScript build | Passed under Node 22. |
| Backend policy and script suites | 18 passed, zero failed or skipped. |
| Auth, Functions and Firestore integration | 25 passed, zero failed or skipped. Includes simultaneous sessions, replay, takeover rejection, deadline eligibility, reassignment, immutable ownership, rules denial and legacy preservation. |
| Seed validation and migration inventory | Fresh `demo-attendify` validation passed. Inventory reported zero findings across 60 synthetic attendance records. |
| Projector smoke check | Already expired and 120-minute display cases passed in a mocked browser runtime. |
| npm audits | Functions reported five high and nine moderate findings. Scripts reported eight moderate findings. The runtime npm tree includes the flagged `@grpc/grpc-js` through Firebase Admin and Firestore. No dependency upgrades were applied. |
| Gitleaks | Redacted Git history and changed-file scans found zero leaks. |
| Android JVM suites | Debug 13 passed and demo 12 passed. Zero failures or skips. |
| Android assembly and lint | Final debug, demo, release and demo instrumentation assemblies passed. Debug lint reported zero errors, 56 warnings and 4 hints. |
| Connected Android | The updated harness assembled. ADB reported no available test device, so instrumentation did not run. |
| Room migration | The session table stays at schema v11. The DAO change needs no migration. |
| Git whitespace | `git diff --check` passed. |

The final Gradle run used Java 21 and `--offline --max-workers=2 --console=plain -Pkotlin.compiler.execution.strategy=in-process` with `:app:assembleDebug :app:assembleEmulator :app:assembleRelease :app:assembleEmulatorAndroidTest :app:lintDebug :app:testDebugUnitTest :app:testEmulatorUnitTest`.

## Open verification and rollout

ATT-06 must pass its transactional Firestore session snapshot to `requireOpenSession` before attempting an attendance write. This pass proves expiry rejection in that server-side guard. There is no attendance submission endpoint yet. Production indexes, historical ownership provenance, approved Firebase rollout, and the remaining ATT-04 and ATT-16 gates remain separate. No production access, deployment, billing change, commit, push, pull request or issue edit occurred. The local candidate is ready for manual review. Official closure remains pending.

## Changed files

### Backend and Firebase

- `firestore.emulator.rules`
- `firestore.indexes.json`
- `firestore.rules`
- `functions/API_CONTRACTS.md`
- `functions/src/index.ts`
- `functions/src/sessions.ts`
- `functions/test/backend.emulator.test.cjs`
- `functions/test/rules.emulator.test.cjs`
- `scripts/seed-db.js`

### Android and projector

- `Attendify/app/src/androidTest/java/com/attendance/attendanceapp/ConnectedFoundationTest.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/data/local/dao/SessionDao.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/data/mapper/Mappers.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/data/remote/AttendifyBackend.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/data/remote/dto/DataTransferObjects.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/data/repository/AttendanceRepositoryImpl.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/domain/model/Session.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/domain/repository/AttendanceRepository.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/ui/screens/admin/ReportsScreen.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/ui/screens/teacher/QRDisplayScreen.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/ui/screens/teacher/ReportsScreen.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/ui/screens/teacher/StartSessionScreen.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/ui/screens/teacher/TeacherDashboard.kt`
- `Attendify/app/src/main/java/com/attendance/AttendanceApp/ui/screens/teacher/TeacherViewModel.kt`
- `Attendify/app/src/test/java/com/attendance/attendanceapp/SessionLifecycleTest.kt`
- `web-projector/index.html`

### Architecture and implementation reports

- `docs/architecture/DATABASE.md`
- `docs/architecture/SECURITY.md`
- `docs/architecture/schema-v1.json`
- `docs/improvement/implementation/ATT-04-REPORT.md`
- `docs/improvement/implementation/ATT-05-REPORT.md`
- `docs/improvement/implementation/ATT-16-ATT-04-TRACEABILITY.md`
