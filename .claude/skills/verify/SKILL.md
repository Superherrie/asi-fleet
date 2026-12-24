---
name: verify
description: Check the Fleet app after a change, an import or before journals go to finance - build, journals balance, saved lines match the supplier statement and debit order, main screens open. Use after any change to src/, a migration, or an import (First Auto, Avis, insurance, tracking, Vodacom, claims), and when asked "do the journals balance", "is the month right" or "check the app".
---

# Verify the Fleet app

Run from the repo root. **Read only:** verifying never saves, exports, posts, submits, approves or deletes anything, and never
runs an import or migration. Database changes need Herman's own word in the Fleet chat.

| What changed | Do |
|---|---|
| Screens or styling | 1 and 3 |
| `src/lib` (journals, rules, parsers, allocations) | 1, 2 for the last two months, 3 |
| An import, or month-end | 2 for that month, 3 for Recon and Journals |
| After a push to `main` | 4 |

## 1. It builds
```
npm run build
npx eslint src
```
The build must pass. ESLint already had 17 problems on 24 Dec 2026: do not add any.

## 2. The month's figures
```
node --no-warnings --experimental-strip-types --import ./scripts/ts-loader.mjs .claude/skills/verify/check-month.ts 2026-11
```
Give one or more months; with none it takes last month. It rebuilds each journal with the app's own code from the saved data:
- **FAIL**: debits and credits differ, saved lines do not add up to the imported statement, creditor line is not the supplier
  total, statement and debit order differ, or a line has no account or branch. Find the cause; never adjust a figure to make it pass.
- **CHECK**: debit order not entered, a registration waiting for a decision, app warnings, or a saved journal that differs from
  what the app builds today (someone changed an allocation later: ask before anything is generated again).
- `--detail` prints the full warnings. They hold staff names: never put them in a commit, an artifact or a web page.

It does not prove the import itself read the file correctly. After an import, open the supplier's own statement and compare the
grand total, VAT and number of lines with the `fleet_imports` figures shown by this check.

After a journal change, also read a few lines of the preview:
- descriptions use the fleet master (employee, driver or `<BRANCH>-POOL`), never the supplier's card-holder name;
- unknown registrations wait under New registrations; only "not ours" goes to branch ZZZ;
- Avis: only claimable VAT in 904000. Late claims are included once.

## 3. The screens
Start `asi-fleet` from `.claude/launch.json` (http://localhost:5181) in the browser pane. It uses the **live** database.
The app needs a sign-in: if the login page shows, ask Herman to sign in there. Never type a password or use `ADMIN_PASSWORD`.
If nobody can sign in, say the screens were not checked.

Open the changed screen first, then `#/`, `#/recon`, `#/journals`, `#/imports/first-auto`, `#/payroll/deductions`,
`#/payroll/claims`, `#/fleet/vehicles`, `#/fleet/new`, `#/accruals`, `#/it/register`, `#/my-logs`. On each one:
- it shows data, not a blank page or endless spinner, and the console has no errors;
- sub-tabs open (links under nested routes must be absolute, e.g. `/payroll/claims`; relative ones blank the screen);
- changed screens also work at phone size, and for a driver or branch manager if they use them.

On Journals, "Generate preview" is safe. **Do not click** Save & export, Mark posted, Save, Approve, Submit or Import.

## 4. After a push
`gh run list --limit 1` shows the deploy as completed / success, and https://fleet.asiconnect.co.za opens.

## Report
One short list: what you ran, the result with figures ("Nov: 5 suppliers balance, 0 failed, 11 to look at"), what you fixed,
what needs Herman. Say plainly what was not checked. No staff names, ID numbers or salaries in anything that is committed:
this repo is public.
