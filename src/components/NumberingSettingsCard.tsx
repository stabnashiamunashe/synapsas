"use client";

import { Alert, App, Button, Card, Col, Form, Input, Row, Select, Space, Tag, Typography } from "antd";
import { api, useMe } from "@/lib/client";
import { DEFAULT_PATTERN, NUMBERING_TOKENS, numberingOf, patternProblem, renderReference } from "@/lib/numberingFormat";

/**
 * Reference numbers for every document: workflow requests, service-desk cases, assets, vehicle trips and notices.
 * One pattern governs them all. It ships with a sensible default and is here to be redefined once the organisation's
 * official numbering sequence is agreed; numbers already issued keep the reference they were given.
 */
export function NumberingSettingsCard() {
  const { message } = App.useApp();
  const { data: me, mutate } = useMe();
  const [form] = Form.useForm();
  const pattern = (Form.useWatch("pattern", form) as string | undefined) ?? "";
  const prefixes = Form.useWatch("prefixes", form) as { asset?: string; trip?: string; notice?: string } | undefined;
  if (!me) return null;
  const current = numberingOf(me.org.settings.numbering);
  const problem = pattern ? patternProblem(pattern) : null;
  const shown = pattern && !problem ? pattern : current.pattern;
  const casePrefix = me.org.settings.cases?.prefix || "ZS";
  const samples: [string, string][] = [
    ["T&S advance", "TSA"], ["Leave", "LV"], ["Memo", "MEMO"], ["Purchase request", "PR"], ["Stores request", "SR"], ["Service-desk case", casePrefix],
    ["Asset", prefixes?.asset || current.prefixes.asset], ["Vehicle trip", prefixes?.trip || current.prefixes.trip], ["Notice", prefixes?.notice || current.prefixes.notice],
  ];
  const save = async (v: { pattern: string; reset: "YEARLY" | "NEVER"; prefixes: { asset: string; trip: string; notice: string } }) => {
    const p = patternProblem(v.pattern);
    if (p) return message.warning(p);
    try {
      await api("/api/org", { method: "PATCH", json: { settings: { numbering: { pattern: v.pattern.trim(), reset: v.reset, prefixes: { asset: v.prefixes.asset.toUpperCase(), trip: v.prefixes.trip.toUpperCase(), notice: v.prefixes.notice.toUpperCase() } } } } });
      message.success("Reference numbering saved. It applies to documents created from now on."); mutate();
    } catch (e) { message.error((e as Error).message); }
  };
  const short = { rules: [{ required: true, pattern: /^[A-Za-z0-9]{1,10}$/, message: "1 to 10 letters or digits" }] };

  return (
    <Card title="Reference numbers">
      <Typography.Paragraph type="secondary">
        Every document carries a reference number: workflow requests (each workflow has its own prefix, set in the workflow designer), service-desk cases, assets, vehicle trips and notices.
        They all follow the pattern below. The default is in use until the organisation&apos;s official numbering sequence is defined; change it here when it is. References already issued are not renumbered.
      </Typography.Paragraph>
      <Form form={form} layout="vertical" onFinish={save} initialValues={{ pattern: current.pattern, reset: current.reset, prefixes: current.prefixes }}>
        <Row gutter={16}>
          <Col xs={24} md={12}>
            <Form.Item name="pattern" label="Pattern" validateStatus={problem ? "error" : undefined} help={problem || undefined}
              extra={<span>Tokens: {NUMBERING_TOKENS.map((t) => <Tag key={t} className="mono" style={{ cursor: "pointer" }} onClick={() => form.setFieldValue("pattern", `${pattern}${t}`)}>{t}</Tag>)} <a onClick={() => form.setFieldValue("pattern", DEFAULT_PATTERN)}>use the default</a></span>}>
              <Input className="mono" placeholder={DEFAULT_PATTERN} maxLength={60} />
            </Form.Item>
          </Col>
          <Col xs={24} md={12}>
            <Form.Item name="reset" label="The running number starts again at 1" extra="Each prefix has its own running number.">
              <Select options={[{ value: "YEARLY", label: "Every calendar year" }, { value: "NEVER", label: "Never (one continuous sequence)" }]} />
            </Form.Item>
          </Col>
          <Col xs={8} md={4}><Form.Item name={["prefixes", "asset"]} label="Asset prefix" {...short}><Input className="mono" maxLength={10} /></Form.Item></Col>
          <Col xs={8} md={4}><Form.Item name={["prefixes", "trip"]} label="Vehicle trip prefix" {...short}><Input className="mono" maxLength={10} /></Form.Item></Col>
          <Col xs={8} md={4}><Form.Item name={["prefixes", "notice"]} label="Notice prefix" {...short}><Input className="mono" maxLength={10} /></Form.Item></Col>
          <Col xs={24} md={12}>
            <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>The first number of each kind would read:</div>
            <Space wrap size={[6, 6]}>{samples.map(([label, prefix]) => <Tag key={label}><span className="muted">{label}</span> <b className="mono">{renderReference(shown, prefix, 1)}</b></Tag>)}</Space>
          </Col>
        </Row>
        {pattern && !problem && pattern !== current.pattern && <Alert type="info" showIcon style={{ margin: "12px 0" }} title="Changing the pattern affects new documents only. Each prefix continues after the highest number already issued in the new format, so no reference is ever repeated." />}
        <Button type="primary" htmlType="submit" style={{ marginTop: 12 }}>Save numbering</Button>
      </Form>
    </Card>
  );
}
