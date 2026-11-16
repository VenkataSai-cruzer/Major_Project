export type UserRole = 'admin' | 'teacher' | 'student';

export type AccountStatus = 'pending' | 'active' | 'rejected' | 'suspended';

export interface SafeUser {
  id: string;
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  role: UserRole;
  status: AccountStatus;
  mustChangePassword: boolean;
  createdAt: string;
}

export interface AuthenticatedUser extends SafeUser {
  tokenVersion: number;
}

export interface UserRow extends SafeUser {
  passwordHash: string | null;
  tokenVersion: number;
  lastLoginAt: string | null;
}

export function toSafeUser(row: any): SafeUser {
  return {
    id: row.id,
    name: row.name,
    rollNo: row.rollNo,
    email: row.email ?? null,
    department: row.department ?? '',
    systemNo: row.systemNo ?? 0,
    role: row.role,
    status: row.status,
    mustChangePassword: !!row.mustChangePassword,
    createdAt: row.createdAt,
  };
}
