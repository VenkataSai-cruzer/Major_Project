import { Server } from 'socket.io';
import db from '../db/database';
import { ACCESS_COOKIE, readCookie, verifyAccessToken } from '../services/tokens';
import { SOCKET_EVENTS, VIOLATION_TYPES } from '../lib/socketEvents';
import { getNextQuestion } from '../services/adaptiveEngine';
import { logAudit } from '../services/audit';

interface SocketUser {
  id: string;
  role: 'admin' | 'teacher' | 'student';
  name: string;
  rollNo: string;
  systemNo: number;
}

interface ConnectedStudent {
  userId: string;
  sessionId: string;
  systemNo: number;
  name: string;
  rollNo: string;
}

const connectedStudents = new Map<string, ConnectedStudent>();

const CONTROL_ACTIONS = new Set(['start', 'pause', 'resume', 'stop', 'force_submit']);

function socketUser(socket: { data: Record<string, unknown> }): SocketUser {
  return socket.data.user as SocketUser;
}

function forbid(socket: { emit: (event: string, payload: unknown) => void }, code = 'FORBIDDEN'): void {
  socket.emit('auth:error', { code });
}

/** Students must never receive the answer key over the real-time channel. */
function forStudentQuestion(question: any): any {
  const options = typeof question.options === 'string' ? JSON.parse(question.options) : question.options;
  return {
    _id: question.id,
    id: question.id,
    text: question.text,
    options,
    difficulty: question.difficulty,
    topic: question.topic,
    examId: question.examId,
    points: question.points,
  };
}

