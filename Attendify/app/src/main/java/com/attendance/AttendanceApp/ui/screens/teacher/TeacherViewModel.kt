package com.attendance.attendanceapp.ui.screens.teacher

import android.os.SystemClock
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.attendance.attendanceapp.domain.model.*
import kotlinx.coroutines.channels.ReceiveChannel
import com.attendance.attendanceapp.domain.repository.AcademicRepository
import com.attendance.attendanceapp.domain.repository.AttendanceRepository
import com.attendance.attendanceapp.domain.repository.UserRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.*
import com.attendance.attendanceapp.ui.screens.common.ReportLoader
import java.io.IOException
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.*

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class TeacherViewModel(
    val academicRepository: AcademicRepository,
    val userRepository: UserRepository,
    val attendanceRepository: AttendanceRepository,
    val notificationRepository: com.attendance.attendanceapp.domain.repository.NotificationRepository
) : ViewModel() {

    private val _uiState = mutableStateOf<TeacherUiState>(TeacherUiState.Idle)
    val uiState: State<TeacherUiState> = _uiState

    private val authUid: StateFlow<String?> = userRepository.observeAuthUid()
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)

    val currentUser: StateFlow<User?> = authUid.flatMapLatest { uid ->
        if (uid.isNullOrBlank()) flowOf(null) else userRepository.getUserById(uid)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    val reportLoader = ReportLoader(attendanceRepository)
    val attendanceReport = authUid.flatMapLatest { uid ->
        if (uid.isNullOrBlank()) flowOf(AttendanceReportState.Unavailable("Sign in to view attendance reports."))
        else reportLoader.reports
    }.stateIn(
        viewModelScope, SharingStarted.WhileSubscribed(replayExpirationMillis = 0), AttendanceReportState.Loading
    )

    val departments: StateFlow<List<Department>> = academicRepository.getAllDepartments()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val courses: StateFlow<List<Course>> = academicRepository.getAllCourses()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val scheduleSyncError = academicRepository.scheduleSyncError

    val teacherSchedules: StateFlow<List<Schedule>> = authUid.flatMapLatest { uid ->
        if (uid.isNullOrBlank()) flowOf(emptyList()) else academicRepository.getSchedulesByTeacher(uid)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val schedulesWithDetails: StateFlow<List<ScheduleWithDetails>> = combine(
        teacherSchedules,
        courses,
        departments
    ) { schedules, courseList, deptList ->
        schedules.map { schedule ->
            ScheduleWithDetails(
                schedule = schedule,
                courseName = courseList.find { it.id == schedule.courseId }?.name ?: schedule.courseId,
                deptName = deptList.find { it.id == schedule.departmentId }?.name ?: schedule.departmentId
            )
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val todaySchedules: StateFlow<List<ScheduleWithDetails>> = schedulesWithDetails.map { schedules ->
        try {
            val date = Date()
            val fullDay = SimpleDateFormat("EEEE", Locale.ENGLISH).format(date).trim()
            val shortDay = SimpleDateFormat("EEE", Locale.ENGLISH).format(date).trim()
            
            schedules.filter { 
                val dbDay = it.schedule.dayOfWeek.trim()
                dbDay.equals(fullDay, ignoreCase = true) || dbDay.equals(shortDay, ignoreCase = true)
            }
        } catch (e: Exception) {
            emptyList()
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val sessionRefresh = MutableStateFlow(0)

    val liveSessions = observeSessions(null)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(replayExpirationMillis = 0), TeacherSessions.Loading)

    fun observeSessions(sessionId: String?): Flow<TeacherSessions> =
        combine(authUid, sessionRefresh) { uid, _ -> uid }.flatMapLatest<String?, TeacherSessions> { uid ->
            if (uid.isNullOrBlank()) {
                flowOf<TeacherSessions>(TeacherSessions.Failed("Sign in as a teacher."))
            } else {
                flow<TeacherSessions> {
                    while (true) {
                        val result: TeacherSessions = try {
                            requireCurrentTeacher()
                            TeacherSessions.Loaded(attendanceRepository.getSessionState(sessionId))
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (error: Exception) {
                            TeacherSessions.Failed(sessionError(error))
                        }
                        emit(result)
                        delay(10_000)
                    }
                }
            }
        }

    fun observeCredential(sessionId: String, refreshes: ReceiveChannel<Int>): Flow<TeacherCredential> =
        observeTeacherCredential(refreshes, SystemClock::elapsedRealtime) { expectedGeneration ->
            requireCurrentTeacher()
            attendanceRepository.getDisplayCredential(sessionId, expectedGeneration)
        }

    suspend fun createProjection(sessionId: String): ProjectorPairing {
        requireCurrentTeacher()
        return attendanceRepository.createProjection(sessionId)
    }

    suspend fun revokeProjection(sessionId: String) {
        requireCurrentTeacher()
        attendanceRepository.revokeProjection(sessionId)
    }

    private var pendingStart: SessionStartAttempt? = null

    fun startSession(scheduleId: String, durationMinutes: Int = 15, maxStudents: Int = 0) {
        if (_uiState.value is TeacherUiState.Loading) return
        val attempt = pendingStart?.takeIf { it.matches(scheduleId, durationMinutes, maxStudents) }
            ?: SessionStartAttempt(scheduleId, durationMinutes, maxStudents, UUID.randomUUID().toString())
        pendingStart = attempt
        changeSession {
            val result = attendanceRepository.startSession(scheduleId, attempt.requestId, durationMinutes, maxStudents)
            pendingStart = null
            TeacherUiState.Success("Session loaded", result.session.id)
        }
    }

    fun stopSession(sessionId: String) {
        if (_uiState.value is TeacherUiState.Loading) return
        changeSession {
            val result = attendanceRepository.closeSession(sessionId)
            TeacherUiState.Finished(sessionId, checkNotNull(result.session.status))
        }
    }

    private fun changeSession(operation: suspend () -> TeacherUiState) {
        val activeUid = authUid.value
        if (activeUid.isNullOrBlank()) {
            _uiState.value = TeacherUiState.Error("Sign in as a teacher.")
            return
        }
        _uiState.value = TeacherUiState.Loading
        viewModelScope.launch {
            try {
                requireCurrentTeacher()
                val nextState = operation()
                if (authUid.value == activeUid) {
                    _uiState.value = nextState
                    sessionRefresh.update { it + 1 }
                    reportLoader.refresh()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (authUid.value == activeUid) {
                    _uiState.value = TeacherUiState.Error(sessionError(error))
                }
            }
        }
    }

    private fun requireCurrentTeacher() {
        check(!authUid.value.isNullOrBlank()) {
            "Sign in as a teacher."
        }
    }

    private fun sessionError(error: Exception): String = when (error) {
        is IOException -> "Could not reach the session service. Check your connection and retry."
        is IllegalStateException -> error.message ?: "The session is unavailable."
        else -> "Unable to load or update the session."
    }

    fun getCourseNameByScheduleIdFlow(scheduleId: String): Flow<String> {
        return combine(academicRepository.getAllSchedules(), academicRepository.getAllCourses()) { schedules, courseList ->
            val schedule = schedules.find { it.scheduleId == scheduleId }
            val courseId = schedule?.courseId ?: ""
            courseList.find { it.id == courseId }?.name ?: courseId.ifEmpty { "Unknown Course" }
        }
    }

    fun getCourseNameByScheduleId(scheduleId: String): String {
        val schedule = teacherSchedules.value.find { it.scheduleId == scheduleId }
        val courseId = schedule?.courseId ?: return "Unknown Course"
        return courses.value.find { it.id == courseId }?.name ?: courseId
    }

    fun getCourseName(courseId: String): String {
        return courses.value.find { it.id == courseId }?.name ?: courseId
    }

    fun getDeptName(deptId: String): String {
        return departments.value.find { it.id == deptId }?.name ?: deptId
    }

    fun getDeptNameByScheduleId(scheduleId: String): String {
        val schedule = teacherSchedules.value.find { it.scheduleId == scheduleId }
        return if (schedule != null) getDeptName(schedule.departmentId) else scheduleId
    }

    fun resetState() {
        _uiState.value = TeacherUiState.Idle
    }

    init {
        checkNewSchedules()
        viewModelScope.launch {
            authUid.drop(1).collect {
                pendingStart = null
                _uiState.value = TeacherUiState.Idle
                reportLoader.reset()
            }
        }
    }

    private fun checkNewSchedules() {
        viewModelScope.launch {
            try {
                combine(authUid, teacherSchedules) { uid, schedules -> uid to schedules }
                    .collectLatest { (uid, schedules) ->
                        if (!uid.isNullOrBlank() && schedules.isNotEmpty()) {
                            // Only notify if no "New Course Assigned" notification exists yet
                            val notificationId = "COURSE_ASSIGNED_$uid"
                            val existing = notificationRepository.getNotificationsByUser(uid).first()
                            val alreadyNotified = existing.any { it.id == notificationId || it.title == "New Course Assigned" }

                            if (!alreadyNotified) {
                                notificationRepository.insertNotification(
                                    Notification(
                                        id = notificationId,
                                        userId = uid,
                                        title = "New Course Assigned",
                                        message = "You have ${schedules.size} courses assigned for the current semester.",
                                        type = "info",
                                        isRead = false,
                                        createdAt = System.currentTimeMillis()
                                    )
                                )
                            }
                        }
                    }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                android.util.Log.w("TeacherVM", "Schedule notification unavailable")
            }
        }
    }
}

data class ScheduleWithDetails(
    val schedule: Schedule,
    val courseName: String,
    val deptName: String
)

data class JoinedStudent(val name: String, val id: String, val time: String) // Keep for backward compatibility if needed

sealed class TeacherUiState {
    object Idle : TeacherUiState()
    object Loading : TeacherUiState()
    data class Success(val message: String, val sessionId: String = "") : TeacherUiState()
    data class Error(val message: String) : TeacherUiState()
    data class Finished(val sessionId: String, val status: SessionStatus) : TeacherUiState()
}
sealed interface TeacherSessions {
    data object Loading : TeacherSessions
    data class Loaded(val sessions: List<TimedSession>) : TeacherSessions
    data class Failed(val message: String) : TeacherSessions
}

internal data class SessionStartAttempt(
    val scheduleId: String,
    val durationMinutes: Int,
    val maxStudents: Int,
    val requestId: String
) {
    fun matches(scheduleId: String, durationMinutes: Int, maxStudents: Int): Boolean =
        this.scheduleId == scheduleId && this.durationMinutes == durationMinutes && this.maxStudents == maxStudents
}
