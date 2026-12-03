import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Progress, Space, Table, Tag, Typography, Upload, message } from "antd";
import { CheckCircleOutlined, CloudUploadOutlined, FileExcelOutlined, ReloadOutlined } from "@ant-design/icons";
import type { UploadFile } from "antd/es/upload/interface";
import dayjs from "dayjs";
import { api, errorMessage } from "../api";

type Metric = { raw: string | null; min: number | null; max: number | null; median: number | null };
interface PreviewFile {
  id: string;
  originalName: string;
  status: string;
  sheetName: string | null;
  weekStart: string | null;
  weekEnd: string | null;
  categoryName: string | null;
  scopeCount: number;
  rowCount: number;
  validRows: number;
  duplicateRows: number;
  errorCount: number;
  parseError: string | null;
  errors?: Array<{ row: number; productId?: string; message: string }>;
}
interface PreviewRow {
  scopeKey: string;
  productId: string;
  productName: string;
  categoryName: string;
  weekStart: string;
  weekEnd: string;
  rank: number | null;
  productPriceBand: string | null;
  dealAmount: Metric;
  clickPeople: Metric;
  orderCount: Metric;
}
interface PreviewResult {
  batchId: string;
  status: string;
  totalFiles: number;
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  errorRows: number;
  duplicateFiles: number;
  files: PreviewFile[];
  previewRows: PreviewRow[];
}
interface ImportBatch {
  id: string;
  status: string;
  totalFiles: number;
  totalRows: number;
  importedRows: number;
  duplicateRows: number;
  errorRows: number;
  newProducts: number;
  createdHistories: number;
  updatedHistories: number;
  createdAt: string;
  completedAt: string | null;
  errorSummary: string | null;
  files: Array<{
    id: string;
    originalName: string;
    status: string;
    rowCount: number;
    importedCount: number;
    errorCount: number;
    errorsJson?: string | null;
  }>;
}

const statusMap: Record<string, { label: string; color: string }> = {
  PREVIEW: { label: "待确认", color: "blue" },
  QUEUED: { label: "排队中", color: "processing" },
  PROCESSING: { label: "导入中", color: "processing" },
  COMPLETED: { label: "已完成", color: "success" },
  FAILED: { label: "失败", color: "error" },
  DUPLICATE: { label: "重复文件", color: "default" },
};

function StatusTag({ status }: { status: string }) {
  const item = statusMap[status] ?? { label: status, color: "default" };
  return <Tag color={item.color}>{item.label}</Tag>;
}

function formatNumber(value: number | null) {
  return value === null ? "—" : value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
}

function previewMetric(metric: Metric) {
  return (
    <div className="metric-summary" title={metric.raw ?? undefined}>
      <span>最小：{formatNumber(metric.min)}</span>
      <span>最大：{formatNumber(metric.max)}</span>
      <strong>中值：{formatNumber(metric.median)}</strong>
    </div>
  );
}

function duplicateCount(value: string | null | undefined) {
  try {
    const parsed = value ? JSON.parse(value) : null;
    return Number.isInteger(parsed?.duplicateRows) ? parsed.duplicateRows : 0;
  } catch {
    return 0;
  }
}