export function setupSocketHandlers(io: Server): void {
  // ─── Connection authentication ────────────────────────────────────────────
  // Only the HttpOnly access cookie is accepted. Client-supplied tokens, user IDs
  // and roles are ignored entirely.
  io.use((socket, next) => {
    const token = readCookie(socket.handshake.headers.cookie, ACCESS_COOKIE);
    if (!token) {
      next(new Error('UNAUTHENTICATED'));
      return;
    }

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      next(new Error('UNAUTHENTICATED'));
      return;
    }

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub) as any;
    if (!row) {
      next(new Error('UNAUTHENTICATED'));
      return;
    }
    if (row.status !== 'active') {
      next(new Error('ACCOUNT_INACTIVE'));
      return;
    }
    if (Number(row.tokenVersion) !== payload.tv) {
      next(new Error('SESSION_INVALIDATED'));
      return;
    }

    const session = db
      .prepare('SELECT revokedAt, expiresAt FROM auth_sessions WHERE id = ?')
      .get(payload.sid) as { revokedAt: string | null; expiresAt: number } | undefined;
    if (!session || session.revokedAt || Number(session.expiresAt) <= Date.now()) {
      next(new Error('SESSION_INVALIDATED'));
      return;
    }

    socket.data.user = {
      id: row.id,
      role: row.role,
      name: row.name,
      rollNo: row.rollNo,
      systemNo: Number(row.systemNo) || 0,
    };
    next();
  });

  io.on('connection', (socket) => {
    const user = socketUser(socket);

    // ─── TEACHER / ADMIN ────────────────────────────────────────────────────
    if (user.role === 'teacher' || user.role === 'admin') {
      socket.join('teachers');
      console.log('👨‍🏫 Staff socket connected');

      const sendCurrentStudents = () => {
        const current = Array.from(connectedStudents.entries()).map(([sid, data]) => ({ socketId: sid, ...data }));
        socket.emit('teacher:current_students', current);
      };
      sendCurrentStudents();

      socket.on(SOCKET_EVENTS.TEACHER_JOIN, () => {
        socket.join('teachers');
        sendCurrentStudents();
      });

      socket.on(SOCKET_EVENTS.EXAM_CONTROL, (data: any) => {
        if (user.role !== 'teacher' && user.role !== 'admin') {
          forbid(socket);
          return;
        }

        const action = typeof data?.action === 'string' ? data.action : '';
        const examId = typeof data?.examId === 'string' ? data.examId : '';
        if (!CONTROL_ACTIONS.has(action) || !examId) {
          socket.emit('control:error', { code: 'INVALID_REQUEST' });
          return;
        }

        // Enforce teacher assignment: only assigned teachers and administrators
        // can control an examination.
        const exam = db.prepare('SELECT id, status, assignedTeacherId FROM exams WHERE id = ?').get(examId) as
          | { id: string; status: string; assignedTeacherId: string | null }
          | undefined;
        if (!exam) {
          socket.emit('control:error', { code: 'EXAM_NOT_FOUND' });
          return;
        }

        // If the exam has an assignedTeacherId, verify the connecting teacher matches.
        // Admin bypasses this check.
        if (exam.assignedTeacherId && user.role !== 'admin') {
          const assignedTeacher = db.prepare('SELECT role FROM users WHERE id = ?').get(exam.assignedTeacherId) as { role: string } | undefined;
          if (!assignedTeacher || assignedTeacher.role !== 'teacher') {
            socket.emit('control:error', { code: 'TEACHER_NOT_ASSIGNED' });
            return;
          }
        }

        const isTeacherOrAdmin = user.role === 'teacher' || user.role === 'admin';
        if (!isTeacherOrAdmin) {
          forbid(socket);
          return;
        }

        if (action === 'start') {
          // Only the assigned teacher or admin may start the exam.
          if (exam.assignedTeacherId && user.role !== 'admin' && user.id !== exam.assignedTeacherId) {
            socket.emit('control:error', { code: 'TEACHER_NOT_ASSIGNED' });
            return;
          }
          db.prepare("UPDATE exams SET status='active' WHERE id=?").run(examId);
          io.to('students').emit(SOCKET_EVENTS.EXAM_START, { examId });
          console.log(`▶️  Exam ${examId} started`);
        } else if (action === 'pause') {
          io.to('students').emit(SOCKET_EVENTS.EXAM_PAUSE, {});
        } else if (action === 'resume') {
          io.to('students').emit(SOCKET_EVENTS.EXAM_RESUME, {});
        } else if (action === 'stop') {
          db.prepare("UPDATE exams SET status='completed' WHERE id=?").run(examId);
          io.to('students').emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'stopped' });
        } else if (action === 'force_submit') {
          const targetStudentId = typeof data?.targetStudentId === 'string' ? data.targetStudentId : '';
          if (!targetStudentId) {
            socket.emit('control:error', { code: 'INVALID_REQUEST' });
            return;
          }
          for (const [sid, connected] of connectedStudents.entries()) {
            if (connected.userId === targetStudentId) {
              io.to(sid).emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'force' });
              db.prepare("UPDATE exam_sessions SET status='submitted',endTime=? WHERE id=? AND examId=?")
                .run(new Date().toISOString(), connected.sessionId, examId);
            }
          }
        }

        // Log examination control action for audit trail.
        const actorRole = user.role === 'admin' ? 'admin' : 'teacher';
        logAudit({
          eventType: 'EXAM_CONTROL',
          actorId: user.id,
          actorRole,
          targetUserId: null,
          metadata: { examId, action }
        });

        io.to('teachers').emit('teacher:control_ack', { action, success: true });
      });

      socket.on('disconnect', () => console.log('👨‍🏫 Staff socket disconnected'));
      return;
    }

    // ─── STUDENT ────────────────────────────────────────────────────────────
    if (user.role === 'student') {
      socket.join('students');

      // A student socket may never perform staff actions.
      socket.on(SOCKET_EVENTS.EXAM_CONTROL, () => forbid(socket));
      socket.on(SOCKET_EVENTS.TEACHER_JOIN, () => forbid(socket));

      socket.on(SOCKET_EVENTS.STUDENT_JOIN, (data: { sessionId?: unknown }) => {
        if (socketUser(socket).role !== 'student') {
          forbid(socket);
          return;
        }

        const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
        if (!sessionId) {
          socket.emit('session:error', { code: 'INVALID_REQUEST' });
          return;
        }

        // Ownership is enforced in SQL: another student's session simply does not exist.
        const session = db
          .prepare('SELECT * FROM exam_sessions WHERE id = ? AND studentId = ?')
          .get(sessionId, user.id) as any;

        if (!session) {
          forbid(socket);
          return;
        }
        if (['submitted', 'disqualified'].includes(session.status)) {
          socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'complete' });
          return;
        }

        db.prepare('UPDATE exam_sessions SET socketId=?,status=? WHERE id=?').run(socket.id, 'active', session.id);

        connectedStudents.set(socket.id, {
          userId: user.id,
          sessionId: session.id,
          systemNo: user.systemNo,
          name: user.name,
          rollNo: user.rollNo,
        });

        console.log(`🎓 Student socket joined session ${session.id}`);

        io.to('teachers').emit(SOCKET_EVENTS.STUDENT_JOINED, {
          socketId: socket.id,
          userId: user.id,
          sessionId: session.id,
          systemNo: user.systemNo,
          name: user.name,
          rollNo: user.rollNo,
          currentLevel: session.currentLevel,
          score: session.score,
          violationCount: session.violationCount,
          status: session.status,
        });

        const answered = JSON.parse(session.answeredQuestions || '[]');
        const answeredIds = answered.map((entry: any) => entry.questionId);
        const question = getNextQuestion(session.examId, session.currentLevel, answeredIds);
        if (question) socket.emit(SOCKET_EVENTS.NEXT_QUESTION, { question: forStudentQuestion(question) });
        else socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'complete' });
      });

      socket.on(SOCKET_EVENTS.VIOLATION, (data: any) => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;

        const violationType = typeof data?.violationType === 'string' ? data.violationType : '';
        if (!VIOLATION_TYPES.has(violationType)) {
          socket.emit('violation:error', { code: 'INVALID_VIOLATION' });
          return;
        }
        const details = typeof data?.details === 'string' ? data.details.slice(0, 200) : undefined;

        const session = db.prepare('SELECT * FROM exam_sessions WHERE id=?').get(sdata.sessionId) as any;
        if (!session) return;
        const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(session.examId) as any;
        if (!exam) return;

        const timestamp = new Date().toISOString();
        // Identity fields come exclusively from the authenticated socket.
        const violation = {
          studentId: user.id,
          studentName: sdata.name,
          rollNo: sdata.rollNo,
          systemNo: sdata.systemNo,
          violationType,
          timestamp,
          details,
          sessionId: sdata.sessionId,
        };

        const violations = JSON.parse(session.violations || '[]');
        violations.push(violation);
        const newCount = session.violationCount + 1;
        const newScore = Math.max(0, session.score - (exam.pointDeductionPerViolation || 5));
        const newStatus = newCount >= exam.violationThreshold ? 'under_review' : session.status;

        db.prepare('UPDATE exam_sessions SET violations=?,violationCount=?,score=?,status=? WHERE id=?').run(
          JSON.stringify(violations),
          newCount,
          newScore,
          newStatus,
          session.id
        );

        io.to('teachers').emit(SOCKET_EVENTS.VIOLATION_ALERT, {
          ...violation,
          newViolationCount: newCount,
          newScore,
          status: newStatus,
        });

        if (newStatus === 'under_review') {
          socket.emit('exam:warning', {
            message: `⚠️ You have ${newCount} violations. Your exam is under review.`,
          });
        }

        broadcastProgress(io, sdata, {
          ...session,
          violationCount: newCount,
          score: newScore,
          status: newStatus,
        });
      });

      socket.on(SOCKET_EVENTS.ANSWER_SUBMIT, (data: any) => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;

        const session = db.prepare('SELECT * FROM exam_sessions WHERE id=?').get(sdata.sessionId) as any;
        if (!session || session.status !== 'active') return;

        const questionId = typeof data?.questionId === 'string' ? data.questionId : '';
        const question = db.prepare('SELECT * FROM questions WHERE id=?').get(questionId) as any;
        if (!question || question.examId !== session.examId) {
          socket.emit('answer:error', { code: 'QUESTION_NOT_FOUND' });
          return;
        }

        const answered = JSON.parse(session.answeredQuestions || '[]');
        if (answered.some((entry: any) => entry.questionId === questionId)) {
          socket.emit('answer:error', { code: 'ALREADY_ANSWERED' });
          return;
        }

        const isCorrect = question.correctOption === Number(data?.selectedOption);
        const pointsEarned = isCorrect ? question.points : 0;

        answered.push({
          questionId,
          selectedOption: Number(data?.selectedOption),
          isCorrect,
          timeTaken: Math.max(0, Math.min(86400, Number(data?.timeTaken) || 0)),
          difficulty: question.difficulty,
          pointsEarned,
        });

        let newLevel = session.currentLevel;
        if (isCorrect) {
          if (newLevel === 'easy') newLevel = 'medium';
          else if (newLevel === 'medium') newLevel = 'hard';
        } else {
          if (newLevel === 'hard') newLevel = 'medium';
          else if (newLevel === 'medium') newLevel = 'easy';
        }

        const newScore = session.score + pointsEarned;
        db.prepare('UPDATE exam_sessions SET answeredQuestions=?,currentLevel=?,score=? WHERE id=?').run(
          JSON.stringify(answered),
          newLevel,
          newScore,
          session.id
        );

        socket.emit('exam:answer_result', {
          isCorrect,
          pointsEarned,
          correctOption: question.correctOption,
          explanation: question.explanation,
          newLevel,
          newScore,
        });

        const answeredIds = answered.map((entry: any) => entry.questionId);
        const nextQ = getNextQuestion(session.examId, newLevel, answeredIds);
        if (nextQ) {
          setTimeout(() => socket.emit(SOCKET_EVENTS.NEXT_QUESTION, { question: forStudentQuestion(nextQ) }), 1500);
        } else {
          db.prepare("UPDATE exam_sessions SET status='submitted',endTime=? WHERE id=?").run(
            new Date().toISOString(),
            session.id
          );
          setTimeout(() => socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'complete' }), 1500);
        }

        broadcastProgress(io, sdata, {
          ...session,
          currentLevel: newLevel,
          score: newScore,
          answeredQuestions: JSON.stringify(answered),
        });
      });

      socket.on(SOCKET_EVENTS.HEARTBEAT, () => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;
        const session = db.prepare('SELECT * FROM exam_sessions WHERE id=?').get(sdata.sessionId) as any;
        if (!session || session.status !== 'active') return;

        const newTime = Math.max(0, session.timeRemaining - 1);
        db.prepare('UPDATE exam_sessions SET timeRemaining=? WHERE id=?').run(newTime, session.id);
        socket.emit(SOCKET_EVENTS.TIME_UPDATE, { timeRemaining: newTime });

        if (newTime <= 0) {
          db.prepare("UPDATE exam_sessions SET status='submitted',endTime=? WHERE id=?").run(
            new Date().toISOString(),
            session.id
          );
          socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'timeout' });
        }
      });

      socket.on(SOCKET_EVENTS.EXAM_COMPLETE, () => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;
        db.prepare("UPDATE exam_sessions SET status='submitted',endTime=? WHERE id=?").run(
          new Date().toISOString(),
          sdata.sessionId
        );
        io.to('teachers').emit('teacher:exam_complete', {
          studentId: user.id,
          sessionId: sdata.sessionId,
        });
      });

      socket.on('disconnect', () => {
        const sdata = connectedStudents.get(socket.id);
        if (sdata) {
          connectedStudents.delete(socket.id);
          io.to('teachers').emit(SOCKET_EVENTS.STUDENT_DISCONNECTED, {
            socketId: socket.id,
            userId: sdata.userId,
            name: sdata.name,
          });
        }
        console.log('🎓 Student socket disconnected');
      });
    }
  });
}

function broadcastProgress(io: Server, sdata: ConnectedStudent, session: any): void {
  const answered = JSON.parse(session.answeredQuestions || '[]');
  io.to('teachers').emit(SOCKET_EVENTS.STUDENT_PROGRESS, {
    studentId: sdata.userId,
    studentName: sdata.name,
    rollNo: sdata.rollNo,
    systemNo: sdata.systemNo,
    currentLevel: session.currentLevel,
    score: session.score,
    questionsAnswered: answered.length,
    violationCount: session.violationCount,
    examStatus: session.status,
    sessionId: sdata.sessionId,
  });
}