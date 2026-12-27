// Kept in the backend bundle so that `tsc` (rootDir: ./src) does not have to
// compile files outside the backend folder. The frontend uses shared/types.ts.
export const SOCKET_EVENTS = {
  STUDENT_JOIN: 'student:join',
  VIOLATION: 'student:violation',
  ANSWER_SUBMIT: 'student:answer',
  EXAM_COMPLETE: 'student:complete',
  HEARTBEAT: 'student:heartbeat',

  VIOLATION_ALERT: 'teacher:violation',
  STUDENT_PROGRESS: 'teacher:progress',
  STUDENT_JOINED: 'teacher:student_joined',
  STUDENT_DISCONNECTED: 'teacher:student_disconnected',

  TEACHER_JOIN: 'teacher:join',
  EXAM_CONTROL: 'teacher:control',
  WAITING_JOIN: 'student:waiting_join',
  LAUNCH_ACK: 'student:launch_ack',
  EXAM_LAUNCH: 'exam:launch',
  LAUNCH_STATUS: 'teacher:launch_status',

  NEXT_QUESTION: 'exam:question',
  EXAM_START: 'exam:start',
  EXAM_PAUSE: 'exam:pause',
  EXAM_RESUME: 'exam:resume',
  EXAM_FORCE_SUBMIT: 'exam:force_submit',
  TIME_UPDATE: 'exam:time',
} as const;

export const VIOLATION_TYPES = new Set([
  'TAB_SWITCH',
  'WINDOW_BLUR',
  'COPY_ATTEMPT',
  'CUT_ATTEMPT',
  'PASTE_ATTEMPT',
  'RIGHT_CLICK',
  'TEXT_SELECTION',
  'DEVTOOLS_OPEN',
  'SCREENSHOT_ATTEMPT',
  'MULTI_TAB',
  'FULLSCREEN_EXIT',
  'VIEW_SOURCE',
  'KEYBOARD_SHORTCUT',
  'WINDOWS_KEY',
  'ALT_TAB',
  'CLOSE_ATTEMPT',
  'NEW_TAB_ATTEMPT',
  'PRINT_ATTEMPT',
  'MULTI_MONITOR',
]);
