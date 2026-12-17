/**
 * While a restore replaces the data, nothing may be written: it would be lost. The flag lives on globalThis because the
 * proxy and the route handlers are separate bundles in the same process.
 */
const KEY = Symbol.for("synapsas.maintenance");
type Holder = { [KEY]?: string | null };

export const maintenanceReason = (): string | null => (globalThis as Holder)[KEY] || null;
export const setMaintenance = (reason: string | null) => { (globalThis as Holder)[KEY] = reason; };
