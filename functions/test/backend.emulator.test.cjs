const assert = require('node:assert/strict');
const { before, after, test } = require('node:test');
const { createHash, randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { requireEnrollmentEligibility } = require('../lib/academics');
const { requireOpenSession } = require('../lib/sessions');
const { projectId, requireEmulators } = require('./emulator-context.cjs');

requireEmulators();
const app = initializeApp({ projectId });
const auth = getAuth(app);
const db = getFirestore(app);
const prefix = randomUUID().slice(0, 8);
const uid = suffix => `${prefix}-${suffix}`;
const identities = {};

async function signIn(email, password) {
  const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).idToken;
}

async function invoke(endpoint, token, body = {}) {
  const response = await fetch(`http://127.0.0.1:5001/${projectId}/us-central1/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return [response.status, await response.json()];
}

const registration = { name: 'Synthetic Student', studentId: `UNI-${prefix}`, departmentId: uid('department'), year: '1', semester: '1' };

before(async () => {
  await db.doc(`departments/${registration.departmentId}`).set({ id: registration.departmentId, name: 'Example' });
  for (const [suffix, role, status] of [
    ['admin', 'admin', 'active'], ['teacher', 'teacher', 'active'], ['student', 'student', 'active'],
    ['pending', 'student', 'pending'], ['inactive', 'student', 'inactive'],
    ['teacher-two', 'teacher', 'active'], ['teacher-pending', 'teacher', 'pending'],
    ['teacher-inactive', 'teacher', 'inactive'],
    ['new'], ['missing'], ['duplicate'], ['disabled', 'teacher', 'active'],
  ]) {
    const email = `${uid(suffix)}@example.test`;
    const password = randomUUID();
    await auth.createUser({ uid: uid(suffix), email, password });
    identities[suffix] = await signIn(email, password);
    if (role) await db.doc(`users/${uid(suffix)}`).set({ id: uid(suffix), role, status, name: 'Synthetic Student', email });
  }
  await auth.updateUser(uid('disabled'), { disabled: true });
});

after(async () => { await deleteApp(app); });

test('auth rejects absent, invalid and disabled credentials', async () => {
  assert.equal((await invoke('accountContext'))[0], 401);
  assert.equal((await invoke('accountContext', 'invalid'))[0], 401);
  assert.equal((await invoke('accountContext', identities.disabled))[0], 401);
});

test('authorization checks authoritative profile and account status', async () => {
  assert.deepEqual(await invoke('activeContext', identities.teacher), [
    200, { uid: uid('teacher'), role: 'teacher', status: 'active' },
  ]);
  assert.equal((await invoke('accountContext', identities.missing))[0], 403);
  assert.equal((await invoke('accountContext', identities.pending))[0], 200);
  assert.equal((await invoke('activeContext', identities.pending))[0], 403);
  assert.equal((await invoke('activeContext', identities.inactive))[0], 403);
});

test('registration validates shape, role, status and identity fields', async () => {
  for (const body of [
    {}, { ...registration, year: 1 }, { ...registration, uid: uid('admin') },
    { ...registration, role: 'admin' }, { ...registration, status: 'active' },
  ]) {
    assert.equal((await invoke('registerStudent', identities.new, body))[0], 400);
  }
  assert.equal((await invoke('registerStudent', identities.new, { ...registration, departmentId: 'absent' }))[0], 400);
  assert.equal((await db.doc(`users/${uid('new')}`).get()).exists, false);
});

test('registration is atomic, idempotent and preserves approved accounts', async () => {
  const results = await Promise.all([
    invoke('registerStudent', identities.new, registration),
    invoke('registerStudent', identities.duplicate, registration),
  ]);
  assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
  const winner = results[0][0] === 200 ? 'new' : 'duplicate';
  const loser = winner === 'new' ? 'duplicate' : 'new';
  assert.equal((await db.doc(`users/${uid(loser)}`).get()).exists, false);
  assert.equal((await db.doc(`students/${uid(loser)}`).get()).exists, false);
  assert.deepEqual(await invoke('registerStudent', identities[winner], registration), [
    200, { uid: uid(winner), status: 'pending' },
  ]);
  assert.equal((await invoke('registerStudent', identities.admin, registration))[0], 409);
  const profile = (await db.doc(`users/${uid(winner)}`).get()).data();
  assert.equal(profile.role, 'student');
  assert.equal(profile.status, 'pending');
  assert.equal((await db.doc(`students/${uid(winner)}`).get()).data().userId, uid(winner));
});

test('approval is limited to active administrators and idempotent', async () => {
  const input = { studentUid: uid('pending') };
  await db.doc(`students/${input.studentUid}`).set({
    userId: input.studentUid, studentId: `PENDING-${prefix}`, departmentId: registration.departmentId, year: '1', semester: '1',
  });
  for (const identity of ['student', 'teacher', 'pending', 'inactive']) {
    assert.equal((await invoke('approveStudent', identities[identity], input))[0], 403);
  }
  assert.equal((await invoke('approveStudent', identities.admin, { ...input, role: 'admin' }))[0], 400);
  assert.equal((await invoke('approveStudent', identities.admin, input))[0], 200);
  assert.equal((await invoke('approveStudent', identities.admin, input))[0], 200);
  assert.equal((await db.doc(`users/${input.studentUid}`).get()).data().status, 'active');
  assert.equal((await invoke('approveStudent', identities.admin, { studentUid: uid('inactive') }))[0], 409);
});

test('registration catalogue exposes department names without other stored fields', async () => {
  await db.doc(`departments/${registration.departmentId}`).update({ internal: 'hidden fixture' });
  const response = await fetch(`http://127.0.0.1:5001/${projectId}/us-central1/registrationDepartments`);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.departments.find(value => value.id === registration.departmentId), {
    id: registration.departmentId, name: 'Example',
  });
});

