"use client";

import { Alert, App, Button, Checkbox, Input, Modal, Progress, Result, Segmented, Select, Space, Table, Tag, Tooltip, Typography, Upload } from "antd";
import { DownloadOutlined, FileExcelOutlined, InboxOutlined, WarningOutlined } from "@ant-design/icons";
import { useMemo, useState } from "react";
import { api, downloadUrl } from "@/lib/client";
import { ROLE_HINTS, ROLE_LABELS } from "@/lib/roles";
import { orgLabel } from "@/lib/orgTree";
import { IMPORT_CHUNK, IMPORT_ROLES, buildDrafts, managerLoops, placeDraft, reviewDrafts, type Draft, type ExistingUser, type ImportRole, type PlaceBy, type StaffRow, type StructureLike } from "@/lib/staffImport";

interface Reading { fileName: string; sheet: string; rows: StaffRow[]; headerRow: number; tooMany: boolean }
interface RowResult { email: string; status: "created" | "updated" | "skipped" | "failed"; message?: string; temporaryPassword?: string; emailed?: boolean }
type Filter = "all" | "attention" | "ready" | "existing";

/** Spreadsheets run a cell that starts with = + - or @ as a formula: never let a typed name do that. */
const csvCell = (v: unknown) => { const s = String(v ?? ""); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
function saveCsv(name: string, rows: unknown[][]) {
  const blob = new Blob(["\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export default function StaffImport({ open, onClose, onDone, users, structures }: { open: boolean; onClose: () => void; onDone: () => void; users: ExistingUser[]; structures: StructureLike[] }) {
  const { message } = App.useApp();
  const [reading, setReading] = useState<Reading | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [baseId, setBaseId] = useState<string | null>(null);
  const [by, setBy] = useState<PlaceBy>("district");
  const [create, setCreate] = useState(false);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<{ rows: RowResult[]; linked: number; notLinked: number } | null>(null);

  const reset = () => { setReading(null); setDrafts([]); setFilter("all"); setSelected([]); setBaseId(null); setCreate(false); setUpdateExisting(false); setProgress(null); setResults(null); };
  const close = () => { if (progress) return; const changed = !!results; reset(); if (changed) onDone(); onClose(); };

  const pick = async (file: File) => {
    setLoading(true);
    try {
      const fd = new FormData(); fd.append("file", file);
      const r = await api<Reading>("/api/users/import/preview", { method: "POST", body: fd });
      setReading(r);
      setDrafts(buildDrafts(r.rows, users));
      setBy(r.rows.some((x) => x.district) ? "district" : r.rows.some((x) => x.department) ? "department" : "none");
    } catch (e) { message.error((e as Error).message); } finally { setLoading(false); }
  };

  const review = useMemo(() => reviewDrafts(drafts, users), [drafts, users]);
  const loops = useMemo(() => managerLoops(drafts), [drafts]);
  const base = structures.find((s) => s.id === baseId) || null;
  const canCreate = !!base && base.kind !== "UNIT" && by !== "none";
  const places = useMemo(() => new Map(drafts.map((d) => [d.key, placeDraft(d, structures, { baseId, by, create: create && canCreate })])), [drafts, structures, baseId, by, create, canCreate]);
  const pathOf = useMemo(() => new Map(structures.map((s) => [s.id, orgLabel(s)])), [structures]);
  const nameOf = useMemo(() => new Map(structures.map((s) => [s.id, s.name])), [structures]);

  const state = (d: Draft): Filter => { const r = review.get(d.key)!; return r.problems.length ? "attention" : r.existingId ? "existing" : "ready"; };
  const counts = useMemo(() => { const c = { all: drafts.length, attention: 0, ready: 0, existing: 0 }; for (const d of drafts) c[state(d)]++; return c; }, [drafts, review]); // eslint-disable-line react-hooks/exhaustive-deps
  const going = drafts.filter((d) => { const s = state(d); return s === "ready" || (s === "existing" && updateExisting); });
  const newUnits = [...new Set(going.map((d) => places.get(d.key)?.unitName).filter(Boolean) as string[])];
  const noEmails = drafts.length > 0 && drafts.every((d) => !d.email);
  const guessedRoles = drafts.filter((d) => d.roleGuessed).length;

  const change = (key: string, patch: Partial<Draft>) => setDrafts((list) => list.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const managerValue = (d: Draft) => (d.manager ? (d.manager.kind === "row" ? `row:${d.manager.key}` : `user:${d.manager.id}`) : undefined);
  const managerOptions = useMemo(() => [
    { label: "In this list", options: drafts.map((d) => ({ value: `row:${d.key}`, label: d.name || `Row ${d.row}` })) },
    { label: "Already in the system", options: users.filter((u) => u.isActive).map((u) => ({ value: `user:${u.id}`, label: u.name })) },
  ], [drafts, users]);

  const shown = drafts.filter((d) => filter === "all" || state(d) === filter);

  const run = async () => {
    const todo = going;
    if (!todo.length) return;
    setProgress({ done: 0, total: todo.length });
    const rows: RowResult[] = [];
    try {
      for (let i = 0; i < todo.length; i += IMPORT_CHUNK) {
        const part = todo.slice(i, i + IMPORT_CHUNK);
        const r = await api<{ results: RowResult[] }>("/api/users/import", { method: "POST", json: {
          phase: "create", unitParentId: baseId, updateExisting,
          rows: part.map((d) => { const p = places.get(d.key)!; return { name: d.name.trim(), email: d.email.trim().toLowerCase(), role: d.role, jobTitle: d.jobTitle.trim() || null, departmentId: p.departmentId, unitName: p.unitName }; }),
        } });
        rows.push(...r.results);
        setProgress({ done: Math.min(i + IMPORT_CHUNK, todo.length), total: todo.length });
      }
      // line managers last: a manager may have been created in a later batch
      const saved = new Set(rows.filter((r) => r.status === "created" || r.status === "updated").map((r) => r.email));
      const emailOfRow = new Map(drafts.map((d) => [d.key, d.email.trim().toLowerCase()]));
      const inSystem = new Set([...users.map((u) => u.email.toLowerCase()), ...saved]);
      const links = todo.filter((d) => saved.has(d.email.trim().toLowerCase()) && d.manager && !loops.has(d.key)).map((d) => {
        const m = d.manager!;
        if (m.kind === "user") return { email: d.email.trim().toLowerCase(), managerId: m.id };
        const bossEmail = emailOfRow.get(m.key) || "";
        return inSystem.has(bossEmail) ? { email: d.email.trim().toLowerCase(), managerEmail: bossEmail } : null;
      }).filter(Boolean);
      let linked = 0, notLinked = 0;
      if (links.length) { const l = await api<{ linked: number; notLinked: string[] }>("/api/users/import", { method: "POST", json: { phase: "link", links } }); linked = l.linked; notLinked = l.notLinked.length; }
      setResults({ rows, linked, notLinked });
    } catch (e) {
      message.error(`${(e as Error).message}. ${rows.length} of ${todo.length} were processed before it stopped.`);
      if (rows.length) setResults({ rows, linked: 0, notLinked: 0 });
    } finally { setProgress(null); }
  };

  const nameByEmail = new Map(drafts.map((d) => [d.email.trim().toLowerCase(), d.name]));
  const passwords = results?.rows.filter((r) => r.temporaryPassword) || [];
  const made = results?.rows.filter((r) => r.status === "created").length || 0;
  const updated = results?.rows.filter((r) => r.status === "updated").length || 0;
  const notDone = results?.rows.filter((r) => r.status === "failed" || r.status === "skipped") || [];

  return (
    <Modal open={open} onCancel={close} width={reading && !results ? "min(1480px, calc(100vw - 32px))" : 620} title="Import a staff list" destroyOnHidden mask={{ closable: false }} closable={!progress} style={{ top: 24 }}
      footer={results ? <Button type="primary" onClick={close}>Done</Button> : reading ? (
        <Space wrap>
          <Button onClick={reset} disabled={!!progress}>Choose another file</Button>
          <Button icon={<DownloadOutlined />} disabled={!!progress} onClick={() => saveCsv("staff-list-review.csv", [["Row", "Name", "Email address", "Role", "Title", "Line manager", "What to fix", "Notes"], ...drafts.map((d) => { const r = review.get(d.key)!; return [d.row, d.name, d.email, ROLE_LABELS[d.role], d.jobTitle, d.managerText, r.problems.join("; "), r.notes.join("; ")]; })])}>Download this review</Button>
          <Button type="primary" loading={!!progress} disabled={!going.length} onClick={run}>{going.length ? `Create ${counts.ready} account${counts.ready === 1 ? "" : "s"}${updateExisting && counts.existing ? ` and update ${counts.existing}` : ""}` : "Nothing to import yet"}</Button>
        </Space>
      ) : null}>
      {!reading && (
        <div>
          <Upload.Dragger accept=".xlsx,.csv" multiple={false} showUploadList={false} disabled={loading} beforeUpload={(f) => { pick(f); return false; }}>
            <p className="ant-upload-drag-icon"><InboxOutlined /></p>
            <p className="ant-upload-text">{loading ? "Reading the file…" : "Drop the staff list here, or click to choose it"}</p>
            <p className="ant-upload-hint">Excel (.xlsx) or CSV, with columns First name, Surname, Email address, Role, Title / Designation, Department, Manager / Supervisor, District, Province. Nothing is created until you have checked the list.</p>
          </Upload.Dragger>
          <div style={{ marginTop: 12 }}><Button type="link" icon={<FileExcelOutlined />} style={{ paddingLeft: 0 }} onClick={() => downloadUrl("/api/users/import/template")}>Download a blank staff list</Button></div>
        </div>
      )}

      {reading && !results && (
        <div>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>{reading.fileName}, sheet “{reading.sheet}”: {drafts.length} {drafts.length === 1 ? "person" : "people"} found.{reading.tooMany ? " Only the first 2,000 rows were read." : ""}</Typography.Paragraph>
          {noEmails && <Alert type="warning" showIcon style={{ marginBottom: 10 }} title="This list has no email addresses" description="The email address is each person's sign-in, so an account cannot be created without one. Type them in below, or have the list completed and import it again. Use “Download this review” to send it back with what is missing." />}
          {!noEmails && counts.attention > 0 && <Alert type="warning" showIcon style={{ marginBottom: 10 }} title={`${counts.attention} ${counts.attention === 1 ? "row needs" : "rows need"} attention and will be left out unless you fix ${counts.attention === 1 ? "it" : "them"} here`} />}
          {guessedRoles > 0 && <Alert type="info" showIcon style={{ marginBottom: 10 }} title={`The file gives no system role for ${guessedRoles} ${guessedRoles === 1 ? "person" : "people"}, so one was suggested from the job title and from who reports to whom. Check the Role column: it decides what each person can see and approve.`} />}

          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end", marginBottom: 10 }}>
            <div style={{ minWidth: 280, flex: "1 1 280px" }}>
              <div className="muted" style={{ fontSize: 12 }}>Put these people in (for example the province)</div>
              <Select allowClear showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder="No structure" value={baseId ?? undefined} onChange={(v) => setBaseId(v ?? null)} options={structures.map((s) => ({ value: s.id, label: orgLabel(s) }))} />
            </div>
            <div>
              <div className="muted" style={{ fontSize: 12 }}>Then place each person by</div>
              <Segmented value={by} onChange={(v) => setBy(v as PlaceBy)} options={[{ value: "district", label: "District column" }, { value: "department", label: "Department column" }, { value: "none", label: "Nothing more" }]} />
            </div>
            <Tooltip title={canCreate ? "" : "Choose a division or a department above first"}><Checkbox checked={create && canCreate} disabled={!canCreate} onChange={(e) => setCreate(e.target.checked)}>Create a unit for each one that does not exist yet</Checkbox></Tooltip>
            <Checkbox checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)}>Also update people who already have an account</Checkbox>
          </div>
          {newUnits.length > 0 && <Alert type="info" showIcon style={{ marginBottom: 10 }} title={`${newUnits.length} new ${newUnits.length === 1 ? "unit" : "units"} will be created under ${base?.name}: ${newUnits.join(", ")}`} />}

          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", marginBottom: 8 }}>
            <Segmented value={filter} onChange={(v) => setFilter(v as Filter)} options={[{ value: "all", label: `All (${counts.all})` }, { value: "ready", label: `Ready (${counts.ready})` }, { value: "attention", label: `Need attention (${counts.attention})` }, { value: "existing", label: `Already have an account (${counts.existing})` }]} />
            {selected.length > 0 && (
              <Space>
                <span className="muted">{selected.length} selected:</span>
                <Select placeholder="Set role" style={{ width: 220 }} value={null} onChange={(role: ImportRole | null) => { if (!role) return; setDrafts((list) => list.map((d) => (selected.includes(d.key) ? { ...d, role, roleGuessed: false, notes: [] } : d))); setSelected([]); }} options={IMPORT_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))} />
              </Space>
            )}
          </div>

          <Table<Draft> rowKey="key" size="small" dataSource={shown} pagination={{ pageSize: 50, hideOnSinglePage: true, showSizeChanger: false }} scroll={{ x: 1330, y: "max(260px, calc(100vh - 520px))" }}
            rowSelection={{ selectedRowKeys: selected, onChange: (keys) => setSelected(keys as string[]) }}
            columns={[
              { title: "Row", dataIndex: "row", width: 52 },
              { title: "Name", width: 180, render: (_, d) => <Input size="small" aria-label={`Name, row ${d.row}`} value={d.name} status={d.name.trim().length < 2 ? "error" : undefined} onChange={(e) => change(d.key, { name: e.target.value })} /> },
              { title: "Email address", width: 220, render: (_, d) => { const r = review.get(d.key)!; return <Input size="small" aria-label={`Email address, row ${d.row}`} value={d.email} placeholder="name@example.com" status={r.problems.some((p) => /email/i.test(p)) ? "error" : undefined} onChange={(e) => change(d.key, { email: e.target.value.trim() })} />; } },
              { title: "Role", width: 185, render: (_, d) => <Select size="small" aria-label={`Role, row ${d.row}`} style={{ width: "100%" }} value={d.role} status={d.roleGuessed ? "warning" : undefined} onChange={(role) => change(d.key, { role, roleGuessed: false, notes: [] })} options={IMPORT_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r], title: ROLE_HINTS[r] }))} /> },
              { title: "Title", width: 160, render: (_, d) => <Input size="small" aria-label={`Title, row ${d.row}`} value={d.jobTitle} onChange={(e) => change(d.key, { jobTitle: e.target.value })} /> },
              { title: "Line manager", width: 185, render: (_, d) => <Select size="small" aria-label={`Line manager, row ${d.row}`} allowClear showSearch optionFilterProp="label" style={{ width: "100%" }} placeholder={d.managerText || "None"} status={(d.managerText && !d.manager) || d.managerGuessed || loops.has(d.key) ? "warning" : undefined} value={managerValue(d)}
                onChange={(v?: string) => change(d.key, v ? { manager: v.startsWith("row:") ? { kind: "row", key: v.slice(4) } : { kind: "user", id: v.slice(5) }, managerGuessed: false, managerText: "" } : { manager: null, managerGuessed: false, managerText: "" })}
                options={managerOptions.map((g, i) => (i === 0 ? { ...g, options: g.options.filter((o) => o.value !== `row:${d.key}`) } : g))} /> },
              { title: "Structure", width: 170, render: (_, d) => { const p = places.get(d.key)!; return p.unitName ? <span><Tag color="green">new unit</Tag>{p.unitName}</span> : p.departmentId ? <span><Tooltip title={pathOf.get(p.departmentId)}><span>{nameOf.get(p.departmentId)}</span></Tooltip>{p.note && <Tooltip title={p.note}><WarningOutlined style={{ color: "#b45309", marginLeft: 6 }} /></Tooltip>}</span> : <Tooltip title={p.note}><span className="muted">None{p.note ? " *" : ""}</span></Tooltip>; } },
              { title: "Check", width: 260, fixed: "right" as const, render: (_, d) => {
                const r = review.get(d.key)!;
                const notes = [...r.notes, ...(loops.has(d.key) ? ["The line managers here report to each other in a circle: none will be set"] : [])];
                return (
                  <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                    {r.problems.length ? r.problems.map((p) => <div key={p} style={{ color: "#c53030" }}>{p}</div>) : r.existingId ? <Tag color={updateExisting ? "blue" : "default"}>{updateExisting ? "Will be updated" : "Already has an account: left as is"}</Tag> : <Tag color="green">Ready</Tag>}
                    {notes.map((n) => <div key={n} style={{ color: "#8a5a00" }}>{n}</div>)}
                  </div>
                );
              } },
            ]} />
          {progress && <Progress style={{ marginTop: 12 }} percent={Math.round((progress.done / progress.total) * 100)} format={() => `${progress.done} of ${progress.total}`} />}
        </div>
      )}

      {results && (
        <div>
          <Result status={made + updated ? "success" : "warning"} style={{ padding: "12px 0" }}
            title={`${made} ${made === 1 ? "account" : "accounts"} created${updated ? `, ${updated} updated` : ""}`}
            subTitle={`${results.linked} line ${results.linked === 1 ? "manager" : "managers"} set${results.notLinked ? `, ${results.notLinked} could not be set` : ""}. ${counts.attention ? `${counts.attention} ${counts.attention === 1 ? "row was" : "rows were"} left out because of what still needs fixing.` : ""}`} />
          {made > 0 && passwords.length === 0 && <Alert type="success" showIcon style={{ marginBottom: 12 }} title="Each person was emailed a temporary password, which they must change when they first sign in." />}
          {passwords.length > 0 && (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} title="Email is not set up, so the temporary passwords are shown here once"
              description={<div>Download them now and hand each person theirs. They are not stored, and each must be changed at the first sign-in. Delete the file once the passwords have been handed over.<div style={{ marginTop: 8 }}><Button type="primary" icon={<DownloadOutlined />} onClick={() => saveCsv("sign-in-details.csv", [["Name", "Email address", "Temporary password"], ...passwords.map((p) => [nameByEmail.get(p.email) || "", p.email, p.temporaryPassword])])}>Download sign-in details</Button></div></div>} />
          )}
          {notDone.length > 0 && (
            <Table<RowResult> rowKey="email" size="small" pagination={false} dataSource={notDone} title={() => "Not imported"}
              columns={[{ title: "Name", render: (_, r) => nameByEmail.get(r.email) || "" }, { title: "Email address", dataIndex: "email" }, { title: "Why", render: (_, r) => r.message || (r.status === "skipped" ? "Left as is" : "Could not be saved") }]} />
          )}
        </div>
      )}
    </Modal>
  );
}