export function DouyinImportPanel() {
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [batchId, setBatchId] = useState<string>();
  const [uploading, setUploading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();

  function updateFiles(next: UploadFile[]) {
    setFileList(next.filter((file) => !file.name.startsWith("~$") && /\.xlsx$/i.test(file.name)));
    setPreview(null);
    setBatchId(undefined);
  }

  const batchesQuery = useQuery({
    queryKey: ["imports", "DOUYIN_SHORT_VIDEO_BOARD"],
    queryFn: async () => (await api.get<ImportBatch[]>("/imports?kind=DOUYIN_SHORT_VIDEO_BOARD")).data,
  });
  const batchQuery = useQuery({
    queryKey: ["importBatch", batchId],
    queryFn: async () => (await api.get<ImportBatch>(`/imports/${batchId}`)).data,
    enabled: Boolean(batchId),
    refetchInterval: (query) => ["QUEUED", "PROCESSING"].includes(query.state.data?.status ?? "") ? 1500 : false,
  });

  useEffect(() => {
    if (batchQuery.data?.status === "COMPLETED" || batchQuery.data?.status === "FAILED") {
      void queryClient.invalidateQueries({ queryKey: ["imports", "DOUYIN_SHORT_VIDEO_BOARD"] });
      void queryClient.invalidateQueries({ queryKey: ["douyin-products"] });
      void queryClient.invalidateQueries({ queryKey: ["douyin-team-favorites"] });
      void queryClient.invalidateQueries({ queryKey: ["douyin-categories"] });
      void queryClient.invalidateQueries({ queryKey: ["douyinCategoriesOverview"] });
      void queryClient.invalidateQueries({ queryKey: ["douyin-periods"] });
    }
  }, [batchQuery.data?.status, queryClient]);

  async function createPreview() {
    const files = fileList.map((file) => file.originFileObj).filter(Boolean) as File[];
    if (!files.length) {
      message.warning("请先选择抖音短视频榜 Excel 文件。");
      return;
    }
    if (files.length > 400) {
      message.warning("单批最多上传 400 个 Excel 文件，请分批上传。");
      return;
    }
    setUploading(true);
    const formData = new FormData();
    files.forEach((file) => formData.append("files", file));
    try {
      const result = (await api.post<PreviewResult>("/imports/preview?kind=DOUYIN_SHORT_VIDEO_BOARD", formData, { timeout: 720_000 })).data;
      setPreview(result);
      setBatchId(result.batchId);
      message.success(`解析完成：${result.validRows.toLocaleString()} 行去重后有效数据`);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setUploading(false);
    }
  }

  async function confirmImport() {
    if (!preview) return;
    setConfirming(true);
    try {
      await api.post(`/imports/${preview.batchId}/confirm`);
      message.success("抖音短视频榜导入任务已提交，正在后台处理。");
      void batchQuery.refetch();
      void queryClient.invalidateQueries({ queryKey: ["imports", "DOUYIN_SHORT_VIDEO_BOARD"] });
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setConfirming(false);
    }
  }

  const currentBatch = batchQuery.data;
  const previewErrors = preview?.files.flatMap((file) => (file.errors ?? []).map((error) => ({ ...error, fileName: file.originalName }))) ?? [];
  const batchErrors = (currentBatch?.files ?? []).flatMap((file) => {
    try {
      const parsed = file.errorsJson ? JSON.parse(file.errorsJson) : null;
      const errors = Array.isArray(parsed) ? parsed : parsed?.errors ?? [];
      return errors.map((error: { row: number; productId?: string; message: string }) => ({ ...error, fileName: file.originalName }));
    } catch {
      return [];
    }
  });
  const fileParseErrors = (currentBatch?.files ?? []).flatMap((file) => {
    try {
      const parsed = JSON.parse(file.errorsJson ?? "null");
      return parsed?.parseError ? [`${file.originalName}：${parsed.parseError}`] : [];
    } catch { return []; }
  });

  const fileColumns = [
    { title: "文件名", dataIndex: "originalName", key: "name", ellipsis: true },
    { title: "统计周期", key: "period", width: 190, render: (_: unknown, row: PreviewFile) => row.weekStart && row.weekEnd ? `${row.weekStart} ～ ${row.weekEnd}` : "—" },
    { title: "类目路径", dataIndex: "categoryName", key: "category", ellipsis: true },
    { title: "榜单范围", dataIndex: "scopeCount", key: "scope", width: 95 },
    { title: "读取行数", dataIndex: "rowCount", key: "rows", width: 90 },
    { title: "有效行", dataIndex: "validRows", key: "valid", width: 90 },
    { title: "批次重复", dataIndex: "duplicateRows", key: "duplicate", width: 90, render: (value: number) => value ? <Typography.Text type="warning">{value}</Typography.Text> : 0 },
    { title: "异常行", dataIndex: "errorCount", key: "errors", width: 80, render: (value: number) => value ? <Typography.Text type="danger">{value}</Typography.Text> : 0 },
    { title: "状态", dataIndex: "status", key: "status", width: 100, render: (value: string) => <StatusTag status={value} /> },
  ];
  const previewColumns = [
    { title: "商品ID", dataIndex: "productId", key: "id", width: 150 },
    { title: "商品名称", dataIndex: "productName", key: "name", ellipsis: true },
    { title: "统计周期", key: "period", width: 190, render: (_: unknown, row: PreviewRow) => `${row.weekStart} ～ ${row.weekEnd}` },
    { title: "类目路径", dataIndex: "categoryName", key: "category", width: 220, ellipsis: true },
    { title: "排名", dataIndex: "rank", key: "rank", width: 70 },
    { title: "商品价格带", dataIndex: "productPriceBand", key: "price", width: 120 },
    { title: "成交金额（最小/最大/中值）", key: "amount", width: 180, render: (_: unknown, row: PreviewRow) => previewMetric(row.dealAmount) },
    { title: "商品点击人数", key: "click", width: 170, render: (_: unknown, row: PreviewRow) => previewMetric(row.clickPeople) },
    { title: "成交订单数", key: "orders", width: 170, render: (_: unknown, row: PreviewRow) => previewMetric(row.orderCount) },
  ];

  return (
    <div className="page-stack">
      <div className="page-heading-row">
        <div>
          <div className="eyebrow">DOUYIN DATA INGESTION</div>
          <Typography.Title level={2}>抖音短视频榜导入</Typography.Title>
          <Typography.Text type="secondary">上传抖音导出的市场商品短视频榜 Excel。视频、达人字段按当前需求忽略，仅沉淀商品、周榜单和交易指标。</Typography.Text>
        </div>
        <Button icon={<ReloadOutlined />} onClick={() => void batchesQuery.refetch()}>刷新记录</Button>
      </div>

      <Card className="upload-card" bordered={false}>
        <div className="section-heading">
          <div>
            <Typography.Title level={4}>上传短视频榜文件</Typography.Title>
            <Typography.Text type="secondary">支持同时上传多个周周期文件，单文件最大 50 MB，单批最多 400 份。</Typography.Text>
          </div>
          <Tag color="blue">Excel .xlsx</Tag>
        </div>
        <Upload.Dragger
          accept=".xlsx"
          multiple
          disabled={uploading || confirming}
          fileList={fileList}
          beforeUpload={() => false}
          onChange={({ fileList: next }) => updateFiles(next)}
          onRemove={(file) => {
            updateFiles(fileList.filter((item) => item.uid !== file.uid));
            return true;
          }}
        >
          <p className="upload-drag-icon"><CloudUploadOutlined /></p>
          <p className="ant-upload-text">点击选择文件，或将抖音短视频榜 Excel 拖拽到这里</p>
          <p className="ant-upload-hint">支持多选 Excel；批量导入整个目录请点击“选择文件夹”。</p>
        </Upload.Dragger>
        <div className="upload-actions">
          <Typography.Text type="secondary">已选择 {fileList.length} 个文件</Typography.Text>
          <Space>
            <Upload accept=".xlsx" multiple directory showUploadList={false} fileList={fileList} beforeUpload={() => false}
              disabled={uploading || confirming} onChange={({ fileList: next }) => updateFiles(next)}>
              <Button disabled={uploading || confirming}>选择文件夹</Button>
            </Upload>
            <Button disabled={uploading || confirming} onClick={() => updateFiles([])}>清空</Button>
            <Button type="primary" icon={<FileExcelOutlined />} loading={uploading} disabled={!fileList.length} onClick={() => void createPreview()}>解析并预览</Button>
          </Space>
        </div>
      </Card>

      {preview && (
        <Card className="table-card" bordered={false}>
          <div className="section-heading">
            <div>
              <Typography.Title level={4}>导入预览</Typography.Title>
              <Typography.Text type="secondary">批次编号：{preview.batchId}</Typography.Text>
            </div>
            <StatusTag status={currentBatch?.status ?? preview.status} />
          </div>
          <div className="import-summary-grid product-import-summary-grid">
            <div><span>文件数</span><strong>{preview.totalFiles}</strong></div>
            <div><span>读取数据行</span><strong>{preview.totalRows.toLocaleString()}</strong></div>
            <div><span>去重后有效</span><strong>{preview.validRows.toLocaleString()}</strong></div>
            <div><span>批次内重复</span><strong>{preview.duplicateRows.toLocaleString()}</strong></div>
            <div><span>异常行</span><strong className={preview.errorRows ? "text-danger" : ""}>{preview.errorRows.toLocaleString()}</strong></div>
            <div><span>重复文件</span><strong>{preview.duplicateFiles}</strong></div>
          </div>
          <Table rowKey="id" columns={fileColumns} dataSource={preview.files} pagination={false} size="small" scroll={{ x: 1200, y: 300 }} />
          {preview.duplicateRows > 0 && (
            <Alert type="info" showIcon className="section-alert" message={`预览阶段识别 ${preview.duplicateRows} 条重复记录`}
              description="相同商品、统计周期和榜单范围只保留一条；不同类目、品牌类型或筛选范围分别保存。重新导入同周期数据时会更新原历史记录。" />
          )}
          {preview.files.some((file) => file.parseError) && (
            <Alert type="error" showIcon className="section-alert" message="部分文件无法解析"
              description={preview.files.filter((file) => file.parseError).map((file) => `${file.originalName}：${file.parseError}`).join("；")} />
          )}
          {preview.errorRows > 0 && (
            <Alert type="warning" showIcon className="section-alert" message={`发现 ${preview.errorRows} 行异常数据`}
              description="异常行不会写入数据库；其他通过校验的数据仍可正常导入。" />
          )}
          {previewErrors.length > 0 && (
            <Table rowKey={(row) => `${row.fileName}-${row.row}`} size="small" pagination={{ pageSize: 5 }} dataSource={previewErrors}
              columns={[
                { title: "文件", dataIndex: "fileName", key: "file", ellipsis: true },
                { title: "行号", dataIndex: "row", key: "row", width: 70 },
                { title: "商品ID", dataIndex: "productId", key: "id", width: 150 },
                { title: "错误原因", dataIndex: "message", key: "message" },
              ]} />
          )}
          {preview.previewRows.length > 0 && (
            <>
              <div className="subsection-heading">去重后数据样例（最多展示 20 行）</div>
              <Table rowKey={(row) => `${row.scopeKey}-${row.productId}-${row.weekStart}`} columns={previewColumns}
                dataSource={preview.previewRows} pagination={false} size="small" scroll={{ x: 1400 }} />
            </>
          )}
          <div className="upload-actions">
            <div>
              {currentBatch?.status === "QUEUED" || currentBatch?.status === "PROCESSING" ? (
                <Space><Progress type="circle" percent={currentBatch.status === "QUEUED" ? 10 : 65} size={28} showInfo={false} /><Typography.Text>正在后台导入，请勿关闭页面</Typography.Text></Space>
              ) : currentBatch?.status === "COMPLETED" ? (
                <Typography.Text type="success"><CheckCircleOutlined /> 导入完成</Typography.Text>
              ) : (
                <Typography.Text type="secondary">确认后才会写入抖音商品及历史数据。</Typography.Text>
              )}
            </div>
            <Button type="primary" loading={confirming} disabled={!preview.validRows || Boolean(currentBatch && currentBatch.status !== "PREVIEW")}
              onClick={() => void confirmImport()}>确认导入 {preview.validRows.toLocaleString()} 行</Button>
          </div>
          {currentBatch?.status === "COMPLETED" && (
            <Alert type="success" showIcon message="抖音短视频榜导入完成"
              description={`新增商品 ${currentBatch.newProducts} 件，新增历史 ${currentBatch.createdHistories} 条，更新历史 ${currentBatch.updatedHistories} 条，重复 ${currentBatch.duplicateRows} 条，异常 ${currentBatch.errorRows} 行。`} />
          )}
          {currentBatch?.status === "FAILED" && <Alert type="error" showIcon message="导入失败" description={currentBatch.errorSummary || "请查看批次详情或重新上传文件。"} />}
        </Card>
      )}

      <Card className="table-card" bordered={false}>
        <div className="table-heading">
          <div>
            <Typography.Title level={4}>最近抖音导入批次</Typography.Title>
            <Typography.Text type="secondary">查看历史导入状态和同周期更新结果。</Typography.Text>
          </div>
        </div>
        <Table<ImportBatch>
          rowKey="id"
          loading={batchesQuery.isLoading}
          dataSource={batchesQuery.data ?? []}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          scroll={{ x: 1000 }}
          columns={[
            { title: "批次", dataIndex: "id", key: "id", width: 210, ellipsis: true },
            { title: "上传时间", dataIndex: "createdAt", key: "time", width: 170, render: (value: string) => dayjs(value).format("YYYY-MM-DD HH:mm") },
            { title: "文件数", dataIndex: "totalFiles", key: "files", width: 80 },
            { title: "数据行", dataIndex: "totalRows", key: "rows", width: 100, render: (value: number) => value.toLocaleString() },
            { title: "入库行", dataIndex: "importedRows", key: "imported", width: 100, render: (value: number) => value.toLocaleString() },
            { title: "重复", dataIndex: "duplicateRows", key: "duplicate", width: 80 },
            { title: "异常", dataIndex: "errorRows", key: "errors", width: 80 },
            { title: "状态", dataIndex: "status", key: "status", width: 100, render: (value: string) => <StatusTag status={value} /> },
            { title: "操作", key: "action", width: 90, render: (_: unknown, row: ImportBatch) => <Button size="small" onClick={() => { setBatchId(row.id); setPreview(null); }}>查看批次</Button> },
          ]}
        />
        {!preview && currentBatch && (
          <>
            <div className="section-heading"><Typography.Title level={4}>批次详情</Typography.Title><StatusTag status={currentBatch.status} /></div>
            {currentBatch.errorSummary && <Alert className="section-alert" type={currentBatch.status === "FAILED" ? "error" : "warning"} showIcon message={currentBatch.errorSummary} />}
            {fileParseErrors.length > 0 && <Alert className="section-alert" type="error" showIcon message="部分文件无法解析" description={fileParseErrors.join("；")} />}
            <div className="import-summary-grid">
              <div><span>读取数据行</span><strong>{currentBatch.totalRows.toLocaleString()}</strong></div>
              <div><span>成功入库</span><strong>{currentBatch.importedRows.toLocaleString()}</strong></div>
              <div><span>新增历史</span><strong>{currentBatch.createdHistories.toLocaleString()}</strong></div>
              <div><span>更新历史</span><strong>{currentBatch.updatedHistories.toLocaleString()}</strong></div>
              <div><span>重复记录</span><strong>{currentBatch.duplicateRows.toLocaleString()}</strong></div>
              <div><span>异常行</span><strong>{currentBatch.errorRows.toLocaleString()}</strong></div>
            </div>
            <Table rowKey="id" size="small" dataSource={currentBatch.files} pagination={false}
              columns={[
                { title: "文件名", dataIndex: "originalName", key: "name", ellipsis: true },
                { title: "读取行数", dataIndex: "rowCount", key: "rows", width: 100 },
                { title: "导入行数", dataIndex: "importedCount", key: "imported", width: 100 },
                { title: "批次重复", key: "duplicateRows", width: 90, render: (_: unknown, row: ImportBatch["files"][number]) => duplicateCount(row.errorsJson) },
                { title: "异常行", dataIndex: "errorCount", key: "errors", width: 90 },
                { title: "状态", dataIndex: "status", key: "status", width: 100, render: (value: string) => <StatusTag status={value} /> },
              ]} />
            {batchErrors.length > 0 && (
              <>
                <div className="subsection-heading">错误行明细（最多显示每个文件前 200 行）</div>
                <Table rowKey={(row) => `${row.fileName}-${row.row}`} size="small" pagination={{ pageSize: 10 }} dataSource={batchErrors}
                  columns={[
                    { title: "文件", dataIndex: "fileName", key: "file", ellipsis: true },
                    { title: "行号", dataIndex: "row", key: "row", width: 70 },
                    { title: "商品ID", dataIndex: "productId", key: "id", width: 150 },
                    { title: "错误原因", dataIndex: "message", key: "message" },
                  ]} />
              </>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
