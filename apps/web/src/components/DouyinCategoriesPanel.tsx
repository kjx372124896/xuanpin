import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Form, Input, Modal, Segmented, Select, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { api, errorMessage } from "../api";
import { useAuth } from "../auth/AuthContext";
import { buildDouyinCategoryRows, douyinCategoryLevelName, filterDouyinCategoryRows, flattenDouyinCategories, type DouyinCategoryNode, type DouyinCategoryRow } from "../pages/douyin-category-progress";

interface Overview {
  periods: Array<{ weekStart: string; weekEnd: string }>;
  categories: DouyinCategoryNode[];
  employees: Array<{ id: string; name: string; department: string | null }>;
}

export function DouyinCategoriesPanel() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPER_ADMIN";
  const client = useQueryClient();
  const [mineOnly, setMineOnly] = useState(false);
  const [incompleteOnly, setIncompleteOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [expandedRowKeys, setExpandedRowKeys] = useState<React.Key[] | undefined>(undefined);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();
  const overview = useQuery({
    queryKey: ["douyinCategoriesOverview", user?.id],
    queryFn: async ({ signal }) => (await api.get<Overview>("/categories/douyin/overview", { signal })).data,
    staleTime: 30_000,
  });
  const nodes = useMemo(() => flattenDouyinCategories(overview.data?.categories ?? []), [overview.data]);
  const allRows = useMemo(() => buildDouyinCategoryRows(overview.data?.categories ?? [], overview.data?.periods ?? []), [overview.data]);
  const rows = useMemo(() => filterDouyinCategoryRows(allRows, { keyword: search, mineOnly, userId: user?.id, incompleteOnly }), [allRows, search, mineOnly, user?.id, incompleteOnly]);
  const levels = [...new Set(nodes.map((node) => node.depth))].sort((a, b) => a - b);
  const summary = allRows.flatMap((row) => Object.values(row.progress)).reduce((total, progress) => ({ total: total.total + progress.total, complete: total.complete + progress.imported }), { total: 0, complete: 0 });
  const employees = (overview.data?.employees ?? []).map((person) => ({ value: person.id, label: `${person.name}${person.department ? `（${person.department}）` : ""}` }));
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["douyinCategoriesOverview"] }),
      client.invalidateQueries({ queryKey: ["douyin-categories"] }),
    ]);
  }
  const create = useMutation({
    mutationFn: async (values: { name: string; parentId?: string; responsibleUserId?: string }) => api.post("/categories/douyin", { ...values, parentId: values.parentId || null, responsibleUserId: values.responsibleUserId || null }),
    onSuccess: async () => { setModalOpen(false); form.resetFields(); message.success("抖音类目已添加"); await refresh(); },
    onError: (error) => message.error(errorMessage(error)),
  });
  const owner = useMutation({
    mutationFn: async (values: { id: string; responsibleUserId: string | null }) => api.patch(`/categories/douyin/${encodeURIComponent(values.id)}/responsible`, { responsibleUserId: values.responsibleUserId }),
    onSuccess: async () => { message.success("负责人已更新"); await refresh(); },
    onError: (error) => message.error(errorMessage(error)),
  });
  function openCreate(parentId?: string) {
    form.resetFields(); form.setFieldsValue({ parentId }); setModalOpen(true);
  }
  const columns: ColumnsType<DouyinCategoryRow> = [
    { title: "类目", dataIndex: "name", key: "name", width: 200, ellipsis: true, fixed: "left", render: (name: string, row) => <Tooltip title={row.fullPath}><Typography.Text strong={row.depth === 1}>{name}</Typography.Text></Tooltip> },
    { title: "层级", key: "depth", width: 60, fixed: "left", render: (_, row) => douyinCategoryLevelName(row.depth) },
    { title: "负责人", key: "owner", width: 140, fixed: "left", render: (_, row) => isAdmin
      ? <Tooltip title={row.ownerName ? `${row.inherited ? "继承：" : ""}${row.ownerName}` : "未分配"}><Select size="small" allowClear showSearch optionFilterProp="label" style={{ width: "100%" }} options={employees}
          value={row.responsibleUserId ?? undefined} placeholder={row.inherited ? `继承：${row.ownerName}` : row.parentId ? "继承（未分配）" : "选择负责人"}
          disabled={owner.isPending} onChange={(value) => owner.mutate({ id: row.id, responsibleUserId: value ?? null })} /></Tooltip>
      : <Space size={4}>{row.ownerName || <Typography.Text type="secondary">未分配</Typography.Text>}{row.inherited && <Tag>继承</Tag>}</Space> },
    ...levels.map((level) => ({
      title: `${douyinCategoryLevelName(level)}导入`, key: `progress-${level}`, width: 76, align: "center" as const,
      render: (_: unknown, row: DouyinCategoryRow) => {
        const progress = row.progress[level];
        return progress ? <Tooltip title={`仅统计${douyinCategoryLevelName(level)}类目直接导入；最近${progress.totalWeeks}周完整 ${progress.completedWeeks}/${progress.totalWeeks} 周，已完成 ${progress.imported}/${progress.total} 个类目。`}>
          <Tag color={progress.complete ? "success" : "error"}>{progress.complete ? "已完成" : "未完成"}</Tag>
        </Tooltip> : <Typography.Text type="secondary">—</Typography.Text>;
      },
    })),
    ...(overview.data?.periods ?? []).map((period) => ({
      title: <Tooltip title={`${period.weekStart} 至 ${period.weekEnd}`}><span>{dayjs(period.weekStart).format("MM/DD")}<br />{dayjs(period.weekEnd).format("MM/DD")}</span></Tooltip>,
      key: period.weekStart, width: 72, align: "center" as const,
      render: (_: unknown, row: DouyinCategoryRow) => {
        const count = row.weekCounts.find((week) => week.weekStart === period.weekStart)?.count ?? 0;
        return <Tooltip title={`该类目该周直接导入 ${count} 条抖音商品上榜记录`}><Tag color={count > 0 ? "success" : "error"}>{count > 0 ? "已完成" : "未完成"}</Tag></Tooltip>;
      },
    })),
    ...(isAdmin ? [{ title: "操作", key: "actions", width: 80, fixed: "right" as const, render: (_: unknown, row: DouyinCategoryRow) => <Button type="link" size="small" onClick={() => openCreate(row.id)}>新增下级</Button> }] : []),
  ];
  return <>
    <div className="import-summary-grid category-summary-grid">
      <div><span>统计各级类目</span><strong>{summary.total}</strong></div>
      <div><span>最近12周已完成</span><strong>{summary.complete}</strong></div>
      <div><span>最近12周未完成</span><strong>{summary.total - summary.complete}</strong></div>
      <div><span>整体完成率</span><strong>{summary.total ? Math.round(summary.complete / summary.total * 1000) / 10 : 0}%</strong></div>
    </div>
    {overview.isError && <Alert type="error" showIcon title="抖音类目加载失败" description={errorMessage(overview.error)} action={<Button onClick={() => void overview.refetch()}>重试</Button>} />}
    <Card bordered={false} className="table-card category-table-card">
      <div className="category-toolbar"><Space wrap size={10}>
        <Tag color="blue">短视频榜</Tag>
        <Segmented value={mineOnly ? "mine" : "all"} options={[{ label: "全部类目", value: "all" }, { label: "我负责的类目", value: "mine" }]} onChange={(value) => setMineOnly(value === "mine")} />
        <Segmented value={incompleteOnly ? "incomplete" : "all"} options={[{ label: "全部状态", value: "all" }, { label: "未完成导入", value: "incomplete" }]} onChange={(value) => setIncompleteOnly(value === "incomplete")} />
        <Input.Search allowClear placeholder="搜索各级抖音类目" style={{ width: 240 }} value={search} onChange={(event) => setSearch(event.target.value)} />
      </Space><Space wrap size={8}>
        <Typography.Text type="secondary">{rows.length} 个一级类目</Typography.Text>
        {isAdmin && <Button icon={<PlusOutlined />} onClick={() => openCreate()}>新增一级类目</Button>}
        <Button size="small" icon={<ReloadOutlined />} loading={overview.isFetching} onClick={() => void overview.refetch()}>刷新</Button>
      </Space></div>
      <Table<DouyinCategoryRow> key={mineOnly ? "mine" : "all"} rowKey="id" size="small" className="category-register-table douyin-category-register-table" tableLayout="fixed"
        columns={columns} dataSource={rows} loading={overview.isLoading}
        expandable={{ indentSize: 12, expandedRowKeys: expandedRowKeys ?? nodes.filter((node) => node.children.length > 0).map((node) => node.id), onExpandedRowsChange: (keys) => setExpandedRowKeys([...keys]) }}
        pagination={{ pageSize: 30, showSizeChanger: true, pageSizeOptions: [30, 50, 100], showTotal: (total) => `共 ${total} 个一级类目` }}
        scroll={{ x: columns.reduce((sum, column) => sum + (typeof column.width === "number" ? column.width : 0), 0) }}
        rowClassName={(row) => row.depth === 1 ? "category-parent-row" : row.depth === 2 ? "category-child-row" : "category-grandchild-row"}
        locale={{ emptyText: <Empty description={overview.isError ? "加载失败，请重试" : mineOnly ? "暂时没有分配给你的抖音类目" : incompleteOnly ? "所有抖音类目最近12周均已完成导入" : "暂无抖音类目，可新增或导入抖音短视频榜数据"} /> }} />
      <div className="category-legend">
        <span>各级独立统计直接导入数据，下级记录不会计入上级；同周不同榜单范围按入库记录统计。</span>
        <span><Tag color="success">已完成</Tag> 该周有该类目的直接导入记录</span>
        <span><Tag color="error">未完成</Tag> 该周没有该类目的直接导入记录</span>
        <span><Tag>继承</Tag> 未单独分配时继承最近上级负责人</span>
      </div>
    </Card>
    <Modal title="新增抖音类目" open={modalOpen} onCancel={() => { if (!create.isPending) setModalOpen(false); }} onOk={() => form.submit()}
      confirmLoading={create.isPending} cancelButtonProps={{ disabled: create.isPending }} closable={!create.isPending} maskClosable={!create.isPending} keyboard={!create.isPending} destroyOnHidden okText="保存" cancelText="取消">
      <Form form={form} layout="vertical" onFinish={(values) => create.mutate(values)} disabled={create.isPending}>
        <Form.Item name="parentId" label="上级类目（留空为一级类目）"><Select allowClear showSearch optionFilterProp="label" placeholder="选择上级类目" options={nodes.map((node) => ({ value: node.id, label: node.fullPath }))} /></Form.Item>
        <Form.Item name="name" label="类目名称" rules={[{ required: true, whitespace: true, message: "请输入类目名称" }, { pattern: /^[^/／]+$/u, message: "请输入单级类目名称，不含斜杠" }]}><Input maxLength={255} placeholder="输入单级类目名称" /></Form.Item>
        <Form.Item name="responsibleUserId" label="负责人（可选）"><Select allowClear showSearch optionFilterProp="label" options={employees} placeholder="不选择则继承上级负责人" /></Form.Item>
      </Form>
    </Modal>
  </>;
}
