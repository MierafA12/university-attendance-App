import { withinSchedule } from "./schedule-policy";
import { createHash } from "node:crypto";
import type { DocumentData, DocumentSnapshot, Firestore } from "firebase-admin/firestore";
import { RECORDING_VERSION } from "./attendance-credentials";
import { requireTeachingAssignment } from "./academics";
import { documentId, objectInput, RequestError, requireActive } from "./policy";

export const MAX_DURATION_MINUTES = 120;
const MINUTE_MS = 60_000;
const LIFECYCLE_VERSION = 1;

export function effectiveSessionStatus(session: DocumentData, now: number): "active" | "closed" | "expired" {
    if (session.lifecycleVersion !== LIFECYCLE_VERSION || typeof session.teacherUid !== "string" || !session.teacherUid ||
        !Number.isSafeInteger(session.startedAt) || session.startedAt <= 0 ||
        !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= session.startedAt) {
        throw new RequestError(409, "session_unavailable");
    }
    if (session.status === "closed" || session.status === "expired") return session.status;
    if (session.status !== "active" || now < session.startedAt) {
        throw new RequestError(409, "session_unavailable");
    }
    return now >= session.expiresAt ? "expired" : "active";
}

// ATT-06 must pass the document snapshot read inside its attendance transaction.
export function requireOpenSession(snapshot: Pick<DocumentSnapshot, "data" | "readTime">): void {
    const session = snapshot.data();
    if (!session) throw new RequestError(409, "session_unavailable");
    const status = effectiveSessionStatus(session, snapshot.readTime.toMillis());
    if (status !== "active") throw new RequestError(409, `session_${status}`);
}

function display(session: DocumentData, serverTime: number) {
    const status = effectiveSessionStatus(session, serverTime);
    const { lifecycleVersion, recordingVersion, sessionId, scheduleId, teacherUid, courseId, departmentId,
        sectionId, academicPeriodId, year, semester, date, createdAt, startedAt, expiresAt, durationMinutes,
        maxStudents, attendanceCount, closedAt, closedByUid } = session;
    return { lifecycleVersion, recordingVersion, sessionId, scheduleId, teacherUid, courseId, departmentId,
        sectionId, academicPeriodId, year, semester, date, createdAt, startedAt, expiresAt, durationMinutes,
        maxStudents, attendanceCount, closedAt, closedByUid, status, isActive: status === "active" };
}

function integer(value: unknown, min: number, max: number, code: string): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        throw new RequestError(400, code);
    }
    return value;
}

function academicNumber(value: unknown, label: string): string | undefined {
    if (typeof value !== "string") return undefined;
    return new RegExp(`^(?:${label} )?([1-9][0-9]?)$`, "i").exec(value)?.[1];
}

function validScheduleTimes(schedule: DocumentData): boolean {
    const time = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
    return typeof schedule.startTime === "string" && typeof schedule.endTime === "string" &&
        time.test(schedule.startTime) && time.test(schedule.endTime) &&
        schedule.startTime < schedule.endTime;
}

function relationshipId(value: unknown): string {
    try {
        return documentId(value);
    } catch {
        throw new RequestError(409, "invalid_schedule_relationship");
    }
}

