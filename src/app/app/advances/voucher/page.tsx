"use client";

import { App, Button, Card, Col, DatePicker, Empty, Form, Input, Result, Row, Segmented, Select, Space, Table, Tag, Typography } from "antd";
import { DownloadOutlined, SaveOutlined } from "@ant-design/icons";
import type dayjs from "dayjs";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, downloadUrl, formatMoney, useApi, useMe } from "@/lib/client";

interface Row { id: string; referenceNo: string; payee: string; vendorNo: string; amount: number; currency: string; programDetails: string; stage: "ready" | "paid"; stageLabel: string; project: { id: string; code: string; name: string } | null }
interface Codes { drGl?: string; drProject?: string; bank?: string; crGl?: string; crProject?: string }
interface Resp { rows: Row[]; codes: Codes; total: number }
interface Header extends Codes { title?: string; parking?: string; paymentRun?: string }
type Stage = "ready" | "paid" | "all";

const SIGNATURES = ["Compiled by", "Passed for payment by", "Certified correct / authorised by (under 5,000)", "Authorised by (5,000 and above)"];

/**
 * Payment voucher (Finance): the advances to be paid for a project or programme, with the SAP appropriation codes,
 * in the layout of the Agency's voucher sheet. Tick the lines to include, fill the header and download it as Excel.
 */
