# SonarQube Medium Issues Fix Plan

Dokumen ini mencatat issue SonarQube level Medium yang berasal dari production/source code. Issue Low akan dibuat di dokumen terpisah nanti.

Fokus batch ini mayoritas mechanical cleanup:

- Prefer `node:*` imports untuk Node.js built-in modules.
- Prefer `Number.parseInt` / `Number.parseFloat`.
- Gunakan `Set.has()` untuk membership checks.
- Gunakan optional chaining untuk guard sederhana.
- Pecah nested ternary.
- Hapus assignment yang tidak berguna.

## Scope

Files:

- `src/app.js`
- `src/application/documents/DocumentUseCases.js`
- `src/application/group-documents/GroupDocumentUseCases.js`
- `src/application/packages/PackageUseCases.js`
- `src/config/redisClient.js`
- `src/controllers/adminController.js`
- `src/controllers/groupController.js`
- `src/controllers/groupDocumentController.js`
- `src/controllers/groupSignatureController.js`
- `src/controllers/packageController.js`
- `src/controllers/signatureAssetController.js`
- `src/validators/signatureValidator.js`
- `src/infrastructure/hashing/Hasher.js`
- `src/infrastructure/pdf/AuditTrailGenerator.js`
- `src/infrastructure/pdf/AuditTrailUploader.js`
- `src/infrastructure/upload/FileUploadPipeline.js`
- `src/lib/idempotency.js`
- `src/middleware/authMiddleware.js`
- `src/middleware/csrfMiddleware.js`
- `src/middleware/roleMiddleware.js`
- `src/middleware/securityMiddleware.js`
- `src/middleware/uploadMiddleware.js`
- `src/repository/backblaze/BackblazeFileStorage.js`
- `src/repository/interface/FileStorage.js`
- `src/repository/prisma/PrismaAuthRepository.js`
- `src/repository/prisma/PrismaDocumentRepository.js`
- `src/repository/prisma/PrismaGroupMemberRepository.js`
- `src/repository/prisma/PrismaGroupSignatureRepository.js`
- `src/repository/prisma/PrismaPackageRepository.js`
- `src/repository/prisma/PrismaSignatureRepository.js`
- `src/repository/prisma/PrismaUserRepository.js`
- `src/repository/supabase/SupabaseFileStorage.js`
- `src/services/dashboardService.js`
- `src/services/groupService.js`
- `src/services/groupSignatureService.js`
- `src/services/historyService.js`
- `src/services/notificationService.js`
- `src/services/pdfService.js`
- `src/services/pdfSigningCore.js`
- `src/services/signatureAssetService.js`
- `src/services/signatureService.js`
- `src/services/signingJobService.js`
- `src/services/userService.js`
- `src/services/verificationService.js`
- `src/socket/socketHandler.js`
- `src/utils/fileUtils.js`
- `src/utils/idempotencyFingerprint.js`
- `src/utils/urlValidator.js`
- `src/utils/validationUtils.js`
- `src/workers/pdfSigningThread.js`
- `src/workers/pdfSigningThreadPool.js`
- `src/workers/signingJobRunner.js`
- `src/workers/signingOutcomeHandlers.js`

## Issue Group 1: Prefer `node:*` Built-in Imports

Valid. These are safe mechanical changes.

Files:

- `src/app.js`: `http` -> `node:http`
- `src/application/documents/DocumentUseCases.js`: `crypto` -> `node:crypto`
- `src/application/packages/PackageUseCases.js`: `crypto` -> `node:crypto`
- `src/infrastructure/hashing/Hasher.js`: `crypto` -> `node:crypto`
- `src/infrastructure/pdf/AuditTrailUploader.js`: `crypto` -> `node:crypto`
- `src/lib/idempotency.js`: `crypto` -> `node:crypto`
- `src/middleware/csrfMiddleware.js`: `crypto` -> `node:crypto`
- `src/middleware/securityMiddleware.js`: `crypto` -> `node:crypto`
- `src/repository/backblaze/BackblazeFileStorage.js`: `path` -> `node:path`, `crypto` -> `node:crypto`
- `src/repository/interface/FileStorage.js`: `path` -> `node:path`
- `src/repository/prisma/PrismaAuthRepository.js`: `crypto` -> `node:crypto`

Implementation:

```js
import crypto from "node:crypto";
import path from "node:path";
import { createServer } from "node:http";
```

Risk:

- Very low. Runtime behavior should remain unchanged.

## Issue Group 2: Use `Set.has()` for Membership Checks

### `app.js` Allowed Origins

Issue:

