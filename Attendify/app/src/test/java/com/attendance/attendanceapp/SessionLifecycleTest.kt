package com.attendance.attendanceapp

import com.attendance.attendanceapp.data.mapper.toDomain
import com.attendance.attendanceapp.data.remote.dto.SessionDto
import com.attendance.attendanceapp.domain.model.SessionStatus
import com.attendance.attendanceapp.domain.model.TimedSession
import com.attendance.attendanceapp.ui.screens.teacher.SessionStartAttempt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionLifecycleTest {
    private val active = SessionDto(
        sessionId = "session", scheduleId = "schedule", date = 40_000L,
        expiresAt = 100_000L, teacherUid = "teacher", status = "active", courseId = "course"
    ).toDomain()

    @Test
    fun countdownUsesServerDeadlineAndMonotonicElapsedTime() {
        val timed = TimedSession(active, serverTime = 85_000L, elapsedTimeAtRequest = 12_000L)
        assertEquals("course", timed.session.courseId)
        assertEquals(15_000L, timed.remainingMillis(12_000L))
        assertEquals(1L, timed.remainingMillis(26_999L))
        assertEquals(0L, timed.remainingMillis(27_000L))
        assertEquals(0L, timed.remainingMillis(40_000L))
    }

    @Test
    fun terminalAndLegacySessionsNeverProvideALiveCountdown() {
        val legacy = SessionDto(sessionId = "legacy", scheduleId = "schedule", date = 10).toDomain()
        assertNull(legacy.teacherUid)
        assertNull(legacy.status)
        for (session in listOf(legacy, active.copy(status = SessionStatus.closed), active.copy(status = SessionStatus.expired))) {
            assertEquals(0L, TimedSession(session, 85_000L, 12_000L).remainingMillis(12_000L))
        }
    }

    @Test
    fun unknownLifecycleStatusFailsClosed() {
        assertThrows(IllegalArgumentException::class.java) {
            SessionDto(status = "reopened").toDomain()
        }
    }

    @Test
    fun retriesReuseOnlyTheSameStartIntent() {
        val attempt = SessionStartAttempt("schedule", 15, 20, "request")
        assertTrue(attempt.matches("schedule", 15, 20))
        assertFalse(attempt.matches("other", 15, 20))
        assertFalse(attempt.matches("schedule", 16, 20))
        assertFalse(attempt.matches("schedule", 15, 0))
    }
}
