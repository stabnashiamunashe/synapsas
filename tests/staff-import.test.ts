// Staff list import: reading the provincial template and its usual slips. All names here are invented.
import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { buildDrafts, managerLoops, matchName, placeDraft, readRole, readStaffSheet, reviewDrafts, tidyName, type StructureLike } from "../src/lib/staffImport";
import { readStaffFile, staffTemplate } from "../src/lib/staffImportFile";
import { ROLE_RANK, hasRole, isSectionScoped } from "../src/lib/roles";

const HEAD = ["No.", "First name", "Surname", "Email address", "Role", "Title / Designation", "Department", "Manager / Supervisor", "District", "Province"];
const sheet = (rows: unknown[][]) => [["Staff list"], ["List every permanent employee"], [], [], HEAD, ["Example", "Jane", "Doe", "jane.doe@example.com", "Manager", "District Team Leader", "Name of department", "Name of manager", "Buhera", "Manicaland"], ...rows];

test("Provincial Statistician sits between Supervisor and Manager", () => {
  assert.ok(ROLE_RANK.SUPERVISOR < ROLE_RANK.PROVINCIAL_STATISTICIAN && ROLE_RANK.PROVINCIAL_STATISTICIAN < ROLE_RANK.MANAGER);
  assert.ok(hasRole({ role: "PROVINCIAL_STATISTICIAN" }, "SUPERVISOR"));
  assert.ok(!hasRole({ role: "PROVINCIAL_STATISTICIAN" }, "MANAGER"));
  assert.ok(isSectionScoped("PROVINCIAL_STATISTICIAN"));
  assert.ok(hasRole({ role: "MANAGER" }, "PROVINCIAL_STATISTICIAN"));
});

test("finds the heading row, skips the example and the empty numbered rows", () => {
  const r = readStaffSheet(sheet([[1, "ALICE", "HOVE ", null, null, null, "STATISTICAL SERVICES", "HALL SIMON", "PROVINCE", "Mashonaland West"], [2, null, null, null, null, null, null, null, null, null], [3, "Simon", "Hall", "simon@x.zw", "Manager", "", "", "", "", ""]]))!;
  assert.equal(r.headerRow, 5);
  assert.deepEqual(r.rows.map((x) => [x.row, x.first, x.surname]), [[7, "ALICE", "HOVE"], [9, "Simon", "Hall"]]);
  assert.equal(readStaffSheet([["Province"], ["Harare"], ["Bulawayo"]]), null);
});

test("names: capitals are tidied, a first name repeated in the surname is dropped", () => {
  assert.equal(tidyName("MARY", "STONE MARY"), "Mary Stone");
  assert.equal(tidyName("JOHN", "MOYO JOHN"), "John Moyo");
  assert.equal(tidyName("Peter T", "Gumbo"), "Peter T Gumbo");
  assert.equal(tidyName("o'brien", "MC-ADAM"), "O'Brien Mc-Adam");
});

test("the Role column: system roles, job titles typed there, and what a file may never give", () => {
  assert.deepEqual(readRole("Provincial Statistician", "Provincial Statistician"), { role: "PROVINCIAL_STATISTICIAN", guessed: false });
  assert.equal(readRole("Manager", "Provincial Manager").role, "MANAGER");
  assert.equal(readRole("Team Leader", "District Team Leader").role, "SUPERVISOR");
  assert.equal(readRole("Enumerator", "Enumerator").role, "MEMBER");
  assert.equal(readRole("Provincial Admin Officer", "").role, "MEMBER");
  assert.equal(readRole("Office Assistant", "").role, "MEMBER");
  assert.equal(readRole("Member", "Director of nothing").role, "MEMBER"); // an explicit system role wins over the title
  const mixed = readRole("Enumerator", "District Team Leader");
  assert.equal(mixed.role, "SUPERVISOR"); assert.ok(mixed.guessed && /check the role/.test(mixed.note!));
  for (const t of ["Administrator", "Owner", "admin", "System Admin"]) { const r = readRole(t, ""); assert.equal(r.role, "MEMBER"); assert.match(r.note!, /never given by a file/); }
  assert.deepEqual(readRole("", ""), { role: "MEMBER", guessed: true, note: undefined });
});