- `allowedOrigins` should be a `Set`.

Current style:

```js
allowedOrigins.includes(origin)
```

Plan:

```js
const allowedOrigins = new Set([
  "...",
]);

allowedOrigins.has(origin)
```

Risk:

- Low. Preserve the same origin strings.
- Check all call sites in `app.js`, including CORS and Socket.IO CORS.

### `PrismaDocumentRepository.js` Allowed Fields

Issue:

- `ALLOWED` should be a `Set`.

Plan:

- Change array to `Set`.
- Replace `.includes(field)` with `.has(field)`.

Risk:

- Low. Preserve exact allowed field names.

### `PrismaPackageRepository.js` Valid Methods

Issue:

- `VALID_METHODS` should be a `Set`.

Plan:

- Change to `new Set([...])`.
- Replace `.includes(method)` with `.has(method)`.

Risk:

- Low.

### `PrismaSignatureRepository.js` Valid Methods

Issue:

- `VALID_METHODS` should be a `Set`.

Plan:

- Same as package repository.

Risk:

- Low.

## Issue Group 3: Prefer `Number.parseInt` / `Number.parseFloat`

Valid and mostly mechanical.

### `Number.parseInt`

Files:

- `src/controllers/adminController.js`
  - lines 79, 80, 96, 97, 153, 154
- `src/controllers/groupController.js`
- `src/controllers/groupDocumentController.js`
- `src/controllers/groupSignatureController.js`
- `src/controllers/packageController.js`
- `src/middleware/uploadMiddleware.js`

Plan:

```js
Number.parseInt(value, 10)
```

Risk:

- Low. Preserve radix `10` where currently present or add it if missing.

### `Number.parseFloat`

Files:

- `src/repository/prisma/PrismaGroupSignatureRepository.js`
  - 16 occurrences
- `src/repository/prisma/PrismaSignatureRepository.js`
  - 16 occurrences

Plan:

```js
Number.parseFloat(value)
```

Risk:

- Low.

## Issue Group 4: Optional Chaining Cleanup

Valid. These reduce guard verbosity without changing behavior.

### `GroupDocumentUseCases.js`

Issues:

```js
if (!document || !document.currentVersion) throw DocumentError.NotFound();
```

Plan:

```js
if (!document?.currentVersion) throw DocumentError.NotFound();
```

Issues:

```js
if (!document || !document.groupId) throw DocumentError.NotFound();
```

Plan:

```js
if (!document?.groupId) throw DocumentError.NotFound();
```

Issues:

```js
isAdmin = !!(member && member.role === "admin_group");
```

Plan:

```js
isAdmin = member?.role === "admin_group";
```

Locations:

- around line 317
- around line 532
- around line 539
- around line 610

### `FileUploadPipeline.js`

Issue:

```js
if (!file || !file.buffer || file.size === 0) {
```

Plan:

```js
if (!file?.buffer || file.size === 0) {
```

Risk:

- Low. `file.size` is safe after `file?.buffer` guard because `||` short-circuits.

### `authMiddleware.js`

Issue:

```js
if (req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
```

Plan:

```js
if (req.headers.authorization?.startsWith("Bearer")) {
```

### `roleMiddleware.js`

Issue:

```js
if (req.user && req.user.role === "super_admin") {
```

Plan:

```js
if (req.user?.role === "super_admin") {
```

### `PrismaGroupMemberRepository.js`

Issue:

- Prefer optional chaining.

Plan:

- Replace simple `obj && obj.prop` checks with `obj?.prop`.
- Verify exact occurrence before editing.

## Issue Group 5: Nested Ternary Cleanup

### `signatureAssetController.js`

Issue:

```js
metadata: metadata ? (typeof metadata === 'string' ? JSON.parse(metadata) : metadata) : null,
```

Plan:

```js
let parsedMetadata = null;
if (metadata) {
  parsedMetadata = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
}
```

Then use:

```js
metadata: parsedMetadata
```

Risk:

- Low, but preserve JSON parse behavior and error propagation.

## Issue Group 6: Else Block with Only If

### `signatureValidator.js`

Issue:

- `'If' statement should not be the only statement in 'else' block`.

Plan:

- Convert:

```js
if (condition) {
  ...
} else {
  if (!isDataUri) {
    ...
  }
}
```

to:

```js
if (condition) {
  ...
} else if (!isDataUri) {
  ...
}
```

Risk:

- Low. Preserve validation order and messages.

## Issue Group 7: Useless Assignment Cleanup

### `AuditTrailGenerator.js`

Issue:

