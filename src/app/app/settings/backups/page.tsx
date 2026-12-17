"use client";

import { Alert, App, Button, Card, Checkbox, Col, Form, Input, InputNumber, Modal, Popconfirm, Progress, Result, Row, Select, Space, Statistic, Switch, Table, Tag, TimePicker, Tooltip, Typography } from "antd";
import { CloudOutlined, CloudUploadOutlined, DeleteOutlined, DownloadOutlined, HddOutlined, HistoryOutlined, KeyOutlined, ReloadOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, formatDate, useApi, useMe } from "@/lib/client";

interface Job { id: string; kind: "BACKUP" | "RESTORE"; phase: string; percent: number | null; startedAt: string }
interface Backup { name: string; size: number; local: boolean; remote: boolean; createdAt: string; trigger: string; keyId: string; keyKnown: boolean }
interface Run { id: string; kind: string; trigger: string; status: string; name?: string | null; sizeBytes?: number | null; uploaded: boolean; error?: string | null; startedByName?: string | null; startedAt: string; finishedAt?: string | null }
interface Config {
  enabled: boolean; region: string; bucket: string; prefix: string; accessKey: string | null; secretSet: boolean; frequency: "HOURLY" | "DAILY" | "WEEKLY"; everyHours: number; timeOfDay: string; weekday: number;
  keepDays: number; keepMonthly: number; keepLocal: number; nextRunAt: string | null; testedAt: string | null; updatedByName: string | null;
}
interface State { config: Config; key: { activeId: string | null; pendingId: string | null }; lastGoodAt: string | null; overdue: boolean; job: Job | null; backups: Backup[]; remoteError: string | null; problems: string[]; runs: Run[] }

const REGIONS = [
  ["fra1", "Frankfurt"], ["ams3", "Amsterdam"], ["lon1", "London"], ["blr1", "Bangalore"], ["sgp1", "Singapore"], ["syd1", "Sydney"],
  ["nyc3", "New York"], ["tor1", "Toronto"], ["atl1", "Atlanta"], ["sfo3", "San Francisco 3"], ["sfo2", "San Francisco 2"],
].map(([value, city]) => ({ value, label: `${city} (${value})` }));
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const TRIGGER: Record<string, string> = { scheduled: "Scheduled", manual: "Made by hand", prerestore: "Safety copy before a restore" };
const size = (n?: number | null) => (n === null || n === undefined ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);

type Proof = { password: string; code?: string };
interface Ask { title: string; okText: string; danger?: boolean; intro?: React.ReactNode; typed?: string; run: (p: Proof) => Promise<void> }

/** Password (and 2FA code) again, for everything that touches keys, storage or data. */
function ProofModal({ ask, twoFactor, onClose }: { ask: Ask | null; twoFactor: boolean; onClose: () => void }) {
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal open={!!ask} title={ask?.title} okText={ask?.okText} okButtonProps={{ danger: ask?.danger, loading: busy }} cancelButtonProps={{ disabled: busy }} closable={!busy} mask={{ closable: false }} destroyOnHidden
      onCancel={() => { setError(null); onClose(); }} onOk={() => form.submit()}>
      <Form form={form} layout="vertical" preserve={false} requiredMark={false} onFinish={async (v) => {
        setBusy(true); setError(null);
        try { await ask!.run({ password: v.password, code: v.code }); form.resetFields(); onClose(); } catch (e) { setError((e as Error).message); form.setFieldValue("code", ""); } finally { setBusy(false); }
      }}>
        {ask?.intro}
        {ask?.typed && <Form.Item name="typed" label={<span>Type <b>{ask.typed}</b> to confirm</span>} rules={[{ validator: (_, v) => (v === ask.typed ? Promise.resolve() : Promise.reject(new Error(`Type ${ask.typed}`))) }]}><Input autoComplete="off" /></Form.Item>}
        <Form.Item name="password" label="Your password" rules={[{ required: true, message: "Enter your password" }]}><Input.Password autoComplete="current-password" /></Form.Item>
        {twoFactor && <Form.Item name="code" label="Two-factor code" extra="A code that was already used, for example to sign in, is not accepted again. Wait for the next one." rules={[{ required: true, message: "Enter the code from your authenticator app" }]}><Input inputMode="numeric" autoComplete="one-time-code" /></Form.Item>}
        {error && <Alert type="error" showIcon title={error} />}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </Form>
    </Modal>
  );
}

