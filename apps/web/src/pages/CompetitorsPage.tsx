import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Input, Modal, Space, Table, Tag, Typography, message } from "antd";
import { CloudDownloadOutlined, PlusOutlined, ReloadOutlined, SearchOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { Link } from "react-router-dom";
import { api, errorMessage } from "../api";
import { useAuth } from "../auth/AuthContext";

interface CompetitorRow {
  productId: string;
  listingDate: string | null;
  addedDate: string;
  dataDate: string | null;
  aiPreviousSales: string | null;
  aiSales: string | null;
  aiClickRate: string | null;
  aiConversionRate: string | null;
  aiAddToCartRate: string | null;
  aiAddToCartCost: string | null;
  aiRoi: string | null;
  aiUnitPrice: string | null;
  aiSpend: string | null;
  aiCpc: string | null;
}

interface CompetitorList {
  items: CompetitorRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

interface DmpTask {
  id: string;
  status: string;
  totalProducts: number;
  savedProducts: number;
  lastError: string | null;
  completedAt: string | null;
}

const metricColumns: Array<{ title: string; key: keyof CompetitorRow; width: number }> = [
  { title: "上期销售额", key: "aiPreviousSales", width: 120 },
  { title: "销售额", key: "aiSales", width: 115 },
  { title: "点击率", key: "aiClickRate", width: 100 },
  { title: "转化率", key: "aiConversionRate", width: 100 },
  { title: "加购率", key: "aiAddToCartRate", width: 100 },
  { title: "加购成本", key: "aiAddToCartCost", width: 115 },
  { title: "投产比", key: "aiRoi", width: 100 },
  { title: "件单价", key: "aiUnitPrice", width: 105 },
  { title: "花费", key: "aiSpend", width: 100 },
  { title: "CPC", key: "aiCpc", width: 90 },
];

const columns: ColumnsType<CompetitorRow> = [
  { title: "商品ID", dataIndex: "productId", key: "productId", width: 175, fixed: "left", render: (value: string) => <Typography.Text copyable={{ text: value }}>{value}</Typography.Text> },
  { title: "上架日期", dataIndex: "listingDate", key: "listingDate", width: 115, render: (value: string | null) => value ?? "—" },
  { title: "加入日期", dataIndex: "addedDate", key: "addedDate", width: 115 },
  { title: "数据日期", dataIndex: "dataDate", key: "dataDate", width: 115, render: (value: string | null) => value ?? "—" },
  ...metricColumns.map(({ title, key, width }) => ({
    title, dataIndex: key, key, width,
    render: (value: string | null) => <span className="ai-metric-cell" title={value || undefined}>{value || "—"}</span>,
  })),
];

function taskLabel(status: string) {
  return ({ QUEUED: "排队中", RUNNING: "执行中", COMPLETED: "已完成", PARTIAL: "部分完成", FAILED: "失败", NEEDS_REVIEW: "待人工处理" } as Record<string, string>)[status] ?? status;
}

export function CompetitorsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [draftKeyword, setDraftKeyword] = useState("");
  const [keyword, setKeyword] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [idText, setIdText] = useState("");
  const [adding, setAdding] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);
  const lastFinishedKey = useRef("");

  const listQuery = useQuery({
    queryKey: ["competitors", page, pageSize, keyword],
    queryFn: async () => (await api.get<CompetitorList>("/competitors", { params: { page, pageSize, keyword } })).data,
  });
  const tasksQuery = useQuery({
    queryKey: ["dmpTasks", "COMPETITOR"],
    queryFn: async () => (await api.get<{ items: DmpTask[] }>("/dmp/tasks", { params: { target: "COMPETITOR" } })).data,
    enabled: isAdmin,
    refetchInterval: (query) => query.state.data?.items.some((task) => ["QUEUED", "RUNNING"].includes(task.status)) ? 4000 : false,
  });
  const tasks = tasksQuery.data?.items ?? [];
  const hasActiveTask = tasks.some((task) => ["QUEUED", "RUNNING"].includes(task.status));
  const newestTask = tasks[0];
  const finishedKey = tasks.filter((task) => task.completedAt).map((task) => `${task.id}:${task.completedAt}:${task.status}`).join("|");

  useEffect(() => {
    if (finishedKey && finishedKey !== lastFinishedKey.current) {
      void queryClient.invalidateQueries({ queryKey: ["competitors"] });
    }
    lastFinishedKey.current = finishedKey;
  }, [finishedKey, queryClient]);

  useEffect(() => {
    if (!hasActiveTask) return;
    const timer = window.setInterval(() => void queryClient.invalidateQueries({ queryKey: ["competitors"] }), 4000);
    return () => window.clearInterval(timer);
  }, [hasActiveTask, queryClient]);

  const tableData = listQuery.data?.items ?? [];

  function applySearch() {
    setPage(1);
    setKeyword(draftKeyword.trim());
  }

  async function addProducts() {
    const lines = idText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) { message.warning("请每行录入一个商品ID。"); return; }
    if (lines.length > 2000) { message.warning("单次最多录入2000个商品ID。"); return; }
    const invalidLine = lines.findIndex((id) => !/^\d{6,20}$/.test(id));
    if (invalidLine >= 0) { message.error(`第 ${invalidLine + 1} 个商品ID无效，需为6至20位数字。`); return; }
    setAdding(true);
    try {
      const result = (await api.post<{ createdCount: number; existingIds: string[]; duplicateInputIds: string[] }>("/competitors", { productIds: lines })).data;
      if (result.createdCount) message.success(`已新增 ${result.createdCount} 个商品ID。`);
      const duplicates = [...new Set([...result.existingIds, ...result.duplicateInputIds])];
      if (duplicates.length) message.warning(`${duplicates.slice(0, 6).join("、")}${duplicates.length > 6 ? ` 等 ${duplicates.length} 个商品ID` : ""}已存在，未重复新增。`, 6);
      setAddOpen(false);
      setIdText("");
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: ["competitors"] });
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setAdding(false);
    }
  }

  async function fetchDmp() {
    if (!isAdmin || !selectedIds.length || creatingTask) return;
    setCreatingTask(true);
    try {
      const result = (await api.post<{ totalBatches: number }>("/dmp/tasks", { productIds: selectedIds, target: "COMPETITOR" })).data;
      message.success(`已提交 ${selectedIds.length} 个竞品，分 ${result.totalBatches} 批获取数据。`);
      setSelectedIds([]);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["dmpTasks", "COMPETITOR"] }),
        queryClient.invalidateQueries({ queryKey: ["dmpTasks"], exact: true }),
      ]);
    } catch (error) {
      message.error(errorMessage(error));
    } finally {
      setCreatingTask(false);
    }
  }

  return (
    <div className="page-stack products-page competitors-page">
      <Card className="filter-card competitors-toolbar" bordered={false}>
        <div className="competitors-toolbar-main">
          <div><Typography.Title level={4}>竞品查询</Typography.Title><Typography.Text type="secondary">批量加入商品ID，选择后从达摩盘获取核心指标。</Typography.Text></div>
          <Space wrap>
            <Input allowClear prefix={<SearchOutlined />} placeholder="搜索商品ID" value={draftKeyword} onChange={(event) => setDraftKeyword(event.target.value)} onPressEnter={applySearch} style={{ width: 210 }} />
            <Button onClick={applySearch}>查询</Button>
            <Button icon={<ReloadOutlined />} loading={listQuery.isFetching} onClick={() => void listQuery.refetch()}>刷新</Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>批量新增</Button>
          </Space>
        </div>
      </Card>
      {listQuery.isError && <Alert type="error" showIcon message={`竞品列表加载失败：${errorMessage(listQuery.error)}`} />}
      {isAdmin && newestTask && <Alert
        type={newestTask.status === "COMPLETED" ? "success" : ["PARTIAL", "FAILED", "NEEDS_REVIEW"].includes(newestTask.status) ? "warning" : "info"}
        showIcon
        message={<Space wrap>最近一次 DMP 任务：<Tag>{taskLabel(newestTask.status)}</Tag><span>已获取 {newestTask.savedProducts}/{newestTask.totalProducts} 个</span><Link to="/dmp-auth">查看任务详情</Link></Space>}
        description={newestTask.lastError ?? undefined}
      />}
      <Card className="table-card table-card-products competitors-table-card" bordered={false}>
        <div className="table-heading">
          <div className="table-heading-title"><Typography.Title level={4}>竞品列表</Typography.Title><Tag color="blue">共 {listQuery.data?.total ?? 0} 条</Tag></div>
          {isAdmin && <div className="bulk-ai-actions">
            <Button type="primary" icon={<CloudDownloadOutlined />} disabled={!selectedIds.length || creatingTask} loading={creatingTask} onClick={() => void fetchDmp()}>发送给DMP获取数据</Button>
            <Typography.Text strong className="product-selection-count">已选 {selectedIds.length} 个</Typography.Text>
            <Button type="link" disabled={!selectedIds.length || creatingTask} onClick={() => setSelectedIds([])}>清空选择</Button>
          </div>}
        </div>
        <Table<CompetitorRow>
          rowKey="productId"
          columns={columns}
          dataSource={tableData}
          rowSelection={isAdmin ? {
            fixed: true,
            selectedRowKeys: selectedIds,
            preserveSelectedRowKeys: true,
            onChange: (keys) => setSelectedIds(keys.map(String)),
          } : undefined}
          loading={listQuery.isLoading}
          scroll={{ x: 1700, y: Math.max(260, window.innerHeight - 330) }}
          pagination={{
            current: page, pageSize, total: listQuery.data?.total ?? 0,
            showSizeChanger: true, pageSizeOptions: [50, 100], showTotal: (total) => `共 ${total} 条`,
            onChange: (nextPage, nextSize) => { setPage(nextSize !== pageSize ? 1 : nextPage); setPageSize(nextSize); },
          }}
          locale={{ emptyText: <Empty description="暂无竞品，点击“批量新增”添加商品ID" /> }}
        />
      </Card>
      <Modal title="批量新增竞品" open={addOpen} okText="新增到列表" okButtonProps={{ loading: adding }} onOk={() => void addProducts()} onCancel={() => { if (!adding) setAddOpen(false); }} destroyOnHidden>
        <Typography.Paragraph type="secondary">每行一个商品ID。加入日期自动记录为今天；已存在的ID会提示并跳过。</Typography.Paragraph>
        <Input.TextArea rows={10} value={idText} onChange={(event) => setIdText(event.target.value)} placeholder={"123456789012\n234567890123\n345678901234"} aria-label="每行一个商品ID" />
      </Modal>
    </div>
  );
}