test('real emulator Auth tokens reach Firestore and the trusted backend for all active roles', async () => {
  for (const role of ['admin', 'teacher', 'student']) {
    assert.deepEqual(await invoke('activeContext', identities[role]), [
      200, { uid: uid(role), role, status: 'active' },
    ]);
    const response = await fetch(
      `http://127.0.0.1:8080/v1/projects/${projectId}/databases/(default)/documents/users/${uid(role)}`,
      { headers: { Authorization: `Bearer ${identities[role]}` } },
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).fields.role.stringValue, role);
  }
});

test('trusted endpoints reject unsupported methods and non-JSON requests', async () => {
  const endpoint = `http://127.0.0.1:5001/${projectId}/us-central1/accountContext`;
  assert.equal((await fetch(endpoint)).status, 405);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${identities.student}` },
    body: '{}',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'invalid_input' });
});

test('deactivation and rejection require an active admin, reject stale intent and preserve history', async () => {
  const targetUid = uid('lifecycle');
  const account = db.doc(`users/${targetUid}`);
  const profile = db.doc(`students/${targetUid}`);
  const email = `${targetUid}@example.test`;
  const password = randomUUID();
  await auth.createUser({ uid: targetUid, email, password });
  const staleToken = await signIn(email, password);
  await account.set({ id: targetUid, role: 'student', status: 'active' });
  await profile.set({ userId: targetUid });
  const input = { targetUid, expectedStatus: 'active' };
  for (const actor of ['teacher', 'student', 'inactive', 'disabled']) {
    assert.ok([401, 403].includes((await invoke('deactivateAccount', identities[actor], input))[0]));
  }
  assert.equal((await invoke('deactivateAccount', identities.admin, { ...input, owner: uid('admin') }))[0], 400);
  assert.equal((await invoke('deactivateAccount', identities.admin, { ...input, expectedStatus: 'unknown' }))[0], 400);
  assert.equal((await invoke('deactivateAccount', identities.admin, { ...input, expectedStatus: 'pending' }))[0], 409);
  assert.equal((await invoke('deactivateAccount', identities.admin, { ...input, targetUid: uid('admin') }))[0], 403);
  const first = await invoke('deactivateAccount', identities.admin, input);
  assert.deepEqual(first, [200, { uid: targetUid, status: 'inactive' }]);
  const snapshot = await account.get();
  assert.ok(snapshot.get('statusChangedAt').toMillis() > 0);
  assert.deepEqual(await invoke('deactivateAccount', identities.admin, input), first);
  assert.deepEqual((await account.get()).get('statusChangedAt'), snapshot.get('statusChangedAt'));
  assert.equal((await invoke('activeContext', staleToken))[0], 403);
  const result = await fetch(`http://127.0.0.1:8080/v1/projects/${projectId}/databases/(default)/documents/departments/${registration.departmentId}`, {
    headers: { Authorization: `Bearer ${staleToken}` },
  });
  assert.equal(result.status, 403);
  assert.equal((await profile.get()).exists, true);

  const pending = uid('rejected');
  await db.doc(`users/${pending}`).set({ id: pending, role: 'student', status: 'pending' });
  await db.doc(`students/${pending}`).set({ userId: pending });
  assert.equal((await invoke('deactivateAccount', identities.admin, { targetUid: pending, expectedStatus: 'pending' }))[0], 200);
  assert.equal((await invoke('approveStudent', identities.admin, { studentUid: pending }))[0], 409);
});

