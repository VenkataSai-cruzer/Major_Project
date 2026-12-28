# UI/UX polish — what changed, what is still pending

Product name in the interface is **SecureAssess** everywhere (student, teacher,
admin, page titles, docs). Internal identifiers (cookie names, JWT issuer)
keep their old values so existing sessions are not broken.

## Fixed in this pass

- Removed the AI-template look: purple/indigo gradient blobs behind every
  page, gradient headline text, gradient buttons, hover lift on cards,
  emoji in messages, and "AI-powered" copy in the PDF upload dialog.
  Surfaces are flat navy with one institutional blue rule; buttons are solid.
- Professional redesign (Venky feedback): **no portal chooser page** and
  **no student login/password at all**. The student address opens the
  lobby directly: enrolled PC + seat assignment identify the student, so
  name/registered number/photo/seat and exam details appear automatically,
  Start is OFF ("Waiting for teacher to start") until the teacher presses
  Start and the invigilator approves identity. Students never see or hear
  about teacher/admin sign-ins. Teacher/admin keep their own sign-in at
  their own addresses (security). All three apps now use a light
  institutional theme: white cards, navy top bar, one blue accent, clean
  tables — like university/TCS iON software, not a startup page.
- Page transitions: every route in all three apps fades/rises in 180ms and
  scroll resets to the top. `prefers-reduced-motion` disables it.
- Scrolling: page never scrolls sideways; wide tables scroll inside their
  card with a sticky header; modals scroll on short screens (768px lab PCs)
  instead of cutting off; the exam question area scrolls for long questions
  instead of clipping; teacher dashboard grids and header wrap on small
  windows; dynamic viewport height (`100dvh`) on app shells.
- Animations: question change is a fast 150ms fade (was a spring bounce);
  option hover no longer scales the answer.
  Nothing animates in a way that delays answering or hides an error.

## Still pending (balance list, not done here)

1. Windows pilot PC: Lab Agent + Safe Exam Browser on one real lab PC,
   then the 2-laptop 1-hour test (launch with browser closed, cheat tries,
   damage/recovery, results + certificates ZIP).
2. Phase 6 NPTEL paper style: fixed paper, sections, per-question marks,
   MSQ/numeric/code/table/image questions, question palette, mark for
   review, clear/skip, instructions page, mock test, Excel/CSV question
   upload with topic/week.
3. Dependency health: multer 1.x upgrade, remove unused packages
   (mongoose/connect-mongo/express-session), uuid update, ESLint/Prettier.
4. Load test with 60–120 students before a real graded exam.
5. Certificate college logo + signature image upload.
6. README/docs final sync (Node version, structure) and version tag.
7. E2E in CI (workflow file must be edited by the repo owner; the GitHub
   App has no Workflows permission).
8. Lab facts still unknown: IP range, fixed vs DHCP addresses, college
   permission for agent/SEB install, server extra PC or one of the 70.
