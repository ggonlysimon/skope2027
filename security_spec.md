# Security Specification for Skope Order Verification

## 1. Data Invariants
1. Every order in `/orders/{orderId}` must be created with `status == 'pending'`, a valid package/price pair, non-empty business/city/contact, a 6–24 character alphanumeric JazzCash `tid`, and server timestamps (`request.time`).
2. Every order creation must atomically create a unique `/tids/{tid}` lock document and a public `/order_status/{orderId}` non-PII status document in the same `writeBatch`.
3. Duplicate JazzCash transaction IDs cannot overwrite `/tids/{tid}` (`allow update: if false`), blocking TID reuse.
4. Customer PII (`business`, `city`, `contact`, `tid`, `notes`) in `/orders/{orderId}` is strictly readable and updatable only by verified admin accounts (`linksundas981@gmail.com` with `email_verified == true` or `/admins/{uid}`).
5. Public status checks read `/order_status/{orderId}` via single-document `get` only (`allow list: if false`) with zero PII fields.

## 2. Adversarial Payloads Checked
1. Self-confirming order creation (`status: 'confirmed'`) -> Rejected.
2. Empty or malformed JazzCash `tid` (`tid: ''` or `tid: '12'`) -> Rejected.
3. Tampered package price (`tier: 'Flagship Custom Build', pkr: 'Rs 1'`) -> Rejected.
4. Shadow/ghost field injection (`isVerified: true`) -> Rejected by `hasOnly`.
5. Reusing an already submitted `tid` -> Rejected (`allow update: if false` on `/tids/{tid}`).
6. Creating `/orders/{orderId}` without `/tids/{tid}` lock -> Rejected by `existsAfter`.
7. Creating `/tids/{tid}` without a matching `/orders/{orderId}` -> Rejected by `existsAfter`.
8. Non-admin reading or listing `/orders` -> Rejected (`isAdmin()`).
9. Spoofed admin email with `email_verified: false` -> Rejected.
10. Non-admin updating `/order_status/{orderId}` to `'confirmed'` -> Rejected.
11. Modifying immutable order fields (`tid`, `tier`, `pkr`, `createdAt`) on update -> Rejected.
12. Over-sized string injection (>1000 chars in `notes` or >128 chars in document ID) -> Rejected.
