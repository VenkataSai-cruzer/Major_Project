import db from '../db/database';
import { hashPassword, validatePassword } from '../services/passwords';
import { logAudit } from '../services/audit';
import { isEmailTaken, isRollNoTaken, createUserRecord, findUserByEmailOrRoll } from '../services/accounts';
import { isValidEmail, isValidName, isValidRollNo, normalizeEmail, normalizeName, normalizeRollNo } from '../utils/validation';

interface Args {
  email?: string;
  name?: string;
  rollNo?: string;
  password?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const [flag, inline] = token.split('=');
    const value = inline ?? argv[i + 1];
    const takeValue = (): string | undefined => {
      if (inline !== undefined) return value;
      i += 1;
      return argv[i];
    };

    if (flag === '--email') args.email = takeValue();
    else if (flag === '--name') args.name = takeValue();
    else if (flag === '--rollNo') args.rollNo = takeValue();
    else if (flag === '--password') args.password = takeValue();
  }
  return args;
}

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('No interactive terminal. Set ADMIN_PASSWORD to bootstrap non-interactively.'));
      return;
    }

    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const cleanup = () => {
      stdin.setRawMode?.(wasRaw ?? false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
    };

    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (char === '\u0003') {
          cleanup();
          reject(new Error('Cancelled.'));
          return;
        }
        if (char === '\u007f' || char === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };

    stdin.on('data', onData);
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  const email = normalizeEmail(args.email || process.env.ADMIN_EMAIL || '');
  const name = normalizeName(args.name || process.env.ADMIN_NAME || 'Administrator');
  const rollNo = normalizeRollNo(args.rollNo || process.env.ADMIN_ROLLNO || `ADMIN-${email.split('@')[0] || 'ROOT'}`);

  if (!email || !isValidEmail(email)) throw new Error('Provide a valid administrator email (--email).');
  if (!isValidName(name)) throw new Error('Provide a valid administrator name (--name).');
  if (!isValidRollNo(rollNo)) throw new Error('Provide a valid administrator ID (--rollNo).');

  if (findUserByEmailOrRoll(email) || isEmailTaken(email)) {
    throw new Error(`An account already exists for ${email}.`);
  }
  if (isRollNoTaken(rollNo)) {
    throw new Error(`An account already uses the ID ${rollNo}. Choose another --rollNo.`);
  }

  let password = args.password || process.env.ADMIN_PASSWORD || '';
  if (!password) {
    if (args.password === '') throw new Error('Password cannot be empty.');
    password = await promptHidden('Administrator password (input hidden): ');
    const confirm = await promptHidden('Confirm password (input hidden): ');
    if (password !== confirm) throw new Error('Passwords do not match.');
  }

  const policyError = validatePassword(password, { rollNo, email, name });
  if (policyError) throw new Error(policyError);

  const passwordHash = await hashPassword(password);
  const admin = createUserRecord({
    name,
    rollNo,
    email,
    department: '',
    systemNo: 0,
    role: 'admin',
    status: 'active',
    passwordHash,
    mustChangePassword: true,
    createdBy: null,
  });

  db.prepare("UPDATE users SET approvedAt = datetime('now') WHERE id = ?").run(admin.id);

  logAudit({
    eventType: 'ACCOUNT_CREATED',
    actorId: null,
    actorRole: 'system',
    targetUserId: admin.id,
    metadata: { role: 'admin', via: 'bootstrap_cli' },
  });

  console.log(`✅ Administrator created: ${email}`);
  console.log('   Sign in through the staff login and change the bootstrap password.');
  console.log('   No password was written to logs, files or environment defaults.');
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(`❌ ${error instanceof Error ? error.message : 'Administrator bootstrap failed.'}`);
    process.exit(1);
  });
