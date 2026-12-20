# Security Specification — Coincillink

## 1. Data Invariants
1. **Default-Deny Baseline**: Every unspecified path in Firestore is rejected by default.
2. **Verified Email Mandate**: No read or write is permitted unless `request.auth != null && request.auth.token.email_verified == true`.
3. **Admin-Only License Issuance**: Only the bootstrapped verified admin (`sebasmartinez1357@gmail.com`) or a UID present in `/admins/{uid}` may create, update, delete, or list all documents in `/licenses`.
4. **PII Isolation on Licenses**: A non-admin user may only `get` or `list` a license document whose `email` field strictly matches `request.auth.token.email`. Blanket reads are forbidden.
5. **Owner-Only Reconciliation History**: Users may only create, read, list, or delete `/reconciliations/{reconciliationId}` documents where `ownerUid == request.auth.uid`.
6. **Immutable Ownership & Timestamps**: `createdAt`, `createdBy`, `ownerUid`, and `ownerEmail` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
7. **ID & Boundary Hardening**: All document IDs must match `^[a-zA-Z0-9_-]+$` (`<= 128` chars), and all strings/numbers are bounded in size and range.

## 2. Dirty Dozen Attack Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read of `/licenses`**: `auth = null` attempting `get` or `list` on `/licenses`.
2. **Email spoofing without verification**: `auth = { uid: 'x', token: { email: 'sebasmartinez1357@gmail.com', email_verified: false } }` writing `/licenses/abc`.
3. **Self-license creation by regular client**: Authenticated non-admin creating `/licenses/my_lic` with `status: 'active'` and future `expiresAt`.
4. **Shadow field injection on license create**: Admin creating `/licenses/lic1` with extra ghost field `isSuperAdmin: true`.
5. **Cross-user license snooping (`list` all)**: Non-admin running an unfiltered `collection('licenses')` list query without `where('email', '==', myEmail)`.
6. **Cross-user license `get` by ID**: Non-admin reading `/licenses/otherUserDocId` where `resource.data.email != request.auth.token.email`.
7. **License client-side extension**: Non-admin attempting `updateDoc` on their own license to push `expiresAt` forward.
8. **ID Poisoning**: Creating `/reconciliations/a..b..1500chars` violating `isValidId(reconciliationId)`.
9. **Owner UID Spoofing**: User `uidA` creating `/reconciliations/rec1` with `ownerUid: 'uidB'`.
10. **Immutable field tampering**: User `uidA` updating `/reconciliations/rec1` to alter `createdAt` or `ownerUid`.
11. **Timestamp backdating**: Admin creating `/licenses/lic2` with `createdAt` set to a past client date instead of `request.time`.
12. **Privilege escalation into `/admins`**: Non-admin attempting `setDoc` on `/admins/{myUid}`.
