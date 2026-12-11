import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Input, Modal, Progress, Space, Table, Tag, Typography, Upload, message } from "antd";
import type { UploadFile } from "antd/es/upload/interface";
import { CloudUploadOutlined } from "@ant-design/icons";
import { api, errorMessage } from "../api";
import { useAuth } from "../auth/AuthContext";
import type { IndustryCategory, IndustryOptions } from "../pages/industry-types";

interface Batch { id: string; status: string; total: number; completed: number; failed: number; duplicates: number; pending: number; importedRows: number; createdAt: string;
  files?: { id: number; name: string; status: string; rows: number; errors: number; message: string | null }[];
  samples?: { keyword: string; categoryPath: string; level1: string | null; level2: string | null; level3: string | null; status: string }[] }
const statuses: Record<string, string> = { PREVIEW: "待确认", QUEUED: "排队中", PROCESSING: "导入中", COMPLETED: "已完成", FAILED: "失败", DUPLICATE: "重复已跳过" };
const statusTag = (v: string) => <Tag color={v === "FAILED" ? "error" : v === "COMPLETED" ? "success" : "blue"}>{statuses[v] || v}</Tag>;
export function IndustryImportPanel() {
  const { user } = useAuth(), queryClient = useQueryClient();
  const [files, setFiles] = useState<UploadFile[]>([]), [previews, setPreviews] = useState<Batch[]>([]), [busy, setBusy] = useState(false), [progress, setProgress] = useState(0);
  const [selectedBatch, setSelectedBatch] = useState<string>(), [errorsOnly, setErrorsOnly] = useState(false), [mappingOpen, setMappingOpen] = useState(false), [mapping, setMapping] = useState<IndustryCategory | null>(null), [mappingSearch, setMappingSearch] = useState("");
  const batches = useQuery({ queryKey: ["industryImports"], queryFn: async () => (await api.get<Batch[]>("/industry-trends/imports")).data,
    refetchInterval: q => q.state.data?.some(b => ["QUEUED", "PROCESSING"].includes(b.status)) ? 2500 : false });
  const batch = useQuery({ queryKey: ["industryImport", selectedBatch, errorsOnly], queryFn: async () => (await api.get<Batch>(`/industry-trends/imports/${selectedBatch}`, { params: { errorsOnly } })).data,
    enabled: Boolean(selectedBatch), refetchInterval: q => ["QUEUED", "PROCESSING"].includes(q.state.data?.status || "") ? 2500 : false });
  const options = useQuery({ queryKey: ["industryOptions"], queryFn: async () => (await api.get<IndustryOptions>("/industry-trends/options")).data });
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN";
  useEffect(() => {
    if (["COMPLETED", "FAILED"].includes(batch.data?.status || "")) {
      void queryClient.invalidateQueries({ queryKey: ["industryOptions"] });
      void queryClient.invalidateQueries({ queryKey: ["industryKeywords"] });
      void queryClient.invalidateQueries({ queryKey: ["industryOpportunities"] });
      void queryClient.invalidateQueries({ queryKey: ["industryImports"] });
    }
  }, [batch.data?.status, queryClient]);
  async function preview() {
    const source = files.flatMap(f => f.originFileObj ? [f.originFileObj] : []);
    if (!source.length) return;
    setBusy(true); setProgress(0); setPreviews([]);
    try {
      for (let start = 0; start < source.length; start += 200) {
        const data = new FormData(); source.slice(start, start + 200).forEach(f => data.append("files", f));
        const result = (await api.post<Batch>("/industry-trends/imports/preview", data, { timeout: 720000 })).data;
        setPreviews(previous => [...previous, result]); setProgress(Math.round(Math.min(source.length, start + 200) / source.length * 100));
      }
      message.success("解析完成，请核对类目拆分后确认导入。");
    } catch (e) { message.error(errorMessage(e)); }
    finally { setBusy(false); void batches.refetch(); }
  }
  async function confirm() {
    setBusy(true);
    try {
      for (const p of previews.filter(p => p.status === "PREVIEW")) {
        await api.post(`/industry-trends/imports/${p.id}/confirm`);
        setPreviews(current => current.map(b => b.id === p.id ? { ...b, status: "QUEUED" } : b)); setSelectedBatch(p.id);
      }
      message.success("已提交后台导入，可以离开此页面。"); void batches.refetch();
    } catch (e) { message.error(errorMessage(e)); }
    finally { setBusy(false); }
  }
  async function saveMapping() {
    if (!mapping) return;
    try { await api.post("/industry-trends/categories/map", mapping); setMapping(null); await queryClient.invalidateQueries({ queryKey: ["industryOptions"] });
      void queryClient.invalidateQueries({ queryKey: ["industryKeywords"] }); void queryClient.invalidateQueries({ queryKey: ["industryOpportunities"] }); message.success("类目已更新，历史数据随映射同步显示。"); }
    catch (e) { message.error(errorMessage(e)); }
  }
  return <div className="page-stack">
    <div className="page-heading-row"><div><Typography.Title level={2}>行业趋势数据导入</Typography.Title><Typography.Text type="secondary">上传店透视关键词解析表，保留六项指标、原始行业类目和每日记录。</Typography.Text></div>{isAdmin && <Button onClick={() => setMappingOpen(true)}>类目映射管理（待确认 {options.data?.categories.filter(c => c.status === "PENDING").length ?? 0}）</Button>}</div>
    {[batches.error, batch.error, options.error].filter(Boolean).map((error, i) => <Alert key={i} type="error" title="读取数据失败" description={errorMessage(error)} />)}
    <Card className="upload-card"><Upload.Dragger accept=".xlsx" multiple directory disabled={busy} fileList={files} showUploadList={false} beforeUpload={() => false} onChange={({ fileList }) => setFiles(fileList.filter(f => !f.name.startsWith("~$")))}>
      <p><CloudUploadOutlined style={{ fontSize: 32, color: "#315efb" }} /></p><p>点击选择整个文件夹，或拖入关键词 Excel 文件</p><p>单文件最大 10 MB；超过 200 份自动分批解析。</p>
    </Upload.Dragger><div className="upload-actions"><Typography.Text>已选择 {files.length.toLocaleString()} 份文件</Typography.Text><Space><Upload accept=".xlsx" multiple disabled={busy} fileList={files} showUploadList={false} beforeUpload={() => false} onChange={({ fileList }) => setFiles(fileList.filter(f => !f.name.startsWith("~$")))}><Button disabled={busy}>选择 Excel 文件</Button></Upload><Button disabled={busy} onClick={() => { setFiles([]); setPreviews([]); }}>清空</Button><Button type="primary" loading={busy} disabled={!files.length} onClick={() => void preview()}>解析并预览</Button></Space></div>{busy && <Progress percent={progress} />}</Card>
    {previews.length > 0 && <Card title="类目拆分与导入预览" className="table-card">
      <Alert type="info" showIcon title={`已解析 ${previews.reduce((s, b) => s + b.total, 0)} 份文件，异常 ${previews.reduce((s, b) => s + b.failed, 0)} 份，已导入的重复文件 ${previews.reduce((s, b) => s + b.duplicates, 0)} 份`} description="每个文件独立校验并原子导入；存在异常的文件不会部分写入。同词、同类目、同日期数值不一致时整份文件拒绝导入。未识别类目保留原文并进入待确认列表。" />
      <Table size="small" rowKey="id" dataSource={previews} pagination={{ pageSize: 10 }} columns={[{ title: "批次", dataIndex: "id" }, { title: "文件数", dataIndex: "total" }, { title: "异常", dataIndex: "failed" }, { title: "重复", dataIndex: "duplicates" }, { title: "状态", dataIndex: "status", render: statusTag }, { title: "操作", render: (_, b) => <Button onClick={() => { setSelectedBatch(b.id); setErrorsOnly(false); }}>查看文件</Button> }]} />
      <Table size="small" rowKey={(_, i) => String(i)} dataSource={previews.flatMap(p => p.samples ?? []).slice(0, 20)} pagination={false} scroll={{ x: 900 }} columns={[
        { title: "关键词", dataIndex: "keyword" }, { title: "原始行业类目", dataIndex: "categoryPath" }, { title: "一级类目", dataIndex: "level1" }, { title: "二级类目", dataIndex: "level2" }, { title: "三级类目", dataIndex: "level3", render: v => v || "无三级类目" }, { title: "映射", dataIndex: "status", render: v => v === "MAPPED" ? <Tag color="success">已识别</Tag> : <Tag color="warning">待确认</Tag> },
      ]} /><div className="upload-actions"><Typography.Text type="secondary">源表无三级时保持为空，名称中的斜杠完整保留。</Typography.Text><Button type="primary" loading={busy} disabled={!previews.some(p => p.status === "PREVIEW" && p.pending > 0)} onClick={() => void confirm()}>确认导入有效文件</Button></div>
    </Card>}
    <Card title="最近行业趋势导入批次" className="table-card" extra={<Button onClick={() => void batches.refetch()}>刷新</Button>}><Table<Batch> size="small" rowKey="id" loading={batches.isLoading} dataSource={batches.data ?? []} pagination={{ pageSize: 10 }} scroll={{ x: 900 }} columns={[
      { title: "时间", dataIndex: "createdAt", render: v => new Date(v).toLocaleString("zh-CN") }, { title: "文件数", dataIndex: "total" }, { title: "已完成", dataIndex: "completed" }, { title: "重复", dataIndex: "duplicates" }, { title: "失败", dataIndex: "failed" }, { title: "入库记录", dataIndex: "importedRows", render: (v: number) => v.toLocaleString() }, { title: "状态", dataIndex: "status", render: statusTag },
      { title: "操作", render: (_, b) => <Space><Button onClick={() => { setSelectedBatch(b.id); setErrorsOnly(false); }}>查看</Button>{b.status === "PREVIEW" && <Button onClick={() => { void api.post(`/industry-trends/imports/${b.id}/confirm`).then(() => batches.refetch()).catch(e => message.error(errorMessage(e))); }}>确认</Button>}{b.status === "FAILED" && <Button onClick={() => { void api.post(`/industry-trends/imports/${b.id}/retry`).then(() => batches.refetch()).catch(e => message.error(errorMessage(e))); }}>重试失败文件</Button>}</Space> },
    ]} /></Card>
    {batch.data && <Card title="批次详情" extra={<CheckboxFilter value={errorsOnly} onChange={setErrorsOnly} />} className="table-card"><Space wrap>{statusTag(batch.data.status)}<span>完成 {batch.data.completed} / {batch.data.total} · 失败 {batch.data.failed} · 重复 {batch.data.duplicates}</span></Space><Progress percent={batch.data.total ? Math.round((batch.data.completed + batch.data.failed + batch.data.duplicates) / batch.data.total * 100) : 0} status={batch.data.failed ? "exception" : undefined} /><Typography.Text type="secondary">显示前 200 份文件；可切换到异常文件查看原因。</Typography.Text><Table size="small" rowKey="id" dataSource={batch.data.files} pagination={{ pageSize: 20 }} scroll={{ x: 900 }} columns={[{ title: "文件", dataIndex: "name" }, { title: "记录数", dataIndex: "rows" }, { title: "状态", dataIndex: "status", render: statusTag }, { title: "校验结果", dataIndex: "message", render: v => v || "—" }]} /></Card>}
    <Modal title="行业类目映射" open={mappingOpen} onCancel={() => setMappingOpen(false)} footer={null} width={1000}><Input.Search placeholder="搜索类目" allowClear onSearch={setMappingSearch} /><Table<IndustryCategory> size="small" rowKey="path" pagination={{ pageSize: 10 }} dataSource={(options.data?.categories ?? []).filter(c => !mappingSearch || c.path.includes(mappingSearch)).sort((a, b) => Number(b.status === "PENDING") - Number(a.status === "PENDING"))} columns={[{ title: "原始类目", dataIndex: "path" }, { title: "一级", dataIndex: "level1" }, { title: "二级", dataIndex: "level2" }, { title: "三级", dataIndex: "level3" }, { title: "状态", dataIndex: "status", render: v => v === "PENDING" ? "待确认" : "已映射" }, { title: "操作", render: (_, c) => <Button onClick={() => setMapping({ ...c })}>修改</Button> }]} /></Modal>
    <Modal title="修正类目拆分" open={Boolean(mapping)} onCancel={() => setMapping(null)} onOk={() => void saveMapping()}><Typography.Paragraph>{mapping?.path}</Typography.Paragraph>{(["level1", "level2", "level3"] as const).map((k, i) => <label className="industry-mapping-field" key={k}>{["一级类目（必填）", "二级类目", "三级类目"][i]}<Input value={mapping?.[k] || ""} maxLength={255} onChange={e => setMapping(m => m ? { ...m, [k]: e.target.value } : m)} /></label>)}</Modal>
  </div>;
}
function CheckboxFilter({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) { return <Button type={value ? "primary" : "default"} onClick={() => onChange(!value)}>{value ? "显示全部文件" : "只看异常文件"}</Button>; }