```js
yPos = await this._drawQrSection(pdfDoc, page, fonts, yPos, ctx.width, data);
```

Sonar says assignment to `yPos` is useless.

Plan:

- If `_drawQrSection` return value is not used before page transition, call without assignment:

```js
await this._drawQrSection(pdfDoc, page, fonts, yPos, ctx.width, data);
```

Risk:

- Low if `yPos` is not read before being overwritten by `_newPage`.
- Verify local flow before edit.

### `PrismaAuthRepository.js`

Issue:

- Remove useless assignment to variable `decoded`.

Plan:

- Inspect exact line.
- If `jwt.verify(...)` is only used for validation and decoded payload is not read, call without assignment:

```js
jwt.verify(oldToken, REFRESH_TOKEN_SECRET);
```

Risk:

- Medium-low. Ensure `decoded` is truly unused in that scope before changing.

## Issue Group 8: Prefer Top-Level Await

### `redisClient.js`

Issue:

```js
client.connect().catch((err) => {
```

Plan:

- Since project uses ES modules and already uses top-level await in `app.js`, replace promise chain with:

```js
try {
  await client.connect();
} catch (err) {
  ...
}
```

Risk:

- Medium. Top-level await can change module initialization timing.
- Check whether this module is imported during app startup and whether connection failure should remain non-blocking.
- If current behavior intentionally does not block startup, consider keeping promise chain and marking as accepted, or use an async init function instead.

Recommendation:

- Do not change this mechanically until startup behavior is reviewed.

## Issue Group 9: Additional `node:*` Built-in Imports

Valid and mostly mechanical.

Files:

- `src/repository/supabase/SupabaseFileStorage.js`
  - `path` -> `node:path`
  - `crypto` -> `node:crypto`
- `src/services/groupService.js`
  - `crypto` -> `node:crypto`
- `src/services/pdfService.js`
  - `url` -> `node:url`
  - `path` -> `node:path`
  - `crypto` -> `node:crypto`
  - `fs` -> `node:fs`
- `src/services/pdfSigningCore.js`
  - `crypto` -> `node:crypto`
  - `path` -> `node:path`
  - `fs` -> `node:fs`
- `src/services/signatureAssetService.js`
  - `crypto` -> `node:crypto`
- `src/services/signatureService.js`
  - `crypto` -> `node:crypto`
- `src/services/userService.js`
  - `crypto` -> `node:crypto`
- `src/services/verificationService.js`
  - `crypto` -> `node:crypto`
- `src/utils/idempotencyFingerprint.js`
  - `crypto` -> `node:crypto`
- `src/utils/urlValidator.js`
  - `dns` -> `node:dns`
  - `util` -> `node:util`
- `src/workers/pdfSigningThread.js`
  - `worker_threads` -> `node:worker_threads`
- `src/workers/pdfSigningThreadPool.js`
  - `worker_threads` -> `node:worker_threads`
  - `path` -> `node:path`
  - `events` -> `node:events`
- `src/workers/signingJobRunner.js`
  - `os` -> `node:os`
  - `crypto` -> `node:crypto`

Risk:

- Very low. Preserve import specifiers and named/default import style.

## Issue Group 10: Additional Optional Chaining Cleanup

Valid. These should be behavior-preserving when replacing simple guard checks.

Files:

- `src/repository/supabase/SupabaseFileStorage.js`
- `src/services/groupService.js`
  - 3 occurrences
- `src/services/groupSignatureService.js`
- `src/services/notificationService.js`
  - 2 occurrences
- `src/services/pdfService.js`
- `src/services/pdfSigningCore.js`
- `src/services/signatureAssetService.js`
- `src/services/signingJobService.js`
  - 2 occurrences
- `src/services/userService.js`
- `src/services/verificationService.js`
  - 3 occurrences
- `src/socket/socketHandler.js`
- `src/workers/signingJobRunner.js`
  - 2 occurrences
- `src/workers/signingOutcomeHandlers.js`
  - 3 occurrences

Plan:

- Replace patterns like:

```js
if (obj && obj.prop) {}
```

with:

```js
if (obj?.prop) {}
```

- Replace boolean role checks like:

```js
obj && obj.role === "x"
```

with:

```js
obj?.role === "x"
```

Risk:

- Low, but inspect each case before changing.
- Do not change expressions where the left-hand side has side effects.

## Issue Group 11: Additional Parser Namespace Cleanup

### `Number.parseInt`

Files:

- `src/services/historyService.js`
  - 2 occurrences
- `src/socket/socketHandler.js`
  - 2 occurrences
- `src/utils/validationUtils.js`

Plan:

