# SecureAssess v0.1.0-beta — Windows lab pilot

SecureAssess is a secure exam system for college computer labs. It runs on
the lab network, so the exam does not need internet.

## Download

- **SecureAssess-Server-Setup-0.1.0-beta.exe** — install first, on one lab
  server computer.
- **SecureAssess-Student-Setup-0.1.0-beta.exe** — install once on every
  student computer.
- **release-manifest.json** — version and SHA-256 checksums for both files.

## Install in order

1. Run Server Setup on the server computer. Finish the short first-time
   setup: college name and admin account.
2. Run Student Setup on each student computer. Enter the server address and
   the one-time code shown by SecureAssess.
3. Prepare the exam, assign seats, then use **Launch → approve identity →
   Start**.

Students do not log in. The assigned computer shows the student's details in
the lobby, and Start stays off until the teacher starts the exam.

## Included in this beta

- Lab-only access for enrolled computers
- Full-window Safe Exam Browser lock during the exam
- Anti-proxy seating with invigilator identity approval
- Teacher Launch, live monitor, pause/resume/stop
- Answer saving, backup and recovery
- Results, marksheets and certificates for each exam
- Normal desktop use when no exam is running

## Please read before installing

- **Beta:** pilot on one server PC and one student PC first, then one lab.
  Do not begin with an important exam.
- **Windows only:** Windows 10/11 64-bit, administrator permission for setup.
- **Unsigned installer:** Windows SmartScreen may warn. Download only from
  this official release page, then choose **More info → Run anyway**.
- **Strong lock:** Safe Exam Browser must be present on student computers.
- **Privacy:** student records, answers and results stay on the lab server.

## Feedback

Report problems in GitHub Issues with the Windows version, computer type and
the exact message shown. Please do not post student personal data or
passwords.