test('unknown stored role and status cannot authorize a backend request', async () => {
  const account = db.doc(`users/${uid('missing')}`);
  try {
    for (const [role, status] of [['owner', 'active'], ['admin', 'approved']]) {
      await account.set({ id: uid('missing'), role, status });
      assert.equal((await invoke('activeContext', identities.missing))[0], 403);
      assert.equal((await invoke('approveStudent', identities.missing, { studentUid: uid('pending') }))[0], 403);
    }
  } finally {
    await account.delete();
  }
});

async function sessionFixture(suffix, owner = 'teacher', overrides = {}) {
  const scheduleId = uid(suffix);
  const courseId = uid('session-course');
  const { departmentId } = registration;
  await db.doc(`courses/${courseId}`).set({ id: courseId, departmentId, year: '1', semester: '1' });
  await db.doc(`schedules/${scheduleId}`).set({
    scheduleId, teacherId: uid(owner), teacherUid: uid(owner), departmentId, courseId,
    year: 'Year 1', semester: 'Semester 1', startTime: '08:00', endTime: '10:00', ...overrides,
  });
  return { scheduleId, requestId: randomUUID(), durationMinutes: 15, maxStudents: 20 };
}

const start = (input, caller = 'teacher') => invoke('startAttendanceSession', identities[caller], input);
const close = (sessionId, caller = 'teacher') => invoke('closeAttendanceSession', identities[caller], { sessionId });
const state = (sessionId, caller = 'teacher') => invoke('attendanceSessionState', identities[caller], { sessionId });

test('session start validates role, ownership, strict payload, schedule time and duration', async () => {
  const input = await sessionFixture('validate');
  assert.equal((await invoke('startAttendanceSession', undefined, input))[0], 401);
  for (const caller of ['student', 'teacher-pending', 'teacher-inactive', 'teacher-two', 'admin']) {
    assert.equal((await start(input, caller))[0], 403);
  }
  assert.equal((await start({ ...input, scheduleId: uid('missing-schedule') }))[0], 404);
  for (const body of [
    { ...input, startedAt: Date.now() }, { ...input, teacherUid: uid('teacher-two') }, { ...input, requestId: 'bad/path' },
  ]) {
    assert.deepEqual(await start(body), [400, { error: 'invalid_input' }]);
  }
  for (const durationMinutes of [0, -1, 121, 5.5, '30']) {
    assert.deepEqual(await start({ ...input, durationMinutes }), [400, { error: 'invalid_duration' }]);
  }
  assert.deepEqual(await start({ ...input, maxStudents: 201 }), [400, { error: 'invalid_capacity' }]);
  for (const [suffix, startTime] of [['bad-time', '24:10'], ['inverted', '10:01'], ['array-time', ['09:00']]]) {
    assert.deepEqual(await start(await sessionFixture(suffix, 'teacher', { startTime })), [
      409, { error: 'invalid_schedule_time' },
    ]);
  }
  const [status, response] = await start({ ...input, durationMinutes: 120 });
  assert.equal(status, 200);
  assert.equal(response.session.teacherUid, uid('teacher'));
  assert.equal(response.session.startedAt, response.serverTime);
  assert.equal(response.session.createdAt, response.serverTime);
  assert.equal(response.session.expiresAt - response.serverTime, 120 * 60_000);
});

