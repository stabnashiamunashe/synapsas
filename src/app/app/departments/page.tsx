"use client";

import { Alert, App, Avatar, Button, Drawer, Empty, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip, Typography } from "antd";
import { PlusOutlined, TeamOutlined, UserAddOutlined } from "@ant-design/icons";
import { useMemo, useState } from "react";
import { api, useApi } from "@/lib/client";
import { ALLOWED_CHILDREN, ALLOWED_PARENTS, ORG_KINDS, ORG_KIND_COLORS, ORG_KIND_LABELS, placementProblem, type OrgKind } from "@/lib/orgTree";

interface Node {
  id: string; name: string; code?: string | null; kind: OrgKind; parentId: string | null; path: string; headUserId?: string | null; head?: { id: string; name: string } | null;
  _count: { members: number }; totalMembers: number; childCount: number; problem: string | null;
}
type Row = Node & { children?: Row[] };
interface Person { id: string; name: string; email: string; jobTitle?: string | null; role: string; isActive: boolean; avatarUrl?: string | null; departmentId?: string | null }
interface Members { headUserId: string | null; members: Person[]; below: (Person & { department?: { id: string; name: string; kind: string } | null })[] }
type Editing = { mode: "new"; kind: OrgKind; parentId: string | null } | { mode: "edit"; node: Node };

const KIND_HINT: Record<OrgKind, string> = {
  DIVISION: "Top level. Holds departments, units, or both.",
  DEPARTMENT: "Sits directly under a division. May hold units.",
  UNIT: "Sits under a division or under a department.",
};

