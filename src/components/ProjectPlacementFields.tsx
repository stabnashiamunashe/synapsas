"use client";

import { Alert, App, Button, Card, Col, Form, Select, Typography } from "antd";
import Link from "next/link";
import { api, useApi, useMe } from "@/lib/client";
import { DEFAULT_FUND_CENTRES, fundCentresOf } from "@/lib/fundCentres";

interface Structure { id: string; name: string; code?: string | null; kind: string; problem: string | null }

/** The divisions of the organisation structure (top level), for placing a project. */
export function useDivisions() {
  const { data } = useApi<Structure[]>("/api/departments");
  return (data || []).filter((d) => d.kind === "DIVISION" && !d.problem);
}

/**
 * The two fields every project or survey must carry: its fund centre and its division. Used inside the create and
 * edit forms (field names `fundCentre` and `departmentId`).
 */
export function ProjectPlacementFields() {
  const { data: me } = useMe();
  const divisions = useDivisions();
  const centres = fundCentresOf(me?.org.settings);
  return (
    <>
      <Col span={12}>
        <Form.Item name="fundCentre" label="Fund centre" rules={[{ required: true, message: "Select the fund centre" }]}>
          <Select placeholder="Select fund centre" options={centres.map((c) => ({ value: c, label: c }))} />
        </Form.Item>
      </Col>
      <Col span={12}>
        <Form.Item name="departmentId" label="Division" rules={[{ required: true, message: "Select the division" }]}
          extra={divisions.length ? undefined : <span>No divisions yet. Add them under <Link href="/app/departments">Organisation structure</Link>.</span>}>
          <Select showSearch optionFilterProp="label" placeholder="Select division" options={divisions.map((d) => ({ value: d.id, label: d.code ? `${d.name} (${d.code})` : d.name }))} />
        </Form.Item>
      </Col>
    </>
  );
}

/** Settings card: the list of fund centres projects and surveys choose from. */
export function FundCentresCard() {
  const { message } = App.useApp();
  const { data: me, mutate } = useMe();
  const [form] = Form.useForm();
  if (!me) return null;
  const save = async (v: { fundCentres: string[] }) => {
    const list = Array.from(new Set((v.fundCentres || []).map((s) => s.trim()).filter(Boolean)));
    if (!list.length) return message.warning("Keep at least one fund centre");
    try { await api("/api/org", { method: "PATCH", json: { settings: { fundCentres: list } } }); message.success("Fund centres saved"); mutate(); } catch (e) { message.error((e as Error).message); }
  };
  return (
    <Card title="Fund centres">
      <Typography.Paragraph type="secondary">Every project or survey is placed under one fund centre and one division. Type a name and press Enter to add a fund centre; remove one with its ×. Projects already using a removed fund centre keep it until they are edited.</Typography.Paragraph>
      <Form form={form} layout="vertical" onFinish={save} initialValues={{ fundCentres: fundCentresOf(me.org.settings) }}>
        <Form.Item name="fundCentres" label="Fund centres" rules={[{ required: true, message: "Keep at least one fund centre" }]}>
          <Select mode="tags" tokenSeparators={[","]} placeholder="Type a fund centre and press Enter" open={false} suffixIcon={null} />
        </Form.Item>
        <Alert type="info" showIcon style={{ marginBottom: 12 }} title={`The Agency's standard three: ${DEFAULT_FUND_CENTRES.join(", ")}.`} />
        <Button type="primary" htmlType="submit">Save fund centres</Button>
      </Form>
    </Card>
  );
}