test('start validates academic relationships, optional section and academic window', async () => {
  const sectionId = uid('section');
  const academicPeriodId = uid('period');
  const input = await sessionFixture('academic', 'teacher', { sectionId, academicPeriodId });
  const schedule = await db.doc(`schedules/${input.scheduleId}`).get();
  assert.deepEqual(await start(input), [409, { error: 'invalid_schedule_relationship' }]);
  await db.doc(`course_sections/${sectionId}`).set({
    id: sectionId, courseId: schedule.get('courseId'), departmentId: registration.departmentId, academicPeriodId, year: '1', semester: '2',
  });
  assert.deepEqual(await start(input), [409, { error: 'invalid_schedule_relationship' }]);
  await db.doc(`course_sections/${sectionId}`).update({ semester: '1' });
  assert.deepEqual(await start(input), [409, { error: 'academic_period_unavailable' }]);
  const now = schedule.readTime.toMillis();
  await db.doc(`academic_periods/${academicPeriodId}`).set({
    id: academicPeriodId, academicVersion: 1, name: 'Period', status: 'active', startsAt: now - 60_000, endsAt: now + 10 * 60_000,
  });
  assert.deepEqual(await start(input), [409, { error: 'academic_period_unavailable' }]);
  const sessionRequest = { ...input, durationMinutes: 1 };
  assert.deepEqual(await start(sessionRequest), [403, { error: 'teaching_assignment_required' }]);
  const courseId = schedule.get('courseId');
  const teacherUid = uid('teacher');
  const hash = (...scope) => createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  const assignmentId = hash(teacherUid, courseId, academicPeriodId, sectionId);
  const assignment = db.doc(`teacher_course_assignments/${assignmentId}`);
  await assignment.set({
    id: assignmentId, academicVersion: 1, status: 'active', teacherUid, courseId,
    academicPeriodId, sectionId, departmentId: registration.departmentId,
  });
  const [status, body] = await start(sessionRequest);
  assert.equal(status, 200);
  assert.equal(body.session.sectionId, sectionId);
  assert.equal(body.session.academicPeriodId, academicPeriodId);
  await assignment.update({ status: 'ended' });
  assert.deepEqual(await start({ ...sessionRequest, requestId: randomUUID() }), [403, { error: 'teaching_assignment_required' }]);

  const studentUid = uid('student');
  await db.doc(`students/${studentUid}`).set({ userId: studentUid });
  const eligible = (session = body.session) => db.runTransaction(tx => requireEnrollmentEligibility(tx, db, studentUid, session));
  await assert.rejects(eligible(), { code: 'enrollment_required' });
  await assert.rejects(eligible({ ...body.session, academicPeriodId: null }), { code: 'session_academic_scope_unavailable' });
  const otherPeriodId = uid('other-period');
  await db.doc(`academic_periods/${otherPeriodId}`).set({ id: otherPeriodId, status: 'draft', startsAt: now - 60_000, endsAt: now + 600_000 });
  const enrollmentId = hash(studentUid, courseId, academicPeriodId);
  const enrollment = db.doc(`student_course_enrollments/${enrollmentId}`);
  await enrollment.set({
    id: enrollmentId, academicVersion: 1, status: 'active', studentUid, courseId,
    academicPeriodId, sectionId, departmentId: registration.departmentId,
  });
  assert.deepEqual(await eligible(), { enrollmentId });
  await assert.rejects(eligible({ ...body.session, academicPeriodId: otherPeriodId }), { code: 'academic_period_unavailable' });
  await assert.rejects(eligible({ ...body.session, sectionId: 'another-section' }), { code: 'enrollment_section_mismatch' });
  await enrollment.update({ status: 'withdrawn' });
  await assert.rejects(eligible(), { code: 'enrollment_inactive' });

  const [studentStatus, studentContext] = await invoke('academicContext', identities.student, { after: null });
  assert.equal(studentStatus, 200);
  assert.deepEqual(studentContext.relationships.map(({ id, status }) => ({ id, status })), [{ id: enrollmentId, status: 'withdrawn' }]);
  assert.equal(studentContext.relationships[0].section.id, sectionId);
  const [teacherStatus, teacherContext] = await invoke('academicContext', identities.teacher, { after: null });
  assert.equal(teacherStatus, 200);
  assert.deepEqual(teacherContext.relationships.map(row => row.id), [assignmentId]);
  assert.deepEqual(await invoke('academicContext', identities['teacher-two'], { after: null }), [200, { relationships: [], next: null }]);
  assert.equal((await invoke('academicContext', identities.inactive, { after: null }))[0], 403);

  assert.deepEqual(await start(await sessionFixture('orphan-course', 'teacher', { courseId: uid('absent') })), [
    409, { error: 'invalid_schedule_relationship' },
  ]);
});