test("manager names: any word order, initials ignored, small slips accepted, ties refused", () => {
  const people = [{ key: "a", name: "Gilbert Zhou" }, { key: "b", name: "Alice Hove" }, { key: "c", name: "Peter T Gumbo" }, { key: "d", name: "Ruth Ncube" }, { key: "e", name: "Paul Ncube" }];
  assert.deepEqual(matchName("ZHOU GILBERT", people), { key: "a", exact: true });
  assert.deepEqual(matchName("ZHOU GLIBRT", people), { key: "a", exact: false });
  assert.deepEqual(matchName("Hove Ailce", people), { key: "b", exact: false });
  assert.deepEqual(matchName("Gumbo Peter", people), { key: "c", exact: true });
  assert.equal(matchName("Ncube", people), null);
  assert.equal(matchName("Peter Nobody", people), null);
  assert.equal(matchName("Agnes Moyo", [{ key: "x", name: "Agnes Mayo" }, { key: "y", name: "Agnes Moyi" }]), null);
});

test("a list without emails or roles: nothing is ready, team leads are suggested as supervisors", () => {
  const rows = readStaffSheet(sheet([
    [1, "GILBERT", "ZHOU", null, null, null, "STATISTICAL SERVICES", "ESTHER MAPHOSA", "PROVINCE", "Mashonaland West"],
    [2, "NORMAN", "TEMBO ", null, null, null, "STATISTICAL SERVICES", "ZHOU GLIBRT", "PROVINCE", "Mashonaland West"],
    [3, "LINDA", "KAMBA ", null, null, null, "STATISTICAL SERVICES", "TEMBO NORMAN", "CHEGUTU", "Mashonaland West"],
  ]))!.rows;
  const drafts = buildDrafts(rows, [{ id: "u1", name: "Esther Maposa", email: "f@x.zw", role: "DIRECTOR", isActive: true }]);
  assert.deepEqual(drafts.map((d) => [d.name, d.role]), [["Gilbert Zhou", "SUPERVISOR"], ["Norman Tembo", "SUPERVISOR"], ["Linda Kamba", "MEMBER"]]);
  assert.deepEqual(drafts[0].manager, { kind: "user", id: "u1" });
  assert.deepEqual(drafts[1].manager, { kind: "row", key: "r7" }); assert.ok(drafts[1].managerGuessed);
  assert.deepEqual(drafts[2].manager, { kind: "row", key: "r8" }); assert.ok(!drafts[2].managerGuessed);
  const review = reviewDrafts(drafts, []);
  for (const d of drafts) assert.deepEqual(review.get(d.key)!.problems, ["Email address is missing"]);
});

test("a filled-in list: bad and repeated addresses stop a row, likely slips are pointed out", () => {
  const rows = readStaffSheet(sheet([
    [1, "Zulu", "Albert", "boss@gmail.com", "Manager", "Provincial Manager", "Statistical Services", "Maposa Esther", "Manicaland", "Manicaland"],
    [2, "Reed", "Grace", "gracegmail.com", "Enumerator", "Enumerator", "Statistical Services", "Zulu Albert", "Makoni", "Manicaland"],
    [3, "Hall", "Simon", "BOSS@gmail.com", "Team Leader", "Team Leader", "Statistical Services", "Zulu Albert", "Makoni", "Manicaland"],
    [4, "Moyo", "Joseph", "joseph@gail.com", "Enumerator", "Enumerator", "Statistical Services", "Hall Simon", "Mutare", "Manicaland"],
    [5, "Sibanda", "Old", "old@x.zw", "Enumerator", "Enumerator", "Statistical Services", "Nobody Known", "Mutare", "Manicaland"],
  ]))!.rows;
  const existing = [{ id: "u9", name: "Old Sibanda", email: "old@x.zw", role: "MEMBER", isActive: true }];
  const drafts = buildDrafts(rows, existing);
  const review = reviewDrafts(drafts, existing);
  assert.deepEqual(review.get("r7")!.problems, []);
  assert.deepEqual(review.get("r8")!.problems, ["Email address is not valid"]);
  assert.deepEqual(review.get("r9")!.problems, ["Same email address as row 7"]);
  assert.match(review.get("r10")!.notes.join(" "), /did you mean joseph@gmail.com/);
  assert.match(review.get("r10")!.notes.join(" "), /Line manager Hall Simon cannot be imported yet/);
  assert.equal(review.get("r11")!.existingId, "u9");
  assert.match(review.get("r11")!.notes.join(" "), /"Nobody Known" was not found/);
  assert.equal(drafts[1].jobTitle, "Enumerator"); assert.equal(drafts[0].role, "MANAGER");
});