export default function PaymentVoucherPage() {
  const { message } = App.useApp();
  const { data: me } = useMe();
  const [projectId, setProjectId] = useState<string | undefined>();
  const [stage, setStage] = useState<Stage>("ready");
  const [range, setRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null] | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [form] = Form.useForm<Header>();
  const h = (Form.useWatch([], form) || {}) as Header;
  const { data: projects } = useApi<{ id: string; code: string; name: string }[]>("/api/projects?all=1");
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (projectId) p.set("projectId", projectId);
    p.set("stage", stage);
    if (range?.[0]) p.set("from", range[0].format("YYYY-MM-DD"));
    if (range?.[1]) p.set("to", range[1].format("YYYY-MM-DD"));
    return p.toString();
  }, [projectId, stage, range]);
  const { data, error, isLoading } = useApi<Resp>(`/api/reports/payment-voucher?${qs}`);
  const currency = me?.org.settings.currency || "USD";
  const project = projects?.find((p) => p.id === projectId);
  const rows = data?.rows || [];
  // choosing a project starts the header from its name and the codes Finance kept for it
  const codesKey = JSON.stringify(data?.codes || {});
  const projectName = project?.name || "";
  useEffect(() => {
    const c = JSON.parse(codesKey) as Codes;
    form.setFieldsValue({ title: projectName, drGl: c.drGl || "", drProject: c.drProject || "", bank: c.bank || "", crGl: c.crGl || "", crProject: c.crProject || "" });
  }, [form, projectId, projectName, codesKey]);
  const chosen = rows.filter((r) => !excluded.includes(r.id));
  const total = chosen.reduce((s, r) => s + r.amount, 0);

  if ((error as { status?: number } | undefined)?.status === 403) return <Result status="403" title="Payment vouchers are for Finance" subTitle="This report is open to Finance staff and to managers and above." extra={<Link href="/app/advances"><Button>Back to the advances ledger</Button></Link>} />;

  const download = () => {
    if (!chosen.length) return message.warning("Tick at least one line");
    const p = new URLSearchParams(qs);
    p.set("format", "xlsx");
    if (excluded.length) p.set("ids", chosen.map((r) => r.id).join(","));
    for (const [k, v] of Object.entries(h)) if (v) p.set(k, String(v));
    downloadUrl(`/api/reports/payment-voucher?${p.toString()}`);
  };
  const keepCodes = async () => {
    if (!projectId) return message.warning("Choose a project first");
    try { await api("/api/reports/payment-voucher", { method: "POST", json: { projectId, codes: { drGl: h.drGl, drProject: h.drProject, bank: h.bank, crGl: h.crGl, crProject: h.crProject } } }); message.success(`Codes kept for ${project?.code}. The next voucher for this project starts with them.`); } catch (e) { message.error((e as Error).message); }
  };
  const code = (v?: string) => v ? <span className="mono">{v}</span> : <span className="muted">–</span>;

  return (
    <div>
      <div className="page-header">
        <div className="page-head-left">
          <div className="title-row"><Typography.Title level={3} className="page-title">Payment voucher</Typography.Title></div>
          <div className="muted">Advances to be paid for a project or programme, with the SAP appropriation codes. Tick the lines to include, complete the header and download the voucher as Excel in the Agency&apos;s layout.</div>
        </div>
        <Space wrap>
          <Link href="/app/advances"><Button>Advances ledger</Button></Link>
          <Button type="primary" icon={<DownloadOutlined />} onClick={download} disabled={!chosen.length}>Download voucher (Excel)</Button>
        </Space>
      </div>

      <Card size="small" style={{ marginBottom: 12 }}>
        <Space wrap>
          <Select allowClear showSearch optionFilterProp="label" placeholder="Project / programme" style={{ width: 340 }} value={projectId} onChange={(v) => { setProjectId(v); setExcluded([]); }} options={(projects || []).map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} />
          <Segmented value={stage} onChange={(v) => { setStage(v as Stage); setExcluded([]); }} options={[{ value: "ready", label: "Awaiting disbursement" }, { value: "paid", label: "Disbursed" }, { value: "all", label: "Both" }]} />
          <DatePicker.RangePicker value={range} onChange={(v) => { setRange(v); setExcluded([]); }} placeholder={["Submitted from", "to"]} />
        </Space>
      </Card>

      <Card size="small" title="Voucher header and appropriation codes" style={{ marginBottom: 12 }} extra={<Button size="small" icon={<SaveOutlined />} onClick={keepCodes} disabled={!projectId}>Keep these codes for this project</Button>}>
        <Form form={form} layout="vertical">
          <Row gutter={12}>
            <Col xs={24} md={12}><Form.Item name="title" label="Voucher title" style={{ marginBottom: 8 }}><Input placeholder="e.g. MICS DATA COLLECTION PHASE 2 (20 NOV TO 20 DEC) - HEAD OFFICE" maxLength={200} /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="parking" label="SAP parking reference" style={{ marginBottom: 8 }}><Input maxLength={60} /></Form.Item></Col>
            <Col xs={12} md={6}><Form.Item name="paymentRun" label="SAP payment run" style={{ marginBottom: 8 }}><Input maxLength={60} /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="drGl" label="Dr G/L" style={{ marginBottom: 0 }}><Input className="mono" placeholder="6228100002" maxLength={40} /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="drProject" label="Dr Project" style={{ marginBottom: 0 }}><Input className="mono" placeholder="Z24P3SP100" maxLength={40} /></Form.Item></Col>
            <Col xs={24} md={8}><Form.Item name="bank" label="Name of bank / cash account" style={{ marginBottom: 0 }}><Input placeholder="UNICEF ZB BANK" maxLength={120} /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="crGl" label="Cr bank / cash GL" style={{ marginBottom: 0 }}><Input className="mono" placeholder="CASH" maxLength={40} /></Form.Item></Col>
            <Col xs={12} md={4}><Form.Item name="crProject" label="Cr Project" style={{ marginBottom: 0 }}><Input className="mono" placeholder="Z24P3SP100" maxLength={40} /></Form.Item></Col>
          </Row>
        </Form>
      </Card>

      <Table<Row> rowKey="id" size="small" loading={isLoading && !data} dataSource={rows} pagination={false} scroll={{ x: 1350 }}
        rowSelection={{ selectedRowKeys: chosen.map((r) => r.id), onChange: (keys) => setExcluded(rows.filter((r) => !keys.includes(r.id)).map((r) => r.id)) }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={stage === "ready" ? "No advances are waiting for disbursement with these filters. An advance appears here once it has been approved and only Finance's payment step remains." : "No advances match these filters."} /> }}
        columns={[
          { title: "No.", width: 55, render: (_, r) => { const i = chosen.findIndex((x) => x.id === r.id); return i >= 0 ? i + 1 : <span className="muted">–</span>; } },
          { title: "Vendor No", dataIndex: "vendorNo", width: 100, render: (v) => code(v) },
          { title: "Payee", dataIndex: "payee", width: 190 },
          { title: "Amount", dataIndex: "amount", width: 110, align: "right", render: (v) => <span className="mono">{formatMoney(v, currency)}</span> },
          { title: "Program details", dataIndex: "programDetails", width: 200 },
          { title: "Dr G/L", width: 100, render: () => code(h.drGl) },
          { title: "Dr Project", width: 100, render: () => code(h.drProject) },
          { title: "Bank / cash account", width: 150, render: () => h.bank || <span className="muted">–</span> },
          { title: "Cr GL", width: 80, render: () => code(h.crGl) },
          { title: "Cr Project", width: 100, render: () => code(h.crProject) },
          { title: "Advance", width: 140, render: (_, r) => <span><Link href={`/app/requests/${r.id}`}><span className="mono">{r.referenceNo}</span></Link><div><Tag color={r.stage === "paid" ? "green" : "gold"} style={{ fontSize: 11 }}>{r.stageLabel}</Tag></div></span> },
        ]}
        summary={() => rows.length ? (
          <Table.Summary fixed>
            <Table.Summary.Row>
              <Table.Summary.Cell index={0} colSpan={4}><b>TOTAL</b> <span className="muted">({chosen.length} of {rows.length} line{rows.length === 1 ? "" : "s"})</span></Table.Summary.Cell>
              <Table.Summary.Cell index={4} align="right"><b className="mono">{formatMoney(total, currency)}</b></Table.Summary.Cell>
              <Table.Summary.Cell index={5} colSpan={7} />
            </Table.Summary.Row>
          </Table.Summary>
        ) : null} />

      {rows.length > 0 && (
        <Card size="small" style={{ marginTop: 12 }}>
          <Row gutter={[24, 12]}>
            {SIGNATURES.map((s) => <Col xs={24} md={12} key={s}><div className="muted" style={{ fontSize: 12 }}>{s}</div><div style={{ borderBottom: "1px dotted #98a2b3", height: 26 }} /></Col>)}
          </Row>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "12px 0 0" }}>The signature blocks are printed on the Excel voucher for signing. Vendor numbers come from the officer&apos;s most recent claim form; a blank one can be typed into the Excel file.</Typography.Paragraph>
        </Card>
      )}
    </div>
  );
}