test('independent teachers can start simultaneously and closing preserves immutable ownership', async () => {
  const [a, b] = await Promise.all([
    sessionFixture('independent-a'), sessionFixture('independent-b', 'teacher-two'),
  ]);
  const [[statusA, first], [statusB, second]] = await Promise.all([start(a), start(b, 'teacher-two')]);
  assert.equal(statusA, 200);
  assert.equal(statusB, 200);
  assert.deepEqual(await close(second.session.sessionId), [403, { error: 'permission_denied' }]);
  assert.deepEqual(await state(first.session.sessionId, 'teacher-two'), [403, { error: 'permission_denied' }]);
  const { sessionId } = first.session;
  await db.doc(`schedules/${a.scheduleId}`).update({ teacherId: uid('teacher-two'), teacherUid: uid('teacher-two') });
  assert.deepEqual(await close(sessionId, 'teacher-two'), [403, { error: 'permission_denied' }]);
  assert.deepEqual(await close(sessionId, 'teacher-inactive'), [403, { error: 'permission_denied' }]);
  const results = await Promise.all([close(sessionId), close(sessionId)]);
  assert.ok(results.every(([code, value]) => code === 200 && value.session.status === 'closed'));
  assert.equal(results[0][1].session.closedAt, results[1][1].session.closedAt);
  assert.equal(results[0][1].session.closedByUid, uid('teacher'));
  assert.equal(results[0][1].session.teacherUid, uid('teacher'));
  const [, other] = await state(second.session.sessionId, 'teacher-two');
  assert.equal(other.sessions[0].status, 'active');
  const [, history] = await state(sessionId);
  assert.equal(history.sessions[0].status, 'closed');
});

test('schedule slot and request identity serialize conflicting starts and replay safely', async () => {
  const input = await sessionFixture('race');
  const alternative = { ...input, requestId: randomUUID() };
  const results = await Promise.all([start(input), start(alternative)]);
  const winner = results.findIndex(([status]) => status === 200);
  assert.notEqual(winner, -1);
  assert.deepEqual(results[1 - winner], [409, { error: 'session_already_active' }]);
  const request = [input, alternative][winner];
  const session = results[winner][1].session;
  const [, retry] = await start(request);
  assert.deepEqual(retry.session, session);
  assert.deepEqual(await start({ ...request, durationMinutes: 10 }), [409, { error: 'session_request_conflict' }]);
  assert.equal((await close(session.sessionId))[0], 200);
  assert.equal((await start(request))[1].session.status, 'closed');
  const [status, next] = await start([input, alternative][1 - winner]);
  assert.equal(status, 200);
  assert.notEqual(next.session.sessionId, session.sessionId);
  assert.equal((await close(session.sessionId))[1].session.status, 'closed');
  assert.equal((await state(null))[1].sessions.some(item => item.sessionId === next.session.sessionId), true);
});

