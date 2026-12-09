# GLPROJECT Cloud Sync Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default-Deny Safety Net**: Any path not explicitly matched is denied (`allow read, write: if false`).
2. **Verified Admin Identity**: Every write to any collection and every read of private collections (`workspace_private`, `transactions`, `invoices`, `events`, `admins`) requires a signed-in Firebase Auth user with `request.auth.token.email_verified == true` who is either the bootstrapped owner (`girbetibraim69@gmail.com`) or listed in `/admins/{request.auth.uid}`.
3. **Public Storefront Isolation (PII Isolation)**: Publicly readable collections (`workspace_public`, `public_events`, `public_portfolio`, `public_deliverables`) never contain private bank accounts, financial transactions, invoice line items, or internal workspace passwords.
4. **Strict Schema & Key Whitelisting (Anti-Update-Gap)**: Every `create` verifies `hasAll(...) && hasOnly(...)`; every `update` validates the full incoming document via `isValid[Entity](incoming())` and strictly bounds mutable fields via `affectedKeys().hasOnly(...)`.
5. **Temporal & Identity Integrity**: `createdAt` must equal `request.time` on create and remain immutable on update; `updatedAt` must equal `request.time` on create and update; `updatedByUid` (or `addedByUid`) must equal `request.auth.uid`.
6. **Path Variable & Size Hardening**: Every single-document operation validates `isValidId(docId)` (`^[a-zA-Z0-9_\-]+$`, <= 128 chars), and every string/list field enforces bounded `.size()`.
7. **Query Enforcement**: Every `allow list` rule evaluates `resource.data` (`resource.data.visibility == 'public'` for public collections; `isAdmin() && resource.data.workspaceId == 'main'` for private collections).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Write to Public Workspace**: Anonymous/unauthenticated user attempts `create`/`update` on `/workspace_public/main`.
2. **Unauthenticated Read of Private Workspace**: Visitor attempts `get` on `/workspace_private/main` to steal bank details or internal user passwords.
3. **Unauthenticated Read of Financial Transactions**: Visitor attempts `list` on `/transactions`.
4. **Email Spoofing (Unverified Admin Email)**: User with `email: "girbetibraim69@gmail.com"` and `email_verified: false` attempts to write to `/workspace_public/main` or read `/workspace_private/main`.
5. **Self-Assigned Admin Escalation**: Authenticated non-admin user attempts to `create` `/admins/{ownUid}` with `role: "owner"`.
6. **Shadow Field Injection (Ghost Field)**: Verified admin attempts to `create` or `update` `/workspace_public/main` with an extra undeclared field `{ isSuperAdmin: true }`.
7. **Client Timestamp Forgery**: Verified admin attempts to write `updatedAt` with a forged past/future timestamp instead of `request.time` (`serverTimestamp()`).
8. **Immutable Field Mutation**: Verified admin attempts to mutate `createdAt` during an `update` on `/invoices/inv_1`.
9. **Identity Spoofing (`updatedByUid`)**: Verified admin attempts to write `updatedByUid: "another_user_uid"` instead of `request.auth.uid`.
10. **Path ID Poisoning**: Verified admin attempts to write to `/public_events/` with a 200-char or special-character document ID.
11. **Value/Size Poisoning**: Verified admin attempts to write a 500-character `brandName` (exceeding `maxLength: 120`) or non-string `title` in `/public_events/ev_1`.
12. **Record Type Tampering**: Verified admin attempts to write `recordType: "invoice"` inside `/transactions/tx_1` or mutate `recordType` on update.
