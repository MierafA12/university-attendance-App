# ATT-16 and ATT-04 requirements traceability

Baseline on `dev` includes uncommitted foundation code and the 8 December connected report. Status codes are V (already implemented and verified), U (implemented but not verified), P (partially implemented), N (unimplemented), and B (blocked by external approval or another issue). Historical device results apply to the earlier implementation described in that report. [ATT-16 original issue](https://github.com/boldhab/university-attendance-App/issues/16) · [ATT-04 original issue](https://github.com/boldhab/university-attendance-App/issues/4)

## ATT-16

| Criterion | Original requirement | Baseline | Result |
|---|---|---|---|
| Task 1 | Analyze existing Room entities. | V | Room entities and exported schema reviewed. The existing v10→v11 migration remains the supported path. |
| Task 2 | Analyze Firestore document schemas. | V | Collection paths and storage fields checked against the versioned v1 fixture. |
| Task 3 | Analyze DTOs and domain models. | V | Kotlin mappers, backend enum policy and wire examples reviewed. |
| Task 4 | Standardize Firebase UID usage. | P | Explicit UID fields scope history and teacher assignment. Historical backfill needs provenance review. |
| Task 5 | Preserve university student identifiers. | V | Student academic identifiers stay on student profiles. Writer uniqueness is serialized in a transaction. |
| Task 6 | Preserve academic teacher identifiers where applicable. | P | Seed and mapper preserve academic teacher identifiers independently of account UID. |
| Task 7 | Standardize attendance record references. | P | Explicit student UID scope and Kotlin mapper checks ship together. Historical rows without it require review. |
| Task 8 | Resolve studentId and userId inconsistencies. | P | The overloaded compatibility fields are documented. Explicit fields authorize reads. |
| Task 9 | Correct inconsistent DTOs. | P | Schedule and attendance DTOs recognize the optional explicit fields. |
| Task 10 | Correct inconsistent entity mappers. | V | Mappers reject conflicting legacy and explicit fields and preserve authorized unmarked reads. |
| Task 11 | Standardize enum serialization. | P | Account, attendance and notification values are versioned. ATT-05 adds versioned session status and server expiry. The Boolean remains for compatibility. |
| Task 12 | Reject unsupported enum values appropriately. | P | Account authorization and attendance mappers reject unknown values. Inspector reports unsupported persisted enum values. |
| Task 13 | Resolve section model inconsistencies. | V | Course sections stay local and use their existing Room parent relationship. Shared enrollment is ATT-13. |
| Task 14 | Implement appropriate Room foreign keys. | V | Existing local section relationship retained. Additional partial-cache foreign keys require parent-aware sync. |
| Task 15 | Implement database uniqueness constraints. | P | Room attendance pair and student UID constraints retained. Registration reserves academic student IDs. Provisioning and trusted attendance writes are deferred. |
| Task 16 | Implement appropriate Room indexes. | V | Existing Room schedule and session indexes retained, with no new migration. |
| Task 17 | Implement appropriate Firestore indexes. | P | Emulator tests exercise equality filters. Production index availability remains unverified. |
| Task 18 | Document authoritative identifier conventions. | V | v1 data model and migration guidance updated. |
| Task 19 | Update database seed scripts. | V | Seed now emits explicit attendance and schedule UIDs and separate teacher academic IDs. |
| Task 20 | Update database validation scripts. | P | Inspector consumes the planner and validates canonical identity, enum and graph findings. |
| Task 21 | Plan safe migration of legacy references. | P | Read-only planner reports candidate mappings, duplicate pairs and conflicts. Recovery procedure documented. |
| Task 22 | Preserve all valid historical records. | U | Synthetic history is preserved. Production provenance and compatibility require separate access approval. |
| Task 23 | Implement schema and relationship validation tests. | P | Planner, mapper, policy and emulator regression suites cover positive and negative paths. |
| Acceptance 1 | All components follow consistent identifier conventions. | P | Android, rules, seed and backend use v1 conventions for candidate operations. Admin-web remains a placeholder. Historical cutover remains open. |
| Acceptance 2 | Attendance records reference authoritative student identities. | P | Candidate student reads use explicit UIDs and deny legacy aliases. Historical backfill remains open. |
| Acceptance 3 | University identifiers remain available. | V | Student and teacher academic identifiers remain available. Fixtures and mapper tests cover both namespaces. |
| Acceptance 4 | Invalid references are prevented where enforceable. | P | Rule, planner and registration checks cover current entry points. Deferred writers must enforce their references. |
| Acceptance 5 | Database indexes support common queries. | P | Current UID and cohort query shapes are covered locally. Production index verification remains open. |
| Acceptance 6 | Valid historical records remain compatible. | B | Synthetic legacy data exercised. Real historical compatibility is blocked by access and provenance review. |
| Acceptance 7 | Database schemas are documented. | V | Architecture docs and versioned schema fixture available for Android, backend and future admin web. |

## ATT-04

| Criterion | Original requirement | Baseline | Result |
|---|---|---|---|
| Task 1 | Design trusted backend architecture. | V | Verified Auth plus server role and transactional operations documented. |
| Task 2 | Define backend operation contracts. | P | Local and deferred HTTP contracts are documented. |
| Task 3 | Implement authenticated backend endpoints. | V | Account operations and ATT-05 session start, close and state endpoints use Firebase Auth. |
| Task 4 | Implement secure Firestore rules. | P | Default and demo rules aligned with default-deny candidate policy. |
| Task 5 | Implement administrator permissions. | P | Scoped reads, approval, rejection and deactivation supported. Other admin writers remain deferred. |
| Task 6 | Implement teacher permissions. | P | Department and assignment scope apply to academics. ATT-05 enforces immutable session ownership for new sessions. Roster/report APIs remain deferred. |
| Task 7 | Implement student permissions. | P | Student own records and cohort reads scoped. Trusted attendance submission is ATT-06. |
| Task 8 | Restrict pending accounts. | V | Pending profile only, with no protected context or direct decisions. |
| Task 9 | Restrict inactive accounts. | P | Inactive document status gates protected reads and backend calls even with an earlier token. |
| Task 10 | Prevent privilege escalation. | P | Direct role/status escalation denied. No role management handler exposed. |
| Task 11 | Prevent unauthorized role changes. | P | No client role updates or teacher provisioning handler. |
| Task 12 | Protect private user information. | P | Rules deny unrelated private student and account reads. |
| Task 13 | Restrict public registration to pending students. | P | Registration endpoint creates pending students. Android release requires trusted transport. |
| Task 14 | Prevent unauthorized account approval. | V | Only active admin approves eligible registered users. |
| Task 15 | Align Firestore queries with security rules. | P | UID and cohort queries exercise rule-compatible filters. Broad legacy clients and deferred report projections remain rollout blockers. |
| Task 16 | Implement least-privilege access. | P | Known collections scoped, sensitive direct writes and unknown collections denied. |
| Task 17 | Evaluate backend hosting and billing requirements. | N | Hosting, billing and reviewed production prerequisites documented. |
| Task 18 | Implement authorization tests using Firebase Emulator Suite. | V | Rules, real Auth tokens, backend authorization, malformed inputs and retries exercised in emulator suite. |
| Acceptance 1 | Sensitive operations are controlled by trusted authorization. | P | Supported account actions and session lifecycle use trusted services. Remaining dependent workflows fail closed. |
| Acceptance 2 | Unauthorized access is rejected. | P | Local negative tests cover unauthorized reads, writes and backend requests. |
| Acceptance 3 | Students cannot assign themselves privileged roles. | P | Student roles cannot change through a client or the supported endpoints. |
| Acceptance 4 | Teachers cannot access unrelated private records. | V | Rules deny unrelated private student profiles, schedules and attendance. |
| Acceptance 5 | Pending and inactive accounts have restricted access. | P | Pending and inactive accounts retain only account-state access. |
| Acceptance 6 | Security rule tests pass. | V | See the final combined verification for actual rule test results. |
| Acceptance 7 | No backend or security rule deployment occurs without approval. | V | All runtime tests use the isolated demo suite. Deployment remains approval-gated. |

The ATT-05 follow-up implements trusted session creation, owner closure and expiry, with mutation and reassignment regressions. Attendance submission, enrollment, provisioning and other rollout blockers remain tracked. [ATT-05 report](ATT-05-REPORT.md)