test('expiry at the server deadline rejects eligibility and frees the slot without a client', async () => {
  const input = await sessionFixture('expiry');
  const [status, opened] = await start(input);
  assert.equal(status, 200);
  const { sessionId } = opened.session;
  const ref = db.doc(`attendance_sessions/${sessionId}`);
  const before = await ref.get();
  requireOpenSession(before);
  const at = millis => ({ data: () => before.data(), readTime: Timestamp.fromMillis(millis) });
  assert.throws(() => requireOpenSession(at(before.get('expiresAt'))), { code: 'session_expired' });
  assert.throws(() => requireOpenSession(at(before.get('startedAt') - 1)), { code: 'session_unavailable' });

  const past = before.readTime.toMillis();
  await ref.update({ date: past - 120_000, startedAt: past - 120_000, expiresAt: past - 60_000 });
  const stored = await ref.get();
  assert.equal(stored.get('status'), 'active');
  assert.throws(() => requireOpenSession(stored), { code: 'session_expired' });
  const [, list] = await state(null);
  assert.equal(list.sessions.some(item => item.sessionId === sessionId), false);
  assert.equal((await state(sessionId))[1].sessions[0].status, 'expired');
  assert.equal((await ref.get()).get('status'), 'active');

  const [nextStatus, fresh] = await start({ ...input, requestId: randomUUID() });
  assert.equal(nextStatus, 200);
  assert.notEqual(fresh.session.sessionId, sessionId);
  const [, expired] = await close(sessionId);
  assert.equal(expired.session.status, 'expired');
  assert.equal(expired.session.closedByUid, undefined);
  assert.equal((await close(sessionId))[1].session.status, 'expired');
  assert.equal((await state(fresh.session.sessionId))[1].sessions[0].status, 'active');
});

test('ownerless legacy sessions and attendance remain intact and ineligible', async () => {
  const input = await sessionFixture('legacy');
  const legacy = { sessionId: uid('legacy-session'), scheduleId: input.scheduleId, isActive: true, date: Date.now() };
  const ref = db.doc(`attendance_sessions/${legacy.sessionId}`);
  const attendanceRef = db.doc(`attendance_records/${uid('legacy-record')}`);
  const record = { sessionId: legacy.sessionId, status: 'Present', studentId: uid('student') };
  await ref.set(legacy);
  await attendanceRef.set(record);
  assert.deepEqual(await close(legacy.sessionId), [403, { error: 'permission_denied' }]);
  const snapshot = await ref.get();
  assert.throws(() => requireOpenSession(snapshot), { code: 'session_unavailable' });
  assert.equal((await start(input))[0], 200);
  assert.deepEqual((await ref.get()).data(), legacy);
  assert.deepEqual((await attendanceRef.get()).data(), record);
});

test('student lifecycle retains identity and history and rejected accounts require review', async () => {
  const studentUid = uid('pending');
  const lifecycle = action => invoke('manageStudentLifecycle', identities.admin, { studentUid, action });
  const marker = db.doc(`attendance_records/${uid('lifecycle-history')}`);
  const history = { studentUid, studentId: studentUid, sessionId: uid('historic'), status: 'Present', timestamp: 1 };
  await marker.set(history);
  assert.equal((await lifecycle('deactivate'))[0], 200);
  assert.equal((await lifecycle('deactivate'))[0], 200);
  assert.equal((await lifecycle('activate'))[0], 200);
  assert.equal((await lifecycle('activate'))[0], 200);
  assert.deepEqual((await marker.get()).data(), history);
  for (const actor of ['teacher', 'student', 'inactive']) {
    assert.equal((await invoke('manageStudentLifecycle', identities[actor], { studentUid, action: 'deactivate' }))[0], 403);
  }
  const candidate = uid('rejection-case');
  const email = `${candidate}@example.test`;
  await auth.createUser({ uid: candidate, email, password: randomUUID() });
  await db.doc(`users/${candidate}`).set({ id: candidate, name: 'Review Student', email, role: 'student', status: 'pending' });
  await db.doc(`students/${candidate}`).set({ ...registration, studentId: candidate, userId: candidate });
  const results = await Promise.all(['approve', 'reject'].map(action =>
    invoke('manageStudentLifecycle', identities.admin, { studentUid: candidate, action })));
  assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
  const account = (await db.doc(`users/${candidate}`).get()).data();
  if (account.lastStudentAction === 'reject') {
    assert.equal((await invoke('manageStudentLifecycle', identities.admin, { studentUid: candidate, action: 'activate' }))[0], 409);
  }
  assert.equal(account.id, candidate);
});
