/**
 * E2E seed: creates only the bootstrap admin (same as create-admin CLI).
 * Teacher, student, exam and questions are created by clicking real UI
 * buttons in the spec, so the whole flow is proven end to end.
 */
import db from '../backend/src/db/database';
import { createUserRecord, findUserByEmailOrRoll } from '../backend/src/services/accounts';
import { hashPassword } from '../backend/src/services/passwords';

export const ADMIN = { rollNo: 'ADM001', password: 'Cedar!Quilt2027' };

async function main(): Promise<void> {
  if (!findUserByEmailOrRoll(ADMIN.rollNo)) {
    createUserRecord({
      name: 'E2E Admin',
      rollNo: ADMIN.rollNo,
      email: 'admin@e2e.test',
      department: 'CSE',
      systemNo: 0,
      role: 'admin',
      status: 'active',
      passwordHash: await hashPassword(ADMIN.password),
      createdBy: null,
    });
  }
  db.close();
  console.log('[e2e seed] admin ready');
}

main().catch((error) => {
  console.error('[e2e seed] failed', error);
  process.exit(1);
});
