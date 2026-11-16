export function normalizeRollNo(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function normalizeName(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

export function normalizeDepartment(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 120) : '';
}

const ROLL_NO_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;
// Intentionally conservative; institutional emails are validated for shape only.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_PATTERN = /^[\p{L}][\p{L}\s.'-]{1,119}$/u;

export function isValidRollNo(rollNo: string): boolean {
  return ROLL_NO_PATTERN.test(rollNo);
}

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email) && email.length <= 254;
}

export function isValidName(name: string): boolean {
  return NAME_PATTERN.test(name);
}

export function parseSystemNo(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10000) return null;
  return parsed;
}

export interface RegistrationInput {
  name?: unknown;
  rollNo?: unknown;
  email?: unknown;
  department?: unknown;
  password?: unknown;
}

export interface NormalizedRegistration {
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  password: string;
}

export function validateRegistration(input: RegistrationInput): {
  value?: NormalizedRegistration;
  error?: string;
} {
  const name = normalizeName(input.name);
  const rollNo = normalizeRollNo(input.rollNo);
  const email = normalizeEmail(input.email);
  const department = normalizeDepartment(input.department);
  const password = typeof input.password === 'string' ? input.password : '';

  if (!name || !isValidName(name)) return { error: 'Enter a valid full name.' };
  if (!rollNo || !isValidRollNo(rollNo)) return { error: 'Enter a valid roll number (2-32 letters, digits, . _ / -).' };
  if (email && !isValidEmail(email)) return { error: 'Enter a valid email address.' };
  if (!password) return { error: 'Password is required.' };

  return { value: { name, rollNo, email: email || null, department, password } };
}