```js
Number.parseInt(value, 10)
```

### `Number.parseFloat`

Files:

- `src/utils/fileUtils.js`

Plan:

```js
Number.parseFloat(value)
```

Risk:

- Low.

## Issue Group 12: Nested Ternary Cleanup

Files:

- `src/services/signatureAssetService.js`
- `src/services/verificationService.js`
  - 2 occurrences

Plan:

- Extract nested ternary into named intermediate statements.
- Prefer clear branching when the expression contains parse/format/security-sensitive values.

Example:

```js
let value;
if (conditionA) {
  value = a;
} else if (conditionB) {
  value = b;
} else {
  value = c;
}
```

Risk:

- Low, but preserve exact fallback values.

## Issue Group 13: Conditional Returns Same Value

Files:

- `src/repository/supabase/SupabaseFileStorage.js`
- `src/services/verificationService.js`
  - 2 occurrences

Issue:

- A conditional operation returns the same value whether true or false.

Plan:

- Inspect the exact expression.
- If both branches are truly identical, replace the conditional with the common value.
- If this was meant to distinguish cases, fix the branch value and add/adjust tests.

Risk:

- Medium-low. This can reveal a real copy-paste mistake, not just style.

## Issue Group 14: Redundant Assignment

### `pdfService.js`

Issues:

- `imageMime` already holds the assigned value along all execution paths.
- 2 occurrences.

### `pdfSigningCore.js`

Issues:

- Same redundant `imageMime` assignment.
- 2 occurrences.

Plan:

- Inspect image embed branching.
- Remove assignments where initial value already equals branch assignment.

Example:

```js
let imageMime = "png";
if (isPng) {
  embeddedImage = await pdfDoc.embedPng(imageBytes);
} else if (isJpeg) {
  embeddedImage = await pdfDoc.embedJpg(imageBytes);
  imageMime = "jpeg";
}
```

Risk:

- Low, but make sure generated `data:image/${imageMime}` still matches actual embed format.

## Issue Group 15: Constructor Function Error

### `PrismaUserRepository.js`

Issue:

- Replace `CommonError.InternalServerError` with a constructor function.

Plan:

- Inspect exact usage.
- Sonar likely found a thrown function call where it expects `new SomeError(...)`, or a non-constructor factory used in a constructor context.
- Keep consistency with local error pattern. If `CommonError.InternalServerError(...)` is the project convention, this may be acceptable or should be adjusted centrally.

Risk:

- Medium. Do not change error style blindly until `CommonError` implementation is inspected.

Recommendation:

- Review `src/errors/CommonError.js` before editing this one.

## Issue Group 16: Sort Operation Clarity

### `dashboardService.js`

Issue:

- Move array `sort` operation to a separate statement or replace with `toSorted`.

Plan:

- If mutation is intended:

```js
items.sort(compareFn);
return items;
```

- If mutation is not intended and runtime supports it:

```js
return items.toSorted(compareFn);
```

Risk:

- Medium-low. `Array.prototype.sort` mutates; check whether caller relies on original order.

Recommendation:

- Prefer separate statement unless Node runtime compatibility for `toSorted` is confirmed.

## Issue Group 17: Commented Out Code

### `socketHandler.js`

Issue:

- Remove commented out code.

Plan:

- Delete dead commented code only.
- Preserve explanatory comments that document security decisions.

Risk:

- Low.

## Issue Group 18: Top-Level Await / Promise Chain

### `signingJobRunner.js`

Issue:

- Prefer top-level await over using a promise chain.

Plan:

- Inspect startup path.
- If file is an executable ES module script, top-level await may be appropriate:

```js
try {
  await main();
} catch (err) {
  ...
}
```

Risk:

- Medium. Changing runner startup can affect process exit behavior, logging, and test harnesses.

Recommendation:

- Review together with `redisClient.js` promise-chain issue.

## Implementation Order

1. Do safe mechanical imports: `node:*`.
2. Do parser namespace changes: `Number.parseInt`, `Number.parseFloat`.
3. Do Set conversions.
4. Do optional chaining cleanup.
5. Do nested ternary and else-if cleanup.
6. Do redundant/useless assignment cleanup.
7. Review same-value conditionals because they may reveal copy-paste bugs.
8. Review `CommonError.InternalServerError` constructor warning.
9. Review `sort` behavior in `dashboardService.js`.
10. Review top-level await issues in `redisClient.js` and `signingJobRunner.js` separately because startup behavior may change.

## Verification

Run:

```powershell
npm run lint
npm test
```

Then rerun Sonar analysis and compare Medium count.