test("line managers that point at each other are found", () => {
  const rows = readStaffSheet(sheet([[1, "Ann", "One", "a@x.zw", "Member", "", "", "Bob Two", "", ""], [2, "Bob", "Two", "b@x.zw", "Member", "", "", "Ann One", "", ""], [3, "Cat", "Three", "c@x.zw", "Member", "", "", "Ann One", "", ""]]))!.rows;
  assert.deepEqual([...managerLoops(buildDrafts(rows, []))].sort(), ["r7", "r8"]);
});

test("placing people in the structure", () => {
  const nodes: StructureLike[] = [
    { id: "div", name: "Field Operations", kind: "DIVISION", parentId: null }, { id: "man", name: "Manicaland Province", kind: "DEPARTMENT", parentId: "div" },
    { id: "mak", name: "Makoni District", kind: "UNIT", parentId: "man" }, { id: "mid", name: "Midlands", kind: "DEPARTMENT", parentId: "div" }, { id: "mak2", name: "Makoni", kind: "UNIT", parentId: "mid" },
  ];
  const d = (district: string) => ({ department: "Statistical Services", district, province: "Manicaland" });
  const opts = { baseId: "man", by: "district" as const, create: true };
  assert.deepEqual(placeDraft(d("MAKONI"), nodes, opts), { departmentId: "mak", unitName: null }); // only looks under the chosen structure
  assert.deepEqual(placeDraft(d("Manicaland"), nodes, opts), { departmentId: "man", unitName: null }); // the province office itself
  assert.deepEqual(placeDraft(d("PROVINCE"), nodes, opts), { departmentId: "man", unitName: null });
  assert.deepEqual(placeDraft(d(""), nodes, opts), { departmentId: "man", unitName: null });
  assert.deepEqual(placeDraft(d("CHIPINGE"), nodes, opts), { departmentId: null, unitName: "Chipinge" });
  assert.equal(placeDraft(d("CHIPINGE"), nodes, { ...opts, create: false }).departmentId, "man");
  assert.equal(placeDraft(d("Makoni"), nodes, { baseId: null, by: "district", create: true }).note, 'More than one structure is called "Makoni"');
  assert.deepEqual(placeDraft(d("Chipinge"), nodes, { baseId: "mak", by: "district", create: true }).unitName, null); // nothing can sit under a unit
  assert.deepEqual(placeDraft(d("Chipinge"), nodes, { ...opts, by: "none" }), { departmentId: "man", unitName: null });
});

test("reads a real workbook: instructions above the headings, a second sheet, linked email cells", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Provinces").addRows([["Province"], ["Harare"]]);
  const ws = wb.addWorksheet("Staff List");
  ws.addRows(sheet([[1, "Tariro", "Moyo", null, "Member", "Clerk", "Finance", "", "Harare", "Harare"]]));
  ws.getCell("D7").value = { text: "tariro@x.zw", hyperlink: "mailto:tariro@x.zw" };
  const r = await readStaffFile(Buffer.from(await wb.xlsx.writeBuffer()), "list.xlsx");
  assert.equal(r.sheet, "Staff List");
  assert.deepEqual(r.rows.map((x) => [x.first, x.email, x.title]), [["Tariro", "tariro@x.zw", "Clerk"]]);
  const csv = await readStaffFile(Buffer.from('\ufeffFirst name,Surname,Email address,Role\r\n"Moyo, T",Tariro,t@x.zw,Member\r\n'), "list.csv");
  assert.deepEqual(csv.rows.map((x) => [x.first, x.surname, x.email]), [["Moyo, T", "Tariro", "t@x.zw"]]);
  await assert.rejects(readStaffFile(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), "old.xls"), /save it as Excel Workbook/);
  await assert.rejects(readStaffFile(Buffer.alloc(3 * 1024 * 1024), "big.xlsx"), /larger than 2 MB/);
  const blank = await readStaffFile(await staffTemplate("Test"), "t.xlsx");
  assert.equal(blank.rows.length, 0); assert.equal(blank.headerRow, 4);
});
