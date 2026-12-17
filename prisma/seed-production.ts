/**
 * Production seed: the council's structure without any demo people, records or public passwords.
 *   departments, workflows, service-desk categories, licence types with their application forms, the file plan,
 *   and ONE owner account.
 *
 *   ADMIN_EMAIL      sign-in of the owner (required)
 *   ADMIN_NAME       display name (default "System Administrator")
 *   ADMIN_PASSWORD   first password; when it is not set, a random one is made and printed ONCE
 *   ADMIN_RESET_PASSWORD=1   give an existing owner a new password (ADMIN_PASSWORD or a random one) and switch 2FA off
 *
 * Safe to run on every deploy: once the council exists it only makes sure the owner account is there.
 *   docker compose --profile seed run --rm seed
 */
process.env.SEED_MODE = "clean";
import("./seed");