export async function startSession(db: Firestore, uid: string, input: unknown) {
    const body = objectInput(input, ["scheduleId", "requestId", "durationMinutes", "maxStudents"]);
    const scheduleId = documentId(body.scheduleId);
    const requestId = documentId(body.requestId);
    const durationMinutes = integer(body.durationMinutes, 1, MAX_DURATION_MINUTES, "invalid_duration");
    const maxStudents = integer(body.maxStudents, 0, 200, "invalid_capacity");
    const sessionId = createHash("sha256").update(JSON.stringify([uid, requestId])).digest("hex");
    const sessionRef = db.doc(`attendance_sessions/${sessionId}`);
    const scheduleRef = db.doc(`schedules/${scheduleId}`);
    const slotRef = db.doc(`attendance_session_slots/${scheduleId}`);

    return db.runTransaction(async tx => {
        const actor = await tx.get(db.doc(`users/${uid}`));
        requireActive(actor.data(), uid, ["teacher"]);
        const prior = await tx.get(sessionRef);
        const serverTime = prior.readTime.toMillis();
        const existing = prior.data();
        if (existing) {
            if (existing.teacherUid !== uid || existing.scheduleId !== scheduleId ||
                existing.durationMinutes !== durationMinutes || existing.maxStudents !== maxStudents) {
                throw new RequestError(409, "session_request_conflict");
            }
            return { session: display(existing, serverTime), serverTime };
        }

        const schedule = (await tx.get(scheduleRef)).data();
        if (!schedule || schedule.scheduleId !== scheduleId) throw new RequestError(404, "schedule_not_found");
        if (schedule.status !== undefined && schedule.status !== "active") throw new RequestError(409, "schedule_inactive");
        if (schedule.teacherUid !== uid || schedule.teacherId !== uid) {
            throw new RequestError(403, "permission_denied");
        }
        if (schedule.scheduleVersion === 1 && !withinSchedule(schedule, serverTime, durationMinutes * MINUTE_MS)) {
            throw new RequestError(409, "outside_schedule_window");
        }
        if (!validScheduleTimes(schedule)) throw new RequestError(409, "invalid_schedule_time");
        const courseId = relationshipId(schedule.courseId);
        const departmentId = relationshipId(schedule.departmentId);
        const year = academicNumber(schedule.year, "Year");
        const semester = academicNumber(schedule.semester, "Semester");
        const course = (await tx.get(db.doc(`courses/${courseId}`))).data();
        const department = await tx.get(db.doc(`departments/${departmentId}`));
        if (!year || !semester || course?.id !== courseId || course.departmentId !== departmentId ||
            academicNumber(course.year, "Year") !== year || academicNumber(course.semester, "Semester") !== semester ||
            department.get("id") !== departmentId) {
            throw new RequestError(409, "invalid_schedule_relationship");
        }

        const sectionId = schedule.sectionId == null ? null : relationshipId(schedule.sectionId);
        const periodId = schedule.academicPeriodId == null ? null : relationshipId(schedule.academicPeriodId);
        if (department.get("status") === "archived" || course.status === "archived" ||
            (course.sectionRequired === true && !sectionId)) {
            throw new RequestError(409, "invalid_schedule_relationship");
        }
        if (sectionId) {
            const section = (await tx.get(db.doc(`course_sections/${sectionId}`))).data();
            if (section?.id !== sectionId || section.courseId !== courseId || section.status === "archived" ||
                (periodId && (section.academicPeriodId !== periodId || section.departmentId !== departmentId)) ||
                academicNumber(section.year, "Year") !== year || academicNumber(section.semester, "Semester") !== semester) {
                throw new RequestError(409, "invalid_schedule_relationship");
            }
        }

        const expiresAt = serverTime + durationMinutes * MINUTE_MS;
        if (course.academicVersion === 1 && !periodId) throw new RequestError(409, "academic_period_unavailable");
        if (periodId) {
            const period = (await tx.get(db.doc(`academic_periods/${periodId}`))).data();
            if (period?.id !== periodId || period.academicVersion !== 1 || period.status !== "active" || !Number.isSafeInteger(period.startsAt) ||
                !Number.isSafeInteger(period.endsAt) || period.startsAt > serverTime || period.endsAt < expiresAt) {
                throw new RequestError(409, "academic_period_unavailable");
            }
            await requireTeachingAssignment(tx, db, uid, courseId, periodId, sectionId);
        }

        const slot = (await tx.get(slotRef)).data();
        if (slot) {
            const occupied = (await tx.get(db.doc(`attendance_sessions/${relationshipId(slot.sessionId)}`))).data();
            if (!occupied || occupied.scheduleId !== scheduleId) throw new RequestError(409, "session_unavailable");
            if (effectiveSessionStatus(occupied, serverTime) === "active") {
                throw new RequestError(409, "session_already_active");
            }
        }

        const session = {
            lifecycleVersion: LIFECYCLE_VERSION, sessionId, scheduleId, teacherUid: uid, courseId, departmentId, sectionId,
            academicPeriodId: periodId, year, semester, recordingVersion: RECORDING_VERSION, attendanceCount: 0, date: serverTime, createdAt: serverTime,
            startedAt: serverTime, expiresAt, status: "active", isActive: true, durationMinutes, maxStudents,
        };
        tx.create(sessionRef, session);
        tx.set(slotRef, { sessionId });
        return { session, serverTime };
    });
}

export async function closeSession(db: Firestore, uid: string, input: unknown) {
    const sessionId = documentId(objectInput(input, ["sessionId"]).sessionId);
    const ref = db.doc(`attendance_sessions/${sessionId}`);
    return db.runTransaction(async tx => {
        requireActive((await tx.get(db.doc(`users/${uid}`))).data(), uid, ["teacher"]);
        const snapshot = await tx.get(ref);
        const session = snapshot.data();
        if (session?.lifecycleVersion !== LIFECYCLE_VERSION || session.teacherUid !== uid) throw new RequestError(403, "permission_denied");
        const serverTime = snapshot.readTime.toMillis();
        const status = effectiveSessionStatus(session, serverTime);
        if (session.status !== "active") return { session: display(session, serverTime), serverTime };

        const changes = status === "active"
            ? { status: "closed", isActive: false, closedAt: serverTime, closedByUid: uid }
            : { status: "expired", isActive: false };
        tx.update(ref, changes);
        return { session: display({ ...session, ...changes }, serverTime), serverTime };
    });
}

export async function teacherSessionState(db: Firestore, uid: string, input: unknown) {
    const id = objectInput(input, ["sessionId"]).sessionId;
    return db.runTransaction(async tx => {
        const teacher = await tx.get(db.doc(`users/${uid}`));
        requireActive(teacher.data(), uid, ["teacher"]);
        if (id !== null) {
            const snapshot = await tx.get(db.doc(`attendance_sessions/${documentId(id)}`));
            const session = snapshot.data();
            if (session?.lifecycleVersion !== LIFECYCLE_VERSION || session.teacherUid !== uid) throw new RequestError(403, "permission_denied");
            const serverTime = snapshot.readTime.toMillis();
            return { sessions: [display(session, serverTime)], serverTime };
        }
        const snapshot = await tx.get(db.collection("attendance_sessions")
            .where("teacherUid", "==", uid).where("lifecycleVersion", "==", LIFECYCLE_VERSION)
            .where("status", "==", "active")
            .where("expiresAt", ">", teacher.readTime.toMillis()));
        const serverTime = snapshot.readTime.toMillis();
        const sessions = snapshot.docs.map(doc => display(doc.data(), serverTime))
            .filter(session => session.isActive);
        return { sessions, serverTime };
    }, { readOnly: true });
}
