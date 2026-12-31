import { badRequest, ok, withAuth } from "@/lib/api";
import { MAX_IMPORT_FILE, readStaffFile } from "@/lib/staffImportFile";

export const runtime = "nodejs";

/** Reads an uploaded staff list (.xlsx or .csv) and returns its rows. Nothing is saved: the page shows them for review. */
export const POST = withAuth(async (req, { user }) => {
  if (user.viaApiKey) throw badRequest("Staff lists are imported from the People page");
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file");
  if (file.size > MAX_IMPORT_FILE) throw badRequest("The file is larger than 2 MB. A staff list is much smaller: remove pictures or extra sheets.");
  const reading = await readStaffFile(Buffer.from(await file.arrayBuffer()), file.name);
  if (!reading.rows.length) throw badRequest(`The sheet "${reading.sheet}" has the headings but no people under them.`);
  return ok({ fileName: file.name, ...reading });
}, "ADMIN");