export default function BackupsPage() {
  const { message } = App.useApp();
  const { data: me } = useMe();
  const isOwner = me?.user.role === "OWNER";
  const { data, error, mutate, isLoading } = useApi<State>(isOwner ? "/api/backups" : null);
  const [form] = Form.useForm();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [shownKey, setShownKey] = useState<{ key: string; fresh: boolean } | null>(null);
  const [enterKey, setEnterKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [restoring, setRestoring] = useState<"running" | "restarting" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const filled = useRef(false);
  const frequency = Form.useWatch("frequency", form) as Config["frequency"] | undefined;

  useEffect(() => {
    if (!data || filled.current) return;
    filled.current = true;
    form.setFieldsValue({ ...data.config, accessKey: "", secretKey: "", time: dayjs(`2000-01-01T${data.config.timeOfDay}`) });
  }, [data, form]);

  const refresh = useCallback(async () => { await mutate(api<State>("/api/backups?fresh=1"), { revalidate: false }); }, [mutate]);
  const running = job || data?.job || null;

  // follow the running job; plain fetch, because a finished restore ends every session (401) and restarts the app
  useEffect(() => {
    if (!running && !restoring) return;
    let stop = false;
    let wasRestore = restoring !== null || running?.kind === "RESTORE";
    const backUp = async () => { // wait for the restarted app, then go to the sign-in page
      setRestoring("restarting");
      await new Promise((r) => setTimeout(r, 4000));
      for (let i = 0; i < 150 && !stop; i++) {
        try { if ((await fetch("/api/public/branding", { cache: "no-store" })).ok) { window.location.href = "/login"; return; } } catch { /* still starting */ }
        await new Promise((r) => setTimeout(r, 2000));
      }
    };
    const poll = async () => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, 1500));
        if (stop) return;
        try {
          const res = await fetch("/api/backups/status", { cache: "no-store" });
          if (res.status === 401 || res.status >= 502) { if (wasRestore) return void backUp(); continue; }
          const body = (await res.json()) as { data?: { job: Job | null; last: { kind: string; status: string; error?: string | null } | null } };
          if (!body.data) continue;
          if (body.data.job) { wasRestore = body.data.job.kind === "RESTORE"; setJob(body.data.job); continue; }
          setJob(null);
          const last = body.data.last;
          if (last?.kind === "RESTORE" && last.status === "DONE") return void backUp();
          setRestoring(null);
          if (last?.status === "FAILED") message.error({ content: last.error || "It failed", duration: 10 });
          else message.success("Backup finished");
          await refresh();
          return;
        } catch { if (wasRestore) return void backUp(); }
      }
    };
    void poll();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!running, restoring === "running"]);

  if (me && !isOwner) return <Result status="403" title="Only an owner can manage backups" subTitle="A backup holds everything in the system." />;
  if (error) return <Alert type="error" showIcon title="The backups could not be loaded" description={(error as Error).message} />;

  if (restoring) return (
    <Card><Result icon={<HistoryOutlined />} title={restoring === "restarting" ? "Restore finished. The system is restarting" : "Restoring the backup"}
      subTitle={restoring === "restarting" ? "The sign-in page opens by itself in a moment. Sign in with the account and password you had when the backup was made." : "Keep this page open. Nobody can make changes until it is finished."}
      extra={restoring === "running" && <div style={{ maxWidth: 420, margin: "0 auto" }}><Typography.Text>{running?.phase || "Starting"}</Typography.Text><Progress percent={running?.percent ?? 100} status="active" showInfo={running?.percent !== null && running?.percent !== undefined} /></div>} /></Card>
  );

  const c = data?.config;
  const keyReady = !!data?.key.activeId;
  const storageReady = !!c?.secretSet && !!c?.bucket;
  const act = async (name: string, f: () => Promise<void>) => { setBusy(name); try { await f(); } catch (e) { message.error((e as Error).message); } finally { setBusy(null); } };

  const save = (v: Record<string, unknown> & { time: dayjs.Dayjs; accessKey?: string; secretKey?: string }) => {
    const { time, accessKey, secretKey, ...rest } = v;
    setAsk({
      title: "Save backup settings", okText: "Test and save", intro: <Typography.Paragraph type="secondary">The connection to DigitalOcean is tested first. Nothing is saved if the test fails.</Typography.Paragraph>,
      run: async (p) => {
        await api("/api/backups", { method: "PUT", json: { ...c, ...rest, timeOfDay: time.format("HH:mm"), accessKey: accessKey || undefined, secretKey: secretKey || undefined, ...p } });
        form.setFieldsValue({ accessKey: "", secretKey: "" });
        message.success("Connection tested and settings saved");
        await refresh();
      },
    });
  };
  const createKey = () => setAsk({
    title: keyReady ? "Create a new recovery key" : "Create the recovery key", okText: "Create key",
    intro: keyReady ? <Typography.Paragraph>New backups will use the new key. Keep the old key too: earlier backups still need it.</Typography.Paragraph> : undefined,
    run: async (p) => { const r = await api<{ key: string }>("/api/backups/key", { method: "POST", json: { action: "create", ...p } }); setSaved(false); setShownKey({ key: r.key, fresh: true }); },
  });
  const showKey = () => setAsk({ title: "Show the recovery key", okText: "Show key", run: async (p) => { const r = await api<{ key: string }>("/api/backups/key", { method: "POST", json: { action: "show", ...p } }); setShownKey({ key: r.key, fresh: false }); } });
  const downloadKey = (key: string) => {
    const text = `${me?.org.name || "Council"}: backup recovery key\nCreated ${new Date().toISOString().slice(0, 10)}\n\n${key}\n\nEvery backup is encrypted with this key. Without it a backup cannot be restored on a new server.\nKeep it away from the server, for example in a safe or a password manager. Do not email it.\n`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = "backup-recovery-key.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const restore = (b: Backup) => setAsk({
    title: "Restore this backup", okText: "Restore", danger: true, typed: "RESTORE",
    intro: (
      <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={`Everything goes back to ${formatDate(b.createdAt, true)}`} description={
        <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
          <li>Records, files, accounts and passwords from after that time are replaced.</li>
          <li>A safety copy of the current data is made first, so you can go back.</li>
          <li>Nobody can make changes while it runs, and everyone has to sign in again.</li>
        </ul>} />
    ),
    run: async (p) => { await api("/api/backups/restore", { method: "POST", json: { name: b.name, source: b.local ? "local" : "spaces", confirm: "RESTORE", ...p } }); setJob(null); setRestoring("running"); },
  });
  const remove = (b: Backup) => setAsk({ title: "Delete this backup", okText: "Delete", danger: true, intro: <Typography.Paragraph>The backup of {formatDate(b.createdAt, true)} is deleted from the server and from DigitalOcean. This cannot be undone.</Typography.Paragraph>, run: async (p) => { await api("/api/backups/remove", { method: "POST", json: { name: b.name, ...p } }); message.success("Backup deleted"); await refresh(); } });

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {data?.problems.map((p) => <Alert key={p} type="error" showIcon title={p} />)}
      {data?.remoteError && <Alert type="error" showIcon title="The backups in DigitalOcean could not be listed" description={data.remoteError} />}
      {data?.overdue && <Alert type="warning" showIcon title="The last good backup is too old" description="Look at the activity list below for the reason, or make a backup now." />}

      <Card title="Backups" extra={
        <Space wrap>
          <Button aria-label="Refresh" title="Refresh" icon={<ReloadOutlined />} onClick={() => act("refresh", refresh)} loading={busy === "refresh"} />
          <Tooltip title={keyReady ? undefined : "Create the recovery key first"}><Button type="primary" icon={<CloudUploadOutlined />} disabled={!keyReady || !!running} loading={busy === "run"}
            onClick={() => act("run", async () => { await api("/api/backups/run", { method: "POST" }); setJob({ id: "", kind: "BACKUP", phase: "Starting", percent: null, startedAt: new Date().toISOString() }); })}>Back up now</Button></Tooltip>
        </Space>}>
        <Row gutter={[16, 16]}>
          <Col xs={24} sm={8}><Statistic title="Last good backup in DigitalOcean" value={data?.lastGoodAt ? formatDate(data.lastGoodAt, true) : "None yet"} styles={{ content: { fontSize: 18 } }} /></Col>
          <Col xs={24} sm={8}><Statistic title="Next scheduled backup" value={c?.nextRunAt ? formatDate(c.nextRunAt, true) : "Switched off"} styles={{ content: { fontSize: 18 } }} /></Col>
          <Col xs={24} sm={8}><Statistic title="Backups available" value={data?.backups.length ?? 0} styles={{ content: { fontSize: 18 } }} /></Col>
        </Row>
        {running && <div style={{ marginTop: 16 }} role="status"><Typography.Text>{running.phase}</Typography.Text><Progress percent={running.percent ?? 100} status="active" showInfo={running.percent !== null} /></div>}
      </Card>

      <Card title={<span><KeyOutlined /> Recovery key</span>} extra={keyReady ? <Tag color="green">In use: {data?.key.activeId}</Tag> : data ? <Tag color="orange">Needed first</Tag> : null}>
        <Typography.Paragraph>Every backup is encrypted on this server before it is sent. DigitalOcean cannot read it. To restore on a new server you need this key, so keep a copy somewhere other than this server.</Typography.Paragraph>
        <Space wrap>
          {keyReady && <Button onClick={showKey}>Show key</Button>}
          {keyReady ? <Popconfirm title="Create a new key?" description="Only needed if the current key may have been seen by others." onConfirm={createKey} okText="Continue"><Button>Create a new key</Button></Popconfirm> : <Button type="primary" onClick={createKey} disabled={!data}>Create recovery key</Button>}
          <Button onClick={() => setEnterKey(true)} disabled={!data}>Enter an existing key</Button>
        </Space>
      </Card>

      <Card title={<span><CloudOutlined /> DigitalOcean Spaces and schedule</span>} extra={c?.testedAt ? <Tag color="green">Connection tested {formatDate(c.testedAt, true)}</Tag> : null} loading={isLoading}>
        <Form form={form} layout="vertical" onFinish={save} requiredMark={false}>
          <Row gutter={16}>
            <Col xs={24} md={8}><Form.Item name="region" label="Region" rules={[{ required: true }]}><Select options={REGIONS} showSearch={{ optionFilterProp: "label" }} /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name="bucket" label="Name of the Space" rules={[{ required: true, message: "Enter the name of the Space" }]}><Input placeholder="ruwa-backups" autoComplete="off" /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name="prefix" label="Folder"><Input placeholder="backups" autoComplete="off" /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name="accessKey" label="Access key" extra={c?.accessKey ? `Saved: ${c.accessKey}. Leave empty to keep it.` : "From API, Spaces Keys in DigitalOcean. Limit the key to this one Space."} rules={[{ required: !c?.accessKey, message: "Enter the access key" }]}><Input autoComplete="off" /></Form.Item></Col>
            <Col xs={24} md={12}><Form.Item name="secretKey" label="Secret key" extra={c?.secretSet ? "Saved. Leave empty to keep it." : "Stored encrypted and never shown again."} rules={[{ required: !c?.secretSet, message: "Enter the secret key" }]}><Input.Password autoComplete="new-password" /></Form.Item></Col>
          </Row>
          <Form.Item name="enabled" valuePropName="checked" label="Scheduled backups" extra={keyReady ? undefined : "Create the recovery key above to switch this on."}><Switch disabled={!keyReady && !c?.enabled} /></Form.Item>
          <Row gutter={16}>
            <Col xs={24} sm={12} md={8}><Form.Item name="frequency" label="How often"><Select options={[{ value: "HOURLY", label: "Several times a day" }, { value: "DAILY", label: "Every day" }, { value: "WEEKLY", label: "Every week" }]} /></Form.Item></Col>
            <Col xs={24} sm={12} md={8} style={frequency === "HOURLY" ? undefined : { display: "none" }}><Form.Item name="everyHours" label="Every"><Select options={[1, 2, 3, 4, 6, 8, 12].map((h) => ({ value: h, label: h === 1 ? "hour" : `${h} hours` }))} /></Form.Item></Col>
            <Col xs={24} sm={12} md={8} style={frequency === "WEEKLY" ? undefined : { display: "none" }}><Form.Item name="weekday" label="On"><Select options={DAYS.map((label, value) => ({ value, label }))} /></Form.Item></Col>
            <Col xs={24} sm={12} md={8}><Form.Item name="time" label={frequency === "HOURLY" ? "Counting from" : "At"} rules={[{ required: true, message: "Choose a time" }]}><TimePicker format="HH:mm" minuteStep={5} needConfirm={false} allowClear={false} style={{ width: "100%" }} /></Form.Item></Col>
          </Row>
          <Row gutter={16}>
            <Col xs={24} sm={8}><Form.Item name="keepDays" label="Keep every backup for" rules={[{ required: true }]}><InputNumber min={1} max={3650} suffix="days" style={{ width: "100%" }} /></Form.Item></Col>
            <Col xs={24} sm={8}><Form.Item name="keepMonthly" label="Then one a month for" rules={[{ required: true }]}><InputNumber min={0} max={120} suffix="months" style={{ width: "100%" }} /></Form.Item></Col>
            <Col xs={24} sm={8}><Form.Item name="keepLocal" label="Copies also kept on this server" rules={[{ required: true }]}><InputNumber min={1} max={30} style={{ width: "100%" }} /></Form.Item></Col>
          </Row>
          <Space wrap>
            <Button type="primary" htmlType="submit">Save settings</Button>
            <Button disabled={!storageReady} loading={busy === "test"} onClick={() => act("test", async () => { await api("/api/backups/test", { method: "POST" }); message.success("DigitalOcean answers and the key has the rights it needs"); await refresh(); })}>Test saved connection</Button>
          </Space>
        </Form>
      </Card>

      <Card title="Available backups">
        <Table<Backup> rowKey="name" size="small" scroll={{ x: 760 }} loading={isLoading} dataSource={data?.backups || []} pagination={{ pageSize: 10, hideOnSinglePage: true }} locale={{ emptyText: "No backups yet" }}
          columns={[
            { title: "Made", dataIndex: "createdAt", render: (v) => formatDate(v, true) },
            { title: "Kind", dataIndex: "trigger", render: (v) => TRIGGER[v] || v },
            { title: "Size", dataIndex: "size", render: size },
            { title: "Stored in", render: (_, b) => <Space size={4} wrap>{b.remote && <Tag icon={<CloudOutlined />}>DigitalOcean</Tag>}{b.local && <Tag icon={<HddOutlined />}>This server</Tag>}</Space> },
            { title: "", align: "right", render: (_, b) => (
              <Space size={4}>
                {b.keyKnown ? <Button size="small" disabled={!!running || !keyReady} onClick={() => restore(b)}>Restore</Button> : <Button size="small" onClick={() => setEnterKey(true)}>Enter key {b.keyId}</Button>}
                <Tooltip title="Download the encrypted file"><Button size="small" aria-label="Download the encrypted file" icon={<DownloadOutlined />} href={`/api/backups/download?name=${encodeURIComponent(b.name)}`} /></Tooltip>
                <Tooltip title="Delete"><Button size="small" danger aria-label="Delete" icon={<DeleteOutlined />} disabled={!!running} onClick={() => remove(b)} /></Tooltip>
              </Space>) },
          ]} />
      </Card>

      <Card title="Activity">
        <Table<Run> rowKey="id" size="small" scroll={{ x: 700 }} loading={isLoading} dataSource={data?.runs || []} pagination={{ pageSize: 10, hideOnSinglePage: true }} locale={{ emptyText: "Nothing has run yet" }}
          columns={[
            { title: "Started", dataIndex: "startedAt", render: (v) => formatDate(v, true) },
            { title: "What", render: (_, r) => (r.kind === "RESTORE" ? "Restore" : `Backup: ${(TRIGGER[r.trigger] || r.trigger).toLowerCase()}`) },
            { title: "By", dataIndex: "startedByName", render: (v) => v || "System" },
            { title: "Result", render: (_, r) => <Space orientation="vertical" size={0}><Tag color={r.status === "DONE" ? "green" : r.status === "FAILED" ? "red" : "blue"}>{r.status === "DONE" ? (r.kind === "RESTORE" ? "Restored" : r.uploaded ? "Stored in DigitalOcean" : "On this server only") : r.status === "FAILED" ? "Failed" : "Running"}</Tag>{r.error && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.error}</Typography.Text>}</Space> },
          ]} />
      </Card>

      <ProofModal key={ask?.title || "closed"} ask={ask} twoFactor={!!me?.user.twoFactorEnabled} onClose={() => setAsk(null)} />

      <Modal open={!!shownKey} title="Recovery key" footer={null} mask={{ closable: false }} closable={!shownKey?.fresh} onCancel={() => setShownKey(null)} destroyOnHidden>
        <Typography.Paragraph>Save this key now, away from this server. Anyone who has it can read the backups.</Typography.Paragraph>
        <Typography.Paragraph copyable={{ text: shownKey?.key }} className="mono" style={{ background: "#f4f4f4", padding: 12, fontSize: 16, wordBreak: "break-word" }}>{shownKey?.key}</Typography.Paragraph>
        <Button icon={<DownloadOutlined />} onClick={() => shownKey && downloadKey(shownKey.key)}>Download as a text file</Button>
        {shownKey?.fresh && (
          <Form layout="vertical" style={{ marginTop: 16 }} requiredMark={false} onFinish={(v) => act("confirm", async () => { await api("/api/backups/key", { method: "POST", json: { action: "confirm", key: v.last } }); setShownKey(null); message.success("Recovery key is in use"); await refresh(); })}>
            <Form.Item><Checkbox checked={saved} onChange={(e) => setSaved(e.target.checked)}>I have saved the key somewhere other than this server</Checkbox></Form.Item>
            <Form.Item name="last" label="Type the last two groups of the key" rules={[{ required: true, message: "Type the last two groups" }]}><Input placeholder="XXXX-XXXX" autoComplete="off" disabled={!saved} /></Form.Item>
            <Space><Button type="primary" htmlType="submit" disabled={!saved} loading={busy === "confirm"}>Start using this key</Button><Button onClick={() => setShownKey(null)}>Cancel</Button></Space>
          </Form>
        )}
      </Modal>

      <Modal open={enterKey} title="Enter an existing recovery key" footer={null} onCancel={() => setEnterKey(false)} destroyOnHidden>
        <Typography.Paragraph>Use this on a new server, or for a backup made with an earlier key. It becomes the key for new backups too.</Typography.Paragraph>
        <Form layout="vertical" requiredMark={false} onFinish={(v) => { setEnterKey(false); setAsk({ title: "Use this recovery key", okText: "Use key", run: async (p) => { await api("/api/backups/key", { method: "POST", json: { action: "enter", key: v.key, ...p } }); message.success("Recovery key is in use"); await refresh(); } }); }}>
          <Form.Item name="key" label="Recovery key" rules={[{ required: true, message: "Enter the key" }]}><Input.TextArea autoSize={{ minRows: 2 }} className="mono" autoComplete="off" spellCheck={false} /></Form.Item>
          <Button type="primary" htmlType="submit">Continue</Button>
        </Form>
      </Modal>
    </Space>
  );
}