/** Divisions at the top, then departments and units. Heads drive "Head of section" approval levels; people sit in exactly one structure. */
export default function StructurePage() {
  const { message } = App.useApp();
  const { data, mutate, isLoading } = useApi<Node[]>("/api/departments");
  const { data: users, mutate: mutateUsers } = useApi<Person[]>("/api/users");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [people, setPeople] = useState<Node | null>(null);
  const [adding, setAdding] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();
  const kind = Form.useWatch("kind", form) as OrgKind | undefined;
  const { data: members, mutate: mutateMembers } = useApi<Members>(people ? `/api/departments/${people.id}/members` : null);

  const nodes = useMemo(() => data || [], [data]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  // tree for the table: divisions at the root; anything not validly placed is listed separately so nothing is hidden
  const { tree, unplaced } = useMemo(() => {
    const rows = new Map<string, Row>(nodes.map((n) => [n.id, { ...n }]));
    const roots: Row[] = [];
    const loose: Row[] = [];
    for (const r of rows.values()) {
      const parent = r.parentId ? rows.get(r.parentId) : undefined;
      if (r.problem || (r.parentId && !parent)) loose.push(r);
      else if (parent) (parent.children ||= []).push(r);
      else roots.push(r);
    }
    const order = (a: Row, b: Row) => ORG_KINDS.indexOf(a.kind) - ORG_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name);
    const sort = (list: Row[]) => { list.sort(order); list.forEach((r) => r.children && sort(r.children)); };
    sort(roots); sort(loose);
    return { tree: roots, unplaced: loose };
  }, [nodes]);
  const counts = useMemo(() => Object.fromEntries(ORG_KINDS.map((k) => [k, nodes.filter((n) => n.kind === k).length])) as Record<OrgKind, number>, [nodes]);
  const unplacedPeople = (users || []).filter((u) => u.isActive && !u.departmentId).length;

  const parentOptions = (k: OrgKind, selfId?: string) =>
    nodes.filter((n) => n.id !== selfId && !n.problem && ALLOWED_PARENTS[k].includes(n.kind) && !(selfId && n.path.startsWith(`${byId.get(selfId)?.path} › `)))
      .map((n) => ({ value: n.id, label: `${n.path} (${ORG_KIND_LABELS[n.kind].toLowerCase()})` }));

  const openNew = (k: OrgKind, parentId: string | null) => { setEditing({ mode: "new", kind: k, parentId }); form.resetFields(); form.setFieldsValue({ kind: k, parentId }); };
  const openEdit = (node: Node) => { setEditing({ mode: "edit", node }); form.resetFields(); form.setFieldsValue({ kind: node.kind, parentId: node.problem ? null : node.parentId, name: node.name, code: node.code, headUserId: node.headUserId }); };
  const submit = async () => {
    const v = await form.validateFields();
    const body = { ...v, parentId: v.kind === "DIVISION" ? null : v.parentId || null, headUserId: v.headUserId || null, code: v.code || null };
    const problem = placementProblem(v.kind, body.parentId ? byId.get(body.parentId)?.kind || null : null);
    if (problem) return message.warning(problem);
    setBusy(true);
    try {
      if (editing?.mode === "new") await api("/api/departments", { method: "POST", json: body });
      else if (editing) await api(`/api/departments/${editing.node.id}`, { method: "PATCH", json: body });
      setEditing(null); mutate(); message.success("Saved");
    } catch (e) { message.error((e as Error).message); } finally { setBusy(false); }
  };
  const remove = async (d: Node) => {
    try { await api(`/api/departments/${d.id}`, { method: "DELETE" }); message.success(`${d.name} removed`); mutate(); } catch (e) { message.error((e as Error).message); }
  };

  const refreshPeople = () => { mutateMembers(); mutate(); mutateUsers(); };
  const addPeople = async () => {
    if (!people || !adding.length) return;
    setBusy(true);
    try { const r = await api<{ added: number }>(`/api/departments/${people.id}/members`, { method: "POST", json: { userIds: adding } }); message.success(`${r.added} ${r.added === 1 ? "person" : "people"} placed in ${people.name}`); setAdding([]); refreshPeople(); } catch (e) { message.error((e as Error).message); } finally { setBusy(false); }
  };
  const removePerson = async (p: Person) => {
    if (!people) return;
    try { await api(`/api/departments/${people.id}/members?userId=${p.id}`, { method: "DELETE" }); message.success(`${p.name} taken out of ${people.name}`); refreshPeople(); } catch (e) { message.error((e as Error).message); }
  };
  const setHead = async (userId: string | null) => {
    if (!people) return;
    try { await api(`/api/departments/${people.id}`, { method: "PATCH", json: { headUserId: userId } }); message.success(userId ? "Head set" : "Head cleared"); refreshPeople(); } catch (e) { message.error((e as Error).message); }
  };

  const columns: NonNullable<Parameters<typeof Table<Row>>[0]["columns"]> = [
    { title: "Structure", dataIndex: "name", render: (v, d) => <Space size={8}><b style={{ fontWeight: d.kind === "DIVISION" ? 600 : 400 }}>{v}</b><Tag color={ORG_KIND_COLORS[d.kind]} style={{ marginInlineEnd: 0 }}>{ORG_KIND_LABELS[d.kind]}</Tag>{d.problem && <Tooltip title={d.problem}><Tag color="orange" style={{ marginInlineEnd: 0 }}>not placed</Tag></Tooltip>}</Space> },
    { title: "Code", dataIndex: "code", width: 90, render: (v) => (v ? <span className="mono">{v}</span> : <span className="muted">–</span>) },
    { title: "Head", width: 200, render: (_, d) => d.head?.name || <span className="muted">Not set</span> },
    { title: "People", width: 150, render: (_, d) => <a onClick={() => { setPeople(d); setAdding([]); }}><TeamOutlined /> {d._count.members}{d.totalMembers > d._count.members ? <span className="muted"> · {d.totalMembers} with sub-structures</span> : null}</a> },
    { title: "", width: 330, align: "right", render: (_, d) => (
      <Space size={12} wrap>
        {!d.problem && ALLOWED_CHILDREN[d.kind].map((k) => <a key={k} onClick={() => openNew(k, d.id)}>+ {ORG_KIND_LABELS[k]}</a>)}
        <a onClick={() => { setPeople(d); setAdding([]); }}>People</a>
        <a onClick={() => openEdit(d)}>{d.problem ? "Place" : "Edit"}</a>
        <Popconfirm title={`Delete ${d.name}?`} description="Only possible when nothing sits under it and nobody is placed in it." onConfirm={() => remove(d)}><a style={{ color: "#ff4d4f" }}>Delete</a></Popconfirm>
      </Space>
    ) },
  ];

  const here = people ? byId.get(people.id) || people : null;
  const candidates = (users || []).filter((u) => u.isActive && u.departmentId !== people?.id);

  return (
    <div>
      <div className="page-header">
        <div className="page-head-left">
          <div className="title-row"><Typography.Title level={3} className="page-title">Organisation structure</Typography.Title></div>
          <div className="muted">Divisions at the top, then departments and units. A division can hold departments, units, or both; a department can hold units. Heads are used by “Head of section” approval levels: when a structure has no head, the nearest head above it decides.</div>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => openNew("DIVISION", null)}>Add division</Button>
      </div>

      <Space wrap style={{ marginBottom: 12 }}>
        {ORG_KINDS.map((k) => <Tag key={k} color={ORG_KIND_COLORS[k]}>{counts[k] || 0} {ORG_KIND_LABELS[k].toLowerCase()}{counts[k] === 1 ? "" : "s"}</Tag>)}
        {unplacedPeople > 0 && <Tag color="orange">{unplacedPeople} {unplacedPeople === 1 ? "person" : "people"} not placed in any structure</Tag>}
      </Space>

      {unplaced.length > 0 && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} title={`${unplaced.length} ${unplaced.length === 1 ? "structure is" : "structures are"} not inside a division`}
          description={<div>Every department and unit must belong to a division. Use <b>Place</b> to put each one under a division (or under a department, for a unit), or change its level to Division.
            <Table<Row> style={{ marginTop: 8 }} rowKey="id" size="small" pagination={false} dataSource={unplaced} columns={columns} /></div>} />
      )}

      <Table<Row> rowKey="id" loading={isLoading} dataSource={tree} pagination={false} columns={columns} expandable={{ defaultExpandAllRows: true }} key={tree.length ? "loaded" : "empty"}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No divisions yet. Start with “Add division”, then add its departments and units." /> }} />

      <Modal open={!!editing} onCancel={() => setEditing(null)} onOk={submit} confirmLoading={busy} destroyOnHidden
        title={editing?.mode === "new" ? `Add ${ORG_KIND_LABELS[editing.kind].toLowerCase()}${editing.parentId ? ` under ${byId.get(editing.parentId)?.name || ""}` : ""}` : editing ? `Edit ${editing.node.name}` : ""}>
        <Form form={form} layout="vertical">
          <Form.Item name="kind" label="Level" rules={[{ required: true }]} extra={kind ? KIND_HINT[kind] : undefined}>
            <Select options={ORG_KINDS.map((k) => ({ value: k, label: ORG_KIND_LABELS[k] }))} onChange={() => form.setFieldValue("parentId", null)} disabled={editing?.mode === "new" && !!editing.parentId && ALLOWED_CHILDREN[byId.get(editing.parentId)?.kind || "UNIT"].length === 1} />
          </Form.Item>
          {kind && kind !== "DIVISION" && (
            <Form.Item name="parentId" label={kind === "DEPARTMENT" ? "Division" : "Belongs to (division or department)"} rules={[{ required: true, message: kind === "DEPARTMENT" ? "A department must belong to a division" : "A unit must belong to a division or a department" }]}>
              <Select showSearch optionFilterProp="label" placeholder={counts.DIVISION ? "Choose" : "Add a division first"} options={parentOptions(kind, editing?.mode === "edit" ? editing.node.id : undefined)} />
            </Form.Item>
          )}
          <Form.Item name="name" label="Name" rules={[{ required: true, whitespace: true }]}><Input /></Form.Item>
          <Form.Item name="code" label="Code"><Input placeholder="FIN" style={{ width: 160 }} /></Form.Item>
          <Form.Item name="headUserId" label="Head"><Select allowClear showSearch optionFilterProp="label" options={(users || []).filter((u) => u.isActive).map((u) => ({ value: u.id, label: u.jobTitle ? `${u.name} · ${u.jobTitle}` : u.name }))} /></Form.Item>
        </Form>
      </Modal>

      <Drawer open={!!people} onClose={() => setPeople(null)} size={680} title={here ? <Space wrap><span>{here.name}</span><Tag color={ORG_KIND_COLORS[here.kind]}>{ORG_KIND_LABELS[here.kind]}</Tag></Space> : "People"}>
        {here && (
          <Space orientation="vertical" size={16} style={{ width: "100%" }}>
            <div className="muted">{here.path}</div>
            <div>
              <Typography.Text strong>Head</Typography.Text>
              <Select style={{ width: "100%", marginTop: 6 }} allowClear showSearch optionFilterProp="label" placeholder="Not set: the nearest head above decides" value={members?.headUserId || undefined} onChange={(v) => setHead(v || null)}
                options={(users || []).filter((u) => u.isActive).map((u) => ({ value: u.id, label: u.jobTitle ? `${u.name} · ${u.jobTitle}` : u.name }))} />
            </div>
            <div>
              <Typography.Text strong>Add people</Typography.Text>
              <div className="muted" style={{ fontSize: 12 }}>A person sits in one structure at a time; adding them here moves them from where they are now.</div>
              <Space.Compact style={{ width: "100%", marginTop: 6 }}>
                <Select mode="multiple" style={{ width: "100%" }} showSearch optionFilterProp="label" placeholder="Search people by name" value={adding} onChange={setAdding} maxTagCount="responsive"
                  options={candidates.map((u) => ({ value: u.id, label: `${u.name}${u.jobTitle ? ` · ${u.jobTitle}` : ""}${u.departmentId ? ` (now in ${byId.get(u.departmentId)?.name || "another structure"})` : " (not placed)"}` }))} />
                <Button type="primary" icon={<UserAddOutlined />} loading={busy} disabled={!adding.length} onClick={addPeople}>Add</Button>
              </Space.Compact>
            </div>
            <Table<Person> rowKey="id" size="small" pagination={false} dataSource={members?.members || []} loading={!members}
              title={() => <b>People in this {ORG_KIND_LABELS[here.kind].toLowerCase()} ({members?.members.length ?? 0})</b>}
              locale={{ emptyText: "Nobody is placed here yet" }}
              columns={[
                { title: "Name", render: (_, p) => <Space size={8}><Avatar size={24} src={p.avatarUrl || undefined}>{p.name.slice(0, 1)}</Avatar><span>{p.name}{members?.headUserId === p.id && <Tag color="gold" style={{ marginLeft: 6 }}>head</Tag>}{!p.isActive && <Tag style={{ marginLeft: 6 }}>inactive</Tag>}<div className="muted" style={{ fontSize: 11 }}>{p.email}</div></span></Space> },
                { title: "Job title", dataIndex: "jobTitle", render: (v) => v || <span className="muted">–</span> },
                { title: "Role", dataIndex: "role", width: 100, render: (r) => <Tag>{r}</Tag> },
                { title: "", width: 150, align: "right", render: (_, p) => <Space size={10}>{members?.headUserId !== p.id && p.isActive && <a onClick={() => setHead(p.id)}>Make head</a>}<Popconfirm title={`Take ${p.name} out of ${here.name}?`} onConfirm={() => removePerson(p)}><a style={{ color: "#ff4d4f" }}>Remove</a></Popconfirm></Space> },
              ]} />
            {members && members.below.length > 0 && (
              <Table rowKey="id" size="small" pagination={{ pageSize: 10, hideOnSinglePage: true }} dataSource={members.below}
                title={() => <b>In the departments and units below ({members.below.length})</b>}
                columns={[
                  { title: "Name", dataIndex: "name" },
                  { title: "Job title", dataIndex: "jobTitle", render: (v) => v || <span className="muted">–</span> },
                  { title: "Placed in", render: (_, p) => <span>{p.department?.name} <Tag style={{ marginLeft: 4 }}>{ORG_KIND_LABELS[(p.department?.kind || "UNIT") as OrgKind]}</Tag></span> },
                ]} />
            )}
          </Space>
        )}
      </Drawer>
    </div>
  );
}
